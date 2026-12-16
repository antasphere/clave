/**
 * The one call the proxy of a server's pages makes to the server itself
 * (PRDCT-4500): a lease on one of its loopback ports, through the typed
 * client, the way main reads a saved server's version
 * (`ipc-handlers/server-handlers.ts`). The server answers only for a port its
 * own records name as a page; its tagged refusal becomes an error with
 * `refused: true`, which the proxy answers with the page that says so.
 */
import type { ClaveApiClient } from '@clave/client'
import type { ServerHold } from './server-pages'

/** The server's base URL and token, as the saved connections give them. */
export type EndpointOf = (serverId: string) => Promise<{ url: string; token: string }>

// lane: reconcile with packages/client loopback
type LoopbackClient = {
  readonly loopback: { readonly hold: (port: number, holdId?: string) => Promise<ServerHold> }
}

/** The tag the client fails with when no page of the server names the port. */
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
  const api = (await clientOf(serverId, endpoint)) as unknown as ClaveApiClient & LoopbackClient // lane: reconcile with packages/client loopback
  try {
    return await api.loopback.hold(port, holdId)
  } catch (error) {
    if ((error as { _tag?: unknown } | null)?._tag === REFUSED_TAG)
      throw Object.assign(new Error('No page of this server names that port.'), { refused: true })
    throw error
  }
}

/** Every client let go of, when the app quits. */
export async function disposeServerPageClients(): Promise<void> {
  const all = [...clients.values()]
  clients.clear()
  await Promise.allSettled(all.map((c) => c.client.then((client) => client.dispose())))
}
