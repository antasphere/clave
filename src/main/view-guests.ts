import { app, session, shell, type BrowserWindow, type Session, type WebContents } from 'electron'
import { isLoopbackHost } from '@clave/contract/forward'
import { decideNavigation } from '../shared/view-navigation'
import { allowsViewPermission } from '../shared/view-permissions'
import { isServerPartition, isServerProfile } from './forwards/server-profile-registry'

/**
 * The web views behind a group's or a session's attached page.
 *
 * A view is an Electron `<webview>`: a guest page with a history of its own,
 * which is what gives the pane its back, forward and home. The guest is also a
 * page nobody vetted, running inside the app's window, so three things are
 * pinned here and nowhere else:
 *
 *  - The guest never gets the app's powers. `will-attach-webview` strips any
 *    preload, keeps node integration off and context isolation on, and only
 *    lets a page attach at all when it is http(s) or served from disk by the
 *    app's own `clave-preview` protocol (an .html file and its folder, nothing
 *    beyond).
 *  - The guest never gets the machine's either. Every guest lives in the
 *    `VIEW_PARTITION` session, whose permission handlers refuse camera,
 *    notifications, location, clipboard and the rest. Electron grants by
 *    default; a dashboard has no business asking. The ONE exception is the
 *    microphone for a page Clave serves from this machine — an Exos board, a
 *    dev server, the Exos voice dock — which is the pages the person started
 *    themselves. The rule is `shared/view-permissions.ts`, kept pure and
 *    tested because a rule too loose fails silently: a page nobody vetted
 *    gets a microphone and nothing in the app looks any different.
 *  - Where a link goes is decided by `decideNavigation` (shared, unit-tested):
 *    the local machine and the view's own origin stay in the pane, a link
 *    from there to the rest of the web opens in the system browser, anything
 *    else is dropped. The rule runs on `will-navigate` AND on every
 *    `will-redirect` hop: a redirect is followed in the pane (a sign-in that
 *    leaves and comes back), except to what no navigation may reach.
 *    Home is the `src` the pane mounted the guest with, noted when the guest
 *    attaches: a guest's first load has no history to read it from, and a
 *    redirect on that load was once judged against an empty home and sent to
 *    the system browser, the pane left waiting (PRDCT-6510). Popups follow
 *    the app window's own rule: the system browser, never a new Electron
 *    window.
 *
 * The partition is persistent and shared by every view: cookies and storage
 * behave as in one browser profile, so a dashboard's sign-in survives a
 * restart. What is never persisted is the trail (the history), which is the
 * reader's and dies with the pane.
 *
 * A page a server serves on its own loopback (PRDCT-4500) runs in a profile of
 * that server instead (`forwards/server-profiles.ts`): the same permission
 * handlers, a guest attached only on a partition made this run, and a link
 * rule whose loopback is the server's.
 */
const HTTP = /^https?:\/\//i
/** What may load as a guest at all: the web, or a file page the app serves. */
const ATTACHABLE = /^(?:https?|clave-preview):\/\//i

/** The one session every view guest runs in — `WebViewPane` mounts the tag on it. */
export const VIEW_PARTITION = 'persist:view'

/**
 * The home of each guest: the `src` its pane mounted it with. Electron emits
 * `will-attach-webview` on the host and then creates the guest in the same
 * turn, so the `src` noted there is the one of the next guest created.
 */
const homes = new WeakMap<WebContents, string>()
let attachingSrc: string | null = null

export function hardenViewHost(win: BrowserWindow): void {
  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    attachingSrc = null
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    webPreferences.webSecurity = true
    // The guest scrolls like the app around it: the native macOS rubber-band
    // (see the main window's `scrollBounce` in index.ts for the full story).
    webPreferences.scrollBounce = true
    let refused = false
    const refuse = (): void => {
      refused = true
      event.preventDefault()
    }
    if (!ATTACHABLE.test(params.src ?? '')) refuse()
    // A guest runs in the view's profile, or in a server's profile made this
    // run (PRDCT-4500): never in a partition a page or a stale renderer names.
    const partition = params.partition ?? ''
    if (partition !== VIEW_PARTITION && !isServerPartition(partition)) refuse()
    if (!refused) attachingSrc = params.src ?? null
  })
}

/** Apply the link rule to one navigation of a guest; false = it was stopped. */
function policeNavigation(contents: WebContents, url: string, redirect: boolean): boolean {
  const home =
    homes.get(contents) || contents.navigationHistory.getEntryAtIndex(0)?.url || contents.getURL()
  const decision = decideNavigation(home, url, {
    server: isServerProfile(contents.session),
    redirect,
    current: contents.getURL() || undefined
  })
  if (decision === 'in-pane') return true
  if (decision === 'external') shell.openExternal(url).catch(() => {})
  return false
}

/** An http address on a loopback host: in a server's profile, the server's. */
const serverAddress = (url: string): boolean => {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' && isLoopbackHost(u.hostname)
  } catch {
    return false
  }
}

export function installViewGuestPolicy(): void {
  applyViewPermissions(session.fromPartition(VIEW_PARTITION))

  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return
    if (attachingSrc) homes.set(contents, attachingSrc)
    attachingSrc = null

    // A popup ALWAYS leaves, local or not, by design: a page that asks for a
    // new window wants the reader to keep this one (a demo guide opening the
    // app it walks through), and the pane has no second window to give it.
    // A plain link is the in-pane path; that is where the trail rule applies.
    // The one exception is a server's own address in a server's profile
    // (PRDCT-4500): the system browser is on this Mac and would open this
    // Mac's own localhost, so it loads in the same guest. Only a page of the
    // server gets that: asked by any other page (one a redirect led to), the
    // popup goes nowhere, since a load the app starts would reach the server
    // as the reader's own, not as that page's.
    contents.setWindowOpenHandler(({ url }) => {
      if (isServerProfile(contents.session) && serverAddress(url)) {
        if (serverAddress(contents.getURL())) contents.loadURL(url).catch(() => {})
      } else if (HTTP.test(url)) shell.openExternal(url).catch(() => {})
      return { action: 'deny' }
    })

    contents.on('will-navigate', (event, url) => {
      if (!policeNavigation(contents, url, false)) event.preventDefault()
    })
    contents.on('will-redirect', (event, url) => {
      if (!policeNavigation(contents, url, true)) event.preventDefault()
    })
  })
}

/** The permission handlers of a view guest's session: the view's own, and
 *  every server's profile (PRDCT-4500). */
export function applyViewPermissions(viewSession: Session): void {
  // The microphone, and only for a page Clave serves from this machine. See
  // `shared/view-permissions.ts` for the rule; the two handlers ask the SAME
  // function because a page granted by one and refused by the other gets a
  // stream it is then told it does not have.
  //
  // The origin is taken from the details Chromium passes, never from the
  // contents' current URL: a page can navigate between the check and the
  // request, and the URL read late is not the URL that asked.
  viewSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    const origin = 'securityOrigin' in details ? details.securityOrigin : undefined
    const mediaTypes = 'mediaTypes' in details ? details.mediaTypes : undefined
    callback(
      allowsViewPermission(
        { origin: origin ?? '', mediaTypes, isMainFrame: details.isMainFrame },
        permission
      )
    )
  })
  viewSession.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => {
    const mediaType = details.mediaType
    return allowsViewPermission(
      {
        origin: requestingOrigin,
        mediaTypes: mediaType ? [mediaType] : undefined,
        isMainFrame: details.isMainFrame
      },
      permission
    )
  })
}
