/**
 * A page's name in a window and the dot on its button (PRDCT-6246), pure:
 * `store/page-store.ts` holds the state.
 */
import type { GroupPage } from '../store/session-types'

/** A page's name in this window: its server and its key there. */
export const pageId = (serverId: string, key: string): string => `${serverId}\u0000${key}`

export interface ShownPage {
  groupId: string
  page: GroupPage
}

/** The dots once a page changed: lit when its folder changed while another
 *  thing was on screen, never for the page being looked at. */
export function nextUnread(
  unread: Readonly<Record<string, true>>,
  id: string,
  updated: boolean,
  visibleId: string | null
): Record<string, true> {
  if (!updated || id === visibleId || unread[id]) return unread as Record<string, true>
  return { ...unread, [id]: true }
}

/** The page on screen: the one shown, while its group's layer is up. */
export function visiblePageId(
  shown: ShownPage | null,
  activeGroupViewId: string | null
): string | null {
  return shown && shown.groupId === activeGroupViewId
    ? pageId(shown.page.serverId, shown.page.key)
    : null
}
