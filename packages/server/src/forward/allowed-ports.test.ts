import { describe, expect, it } from 'vitest'
import { allowedLoopbackPorts } from './allowed-ports'

/** PRDCT-4500: the loopback ports this server's own records name as pages. */
describe('the loopback ports a page opens', () => {
  const ports = (input: Parameters<typeof allowedLoopbackPorts>[0]): number[] =>
    [...allowedLoopbackPorts(input)].sort((a, b) => a - b)

  it("gives a tab's page its own port, and its extra ports", () => {
    expect(
      ports({
        pages: [{ url: 'http://localhost:3000/app', ports: [4000, 4001] }],
        groups: []
      })
    ).toEqual([3000, 4000, 4001])
  })

  it('reads every loopback name: 127/8, the IPv6 loopback, localhost and its subdomains, and port 80 by default', () => {
    expect(
      ports({
        pages: [
          { url: 'http://127.0.0.2:3001' },
          { url: 'http://[::1]:3002/' },
          { url: 'http://app.localhost:3003' },
          { url: 'http://localhost/' }
        ],
        groups: []
      })
    ).toEqual([80, 3001, 3002, 3003])
  })

  it('gives nothing for a page that is not a loopback http address, whatever its ports say', () => {
    expect(
      ports({
        pages: [
          { url: 'https://localhost:3000', ports: [4000] },
          { url: 'http://app.example:3000', ports: [4000] },
          { url: 'http://127.0.0.1.example:3000', ports: [4000] },
          { url: 'file:///tmp/page.html', ports: [4000] },
          { url: 'not an address', ports: [4000] }
        ],
        groups: [{ view: { url: 'https://app.example', ports: [5000] }, terminals: [] }]
      })
    ).toEqual([])
  })

  it('skips an absent page, and an extra port that is not a port', () => {
    expect(
      ports({
        pages: [null, undefined, { url: 'http://localhost:3000', ports: [0, 70000, 1.5, 4000] }],
        groups: []
      })
    ).toEqual([3000, 4000])
  })

  it("gives a group's view the same way, and each terminal's declared address", () => {
    expect(
      ports({
        pages: [],
        groups: [
          {
            view: { url: 'http://localhost:5173', ports: [8787] },
            terminals: [
              { serverUrl: 'http://127.0.0.1:6006' },
              { serverUrl: 'https://localhost:6007' },
              { serverUrl: 'http://remote.example:6008' },
              {}
            ]
          },
          { view: null, terminals: [{ serverUrl: 'http://localhost:9000' }] }
        ]
      })
    ).toEqual([5173, 6006, 8787, 9000])
  })
})
