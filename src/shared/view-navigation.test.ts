import { describe, expect, it } from 'vitest'
import { decideNavigation, isAtHome, isLoopbackHost } from './view-navigation'

const HOME = 'http://127.0.0.1:4756'

describe('decideNavigation', () => {
  it('keeps a link to another local port in the pane — a sibling exos page', () => {
    expect(decideNavigation(HOME, 'http://127.0.0.1:4751/index.html')).toBe('in-pane')
    expect(decideNavigation(HOME, 'http://localhost:5173/')).toBe('in-pane')
    expect(decideNavigation(HOME, 'http://[::1]:4000/x')).toBe('in-pane')
  })

  it('keeps a same-origin link in the pane even off the local machine', () => {
    expect(
      decideNavigation('https://dash.example.com/board', 'https://dash.example.com/board/tasks')
    ).toBe('in-pane')
  })

  it('sends any other web link to the system browser', () => {
    expect(decideNavigation(HOME, 'https://linear.app/antasphere/issue/PRDCT-1')).toBe('external')
    expect(decideNavigation('https://dash.example.com', 'https://other.example.com/')).toBe(
      'external'
    )
    // Same host, different port: a different origin, and not loopback.
    expect(decideNavigation('https://dash.example.com', 'https://dash.example.com:8443/')).toBe(
      'external'
    )
  })

  it('denies anything that is not http(s) — no scheme reaches the app or the disk', () => {
    expect(decideNavigation(HOME, 'file:///etc/passwd')).toBe('deny')
    expect(decideNavigation(HOME, 'clave://open')).toBe('deny')
    expect(decideNavigation(HOME, 'javascript:alert(1)')).toBe('deny')
    expect(decideNavigation(HOME, 'not a url')).toBe('deny')
  })

  it('never lets a broken home widen the rule', () => {
    expect(decideNavigation('nonsense', 'https://example.com/')).toBe('external')
    expect(decideNavigation('nonsense', 'http://127.0.0.1:1/')).toBe('in-pane')
  })
})

describe('decideNavigation on a redirect and on the site it leads to (PRDCT-6510)', () => {
  const SITE = 'https://dash.example.com/board'
  const ID = 'https://id.example.net/sign-in'

  it('follows a redirect to another site, as a browser does', () => {
    expect(decideNavigation(SITE, ID, { redirect: true })).toBe('in-pane')
    expect(decideNavigation(HOME, 'https://example.com/landed', { redirect: true })).toBe('in-pane')
  })

  it('never follows a redirect to what no navigation may reach', () => {
    expect(decideNavigation(SITE, 'file:///etc/hosts', { redirect: true })).toBe('deny')
    expect(decideNavigation(SITE, 'clave-preview://a1b2c3/x.html', { redirect: true })).toBe('deny')
    expect(
      decideNavigation(SITE, 'https://localhost:3000/', { redirect: true, server: true })
    ).toBe('deny')
  })

  it('keeps a link to the site the pane is on, and the way home, in the pane', () => {
    expect(decideNavigation(SITE, 'https://id.example.net/second-step', { current: ID })).toBe(
      'in-pane'
    )
    expect(decideNavigation(SITE, 'https://dash.example.com/callback', { current: ID })).toBe(
      'in-pane'
    )
    // A home that answered with a redirect to its https address: its pages stay.
    expect(
      decideNavigation('http://dash.example.com/', 'https://dash.example.com/tasks', {
        current: 'https://dash.example.com/'
      })
    ).toBe('in-pane')
  })

  it('sends a link from a site a redirect led to, to yet another site, to the browser', () => {
    // A redirect takes the pane to one more site, never to the whole web.
    expect(decideNavigation(SITE, 'https://second.example.org/step', { current: ID })).toBe(
      'external'
    )
    expect(
      decideNavigation('http://dash.example.com/', 'https://elsewhere.example.org/', {
        current: 'https://dash.example.com/'
      })
    ).toBe('external')
    // Another port or another scheme is another site.
    expect(decideNavigation(SITE, 'https://id.example.net:8443/x', { current: ID })).toBe(
      'external'
    )
  })

  it('still sends a link from the view\u2019s own site, or from the local machine, to the browser', () => {
    expect(decideNavigation(SITE, ID, { current: 'https://dash.example.com/board/tasks' })).toBe(
      'external'
    )
    expect(decideNavigation(HOME, ID, { current: 'http://localhost:5173/' })).toBe('external')
    // A page served from disk is the view's own too.
    expect(
      decideNavigation('clave-preview://a1b2c3/dash.html', ID, {
        current: 'clave-preview://a1b2c3/two.html'
      })
    ).toBe('external')
  })

  it('grants nothing to a current page that does not parse or is not a web page', () => {
    expect(decideNavigation(SITE, ID, { current: 'nonsense' })).toBe('external')
    expect(decideNavigation(SITE, ID, { current: '' })).toBe('external')
    expect(
      decideNavigation(SITE, 'https://example.com/', { current: 'clave-preview://a1b2c3/x.html' })
    ).toBe('external')
    // A home that does not parse loses only its own grant: the pane's site keeps its own.
    expect(decideNavigation('nonsense', 'https://id.example.net/next', { current: ID })).toBe(
      'in-pane'
    )
    expect(decideNavigation('nonsense', 'https://example.com/', { current: ID })).toBe('external')
  })
})

describe("decideNavigation in a server's profile (PRDCT-4500)", () => {
  const SERVER_HOME = 'http://localhost:3000/'

  it('denies an https address on a loopback host: never the server, never this Mac', () => {
    for (const target of [
      'https://localhost:3000/',
      'https://127.0.0.1:8443/x',
      'https://[::1]:4000/',
      'https://app.localhost/'
    ])
      expect(decideNavigation(SERVER_HOME, target, { server: true }), target).toBe('deny')
  })

  it('keeps an http loopback address in the pane, the server reaches it', () => {
    expect(decideNavigation(SERVER_HOME, 'http://localhost:3000/next', { server: true })).toBe(
      'in-pane'
    )
    expect(decideNavigation(SERVER_HOME, 'http://127.0.0.1:5173/', { server: true })).toBe(
      'in-pane'
    )
  })

  it('applies the other rules as for any guest', () => {
    expect(decideNavigation(SERVER_HOME, 'https://example.com/', { server: true })).toBe('external')
    expect(decideNavigation(SERVER_HOME, 'file:///etc/hosts', { server: true })).toBe('deny')
  })

  it('leaves an https loopback address in the pane for a guest of this Mac', () => {
    expect(decideNavigation(SERVER_HOME, 'https://localhost:3000/')).toBe('in-pane')
    expect(decideNavigation(SERVER_HOME, 'https://localhost:3000/', { server: false })).toBe(
      'in-pane'
    )
  })
})

describe('decideNavigation on a page served from disk', () => {
  const FILE_HOME = 'clave-preview://a1b2c3/dash.html'

  it('keeps a link inside the same folder in the pane — same token, same folder', () => {
    expect(decideNavigation(FILE_HOME, 'clave-preview://a1b2c3/two.html')).toBe('in-pane')
    expect(decideNavigation(FILE_HOME, 'clave-preview://a1b2c3/sub/three.html#x')).toBe('in-pane')
  })

  it('denies another token — another folder the page has no business in', () => {
    expect(decideNavigation(FILE_HOME, 'clave-preview://ffffff/dash.html')).toBe('deny')
  })

  it('denies a served-from-disk target from an http home', () => {
    expect(decideNavigation(HOME, 'clave-preview://a1b2c3/dash.html')).toBe('deny')
  })

  it('applies the web rules unchanged from a file home', () => {
    expect(decideNavigation(FILE_HOME, 'http://127.0.0.1:4751/')).toBe('in-pane')
    expect(decideNavigation(FILE_HOME, 'https://example.com/')).toBe('external')
    expect(decideNavigation(FILE_HOME, 'file:///etc/hosts')).toBe('deny')
  })
})

describe('isLoopbackHost', () => {
  it('recognises the loopback spellings', () => {
    for (const h of [
      'localhost',
      'LOCALHOST',
      '127.0.0.1',
      '127.1.2.3',
      '[::1]',
      '[::ffff:7f00:1]',
      'app.localhost',
      '0.0.0.0'
    ])
      expect(isLoopbackHost(h)).toBe(true)
    for (const h of ['example.com', '10.0.0.1', 'localhost.example.com'])
      expect(isLoopbackHost(h)).toBe(false)
  })

  it('is an address test, not a name shape: a public name starting with 127. is not local', () => {
    for (const h of [
      '127.0.0.1.nip.io',
      '127.example.com',
      '127.0.0.1.evil.com',
      '[::ffff:8.8.8.8]'
    ])
      expect(isLoopbackHost(h)).toBe(false)
    expect(decideNavigation(HOME, 'http://127.0.0.1.nip.io/')).toBe('external')
  })

  it('reads the canonical hostname the URL parser produces', () => {
    // The parser normalises the exotic spellings of 127.0.0.1 before we see them.
    expect(decideNavigation(HOME, 'http://0x7f000001/')).toBe('in-pane')
    expect(decideNavigation(HOME, 'http://2130706433/')).toBe('in-pane')
    expect(decideNavigation(HOME, 'http://[::ffff:127.0.0.1]:4000/')).toBe('in-pane')
  })
})

describe('isAtHome', () => {
  it('treats the declared home and the browser’s spelling of it as the same page', () => {
    expect(isAtHome(HOME, 'http://127.0.0.1:4756/')).toBe(true)
    expect(isAtHome(HOME, 'http://127.0.0.1:4756')).toBe(true)
    expect(isAtHome(HOME, 'http://127.0.0.1:4756/#demo')).toBe(true)
    expect(
      isAtHome(
        'http://127.0.0.1:5301/2026-09-08-demo-ag.html',
        'http://127.0.0.1:5301/2026-09-08-demo-ag.html#p2'
      )
    ).toBe(true)
  })

  it('is not home on another path, query, port or origin', () => {
    expect(isAtHome(HOME, 'http://127.0.0.1:4756/second')).toBe(false)
    expect(isAtHome(HOME, 'http://127.0.0.1:4756/?tab=demo')).toBe(false)
    expect(isAtHome(HOME, 'http://127.0.0.1:4751/')).toBe(false)
    expect(isAtHome(HOME, 'http://localhost:4756/')).toBe(false)
  })

  it('works for a page served from disk', () => {
    expect(
      isAtHome('clave-preview://a1b2c3/dash.html', 'clave-preview://a1b2c3/dash.html#p2')
    ).toBe(true)
    expect(isAtHome('clave-preview://a1b2c3/dash.html', 'clave-preview://a1b2c3/two.html')).toBe(
      false
    )
    expect(isAtHome('clave-preview://a1b2c3/dash.html', 'clave-preview://ffffff/dash.html')).toBe(
      false
    )
  })

  it('is false on unparseable input', () => {
    expect(isAtHome(HOME, 'about:blank')).toBe(false)
    expect(isAtHome('', HOME)).toBe(false)
  })
})
