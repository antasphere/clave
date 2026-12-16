/**
 * The four roads of a server's page in a tab's or a group's view (PRDCT-4500):
 * on the server's loopback over http, through the server in its profile; on
 * another host, as this Mac's own page; https on the server's loopback and a
 * file on the server, a refusal that says why. The guest mounting on the
 * server's partition, and the page loading through the proxy, are the
 * end-to-end spec's to prove.
 */
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { LOCAL_SERVER_ID, resourceKey } from '@clave/contract/fleet'
import type { WebViewPaneProps } from './WebViewPane'

const panes: WebViewPaneProps[] = []
vi.mock('./WebViewPane', () => ({
  WebViewPane: (props: WebViewPaneProps) => {
    panes.push(props)
    return <div data-testid="web-view-pane" data-server={props.serverId ?? ''} />
  }
}))
vi.mock('../../store/session-store', () => ({
  useSessionStore: (select: (s: unknown) => unknown) =>
    select({
      setActiveSessionView: () => {},
      setActiveGroupView: () => {},
      selectSessions: () => {},
      sessions: []
    })
}))
vi.mock('../../lib/session-view', () => ({ ensureSessionViewServer: async () => {} }))
vi.mock('../../lib/group-terminal', () => ({ ensureGroupTerminalRunning: async () => {} }))

import { SessionViewPanel } from './SessionViewPanel'
import { GroupViewPanel } from './GroupViewPanel'
import type { Session, SessionGroup } from '../../store/session-store'

const SERVER = 'srv-a'

const sessionWith = (id: string, url: string): Session =>
  ({ id, name: 'Tab', view: { url, title: 'App' } }) as unknown as Session
const groupWith = (id: string, url: string): SessionGroup =>
  ({ id, name: 'Group', terminals: [], view: { url, title: 'App' } }) as unknown as SessionGroup

const remoteSession = resourceKey('session', SERVER, 'tab-1')
const remoteGroup = resourceKey('group', SERVER, 'group-1')

const panels = [
  {
    name: 'SessionViewPanel',
    render: (id: string, url: string) =>
      renderToStaticMarkup(<SessionViewPanel session={sessionWith(id, url)} />),
    remote: remoteSession,
    local: 'tab-local'
  },
  {
    name: 'GroupViewPanel',
    render: (id: string, url: string) =>
      renderToStaticMarkup(<GroupViewPanel group={groupWith(id, url)} />),
    remote: remoteGroup,
    local: 'group-local'
  }
]

describe.each(panels)('$name for a server', ({ render, remote, local }) => {
  it("shows an http address on the server's loopback through that server", () => {
    panes.length = 0
    const html = render(remote, 'http://localhost:3000/')
    expect(html).toContain('data-server="srv-a"')
    expect(panes.at(-1)!.url).toBe('http://localhost:3000/')
    expect(panes.at(-1)!.serverId).toBe(SERVER)
  })

  it('shows an address on another host as a page of this Mac', () => {
    panes.length = 0
    const html = render(remote, 'https://dash.example.com/')
    expect(html).toContain('data-testid="web-view-pane"')
    expect(panes.at(-1)!.serverId).toBeUndefined()
  })

  it("refuses an https address on the server's loopback, and says why", () => {
    panes.length = 0
    const html = render(remote, 'https://localhost:3000/')
    expect(panes).toHaveLength(0)
    expect(html).toContain('data-road="https-loopback"')
    expect(html).toContain('which Clave does not carry')
    expect(html).toContain('Back to sessions')
    expect(html).not.toContain('Contremaitre')
  })

  it('refuses a file on the server, and points at the artefact', () => {
    panes.length = 0
    const html = render(remote, '/srv/reports/index.html')
    expect(panes).toHaveLength(0)
    expect(html).toContain('data-road="file"')
    expect(html).toContain('Ask the agent to open it as an artefact')
  })

  it('leaves a page of this Mac as it was, whatever its address', () => {
    panes.length = 0
    render(local, 'http://localhost:3000/')
    render(local, '/Users/someone/report.html')
    expect(panes.map((p) => p.serverId)).toEqual([undefined, undefined])
    expect(LOCAL_SERVER_ID).toBeTruthy()
  })
})
