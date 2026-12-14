/**
 * The pages a window shows (PRDCT-6246): a group's pages, built and served by
 * the server that read its `.clave`, each a button on the group's row or on
 * the toolbar of the workspace that is its project (PRDCT-6340,
 * `lib/page-placement.ts`). A page is shown in the group-view layer, over the
 * whole pane, the sidebar staying; the session store's `activeGroupViewId`
 * says whose layer is up (a live group's id, or `toolbar:<workspaceId>`), this
 * store which page it shows. A page whose folder changed while it was not
 * shown carries a dot until it is opened.
 *
 * The pages opened in this window stay mounted (`kept`, PRDCT-6340): leaving a
 * page and coming back finds it where it was, never loaded again.
 */
import { create } from 'zustand'
import type { PageStateData } from '../../../preload/index.d'
import type { GroupPage } from './session-types'
import { useSessionStore } from './session-store'
import { usePluginUIStore } from '../components/plugins/plugin-ui-store'

import {
  isToolbarOwner,
  nextUnread,
  pageId,
  toolbarOwner,
  visiblePageId,
  type ShownPage
} from '../lib/page-dots'
import { nextKept, sameList } from '../lib/kept-artefacts'

export { isToolbarOwner, nextUnread, pageId, toolbarOwner, visiblePageId, type ShownPage }

/**
 * The pages a window keeps mounted (PRDCT-6340): `kept` in the order each was
 * first shown (the order the frames are drawn in: a moved iframe reloads),
 * `recent` most recent first (what falls past the bound), and each one's last
 * owner and page. Ids are `pageId(serverId, key)`.
 *
 * Unlike the artefacts, a change of workspace drops none of them: a person
 * going from one server's workspace to another and back finds the page where
 * it was, which is the whole point of keeping it. What bounds that is the
 * count, four frames at most, each a hold on its server; a page no pin carries
 * any more (its add-on removed, its file gone, its server's workspace gone)
 * is dropped by `prune`.
 */
export interface KeptPages {
  kept: string[]
  recent: string[]
  pages: Record<string, ShownPage>
}

/** How many pages stay mounted while not on screen. */
export const KEPT_PAGES = 4

const NO_KEPT: KeptPages = { kept: [], recent: [], pages: {} }

/** `kept` with the page `id` (shown under `entry`) touched first. */
function touchKept(kept: KeptPages, id: string, entry: ShownPage): KeptPages {
  const pages = { ...kept.pages, [id]: entry }
  const next = nextKept(kept, id, (other) => other in pages, KEPT_PAGES)
  const allowed = new Set(next.recent)
  return {
    ...next,
    pages: Object.fromEntries(Object.entries(pages).filter(([other]) => allowed.has(other)))
  }
}

interface PageStoreState {
  states: Record<string, PageStateData>
  unread: Record<string, true>
  shown: ShownPage | null
  kept: KeptPages
  /** Show a page over the pane under its owner (a live group's id, or
   *  `toolbar:<workspaceId>`); its dot goes. */
  show: (groupId: string, page: GroupPage) => void
  /** Leave the page (back to the sessions). It stays kept: leaving is not closing. */
  hide: () => void
  /** Drop the kept pages no longer valid; the same state when none goes. */
  prune: (valid: (page: ShownPage) => boolean) => void
  /** A page's state, heard from its server or read on a hold. */
  heard: (serverId: string, state: PageStateData, updated: boolean) => void
}

export const usePageStore = create<PageStoreState>((set, get) => ({
  states: {},
  unread: {},
  shown: null,
  kept: NO_KEPT,
  show: (groupId, page) => {
    const id = pageId(page.serverId, page.key)
    const unread = Object.fromEntries(
      Object.entries(get().unread).filter(([other]) => other !== id)
    ) as Record<string, true>
    const entry: ShownPage = { groupId, page }
    set({ shown: entry, unread, kept: touchKept(get().kept, id, entry) })
    // On screen whatever covered the column, as a group row's click does
    // (`selectSessions`): a plugin's page or panel steps aside, and Settings
    // or another view gives the pane back to the sessions' layer.
    const plugins = usePluginUIStore.getState()
    if (plugins.page !== null) plugins.openPage(null)
    if (plugins.mainPanel !== null) plugins.openMainPanel(null)
    const sessions = useSessionStore.getState()
    if (sessions.activeView !== 'terminals') sessions.setActiveView('terminals')
    sessions.setActiveGroupView(groupId)
  },
  hide: () => {
    const { shown } = get()
    set({ shown: null })
    if (shown && useSessionStore.getState().activeGroupViewId === shown.groupId)
      useSessionStore.getState().setActiveGroupView(null)
  },
  prune: (valid) => {
    const { kept } = get()
    const next = nextKept(kept, null, (id) => !!kept.pages[id] && valid(kept.pages[id]), KEPT_PAGES)
    if (sameList(next.kept, kept.kept) && sameList(next.recent, kept.recent)) return
    const allowed = new Set(next.recent)
    set({
      kept: {
        ...next,
        pages: Object.fromEntries(Object.entries(kept.pages).filter(([id]) => allowed.has(id)))
      }
    })
  },
  heard: (serverId, state, updated) => {
    const id = pageId(serverId, state.key)
    set((s) => ({
      states: { ...s.states, [id]: state },
      unread: nextUnread(
        s.unread,
        id,
        updated,
        visiblePageId(s.shown, useSessionStore.getState().activeGroupViewId)
      )
    }))
  }
}))

/**
 * A tab the person just launched takes the pane from a page on screen
 * (PRDCT-6340): the launcher sits beside a toolbar's pages, and a tab just
 * asked for must not open behind the page. Called by the launch itself, never
 * read off the focus: a server's tab is heard of before its launch answers, an
 * agent's own tabs and the focus left by a closed tab are no launch. A tab
 * that took no focus (its workspace is not on screen) leaves the page up, and
 * so does a group's own view. The page stays kept.
 */
export function leavePageFor(sessionId: string): void {
  const sessions = useSessionStore.getState()
  const { shown, hide } = usePageStore.getState()
  if (!shown || sessions.focusedSessionId !== sessionId) return
  if (sessions.activeGroupViewId === shown.groupId) hide()
}

/** What a click on a group opens over the pane: its view (a terminal's
 *  served page or its own `view`), else its first page; nothing else. */
export function openGroupLanding(group: {
  id: string
  view?: unknown
  pages?: GroupPage[]
}): boolean {
  if (group.view) {
    usePageStore.setState({ shown: null })
    useSessionStore.getState().setActiveGroupView(group.id)
    return true
  }
  const first = group.pages?.[0]
  if (first) {
    usePageStore.getState().show(group.id, first)
    return true
  }
  return false
}

/** Whether a click on the group opens something over the pane. */
export const hasLanding = (group: { view?: unknown; pages?: GroupPage[] }): boolean =>
  Boolean(group.view) || (group.pages?.length ?? 0) > 0

let listening: (() => void) | null = null
/** Hear every page change of every server once per window. */
export function listenToPages(): () => void {
  if (listening) return listening
  const off =
    window.electronAPI?.pages?.onChanged((serverId, event) =>
      usePageStore.getState().heard(serverId, event.state, event.updated)
    ) ?? (() => {})
  listening = () => {
    off()
    listening = null
  }
  return listening
}
