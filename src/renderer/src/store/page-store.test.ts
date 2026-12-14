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
import {
  KEPT_PAGES,
  isToolbarOwner,
  leavePageFor,
  pageId,
  toolbarOwner,
  usePageStore,
  visiblePageId
} from './page-store'
import { usePluginUIStore } from '../components/plugins/plugin-ui-store'
import { readPlace } from '../lib/navigation-place'

/**
 * A page drawn on a workspace's toolbar (PRDCT-6340): the window names its
 * layer `toolbar:<workspace id>`, an id no group carries. Every reader of the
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
  usePageStore.setState({
    states: {},
    unread: {},
    shown: null,
    kept: { kept: [], recent: [], pages: {} }
  })
})

describe('a toolbar page under its workspace’s toolbar', () => {
  it('is the page on screen, keeps no dot, is no group in the history, and leaves cleanly', () => {
    const tasks = page('addon:tasks/board')
    const owner = toolbarOwner('ws-a')
    expect(owner).toBe('toolbar:ws-a')
    expect(isToolbarOwner(owner)).toBe(true)
    expect(isToolbarOwner('group-x')).toBe(false)
    usePageStore.getState().show(owner, tasks)

    // Its layer is up under the toolbar's owner, and the page is the one on screen.
    expect(useSessionStore.getState().activeGroupViewId).toBe(owner)
    const shown = usePageStore.getState().shown
    expect(visiblePageId(shown, owner)).toBe(pageId('local', tasks.key))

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
    usePageStore.getState().show(owner, tasks)
    useSessionStore.getState().setActiveGroupView('group-x')
    usePageStore.getState().hide()
    expect(useSessionStore.getState().activeGroupViewId).toBe('group-x')
  })
})

describe('a tab launched while a page is on screen (PRDCT-6340)', () => {
  const tab = (id: string): Session => ({ id, name: id, workspaceId: 'ws-a' }) as Session

  it('takes the pane from a toolbar page and from a row page, and the page stays kept', () => {
    const board = page('tasks/acme/board')
    for (const owner of [toolbarOwner('ws-a'), 'group-x']) {
      usePageStore.getState().show(owner, board)
      const id = `new-under-${owner}`
      // A server's tab is heard of first, unfocused; its launch then places it.
      useSessionStore.setState({ sessions: [...useSessionStore.getState().sessions, tab(id)] })
      useSessionStore.getState().addSessionInGroup(tab(id), null)
      expect(useSessionStore.getState().activeGroupViewId).toBe(owner)
      leavePageFor(id)
      expect(useSessionStore.getState().focusedSessionId).toBe(id)
      expect(useSessionStore.getState().activeGroupViewId).toBeNull()
      expect(usePageStore.getState().shown).toBeNull()
      expect(usePageStore.getState().kept.kept).toEqual([pageId('local', board.key)])
    }
  })

  it('leaves the page up for a tab that took no focus: its workspace is not on screen', () => {
    const owner = toolbarOwner('ws-a')
    usePageStore.getState().show(owner, page('tasks/acme/board'))
    useSessionStore.getState().addSessionInGroup({ ...tab('elsewhere'), workspaceId: 'ws-b' }, null)
    leavePageFor('elsewhere')
    expect(useSessionStore.getState().activeGroupViewId).toBe(owner)
    expect(usePageStore.getState().shown).not.toBeNull()
  })

  it('leaves a group’s own view alone: only a page gives the pane', () => {
    usePageStore.getState().show('group-y', page('tasks/acme/board'))
    useSessionStore.getState().setActiveGroupView('group-x')
    useSessionStore.getState().addSessionInGroup(tab('new-under-a-view'), null)
    leavePageFor('new-under-a-view')
    expect(useSessionStore.getState().activeGroupViewId).toBe('group-x')
  })
})

describe('the pages kept mounted (PRDCT-6340)', () => {
  const ids = (): string[] => usePageStore.getState().kept.kept

  it('keeps both pages, in the order first shown, through a hide and a return', () => {
    const a = page('tasks/acme/board')
    const b = page('tasks/acme/brain')
    usePageStore.getState().show('group-1', a)
    usePageStore.getState().show(toolbarOwner('ws-a'), b)
    usePageStore.getState().hide()
    expect(usePageStore.getState().shown).toBeNull()
    expect(ids()).toEqual([pageId('local', a.key), pageId('local', b.key)])
    usePageStore.getState().show('group-1', a)
    // The order drawn never moves (a moved frame reloads); the recency does.
    expect(ids()).toEqual([pageId('local', a.key), pageId('local', b.key)])
    expect(usePageStore.getState().kept.recent[0]).toBe(pageId('local', a.key))
  })

  it('takes the last owner of a page shown again elsewhere', () => {
    const a = page('tasks/acme/board')
    usePageStore.getState().show('group-1', a)
    usePageStore.getState().show(toolbarOwner('ws-a'), a)
    expect(ids()).toEqual([pageId('local', a.key)])
    expect(usePageStore.getState().kept.pages[pageId('local', a.key)]?.groupId).toBe('toolbar:ws-a')
  })

  it(`lets the least recent go at the ${KEPT_PAGES + 1}th page`, () => {
    const pages = Array.from({ length: KEPT_PAGES + 1 }, (_, i) => page(`tasks/p${i}/board`))
    pages.slice(0, KEPT_PAGES).forEach((p) => usePageStore.getState().show('group-1', p))
    // The first is shown again: the second is now the least recent.
    usePageStore.getState().show('group-1', pages[0]!)
    usePageStore.getState().show('group-1', pages[KEPT_PAGES]!)
    expect(ids()).toHaveLength(KEPT_PAGES)
    expect(ids()).not.toContain(pageId('local', pages[1]!.key))
    expect(ids()).toContain(pageId('local', pages[0]!.key))
    expect(usePageStore.getState().kept.pages[pageId('local', pages[1]!.key)]).toBeUndefined()
  })

  it('prunes the pages no pin carries, and changes nothing when every one still is', () => {
    const a = page('tasks/acme/board')
    const b = page('tasks/acme/brain')
    usePageStore.getState().show('group-1', a)
    usePageStore.getState().show('group-1', b)
    const before = usePageStore.getState()
    usePageStore.getState().prune(() => true)
    expect(usePageStore.getState()).toBe(before)
    usePageStore.getState().prune(({ page: p }) => p.key !== a.key)
    expect(ids()).toEqual([pageId('local', b.key)])
    expect(Object.keys(usePageStore.getState().kept.pages)).toEqual([pageId('local', b.key)])
    const after = usePageStore.getState()
    usePageStore.getState().prune(({ page: p }) => p.key !== a.key)
    expect(usePageStore.getState()).toBe(after)
  })

  it('comes on screen from Settings or a plugin’s page, as a group row’s click does', () => {
    useSessionStore.setState({ activeView: 'settings' })
    usePluginUIStore.setState({ page: { pluginId: 'p', title: 't' } as never, mainPanel: null })
    usePageStore.getState().show(toolbarOwner('ws-a'), page('tasks/acme/board'))
    expect(useSessionStore.getState().activeView).toBe('terminals')
    expect(usePluginUIStore.getState().page).toBeNull()
    expect(useSessionStore.getState().activeGroupViewId).toBe('toolbar:ws-a')
  })
})
