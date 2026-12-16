import { describe, expect, it } from 'vitest'
import { gateServerPageRequest, type ServerPageRequest } from './server-page-gate'

const at = (overrides: Partial<ServerPageRequest> & { url: string }): 'allow' | 'cancel' =>
  gateServerPageRequest({
    resourceType: 'xhr',
    frameOrigin: undefined,
    referrer: undefined,
    ...overrides
  })

describe('gateServerPageRequest (PRDCT-4500)', () => {
  it('lets a request to a host that is not loopback through: it never goes to the server', () => {
    expect(at({ url: 'https://cdn.example.com/a.js', frameOrigin: 'https://other.example' })).toBe(
      'allow'
    )
    expect(at({ url: 'http://example.com/', frameOrigin: 'null' })).toBe('allow')
    expect(at({ url: 'http://127.0.0.1.nip.io/', frameOrigin: 'https://other.example' })).toBe(
      'allow'
    )
  })

  it('refuses https and wss on a loopback host, whoever asks', () => {
    for (const url of ['https://localhost:3000/', 'wss://127.0.0.1:3000/socket'])
      for (const resourceType of ['mainFrame', 'xhr', 'webSocket'])
        expect(
          at({ url, resourceType, frameOrigin: 'http://localhost:3000' }),
          `${url} ${resourceType}`
        ).toBe('cancel')
  })

  it('lets the top navigation of the guest reach a loopback address', () => {
    expect(at({ url: 'http://localhost:3000/', resourceType: 'mainFrame' })).toBe('allow')
  })

  it("lets a frame on a loopback http origin reach the server's loopback", () => {
    for (const frameOrigin of [
      'http://localhost:3000',
      'http://127.0.0.1:5173',
      'http://[::1]:4000',
      'http://app.localhost'
    ]) {
      expect(at({ url: 'http://localhost:3000/api', frameOrigin }), frameOrigin).toBe('allow')
      expect(
        at({ url: 'ws://localhost:3000/socket', resourceType: 'webSocket', frameOrigin }),
        frameOrigin
      ).toBe('allow')
    }
  })

  it('refuses a frame on another host, an opaque origin, a data: or about: frame', () => {
    for (const frameOrigin of [
      'https://other.example',
      'http://other.example',
      'https://localhost:3000',
      'null',
      'data:text/html,hi',
      'about:blank',
      ''
    ]) {
      expect(at({ url: 'http://localhost:3000/api', frameOrigin }), frameOrigin).toBe('cancel')
      expect(
        at({ url: 'ws://localhost:3000/socket', resourceType: 'webSocket', frameOrigin }),
        frameOrigin
      ).toBe('cancel')
    }
  })

  it("judges a subframe's navigation by its parent's origin", () => {
    // The caller passes the PARENT's origin for a subFrame: a server page that
    // frames another of its pages is let through, another site framing one is not.
    expect(
      at({
        url: 'http://localhost:3000/embed',
        resourceType: 'subFrame',
        frameOrigin: 'http://localhost:3000'
      })
    ).toBe('allow')
    expect(
      at({
        url: 'http://localhost:3000/embed',
        resourceType: 'subFrame',
        frameOrigin: 'https://other.example'
      })
    ).toBe('cancel')
  })

  it('judges a request with no frame (a worker) by its referrer', () => {
    expect(at({ url: 'http://localhost:3000/api', referrer: 'http://localhost:3000/sw.js' })).toBe(
      'allow'
    )
    expect(at({ url: 'http://localhost:3000/api', referrer: 'https://other.example/' })).toBe(
      'cancel'
    )
    expect(at({ url: 'http://localhost:3000/api', referrer: 'https://localhost:3000/' })).toBe(
      'cancel'
    )
    // An app that sends no referrer at all (`Referrer-Policy: no-referrer`)
    // keeps its worker: the proxy's Origin rule and the server's ports hold.
    expect(at({ url: 'http://localhost:3000/api', referrer: '' })).toBe('allow')
    expect(at({ url: 'http://localhost:3000/api', referrer: undefined })).toBe('allow')
    expect(at({ url: 'https://localhost:3000/api', referrer: undefined })).toBe('cancel')
  })
})
