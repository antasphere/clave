import { describe, expect, it } from 'vitest'
import {
  ADD_GROUP_TERMINAL_DESCRIPTION_DESKTOP,
  ADD_GROUP_TERMINAL_DESCRIPTION_SERVER,
  FILE_ON_SERVER_REFUSAL,
  HTTPS_LOOPBACK_REFUSAL,
  NOT_HTTP_REFUSAL,
  PORTS_NOT_LOCAL_REFUSAL,
  SET_GROUP_VIEW_DESCRIPTION_DESKTOP,
  SET_GROUP_VIEW_DESCRIPTION_SERVER,
  SET_SESSION_VIEW_DESCRIPTION_DESKTOP,
  SET_SESSION_VIEW_DESCRIPTION_SERVER,
  pagePorts,
  portsOf,
  serverPageAddress
} from './view-tools'

describe('serverPageAddress (PRDCT-4513)', () => {
  it('accepts an http address, its own localhost included, and an https address elsewhere, trimmed', () => {
    expect(serverPageAddress('  http://localhost:3000/app ')).toBe('http://localhost:3000/app')
    expect(serverPageAddress('http://127.0.0.1:5173')).toBe('http://127.0.0.1:5173')
    expect(serverPageAddress('https://docs.example.test/guide')).toBe(
      'https://docs.example.test/guide'
    )
  })

  it('refuses a file path with the words that name the artefact tool', () => {
    expect(() => serverPageAddress('/srv/app/index.html')).toThrow(FILE_ON_SERVER_REFUSAL)
    expect(() => serverPageAddress('/srv/app')).toThrow(FILE_ON_SERVER_REFUSAL)
    for (const path of ['~/app/index.html', './out/index.html', '../index.htm', 'out/page.html'])
      expect(() => serverPageAddress(path)).toThrow(FILE_ON_SERVER_REFUSAL)
    expect(() => serverPageAddress('file:///srv/app/index.html')).toThrow(FILE_ON_SERVER_REFUSAL)
    expect(FILE_ON_SERVER_REFUSAL).toContain('clave_open_artefact')
  })

  it.each([
    'https://localhost:3000',
    'https://127.0.0.1:8443',
    'https://[::1]:3000',
    'https://app.localhost'
  ])('refuses https on this machine: %s', (url) => {
    expect(() => serverPageAddress(url)).toThrow(HTTPS_LOOPBACK_REFUSAL)
  })

  it.each([
    'ftp://example.test/file',
    'localhost:3000',
    'not a url',
    ''
  ])('refuses anything else: %s', (url) => {
    expect(() => serverPageAddress(url)).toThrow(NOT_HTTP_REFUSAL)
  })
})

describe('pagePorts (PRDCT-4500)', () => {
  it('keeps the ports a localhost page names, without its own port and the repeats', () => {
    expect(pagePorts('http://localhost:3000', [4000, 3000, 4000, 5000])).toEqual([4000, 5000])
    expect(pagePorts('http://127.0.0.1', [80, 8080])).toEqual([8080])
  })

  it('answers no list for none, or for only the page’s own port', () => {
    expect(pagePorts('http://localhost:3000', undefined)).toBeUndefined()
    expect(pagePorts('http://localhost:3000', [])).toBeUndefined()
    expect(pagePorts('http://localhost:3000', [3000])).toBeUndefined()
    // No ports at all is never refused, whatever the address.
    expect(pagePorts('https://docs.example.test', [])).toBeUndefined()
  })

  it.each(['https://docs.example.test', 'http://docs.example.test:3000', '/srv/app/index.html'])(
    'refuses ports on a page that is not on this machine’s localhost: %s',
    (url) => {
      expect(() => pagePorts(url, [4000])).toThrow(PORTS_NOT_LOCAL_REFUSAL)
    }
  )
})

describe('portsOf', () => {
  it('reads a list of port numbers, nothing for none, and refuses anything else', () => {
    expect(portsOf(undefined)).toBeUndefined()
    expect(portsOf(null)).toBeUndefined()
    expect(portsOf([4000, 5000])).toEqual([4000, 5000])
    expect(() => portsOf('4000')).toThrow('ports must be a list')
    expect(() => portsOf([0])).toThrow('ports must be a list')
    expect(() => portsOf([65536])).toThrow('ports must be a list')
    expect(() => portsOf([1.5])).toThrow('ports must be a list')
    expect(() => portsOf(Array.from({ length: 17 }, (_, i) => 4000 + i))).toThrow(
      'ports must be a list'
    )
  })
})

describe('the page tools’ descriptions', () => {
  const all = {
    SET_SESSION_VIEW_DESCRIPTION_DESKTOP,
    SET_SESSION_VIEW_DESCRIPTION_SERVER,
    SET_GROUP_VIEW_DESCRIPTION_DESKTOP,
    SET_GROUP_VIEW_DESCRIPTION_SERVER,
    ADD_GROUP_TERMINAL_DESCRIPTION_DESKTOP,
    ADD_GROUP_TERMINAL_DESCRIPTION_SERVER
  }

  it.each(Object.entries(all))(
    '%s opens with a quoted ask and names clave_open_artefact',
    (_, text) => {
      expect(text).toMatch(/^"[^"]+"/)
      expect(text).toContain('clave_open_artefact')
    }
  )

  it('a server’s variants carry its own localhost and offer no file path; the desktop’s keep it', () => {
    for (const text of [
      SET_SESSION_VIEW_DESCRIPTION_SERVER,
      SET_GROUP_VIEW_DESCRIPTION_SERVER,
      ADD_GROUP_TERMINAL_DESCRIPTION_SERVER
    ]) {
      expect(text).toContain("The address may be this server's own")
      expect(text).toContain('https on localhost is not carried')
      expect(text).not.toContain('.html file path')
    }
    for (const text of [SET_SESSION_VIEW_DESCRIPTION_DESKTOP, SET_GROUP_VIEW_DESCRIPTION_DESKTOP])
      expect(text).toContain('absolute .html file path')
  })

  it('says when a page fits and when an artefact does, on both view tools', () => {
    for (const text of [
      SET_SESSION_VIEW_DESCRIPTION_DESKTOP,
      SET_SESSION_VIEW_DESCRIPTION_SERVER,
      SET_GROUP_VIEW_DESCRIPTION_DESKTOP,
      SET_GROUP_VIEW_DESCRIPTION_SERVER
    ])
      expect(text).toContain('A page is something SERVED at an http address')
  })
})
