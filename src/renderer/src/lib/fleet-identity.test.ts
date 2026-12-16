import { describe, expect, it } from 'vitest'
import { canOpenRemotePage, remotePageRoad } from './fleet-identity'

describe('remotePageRoad (PRDCT-4500)', () => {
  it("names an http address on the server's loopback the server road", () => {
    for (const url of [
      'http://localhost:3000',
      'http://127.0.0.1:5173/board',
      'http://[::1]:4000/',
      'http://app.localhost/',
      'http://0.0.0.0:8080/',
      'http://[::]:8080/',
      'http://localhost./x'
    ])
      expect(remotePageRoad(url), url).toBe('server')
  })

  it('names an https address on a loopback host the road that is not carried', () => {
    expect(remotePageRoad('https://localhost:3000/')).toBe('https-loopback')
    expect(remotePageRoad('https://127.0.0.1/')).toBe('https-loopback')
  })

  it('names an address on another host the direct road', () => {
    for (const url of [
      'https://dash.example.com/',
      'http://10.0.0.4:3000/',
      'http://127.0.0.1.nip.io/',
      'http://localhost.example.com/'
    ])
      expect(remotePageRoad(url), url).toBe('direct')
  })

  it('names a path or any other scheme a file on the server', () => {
    for (const value of [
      '/srv/reports/index.html',
      'file:///tmp/a.html',
      'clave-preview://x/a.html',
      ''
    ])
      expect(remotePageRoad(value), value).toBe('file')
  })

  it('opens a server page on this Mac only on the direct road', () => {
    expect(canOpenRemotePage('https://dash.example.com/')).toBe(true)
    expect(canOpenRemotePage('http://localhost:3000/')).toBe(false)
    expect(canOpenRemotePage('https://localhost:3000/')).toBe(false)
    expect(canOpenRemotePage('/srv/a.html')).toBe(false)
  })
})
