/**
 * A page's name in a window and the dot on its button (PRDCT-6246), pure:
 * `store/page-store.ts` holds the state.
 */
import type { GroupPage } from '../store/session-types'

/** A page's name in this window: its server and its key there. */
export const pageId = (serverId: string, key: string): string => `${serverId}\u0000${key}`

/** Who shows a page (PRDCT-6340): a live group's id for a page of its row,
 *  `toolbar:<workspaceId>` for any page drawn on a workspace's toolbar. It is
 *  what `activeGroupViewId` holds while the page is up. */
export interface ShownPage {
  groupId: string
  page: GroupPage
}

const TOOLBAR_OWNER = 'toolbar:'

/** The owner of the pages a workspace's toolbar shows. */
export const toolbarOwner = (workspaceId: string | null | undefined): string =>
  `${TOOLBAR_OWNER}${workspaceId ?? ''}`

/** Whether an owner is a toolbar's rather than a live group's. */
export const isToolbarOwner = (id: string | null | undefined): boolean =>
  typeof id === 'string' && id.startsWith(TOOLBAR_OWNER)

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
