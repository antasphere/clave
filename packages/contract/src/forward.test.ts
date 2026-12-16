import { describe, expect, it } from 'vitest'
import {
  HOP_BY_HOP_HEADERS,
  connectionListed,
  decodeSetCookies,
  encodeSetCookies,
  isForwardLease,
  isLoopbackHost,
  loopbackPortOf,
  relayCloseCode
} from './forward'

describe('the forward contract', () => {
  it('takes a lease of 32 lowercase hex characters, and nothing else', () => {
    expect(isForwardLease('0123456789abcdef0123456789abcdef')).toBe(true)
    for (const value of [
      '',
      '0123456789abcdef0123456789abcde',
      '0123456789abcdef0123456789abcdef0',
      '0123456789ABCDEF0123456789ABCDEF',
      '0123456789abcdef0123456789abcdeg',
      '0123456789abcdef0123456789abcde/'
    ])
      expect(isForwardLease(value), value).toBe(false)
  })
  it('names the hop-by-hop headers of RFC 9110', () => {
    expect([...HOP_BY_HOP_HEADERS].sort()).toEqual(
      [
        'connection',
        'keep-alive',
        'proxy-authenticate',
        'proxy-authorization',
        'te',
        'trailer',
        'transfer-encoding',
        'upgrade'
      ].sort()
    )
  })
  it('reads the names a Connection header lists, lowercased', () => {
    expect([...connectionListed('keep-alive, X-Private ,')]).toEqual(['keep-alive', 'x-private'])
    expect([...connectionListed(['a', 'B, c'])]).toEqual(['a', 'b', 'c'])
    expect(connectionListed(undefined).size).toBe(0)
  })
  it('relays a close code that can be sent, and 1000 for one that cannot', () => {
    for (const code of [1000, 1001, 1009, 1011, 3000, 4321, 4999])
      expect(relayCloseCode(code)).toBe(code)
    for (const code of [undefined, 1004, 1005, 1006, 1015, 999, 2000, 5000])
      expect(relayCloseCode(code), String(code)).toBe(1000)
  })
})

describe('the page-mode names of the forward carrier (PRDCT-4500)', () => {
  it('carries Set-Cookie lines whole, commas and non-ASCII included', () => {
    const lines = [
      'sid=abc; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT; HttpOnly',
      '__Host-h=1; Path=/; Secure',
      'name=é"; Path=/',
      'pct=100%41; Path=/'
    ]
    const header = encodeSetCookies(lines)
    expect(header).toMatch(/^\[[\x20-\x7e]+\]$/)
    expect(decodeSetCookies(header)).toEqual(lines)
  })

  it('makes large cookies barely longer, so a sign-in that sets several fits a header block', () => {
    const lines = [0, 1, 2].map(
      (n) => `session.${n}=${'a1B2-_.'.repeat(500)}; Path=/; HttpOnly; SameSite=Lax`
    )
    const raw = lines.reduce((sum, line) => sum + line.length, 0)
    expect(encodeSetCookies(lines).length).toBeLessThan(raw + 32)
  })

  it('reads nothing from a value it did not write', () => {
    expect(decodeSetCookies('sid=abc')).toEqual([])
    expect(decodeSetCookies('%7B%22a%22%3A1%7D')).toEqual([])
    expect(decodeSetCookies('%')).toEqual([])
  })

  it('knows this machine by address, never by the shape of a name', () => {
    for (const host of [
      'localhost',
      'app.localhost',
      '127.0.0.1',
      '127.8.9.1',
      '[::1]',
      '::1',
      '0.0.0.0',
      '[::]',
      'LOCALHOST.'
    ])
      expect(isLoopbackHost(host), host).toBe(true)
    for (const host of [
      '127.0.0.1.nip.io',
      '127.example.com',
      'localhost.example.com',
      '10.0.0.1',
      'example.com',
      ''
    ])
      expect(isLoopbackHost(host), host).toBe(false)
  })

  it('names the loopback port of a plain http address, and of nothing else', () => {
    expect(loopbackPortOf('http://localhost:3000/a?b')).toBe(3000)
    expect(loopbackPortOf('http://127.0.0.1')).toBe(80)
    expect(loopbackPortOf('http://[::1]:8080/')).toBe(8080)
    expect(loopbackPortOf('https://localhost:3000')).toBeUndefined()
    expect(loopbackPortOf('http://example.com:3000')).toBeUndefined()
    expect(loopbackPortOf('/tmp/page.html')).toBeUndefined()
  })
})
