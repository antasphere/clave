import { isLoopbackHost } from '@clave/contract/forward'

/**
 * Which requests of a guest in a server's profile may reach the server's
 * loopback (PRDCT-4500).
 *
 * A server's page runs in a browser profile of its own whose loopback is the
 * server's: an `http://localhost:<n>` request there leaves through the proxy
 * of `src/main/forwards/server-pages.ts` and reaches the server. That is right
 * for the page itself and for what it loads, and wrong for anything else that
 * can run in the same guest: a page of another site framed inside the server's
 * page, or opened by it, must never reach the server's loopback through it.
 * So a loopback request is let through only when the frame that asks is
 * itself on a loopback http origin (the server's page or a sibling of it), or
 * when it is the top navigation of the guest, which the link rule of the view
 * (`view-navigation.ts`) has already decided on. https and wss on a loopback
 * host are refused outright: the proxy does not carry them, and they must
 * never fall through to this Mac's own loopback.
 *
 * Pure and tested: a rule too loose fails silently.
 */
export interface ServerPageRequest {
  readonly url: string
  /** Electron's: 'mainFrame', 'subFrame', 'xhr', … */
  readonly resourceType: string
  /** The origin of the frame that asks; for a 'subFrame' navigation, of its PARENT frame. */
  readonly frameOrigin: string | undefined
  readonly referrer: string | undefined
}

const parse = (value: string | undefined): URL | null => {
  if (!value) return null
  try {
    return new URL(value)
  } catch {
    return null
  }
}

/** An http origin (or URL) on a loopback host: the server's own pages. */
const loopbackHttp = (value: string | undefined): boolean => {
  const url = parse(value)
  return url !== null && url.protocol === 'http:' && isLoopbackHost(url.hostname)
}

export const gateServerPageRequest = (request: ServerPageRequest): 'allow' | 'cancel' => {
  const target = parse(request.url)
  // Not a URL with a host (a data: or blob: of the page itself): nothing to
  // do with the server's loopback.
  if (!target || !target.hostname || !isLoopbackHost(target.hostname)) return 'allow'
  if (target.protocol === 'https:' || target.protocol === 'wss:') return 'cancel'
  if (target.protocol !== 'http:' && target.protocol !== 'ws:') return 'cancel'
  if (request.resourceType === 'mainFrame') return 'allow'
  // A frame, opaque or not, is judged by its origin; no frame at all (a
  // worker) by the referrer it sends.
  if (request.frameOrigin !== undefined)
    return loopbackHttp(request.frameOrigin) ? 'allow' : 'cancel'
  return loopbackHttp(request.referrer) ? 'allow' : 'cancel'
}
