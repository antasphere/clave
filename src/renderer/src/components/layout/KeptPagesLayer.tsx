/**
 * The pages a window keeps mounted (PRDCT-6340, page-store `kept`), drawn in
 * the group-view layer: the one on screen shows, the others hide as the views
 * do and take no click, so leaving a page and coming back loads nothing again.
 * Drawn in the order first shown, never reordered: a moved iframe reloads.
 *
 * A kept page lives while some pin still carries a page with its key (a
 * variant's page's key, PRDCT-6489) for its server (its add-on removed, its file or its server's workspace gone drops
 * it). A change of workspace drops none: page-store.ts says why.
 */
import { useEffect } from 'react'
import { LOCAL_SERVER_ID } from '@clave/contract/fleet'
import { pageId, usePageStore, type KeptPages } from '../../store/page-store'
import { workspaceServer } from '../../store/workspace-store'
import type { PinnedGroup } from '../../store/session-types'
import { pageKeyOf } from '../../lib/page-variants'
import { PageViewPanel } from './PageViewPanel'

export function KeptPagesLayer({
  kept,
  shownId,
  pins
}: {
  kept: KeptPages
  /** The kept page on screen (`pageId`), or null when the layer shows none. */
  shownId: string | null
  /** Every pin of the window: what says which kept pages still exist. */
  pins: ReadonlyArray<Pick<PinnedGroup, 'workspaceId' | 'pages'>>
}): React.JSX.Element {
  useEffect(() => {
    const carried = new Set(
      pins.flatMap((pin) => {
        const serverId = workspaceServer(pin.workspaceId) ?? LOCAL_SERVER_ID
        return (pin.pages ?? []).flatMap((p) => (p.key ? [pageId(serverId, p.key)] : []))
      })
    )
    // A kept variant lives while its page does (PRDCT-6489).
    usePageStore
      .getState()
      .prune(({ page }) => carried.has(pageId(page.serverId, pageKeyOf(page.key))))
  }, [pins])
  return (
    <>
      {kept.kept.map((id) => {
        const entry = kept.pages[id]
        if (!entry) return null
        const showing = id === shownId
        return (
          <div
            key={id}
            className="absolute inset-0"
            style={showing ? undefined : { visibility: 'hidden', pointerEvents: 'none' }}
            aria-hidden={showing ? undefined : true}
            data-kept-page={entry.page.key}
          >
            <PageViewPanel page={entry.page} active={showing} />
          </div>
        )
      })}
    </>
  )
}
