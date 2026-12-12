import { beforeEach, describe, expect, it, vi } from 'vitest'
// The stores read localStorage and the preload bridge when they load.
vi.hoisted(() => {
  const localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  Object.assign(globalThis, { localStorage, window: { localStorage, electronAPI: {} } })
})
vi.mock('../lib/workspace-actions', () => ({ setActiveWorkspace: vi.fn() }))
import { useSessionStore } from './session-store'
import { useWorkspaceStore } from './workspace-store'
import type { GroupPage, Session } from './session-types'
import type { PageStateData } from '../../../preload/index.d'
import { pageId, usePageStore, visiblePageId } from './page-store'
import { readPlace } from '../lib/navigation-place'

/**
 * A toolbar group's page with no live group to run it (PRDCT-6246): the window
 * names its layer `pin:<pin id>`, an id no group carries. Every reader of the
 * active group view id takes it for what it is, the page on screen, and none
 * clears it, throws on it or shows another group for it.
 */

const page = (key: string): GroupPage => ({
  key,
  id: key,
  title: key,
  serverId: 'local'
})

const state = (key: string): PageStateData => ({
  key,
  phase: 'ready' as const,
  rendered: true,
  log: [],
  changedAt: 1,
  error: null
})

beforeEach(() => {
  useWorkspaceStore.setState({
    workspaces: [
      { id: 'ws-a', name: 'Alpha', rootDir: '/work/a', profileFile: null, createdAt: 1 }
    ],
    activeWorkspaceId: 'ws-a'
  })
  useSessionStore.setState({
    sessions: [{ id: 'tab-1', name: 'Tab 1', workspaceId: 'ws-a' } as Session],
    groups: [],
    selectedSessionIds: ['tab-1'],
    focusedSessionId: 'tab-1',
    activeView: 'terminals',
    activeGroupViewId: null,
    activeSessionViewId: null
  })
  usePageStore.setState({ states: {}, unread: {}, shown: null })
})

describe('a toolbar page under its pin id', () => {
  it('is the page on screen, keeps no dot, is no group in the history, and leaves cleanly', () => {
    const tasks = page('addon:tasks/board')
    usePageStore.getState().show('pin:p1', tasks)

    // Its layer is up under the pin id, and the page is the one on screen.
    expect(useSessionStore.getState().activeGroupViewId).toBe('pin:p1')
    const shown = usePageStore.getState().shown
    expect(visiblePageId(shown, 'pin:p1')).toBe(pageId('local', tasks.key))

    // A change of the page on screen lights no dot; another page's change does.
    usePageStore.getState().heard('local', state(tasks.key), true)
    usePageStore.getState().heard('local', state('other'), true)
    expect(usePageStore.getState().unread).toEqual({ [pageId('local', 'other')]: true })

    // The history reads no group view for an id no group carries: the place is the
    // tabs under the page, and reading it throws nothing.
    expect(readPlace().groupView).toBeNull()
    expect(readPlace().tabs).toEqual(['tab-1'])

    // A tab picked leaves the page, as it leaves a group's view.
    useSessionStore.getState().selectSessions(['tab-1'])
    expect(useSessionStore.getState().activeGroupViewId).toBeNull()

    // A group's view opened since is not closed by the page's late hide.
    usePageStore.getState().show('pin:p1', tasks)
    useSessionStore.getState().setActiveGroupView('group-x')
    usePageStore.getState().hide()
    expect(useSessionStore.getState().activeGroupViewId).toBe('group-x')
  })
})
