/**
 * The forward carrier (PRDCT-4473): a page a server serves on its own
 * loopback, framed on a Mac attached to that server over its one port. Two
 * hops carry it, a loopback listener in the Mac's main process and the
 * server's `/forward/<lease>/…` route inside its token check, and both read
 * the names below. Plain constants and helpers: no Effect, so the Mac's hop
 * imports them without loading the framework.
 */

/** `…/forward/<lease>/<rest>`: a request relayed to a loopback port the server registered. */
export const FORWARD_PATH = '/forward'

/** The page's Origin as the Mac's hop saw it: `self`, or the literal value. Never a page's own header. */
export const FORWARD_ORIGIN_HEADER = 'x-clave-forward-origin'
export const FORWARD_SELF_ORIGIN = 'self'

/** On an answer the server's hop wrote itself (no such lease, target gone): the Mac's hop tells it from the target's own answers. */
export const FORWARD_REFUSED_HEADER = 'x-clave-forward'
export const FORWARD_REFUSED = 'refused'

// ── PRDCT-4500: a web page on a server's own loopback ──
// A lease registered for a web page (a tab's page, a group's view) is relayed
// in PAGE mode: the app behind it must see the request its own browser would
// send, so nothing is rewritten. What cannot ride under its own name between
// the two hops (the hop's `Host` is the server's, its `Authorization` the
// server's bearer, and no cookie of a page may reach the server's own API)
// rides under the names below, written by the Mac's hop and by nothing else.

/** The page's `Host`, as its browser sent it (`localhost:3000`). */
export const FORWARD_HOST_HEADER = 'x-clave-forward-host'
/** The page's own `Cookie` header. */
export const FORWARD_COOKIE_HEADER = 'x-clave-forward-cookie'
/** The page's own `Authorization` header, when it sent one. */
export const FORWARD_AUTHORIZATION_HEADER = 'x-clave-forward-authorization'
/** On the answer, the app's `Set-Cookie` lines: `encodeSetCookies`, since a
 *  header bag that joins repeated names would merge them into one bad line. */
export const FORWARD_SET_COOKIE_HEADER = 'x-clave-forward-set-cookie'

/** On the answer of a page lease: this answer is the APP's, relayed. Only the
 *  server's hop writes it, on every answer it relays in page mode, so the
 *  Mac's hop can tell an app's own `401` (a sign-in wall, which the page must
 *  see) from the server's refusal of the Mac's token, which carries none. */
export const FORWARD_PAGE_HEADER = 'x-clave-forward-page'

/** The `Set-Cookie` lines of an answer as one header value: the JSON array,
 *  with only what a header cannot hold percent-encoded (and `%` itself), so it
 *  is plain ASCII whatever a cookie holds and barely longer than the lines: a
 *  sign-in that sets several large cookies still fits a header block. */
export const encodeSetCookies = (lines: readonly string[]): string =>
  JSON.stringify(lines).replace(/[^\x20-\x7e]|%/g, (c) => encodeURIComponent(c))

/** The lines `encodeSetCookies` wrote; none when the value is not one of its own. */
export const decodeSetCookies = (value: string): string[] => {
  try {
    const parsed: unknown = JSON.parse(decodeURIComponent(value))
    return Array.isArray(parsed) ? parsed.filter((l): l is string => typeof l === 'string') : []
  } catch {
    return []
  }
}

const LOOPBACK_V4 = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/
const LOOPBACK_V6 = /^\[?(?:::1|::|::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4})\]?$/

/**
 * A host name that means "this machine", by ADDRESS and never by name shape:
 * the canonical hostname a URL parser hands back (`0x7f000001` arrives as
 * `127.0.0.1`), the whole 127/8 block, the IPv6 loopback with or without its
 * brackets, `localhost` and its subdomains (RFC 6761), and the any-address
 * (`0.0.0.0`, `::`), which a client on the machine reaches as its loopback. A
 * public name that merely starts with `127.` is NOT local. The one rule for
 * the view's link policy (`src/shared/view-navigation.ts`) and for what a
 * server forwards.
 */
export const isLoopbackHost = (hostname: string): boolean => {
  const h = hostname.toLowerCase().replace(/\.$/, '')
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h === '0.0.0.0' ||
    LOOPBACK_V4.test(h) ||
    LOOPBACK_V6.test(h)
  )
}

/**
 * The loopback port an address names, when a server can forward it: a plain
 * `http:` URL on a loopback host. `https:` on a loopback is not carried (the
 * two hops relay HTTP, not a TLS tunnel), and any other host is never a
 * server's own.
 */
export const loopbackPortOf = (value: string): number | undefined => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' || !isLoopbackHost(url.hostname)) return undefined
  const port = url.port === '' ? 80 : Number(url.port)
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined
}

/** A lease: 32 lowercase hex characters. */
export const isForwardLease = (value: string): boolean => /^[0-9a-f]{32}$/.test(value)

/** Headers that belong to one connection and are never relayed (RFC 9110 §7.6.1). */
export const HOP_BY_HOP_HEADERS: ReadonlySet<string> = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
])

/** The names an incoming `Connection` header lists: they are this hop's
 *  own as much as the fixed set above, and go no further. */
export const connectionListed = (value: string | string[] | undefined): Set<string> => {
  const listed = new Set<string>()
  const values = value === undefined ? [] : Array.isArray(value) ? value : [value]
  for (const line of values)
    for (const name of line.split(',')) {
      const trimmed = name.trim().toLowerCase()
      if (trimmed) listed.add(trimmed)
    }
  return listed
}

/** The most a relayed WebSocket holds for a side that is not open yet. */
export const FORWARD_HOLD_LIMIT = 1024 * 1024

/**
 * The close code relayed to the other side of a WebSocket. Some codes only
 * describe a close and can never be sent in a close frame (1005 no status,
 * 1006 abnormal, 1015 TLS), and a few are reserved: those become a plain
 * 1000, so one side's end is always the other's end too.
 */
export const relayCloseCode = (code: number | undefined): number => {
  if (code === undefined) return 1000
  if (code >= 3000 && code <= 4999) return code
  if (code >= 1000 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006) return code
  return 1000
}
