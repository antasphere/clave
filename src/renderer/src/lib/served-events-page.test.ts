import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resourceKey } from '@clave/contract/fleet'

/**
 * A page an agent attaches shows beside the tab's chat (PRDCT-6508), on this
 * Mac's own tabs and on a server's: the same event, the same address again
 * included. A server tab's page itself comes from that server's snapshot.
 */
type PageEvent = {
  id: string
  page: { url: string; title?: string } | null
  servingSessionId: string | null
}
const h = vi.hoisted(() => ({
  state: { sessions: [] as { id: string }[], applyServedPage: vi.fn() },
  artefacts: { showPage: vi.fn(), forgetPage: vi.fn() },
  heard: undefined as ((event: PageEvent) => void) | undefined
}))
vi.mock('../store/session-store', () => ({ useSessionStore: { getState: () => h.state } }))
vi.mock('../store/artefact-store', () => ({ useArtefactStore: { getState: () => h.artefacts } }))
vi.mock('../store/pinned-store', () => ({ usePinnedStore: { getState: () => ({}) } }))
vi.mock('../store/workspace-store', () => ({ useWorkspaceStore: { getState: () => ({}) } }))
vi.mock('./adopt-record', () => ({ adoptServerStartedTerminals: vi.fn() }))
vi.mock('./restart-ownership', () => ({ servedRestartApplies: () => true }))
vi.mock('./mcp-dispatcher', () => ({ followOpener: vi.fn() }))

const REMOTE = resourceKey('session', 'srv', 'tab')
const PAGE = { url: 'http://localhost:4100/', title: 'Dash' }

beforeEach(async () => {
  vi.resetModules()
  h.state = { sessions: [{ id: 'mine' }, { id: REMOTE }], applyServedPage: vi.fn() }
  h.artefacts = { showPage: vi.fn(), forgetPage: vi.fn() }
  h.heard = undefined
  vi.stubGlobal('window', {
    electronAPI: {
      onSessionPageChanged: (cb: (event: PageEvent) => void) => {
        h.heard = cb
        return () => {}
      },
      listSessions: async () => []
    }
  })
  ;(await import('./served-events')).initServedToolsEvents()
})
afterEach(() => vi.unstubAllGlobals())

describe('the page event from a server', () => {
  it('shows the page of a tab of this Mac each time it is attached, and applies it', () => {
    h.heard?.({ id: 'mine', page: PAGE, servingSessionId: null })
    // The same address attached again: an agent asked to show it once more.
    h.heard?.({ id: 'mine', page: PAGE, servingSessionId: null })
    expect(h.artefacts.showPage.mock.calls).toEqual([['mine'], ['mine']])
    expect(h.state.applyServedPage).toHaveBeenCalledTimes(2)
    expect(h.state.applyServedPage.mock.calls[0]).toEqual([
      'mine',
      { url: PAGE.url, title: 'Dash', command: undefined, cwd: undefined, serverSessionId: null }
    ])
  })

  it('shows the page of a server tab and leaves its record to that server’s snapshot', () => {
    h.heard?.({ id: REMOTE, page: PAGE, servingSessionId: null })
    expect(h.artefacts.showPage.mock.calls).toEqual([[REMOTE]])
    expect(h.state.applyServedPage).not.toHaveBeenCalled()
  })

  it('forgets the records of a page taken off, and hears nothing for a tab it does not hold', () => {
    h.heard?.({ id: REMOTE, page: null, servingSessionId: null })
    h.heard?.({ id: 'mine', page: null, servingSessionId: null })
    expect(h.artefacts.forgetPage.mock.calls).toEqual([[REMOTE], ['mine']])
    expect(h.state.applyServedPage.mock.calls).toEqual([['mine', null]])
    h.heard?.({ id: 'unknown', page: PAGE, servingSessionId: null })
    expect(h.artefacts.showPage).not.toHaveBeenCalled()
  })
})
