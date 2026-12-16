import { beforeEach, describe, expect, it, vi } from 'vitest'
// The stores read localStorage and the preload bridge when they load.
vi.hoisted(() => {
  const localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  Object.assign(globalThis, { localStorage, window: { localStorage, electronAPI: {} } })
})
// The workspace switch (and the account and usage stores it loads, which listen on the
// window as they load) is never reached here: every place below is in the active workspace.
vi.mock('./workspace-actions', () => ({ setActiveWorkspace: vi.fn() }))
import { useSessionStore } from '../store/session-store'
import { useWorkspaceStore } from '../store/workspace-store'
import type { FileTab, Session } from '../store/session-types'
import type { Workspace } from '../../../shared/workspace-types'
import type { Place } from './navigation-history'
import {
  applyPlace,
  placeAlive,
  placeAsShown,
  placeLabel,
  readPlace,
  tabOfPlace
} from './navigation-place'
import { useArtefactStore } from '../store/artefact-store'
import type { Artefact } from '@clave/contract/artefacts/model'

/**
 * The tabs of a recorded place, read off the stores (PRDCT-5155): a tab is the place's only
 * while it exists AND the sidebar and the grid show it in the place's workspace.
 */

const workspace = (id: string, name: string): Workspace => ({
  id,
  name,
  rootDir: `/work/${id}`,
  profileFile: null,
  createdAt: 1
})

const session = (id: string, workspaceId: string | null, over: Partial<Session> = {}): Session =>
  ({ id, name: `Tab ${id}`, workspaceId, ...over }) as Session

const fileTab = (id: string, workspaceId: string | null): FileTab =>
  ({ id, name: `${id}.md`, filePath: `/work/${id}.md`, workspaceId }) as FileTab

/** Tabs `tabs` in workspace `ws-a`, the first focused, nothing over them. */
const place = (tabs: string[], over: Partial<Place> = {}): Place => ({
  workspaceId: 'ws-a',
  view: 'terminals',
  section: null,
  tabs,
  focused: tabs[0] ?? null,
  groupView: null,
  plugin: null,
  beside: tabs.length === 1 ? { [tabs[0]]: null } : null,
  ...over
})

beforeEach(() => {
  useWorkspaceStore.setState({
    workspaces: [workspace('ws-a', 'Alpha'), workspace('ws-b', 'Beta')],
    activeWorkspaceId: 'ws-a'
  })
  useSessionStore.setState({
    sessions: [
      session('tab-1', 'ws-a'),
      session('tab-2', 'ws-a'),
      // Moved into a group of the other workspace since.
      session('tab-moved', 'ws-b', { view: { url: 'http://127.0.0.1:4000/', title: 'Dash' } }),
      // A local tab older than the workspaces: shown in every one.
      session('tab-old', null)
    ],
    fileTabs: [fileTab('file-a', 'ws-a'), fileTab('file-b', 'ws-b')],
    groups: []
  })
})

describe('a tab of a place (PRDCT-5155)', () => {
  it('exists only in the workspace that shows it', () => {
    const s = useSessionStore.getState()
    expect(tabOfPlace(s, 'tab-1', 'ws-a')).toBe(true)
    expect(tabOfPlace(s, 'tab-moved', 'ws-a')).toBe(false)
    expect(tabOfPlace(s, 'tab-moved', 'ws-b')).toBe(true)
    expect(tabOfPlace(s, 'file-a', 'ws-a')).toBe(true)
    expect(tabOfPlace(s, 'file-b', 'ws-a')).toBe(false)
    expect(tabOfPlace(s, 'tab-old', 'ws-a')).toBe(true)
    expect(tabOfPlace(s, 'tab-old', 'ws-b')).toBe(true)
    expect(tabOfPlace(s, 'tab-closed', 'ws-a')).toBe(false)
    // No workspace at all: every tab that exists.
    expect(tabOfPlace(s, 'tab-moved', null)).toBe(true)
    expect(tabOfPlace(s, 'tab-closed', null)).toBe(false)
  })

  it('is gone from a place whose tabs all left its workspace', () => {
    expect(placeAlive(place(['tab-1']))).toBe(true)
    expect(placeAlive(place(['tab-moved']))).toBe(false)
    expect(placeAlive(place(['file-b']))).toBe(false)
    expect(placeAlive(place(['tab-moved', 'file-b']))).toBe(false)
    // One tab still there keeps the mosaic: the restore leaves the others out.
    expect(placeAlive(place(['tab-moved', 'tab-2']))).toBe(true)
    // In the workspace it moved to, it is that workspace's.
    expect(placeAlive(place(['tab-moved'], { workspaceId: 'ws-b' }))).toBe(true)
  })

  it('is never named in the lists of a place it left', () => {
    expect(placeLabel(place(['tab-moved', 'tab-2'], { focused: 'tab-moved' })).label).toBe(
      'Tab tab-2'
    )
    expect(placeLabel(place(['tab-1', 'tab-2'])).label).toBe('Tab tab-1 + 1')
  })
})

describe('the Agents view in the lists (PRDCT-5155)', () => {
  const agents = (focused: string | null): Place =>
    place(focused ? [focused] : [], { view: 'agents', focused, beside: null })

  it('is named for the agent it shows: the focused agent tab', () => {
    useSessionStore.setState((state) => ({
      sessions: [
        ...state.sessions,
        session('agent-1', null, { name: 'Scout', sessionType: 'agent' }),
        session('agent-far', 'ws-b', { name: 'Far', sessionType: 'agent' })
      ]
    }))
    expect(placeLabel(agents('agent-1'))).toEqual({ label: 'Agents · Scout', kind: 'agents' })
    // No agent tab in focus, or one that is gone or left the workspace: the view alone.
    expect(placeLabel(agents(null)).label).toBe('Agents')
    expect(placeLabel(agents('tab-1')).label).toBe('Agents')
    expect(placeLabel(agents('agent-gone')).label).toBe('Agents')
    expect(placeLabel(agents('agent-far')).label).toBe('Agents')
  })
})

describe('a place as going to it would show it (PRDCT-5155)', () => {
  it('leaves out its gone tabs, so a mosaic reduced to one tab reads as that tab alone', () => {
    // A mosaic of a tab closed since and tab-1: going to it shows tab-1 alone.
    expect(placeAsShown(place(['tab-gone', 'tab-1']))).toEqual(place(['tab-1']))
    // A tab moved into another workspace is gone for this one, the focus moves to what is left.
    expect(placeAsShown(place(['tab-moved', 'tab-2'], { focused: 'tab-moved' }))).toEqual(
      place(['tab-2'])
    )
    // A file tab left alone has no card beside it.
    expect(placeAsShown(place(['tab-gone', 'file-a'])).beside).toEqual({})
    // Covered by a page, nothing shows beside a tab.
    expect(
      placeAsShown(place(['tab-gone', 'tab-1'], { view: 'settings', section: 'general' })).beside
    ).toBeNull()
    // Two tabs left: still a mosaic, no card.
    expect(placeAsShown(place(['tab-gone', 'tab-1', 'tab-2'])).beside).toBeNull()
  })

  it('comes back as it is when all its tabs are there', () => {
    const whole = place(['tab-1', 'tab-2'])
    expect(placeAsShown(whole)).toBe(whole)
  })
})

/**
 * A tab's web page shows beside its chat, in the slot its artefact takes (PRDCT-6508): the
 * place names the one of the two the slot shows, and going back to it puts that one back.
 */
describe('a tab’s page beside it, in a place (PRDCT-6508)', () => {
  const PAGE = 'http://127.0.0.1:4100/'
  const deck = {
    sessionId: 'tab-1',
    target: '/work/deck',
    page: '/work/deck/index.html',
    title: 'Deck',
    openedAt: '2026-12-16T09:00:00.000Z'
  } as Artefact
  const alone = (): void =>
    useSessionStore.setState({
      selectedSessionIds: ['tab-1'],
      focusedSessionId: 'tab-1',
      activeView: 'terminals',
      activeGroupViewId: null
    })
  const beside = (): unknown => readPlace().beside?.['tab-1']
  const seen = (): boolean => true

  beforeEach(() => {
    useSessionStore.setState((s) => ({
      sessions: s.sessions.map((x) =>
        x.id === 'tab-1' ? { ...x, view: { url: PAGE, title: 'Dash' } } : x
      )
    }))
    useArtefactStore.setState({
      lists: { 'tab-1': [deck] },
      artefacts: { 'tab-1': deck },
      picks: {},
      hidden: {},
      pageHidden: {},
      front: {}
    })
    alone()
  })

  it('names the one the slot shows: the artefact, the page in front, or nothing', () => {
    expect(beside()).toMatchObject({ kind: 'artefact', id: deck.target })
    useArtefactStore.getState().showPage('tab-1')
    expect(beside()).toEqual({ kind: 'page', id: PAGE })
    expect(placeLabel(readPlace())).toEqual({ label: 'Tab tab-1 · Dash', kind: 'page' })
    // The page closed: the artefact behind it shows.
    useArtefactStore.getState().hidePage('tab-1', PAGE)
    expect(beside()).toMatchObject({ kind: 'artefact' })
    useArtefactStore.getState().setHidden('tab-1', deck.openedAt)
    expect(beside()).toBeNull()
  })

  it('puts the page back in front of the artefact, and the artefact back in front of the page', async () => {
    useArtefactStore.getState().showPage('tab-1')
    const withPage = readPlace()
    useArtefactStore.getState().pick('tab-1', deck.target)
    const withArtefact = readPlace()
    expect(beside()).toMatchObject({ kind: 'artefact' })

    await applyPlace(withPage, seen)
    expect(beside()).toEqual({ kind: 'page', id: PAGE })
    await applyPlace(withArtefact, seen)
    expect(beside()).toMatchObject({ kind: 'artefact', id: deck.target })
  })

  it('puts back a place with nothing beside: the artefact and the page are both hidden', async () => {
    useArtefactStore.getState().setHidden('tab-1', deck.openedAt)
    useArtefactStore.getState().hidePage('tab-1', PAGE)
    const bare = readPlace()
    expect(bare.beside).toEqual({ 'tab-1': null })
    useArtefactStore.getState().showPage('tab-1')
    await applyPlace(bare, seen)
    expect(beside()).toBeNull()
    expect(useArtefactStore.getState().pageHidden['tab-1']).toBe(PAGE)
  })

  it('leaves a page the person has not seen, and one at another address than the place’s', async () => {
    const withArtefact = readPlace()
    useArtefactStore.getState().showPage('tab-1')
    // An agent attached the page while another place was on screen: it stays.
    await applyPlace(withArtefact, () => false)
    expect(beside()).toEqual({ kind: 'page', id: PAGE })
    // A place whose page was at an address the tab no longer has changes nothing.
    useArtefactStore.getState().pick('tab-1', deck.target)
    await applyPlace(
      { ...withArtefact, beside: { 'tab-1': { kind: 'page', id: 'http://127.0.0.1:1/' } } },
      seen
    )
    expect(beside()).toMatchObject({ kind: 'artefact' })
  })
})
