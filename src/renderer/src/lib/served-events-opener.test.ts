import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * An opener a handover re-pointed (PRDCT-5678) lands where the window reads
 * it: the store, through `applyServedOpener`, and the agent tools' memory of
 * the opens, through the dispatcher's `followOpener`, from one subscription.
 */
type OpenerEvent = { id: string; openedBy: string | null }
const h = vi.hoisted(() => ({
  state: { sessions: [] as { id: string }[], applyServedOpener: vi.fn() },
  followOpener: vi.fn(),
  heard: undefined as ((event: OpenerEvent) => void) | undefined
}))
vi.mock('../store/session-store', () => ({ useSessionStore: { getState: () => h.state } }))
vi.mock('../store/pinned-store', () => ({ usePinnedStore: { getState: () => ({}) } }))
vi.mock('../store/workspace-store', () => ({ useWorkspaceStore: { getState: () => ({}) } }))
vi.mock('./adopt-record', () => ({ adoptServerStartedTerminals: vi.fn() }))
vi.mock('./restart-ownership', () => ({ servedRestartApplies: () => true }))
vi.mock('./mcp-dispatcher', () => ({ followOpener: h.followOpener }))

beforeEach(async () => {
  vi.resetModules()
  h.state = { sessions: [], applyServedOpener: vi.fn() }
  h.followOpener.mockReset()
  h.heard = undefined
  vi.stubGlobal('window', {
    electronAPI: {
      onSessionOpenerChanged: (cb: (event: OpenerEvent) => void) => {
        h.heard = cb
        return () => {}
      }
    }
  })
  ;(await import('./served-events')).initServedToolsEvents()
})
afterEach(() => vi.unstubAllGlobals())

describe('the opener event from the server', () => {
  it('reaches the store and the dispatcher’s memory, a cleared opener as null', () => {
    expect(h.heard).toBeTypeOf('function')
    h.heard?.({ id: 'heir', openedBy: 'coord' })
    h.heard?.({ id: 'heir', openedBy: null })
    expect(h.state.applyServedOpener.mock.calls).toEqual([
      ['heir', 'coord'],
      ['heir', null]
    ])
    expect(h.followOpener.mock.calls).toEqual([
      ['heir', 'coord'],
      ['heir', null]
    ])
  })
})
