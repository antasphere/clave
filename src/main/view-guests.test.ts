import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * The wiring, not the rule.
 *
 * The rule has its own tests; what they cannot show is whether it is actually
 * installed on the session the guest pages run in, and whether the two
 * handlers Chromium consults route to it. An independent verifier replaced the
 * request handler with `callback(true)` — granting every permission to every
 * page, the Electron default this module exists to prevent — and the whole
 * suite stayed green. These tests are that mutation's answer.
 *
 * Electron is faked down to the two calls under test: the handlers are
 * captured as they are installed, then invoked the way Chromium invokes them.
 */

const handlers: {
  request?: (
    contents: unknown,
    permission: string,
    callback: (ok: boolean) => void,
    details: unknown
  ) => void
  check?: (contents: unknown, permission: string, origin: string, details: unknown) => boolean
} = {}

const fromPartition = vi.fn(() => ({
  setPermissionRequestHandler: (fn: typeof handlers.request) => {
    handlers.request = fn
  },
  setPermissionCheckHandler: (fn: typeof handlers.check) => {
    handlers.check = fn
  }
}))

const appOn = vi.fn()
const openExternal = vi.fn<(url: string) => Promise<void>>(() => Promise.resolve())

vi.mock('electron', () => ({
  app: { on: (...args: unknown[]) => appOn(...args) },
  session: { fromPartition: (...args: unknown[]) => fromPartition(...(args as [])) },
  shell: { openExternal: (url: string) => openExternal(url) }
}))

const { hardenViewHost, installViewGuestPolicy, VIEW_PARTITION } = await import('./view-guests')
const { rememberServerProfile } = await import('./forwards/server-profile-registry')

/**
 * Invoke the request handler the way Chromium does, and read the answer.
 *
 * Electron honours the FIRST call and throws on a second ("One-time callback
 * was called more than once"), so the first is the answer and a second call is
 * a defect in its own right — a stray early `callback(true)` would grant
 * everything while a later correct `callback(false)` changed nothing. Keeping
 * only the last value made both invisible.
 */
function request(permission: string, details: Record<string, unknown>): boolean {
  let answer: boolean | undefined
  let calls = 0
  handlers.request?.(
    {},
    permission,
    (ok) => {
      calls += 1
      if (answer === undefined) answer = ok
    },
    details
  )
  if (calls !== 1) {
    throw new Error(`the request handler answered ${calls} times; Electron allows exactly one`)
  }
  return answer ?? false
}

/** Invoke the check handler the way Chromium does. */
function check(permission: string, origin: string, details: Record<string, unknown>): boolean {
  return handlers.check?.({}, permission, origin, details) ?? false
}

const LOCAL = 'http://127.0.0.1:4796/'
const WEB = 'https://example.com/'

describe('installViewGuestPolicy', () => {
  beforeEach(() => {
    handlers.request = undefined
    handlers.check = undefined
    installViewGuestPolicy()
  })

  it('installs both handlers on the guest partition', () => {
    // Neither installed means Electron's default answers every request with
    // yes, which is the worst outcome and shows nowhere in the app.
    expect(fromPartition).toHaveBeenCalledWith(VIEW_PARTITION)
    expect(typeof handlers.request).toBe('function')
    expect(typeof handlers.check).toBe('function')
  })

  it('grants the microphone to the local page Clave shows, through both handlers', () => {
    expect(
      request('media', { securityOrigin: LOCAL, mediaTypes: ['audio'], isMainFrame: true })
    ).toBe(true)
    expect(check('media', LOCAL, { mediaType: 'audio', isMainFrame: true })).toBe(true)
  })

  it('refuses the internet, through both handlers', () => {
    expect(
      request('media', { securityOrigin: WEB, mediaTypes: ['audio'], isMainFrame: true })
    ).toBe(false)
    expect(check('media', WEB, { mediaType: 'audio', isMainFrame: true })).toBe(false)
  })

  it('refuses a subframe, through both handlers', () => {
    expect(
      request('media', { securityOrigin: LOCAL, mediaTypes: ['audio'], isMainFrame: false })
    ).toBe(false)
    expect(check('media', LOCAL, { mediaType: 'audio', isMainFrame: false })).toBe(false)
  })

  it('refuses the camera on a local page, through both handlers', () => {
    expect(
      request('media', { securityOrigin: LOCAL, mediaTypes: ['video'], isMainFrame: true })
    ).toBe(false)
    expect(check('media', LOCAL, { mediaType: 'video', isMainFrame: true })).toBe(false)
  })

  it('refuses every other permission on a local page, through both handlers', () => {
    for (const permission of [
      'geolocation',
      'notifications',
      'clipboard-read',
      'display-capture'
    ]) {
      expect(request(permission, { securityOrigin: LOCAL, isMainFrame: true })).toBe(false)
      expect(check(permission, LOCAL, { isMainFrame: true })).toBe(false)
    }
  })

  it('refuses a request whose origin is missing', () => {
    // Chromium really does pass an empty requesting origin on the first checks
    // of a page load. Absent must fail closed, never fall back to something
    // that happens to look local.
    expect(request('media', { mediaTypes: ['audio'], isMainFrame: true })).toBe(false)
    expect(check('media', '', { mediaType: 'audio', isMainFrame: true })).toBe(false)
  })

  it('the two handlers agree on every case above', () => {
    // A page granted by one and refused by the other gets a stream it is then
    // told it does not have — worse than a clean refusal, because the dock
    // shows itself and hears nothing.
    const cases = [
      { origin: LOCAL, type: 'audio', main: true },
      { origin: LOCAL, type: 'audio', main: false },
      { origin: LOCAL, type: 'video', main: true },
      { origin: WEB, type: 'audio', main: true },
      { origin: 'http://localhost.evil.com/', type: 'audio', main: true },
      { origin: 'http://localhost:5173/', type: 'audio', main: true }
    ]
    for (const c of cases) {
      const asked = request('media', {
        securityOrigin: c.origin,
        mediaTypes: [c.type],
        isMainFrame: c.main
      })
      const checked = check('media', c.origin, { mediaType: c.type, isMainFrame: c.main })
      expect({ ...c, asked, checked }).toEqual({ ...c, asked, checked: asked })
    }
  })
})

describe('hardenViewHost: the partition a guest attaches on (PRDCT-4500)', () => {
  type Attach = (
    event: { preventDefault: () => void },
    webPreferences: Record<string, unknown>,
    params: { src?: string; partition?: string }
  ) => void

  /** The window's `will-attach-webview` handler, captured as it is installed. */
  const attachHandler = (): Attach => {
    let handler: Attach | undefined
    const win = {
      webContents: {
        on: (name: string, fn: Attach) => {
          if (name === 'will-attach-webview') handler = fn
        }
      }
    }
    hardenViewHost(win as never)
    if (!handler) throw new Error('no will-attach-webview handler was installed')
    return handler
  }

  /** True when the attach went ahead. */
  const attaches = (partition: string | undefined): boolean => {
    const preventDefault = vi.fn()
    attachHandler()({ preventDefault }, {}, { src: 'http://localhost:3000/', partition })
    return preventDefault.mock.calls.length === 0
  }

  it("lets a guest attach on the view's own partition", () => {
    expect(attaches(VIEW_PARTITION)).toBe(true)
  })

  it('lets a guest attach on a server profile made this run', () => {
    rememberServerProfile('persist:view-server-made-this-run', {} as never)
    expect(attaches('persist:view-server-made-this-run')).toBe(true)
  })

  it('refuses a partition that is neither, a server-looking one never made included', () => {
    expect(attaches('persist:view-server-never-made')).toBe(false)
    expect(attaches('persist:other')).toBe(false)
    expect(attaches('')).toBe(false)
    expect(attaches(undefined)).toBe(false)
  })
})

describe('the link rule as it is wired on a guest (PRDCT-6510)', () => {
  type Nav = (event: { preventDefault: () => void }, url: string) => void
  interface Guest {
    navigate: Nav
    redirect: Nav
    /** The address the guest shows, as `getURL` answers it. */
    at: string
    /** Ask for a new window, as `window.open` or a `target="_blank"` link does. */
    popup: (url: string) => void
    /** Every address the app loaded in the guest itself. */
    loaded: string[]
  }

  const SITE = 'https://app.example.test'

  /** Mount a guest the way Electron does: the host is asked, then the guest is created. */
  const mount = (
    src: string,
    options: { partition?: string; server?: boolean; history?: string } = {}
  ): Guest | null => {
    let attach:
      | ((event: { preventDefault: () => void }, prefs: object, params: object) => void)
      | undefined
    hardenViewHost({
      webContents: {
        on: (name: string, fn: typeof attach) => {
          if (name === 'will-attach-webview') attach = fn
        }
      }
    } as never)
    let prevented = false
    attach?.(
      { preventDefault: () => (prevented = true) },
      {},
      { src, partition: options.partition ?? VIEW_PARTITION }
    )
    if (prevented) return null
    return create(options)
  }

  /** Create a guest with no attach before it: what a home must never be read from. */
  const create = (options: { server?: boolean; history?: string } = {}): Guest => {
    appOn.mockClear()
    installViewGuestPolicy()
    const created = appOn.mock.calls.find(([name]) => name === 'web-contents-created')?.[1] as
      | ((event: unknown, contents: unknown) => void)
      | undefined
    if (!created) throw new Error('no web-contents-created handler was installed')
    const handlers: Record<string, Nav> = {}
    const guestSession = {}
    if (options.server)
      rememberServerProfile(`persist:view-server-${Math.random()}`, guestSession as never)
    const guest: Guest = {
      navigate: () => {},
      redirect: () => {},
      at: '',
      popup: () => {},
      loaded: []
    }
    created(
      {},
      {
        getType: () => 'webview',
        session: guestSession,
        // A guest's first load has no history to read: the entry is empty.
        navigationHistory: { getEntryAtIndex: () => ({ url: options.history ?? '' }) },
        getURL: () => guest.at,
        setWindowOpenHandler: (fn: (details: { url: string }) => unknown) => {
          guest.popup = (url) => void fn({ url })
        },
        loadURL: (url: string) => {
          guest.loaded.push(url)
          return Promise.resolve()
        },
        on: (name: string, fn: Nav) => {
          handlers[name] = fn
        }
      }
    )
    guest.navigate = handlers['will-navigate']
    guest.redirect = handlers['will-redirect']
    return guest
  }

  /** True when the navigation went ahead in the pane. */
  const stays = (nav: Nav, url: string): boolean => {
    const preventDefault = vi.fn()
    nav({ preventDefault }, url)
    return preventDefault.mock.calls.length === 0
  }

  beforeEach(() => openExternal.mockClear())

  it("follows a redirect of the guest's first load on its own site, with no history to read", () => {
    // The defect: the home was read from a history the first load does not
    // have yet, so this hop went to the system browser and the pane waited.
    const guest = mount(`${SITE}/in/token`)!
    expect(stays(guest.redirect, `${SITE}/demo?to=%2Fhome`)).toBe(true)
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('follows a redirect to another site: a sign-in that leaves and comes back', () => {
    const guest = mount(`${SITE}/`)!
    expect(stays(guest.redirect, 'https://id.example.test/sign-in')).toBe(true)
    guest.at = 'https://id.example.test/sign-in'
    // The identity site's own next step, then the way home.
    expect(stays(guest.navigate, 'https://id.example.test/second-step')).toBe(true)
    expect(stays(guest.navigate, `${SITE}/callback`)).toBe(true)
    expect(openExternal).not.toHaveBeenCalled()
    // From the site the redirect led to, yet another site is the browser's.
    expect(stays(guest.navigate, 'https://second.example.test/step')).toBe(false)
    expect(openExternal).toHaveBeenCalledWith('https://second.example.test/step')
  })

  it('browses the address a home redirected to as the home: its pages stay, other sites leave', () => {
    // http to https, a short address to the real one: the home answered a redirect.
    const guest = mount('http://app.example.test/')!
    expect(stays(guest.redirect, `${SITE}/`)).toBe(true)
    guest.at = `${SITE}/`
    expect(stays(guest.navigate, `${SITE}/tasks`)).toBe(true)
    expect(stays(guest.navigate, 'https://other.example.test/x')).toBe(false)
    expect(openExternal).toHaveBeenCalledWith('https://other.example.test/x')
  })

  it("sends a link from the view's own site to another site to the system browser", () => {
    const guest = mount(`${SITE}/`)!
    guest.at = `${SITE}/board`
    expect(stays(guest.navigate, 'https://other.example.test/x')).toBe(false)
    expect(openExternal).toHaveBeenCalledWith('https://other.example.test/x')
  })

  it('never follows a redirect to what no navigation may reach', () => {
    const guest = mount(`${SITE}/`)!
    expect(stays(guest.redirect, 'file:///etc/hosts')).toBe(false)
    const server = mount('http://localhost:3000/', {
      partition: 'persist:view-server-wired',
      server: true
    })
    // `mount` refuses an unknown server partition: remember it, then mount.
    expect(server).toBeNull()
    rememberServerProfile('persist:view-server-wired', {} as never)
    const carried = mount('http://localhost:3000/', {
      partition: 'persist:view-server-wired',
      server: true
    })!
    expect(stays(carried.redirect, 'https://localhost:3000/')).toBe(false)
    expect(stays(carried.redirect, 'http://localhost:3000/next')).toBe(true)
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('hands a popup to the system browser, a page of this Mac included', () => {
    const guest = mount(`${SITE}/`)!
    guest.at = `${SITE}/`
    guest.popup('https://other.example.test/x')
    guest.popup('http://localhost:3000/board')
    expect(openExternal.mock.calls.map(([url]) => url)).toEqual([
      'https://other.example.test/x',
      'http://localhost:3000/board'
    ])
    expect(guest.loaded).toEqual([])
  })

  it("loads a server's popup in the guest only when a page of the server asks", () => {
    const guest = create({ server: true })
    // The server's own page opens another of the server's: same guest.
    guest.at = 'http://localhost:3000/'
    guest.popup('http://localhost:3000/board')
    expect(guest.loaded).toEqual(['http://localhost:3000/board'])
    // A page a redirect led to, off the server, asks for the server's address:
    // nowhere, neither this guest nor this Mac's browser.
    guest.at = 'https://id.example.test/sign-in'
    guest.popup('http://localhost:3000/admin')
    guest.popup('http://127.0.0.1:8080/')
    expect(guest.loaded).toEqual(['http://localhost:3000/board'])
    expect(openExternal).not.toHaveBeenCalled()
    // Its popup to the wider web still leaves for the system browser.
    guest.popup('https://other.example.test/x')
    expect(openExternal).toHaveBeenCalledWith('https://other.example.test/x')
    expect(guest.loaded).toEqual(['http://localhost:3000/board'])
  })

  it('gives a refused attach no home, and a guest created without one reads its history', () => {
    // A src the host refuses must not become the home of the next guest.
    expect(mount('file:///etc/hosts')).toBeNull()
    const orphan = create({ history: 'https://first.example.test/' })
    orphan.at = 'https://first.example.test/'
    expect(stays(orphan.navigate, 'https://first.example.test/next')).toBe(true)
    expect(stays(orphan.navigate, 'https://other.example.test/')).toBe(false)
  })
})
