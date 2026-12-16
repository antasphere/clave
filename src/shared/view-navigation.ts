import { isLoopbackHost } from '@clave/contract/forward'

/**
 * Where a link followed inside a view goes.
 *
 * A view (a group's or a session's attached page, or an .html file opened as
 * a page) is an Electron web view with a history of its own. The page can
 * link anywhere; this is the one rule that decides whether a link stays in
 * the pane (and joins the trail the back and forward arrows walk) or leaves
 * for the system browser. It lives apart from the main-process wiring so
 * every outcome stays testable without a window:
 *
 *  - `in-pane`: the target is on the local machine (a loopback host — another
 *    exos page on another port, a sibling dev server), on the origin the view
 *    started on (an https dashboard navigating within itself), or, for a page
 *    served from disk, in the same folder as the page the view opened on (the
 *    `clave-preview` protocol scopes a file's token to its own directory, so
 *    "same token" IS "same folder"). Home is always one click away, so
 *    wandering here is safe.
 *    A redirect is followed too (PRDCT-6510): it belongs to the navigation
 *    that started it, as in a browser, so a sign-in that passes through
 *    another site and comes back works, and so does a home that answers with
 *    a redirect (http to https, a short address to the real one). And a link
 *    to the site the pane is ON stays: a page a redirect led to is browsed
 *    like the home, its own pages in the pane.
 *  - `external`: any other http(s) URL, which is a link to ANOTHER site than
 *    the one the pane is on and than its home. It opens where the user's
 *    bookmarks and sessions are, exactly as a popup from the page already
 *    does. So a redirect takes the pane to one more site, never to the whole
 *    web: from there too, the next site is the system browser's.
 *  - `deny`: anything else — a custom scheme, `file:`, `javascript:`, a
 *    `clave-preview` token that is not the view's own. Nothing in a view may
 *    reach the app's own protocols or the disk beyond its folder.
 */
export type NavigationDecision = 'in-pane' | 'external' | 'deny'

/**
 * The local machine, by ADDRESS, never by name shape: one rule for the view's
 * link policy and for what a server forwards, kept in the contract
 * (`@clave/contract/forward`). A public name that merely starts with `127.`
 * (`127.0.0.1.nip.io`) is NOT local: wildcard DNS resolves it wherever its
 * owner likes.
 */
export { isLoopbackHost }

/** The protocol that serves an .html file and its folder (src/main/preview-protocol.ts). */
export const PREVIEW_PROTOCOL = 'clave-preview:'

const isHttp = (u: URL): boolean => u.protocol === 'http:' || u.protocol === 'https:'

/** Same scheme and same host (and port). Spelled out rather than `origin`:
 *  a custom scheme is "null" origin to a plain URL parser, and this file runs
 *  under one in the unit tests. For http(s) it is exactly the origin. */
const sameSite = (a: URL, b: URL): boolean => a.protocol === b.protocol && a.host === b.host

export interface NavigationOptions {
  /** The guest runs in a server's profile (PRDCT-4500): its loopback is the
   *  server's, reached through the proxy, which carries http only. */
  readonly server?: boolean
  /** The target is a hop of a redirect: the navigation that led to it was
   *  already let through, and a redirect is followed as a browser follows it
   *  (PRDCT-6510). */
  readonly redirect?: boolean
  /** The address of the page that navigates: a link to its own site stays
   *  in the pane, wherever a redirect took the pane (PRDCT-6510). */
  readonly current?: string
}

export function decideNavigation(
  home: string,
  target: string,
  options: NavigationOptions = {}
): NavigationDecision {
  let t: URL
  try {
    t = new URL(target)
  } catch {
    return 'deny'
  }
  let h: URL | null = null
  try {
    h = new URL(home)
  } catch {
    // an unparseable home only loses the same-site grants
  }
  if (t.protocol === PREVIEW_PROTOCOL) {
    return h && sameSite(h, t) ? 'in-pane' : 'deny'
  }
  if (!isHttp(t)) return 'deny'
  // In a server's profile an https loopback address is neither the server's
  // (https is not carried) nor this Mac's (it must never fall through to the
  // Mac's own loopback): it goes nowhere.
  if (options.server && t.protocol === 'https:' && isLoopbackHost(t.hostname)) return 'deny'
  if (isLoopbackHost(t.hostname)) return 'in-pane'
  if (h && isHttp(h) && sameSite(h, t)) return 'in-pane'
  if (options.redirect) return 'in-pane'
  // The site the pane is on: a redirect took it there (the home's own
  // redirect, a sign-in), and its pages are browsed in the pane as the
  // home's are. Any other site is a link out, from here as from home.
  if (options.current !== undefined) {
    let c: URL | null = null
    try {
      c = new URL(options.current)
    } catch {
      // an unparseable current page grants nothing
    }
    if (c && isHttp(c) && sameSite(c, t)) return 'in-pane'
  }
  return 'external'
}

/**
 * Whether the page the view shows IS its home. A declared home is usually
 * written without a path (`http://127.0.0.1:4756`); the browser reports it as
 * `http://127.0.0.1:4756/`, and a page may add a hash of its own. Same site,
 * same path (a lone `/` counts as none), same query: home.
 */
export function isAtHome(home: string, current: string): boolean {
  try {
    const h = new URL(home)
    const c = new URL(current)
    const path = (u: URL): string => (u.pathname === '/' ? '' : u.pathname.replace(/\/$/, ''))
    return sameSite(h, c) && path(h) === path(c) && h.search === c.search
  } catch {
    return false
  }
}
