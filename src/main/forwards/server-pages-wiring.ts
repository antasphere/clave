/**
 * The one call the proxy of a server's pages makes to the server itself
 * (PRDCT-4500): a lease on one of its loopback ports, through the typed
 * client, the way main reads a saved server's version
 * (`ipc-handlers/server-handlers.ts`). The server answers only for a port its
 * own records name as a page; its tagged refusal becomes an error with
 * `refused: true`, and the answer of a server that has no such road (its 404,
 * or `CapabilityUnavailable`) one with `notCarried: true`: the proxy answers
 * each with the page that says so. Every other failure is thrown as it is.
 */
import type { ClaveApiClient } from '@clave/client'
import type { ServerHold } from './server-pages'

/** The server's base URL and token, as the saved connections give them. */
export type EndpointOf = (serverId: string) => Promise<{ url: string; token: string }>

/** The tag the client fails with when no page of the server names the port
 *  (`LoopbackForwardRefused` of `@clave/contract/loopback`): read by its name,
 *  so this module loads the contract's Effect code only with the client. */
const REFUSED_TAG = 'LoopbackForwardRefused'

/** One client per server, rebuilt when its address or token changes. */
const clients = new Map<string, { url: string; token: string; client: Promise<ClaveApiClient> }>()

const clientOf = async (
  serverId: string,
  endpoint: { url: string; token: string }
): Promise<ClaveApiClient> => {
  const current = clients.get(serverId)
  if (current && current.url === endpoint.url && current.token === endpoint.token)
    return current.client
  const client = Promise.all([
    import('@clave/client'),
    import('@effect/platform-node/NodeHttpClient')
  ]).then(([{ createApiClient }, { layer }]) =>
    createApiClient({ url: endpoint.url, token: endpoint.token, httpClient: layer })
  )
  clients.set(serverId, { ...endpoint, client })
  void current?.client.then((old) => old.dispose()).catch(() => undefined)
  client.catch(() => {
    if (clients.get(serverId)?.client === client) clients.delete(serverId)
  })
  return client
}

export async function holdOnServer(
  endpointOf: EndpointOf,
  serverId: string,
  port: number,
  holdId?: string
): Promise<ServerHold> {
  const endpoint = await endpointOf(serverId)
  const api = await clientOf(serverId, endpoint)
  try {
    return await api.loopback.hold(port, holdId)
  } catch (error) {
    const tag = (error as { _tag?: unknown } | null)?._tag
    if (tag === REFUSED_TAG)
      throw Object.assign(new Error('No page of this server names that port.'), { refused: true })
    // Only a server that answered without the road says to update it: an
    // older Clave's router 404, or `CapabilityUnavailable` from one that
    // forwards nothing (read as `isSpeechMissing` reads the speech). Anything
    // else (unreachable, a refused token, a 5xx, a timeout, an answer that
    // does not decode) is thrown as it is, and the proxy's away page says the
    // server is not answering: a failing server is never called old.
    if (tag === 'CapabilityUnavailable' || (await answeredWithoutRoad(error)))
      throw Object.assign(new Error('This server carries no page of its own loopback.'), {
        notCarried: true,
        cause: error
      })
    throw error
  }
}

/** The client's error for a route the server's router does not know. Loaded
 *  here, on a failure, for the same reason as the client itself. */
const answeredWithoutRoad = async (error: unknown): Promise<boolean> => {
  if (!(error instanceof Error)) return false
  const [{ Schema }, { NotFoundProblem }] = await Promise.all([
    import('effect'),
    import('@structure-ai/http')
  ])
  return Schema.is(NotFoundProblem)(error.cause)
}

/** Every client let go of, when the app quits. */
export async function disposeServerPageClients(): Promise<void> {
  const all = [...clients.values()]
  clients.clear()
  await Promise.allSettled(all.map((c) => c.client.then((client) => client.dispose())))
}
