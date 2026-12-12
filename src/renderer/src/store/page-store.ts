/**
 * The pages a window shows (PRDCT-6246): a group's pages, built and served by
 * the server that read its `.clave`, each a button on the group's row (and on
 * the toolbar for a toolbar group). A page is shown in the group-view layer,
 * over the whole pane, the sidebar staying; the session store's
 * `activeGroupViewId` says which group's layer is up, this store which of its
 * pages it shows. A page whose folder changed while it was not shown carries
 * a dot until it is opened.
 */
import { create } from 'zustand'
import type { PageStateData } from '../../../preload/index.d'
import type { GroupPage } from './session-types'
import { useSessionStore } from './session-store'

import { nextUnread, pageId, visiblePageId, type ShownPage } from '../lib/page-dots'

export { nextUnread, pageId, visiblePageId, type ShownPage }

interface PageStoreState {
  states: Record<string, PageStateData>
  unread: Record<string, true>
  shown: ShownPage | null
  /** Show a group's page over the pane; its dot goes. */
  show: (groupId: string, page: GroupPage) => void
  /** Leave the page (back to the sessions). */
  hide: () => void
  /** A page's state, heard from its server or read on a hold. */
  heard: (serverId: string, state: PageStateData, updated: boolean) => void
}

export const usePageStore = create<PageStoreState>((set, get) => ({
  states: {},
  unread: {},
  shown: null,
  show: (groupId, page) => {
    const id = pageId(page.serverId, page.key)
    const unread = Object.fromEntries(
      Object.entries(get().unread).filter(([other]) => other !== id)
    ) as Record<string, true>
    set({ shown: { groupId, page }, unread })
    useSessionStore.getState().setActiveGroupView(groupId)
  },
  hide: () => {
    const { shown } = get()
    set({ shown: null })
    if (shown && useSessionStore.getState().activeGroupViewId === shown.groupId)
      useSessionStore.getState().setActiveGroupView(null)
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
