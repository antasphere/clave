/**
 * The browser profile of a server's pages (PRDCT-4500): one persistent
 * Electron partition per server, whose `http` traffic goes to that server's
 * proxy (`server-pages.ts`). A guest showing a server's page mounts on it, so
 * `http://localhost:3000` in the pane is the server's own address, with the
 * app's cookies kept in a profile of that server alone.
 *
 * Three things are set on the session, once per server per run:
 *  - The proxy. Only `http` goes to it (https is never carried, and the
 *    request gate refuses an https loopback address outright).
 *  - The window header on every http and ws request, the listener's secret,
 *    in place of any the page set. https never reaches the proxy, so the
 *    secret never leaves this machine.
 *  - The request gate (`shared/server-page-gate.ts`): a frame of another
 *    site never reaches the server's loopback through the server's page.
 * Plus the permission handlers every view guest has (`applyViewPermissions`).
 */
import { createHash } from 'node:crypto'
import { ipcMain, session, type Session } from 'electron'
import log from 'electron-log/main'
import { gateServerPageRequest } from '../../shared/server-page-gate'
import { applyViewPermissions } from '../view-guests'
import { WINDOW_HEADER } from './loopback-forwards'
import { ServerPageProxies } from './server-pages'
import { type EndpointOf, disposeServerPageClients, holdOnServer } from './server-pages-wiring'
import { rememberServerProfile } from './server-profile-registry'

export { isServerPartition, isServerProfile } from './server-profile-registry'

/** Stable across restarts, which is what keeps a sign-in: the server's id
 *  hashed, so the partition's name says nothing of the server. */
export const serverPartition = (serverId: string): string =>
  `persist:view-server-${createHash('sha256').update(serverId).digest('hex').slice(0, 16)}`

let proxies: ServerPageProxies | null = null
const profiles = new Map<string, Promise<string>>()

const frameOrigin = (
  frame: Electron.WebFrameMain | null | undefined,
  subFrame: boolean
): string | undefined => {
  try {
    const asking = subFrame ? frame?.parent : frame
    return asking ? asking.origin : undefined
  } catch {
    // A frame gone between the request and this read: no frame.
    return undefined
  }
}

async function makeProfile(serverId: string, proxied: ServerPageProxies): Promise<string> {
  const { port, secret } = await proxied.ensure(serverId)
  const partition = serverPartition(serverId)
  const ses: Session = session.fromPartition(partition)
  // `<-loopback>` takes away Chromium's own bypass of loopback addresses, so
  // `localhost` in this profile is the server's and not this Mac's. The rule
  // names `http` alone: only plain http goes to the proxy.
  await ses.setProxy({ proxyRules: `http=127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' })
  ses.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'ws://*/*'] }, (details, callback) => {
    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(details.requestHeaders))
      if (name.toLowerCase() !== WINDOW_HEADER) headers[name] = value
    headers[WINDOW_HEADER] = secret
    callback({ requestHeaders: headers })
  })
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    const decision = gateServerPageRequest({
      url: details.url,
      resourceType: details.resourceType,
      frameOrigin: frameOrigin(details.frame, details.resourceType === 'subFrame'),
      referrer: details.referrer || undefined
    })
    callback(decision === 'cancel' ? { cancel: true } : {})
  })
  applyViewPermissions(ses)
  rememberServerProfile(partition, ses)
  return partition
}

/** The partition of a server's profile, set up on the first call of the run. */
export function ensureServerProfile(serverId: string): Promise<string> {
  if (!proxies) return Promise.reject(new Error("A server's pages are not available yet."))
  let pending = profiles.get(serverId)
  if (!pending) {
    pending = makeProfile(serverId, proxies)
    profiles.set(serverId, pending)
    pending.catch(() => profiles.delete(serverId))
  }
  return pending
}

/**
 * The IPC of a server's pages, wired with the saved servers: the window asks
 * for a server's profile, and probes a page through it. An unknown server is
 * refused (its endpoint lookup rejects) before anything is made.
 */
export function registerServerPageHandlers(
  endpointOf: EndpointOf,
  labelOf: (serverId: string) => string | undefined
): void {
  proxies = new ServerPageProxies({
    hold: (serverId, port, holdId) => holdOnServer(endpointOf, serverId, port, holdId),
    upstream: endpointOf,
    label: (serverId) => labelOf(serverId) ?? serverId,
    log: (line) => log.info(line)
  })
  const known = async (serverId: unknown): Promise<string> => {
    if (typeof serverId !== 'string' || !serverId) throw new Error('A page needs a server.')
    await endpointOf(serverId)
    return serverId
  }
  ipcMain.handle('views:server-profile', async (_event, serverId: unknown) => ({
    partition: await ensureServerProfile(await known(serverId))
  }))
  ipcMain.handle(
    'views:probe-server-url',
    async (_event, serverId: unknown, url: unknown, timeoutMs: unknown) => {
      const id = await known(serverId)
      if (typeof url !== 'string') return 'down'
      const timeout =
        typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
          ? Math.min(timeoutMs, 30_000)
          : 2_000
      return proxies?.probe(id, url, timeout) ?? 'down'
    }
  )
}

/** Every proxy and client let go of, when the app quits. */
export async function closeServerPages(): Promise<void> {
  await Promise.allSettled([proxies?.closeAll(), disposeServerPageClients()])
}
