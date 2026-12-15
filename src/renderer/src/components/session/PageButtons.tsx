import { Fragment } from 'react'
import { cn } from '@clave/ui/components'
import { pageId, usePageStore, visiblePageId } from '../../store/page-store'
import { useSessionStore } from '../../store/session-store'
import type { GroupPage } from '../../store/session-types'
import { pageLook } from '../../lib/page-look'
import { darken } from '../../lib/darken'
import { showsPage, variantPage } from '../../lib/page-variants'
import { PageVariantsMenu } from './PageVariantsMenu'

/**
 * A group's pages as buttons (PRDCT-6246): its icon in its colour, its title
 * as the tooltip, a dot when its folder changed while it was not shown. A
 * click shows the page over the pane, the sidebar staying. On a group's row
 * in the sidebar, and on the toolbar (`variant="toolbar"`: the terminals'
 * size and their darkened colour, PRDCT-6340).
 *
 * A page that offers variants (PRDCT-6489) has an arrow right after its
 * button (`PageVariantsMenu`); its button reads pressed while the page or one
 * of its variants is on screen, and a click on it while a variant is up shows
 * the page itself.
 */
export function PageButtons({
  groupId,
  pages,
  className,
  variant = 'row'
}: {
  /** The owner the page is shown under: a live group's id, or `toolbar:<workspaceId>`. */
  groupId: string
  pages: GroupPage[] | undefined
  className?: string
  variant?: 'row' | 'toolbar'
}): React.JSX.Element | null {
  const unread = usePageStore((s) => s.unread)
  const shown = usePageStore((s) => s.shown)
  const activeGroupViewId = useSessionStore((s) => s.activeGroupViewId)
  const visible = visiblePageId(shown, activeGroupViewId)
  const show = usePageStore((s) => s.show)
  const hide = usePageStore((s) => s.hide)
  if (!pages?.length) return null
  const sizeClass = variant === 'toolbar' ? 'btn-icon-md' : 'btn-icon-xs'
  return (
    <div className={cn('flex items-center gap-0.5 flex-shrink-0', className)} data-group-pages>
      {pages.map((page) => {
        const id = pageId(page.serverId, page.key)
        const look = pageLook(page)
        const { Icon } = look
        const color = variant === 'toolbar' ? (darken(look.color) ?? look.color) : look.color
        // Pressed for the page or one of its variants; a click hides only the page itself.
        const open = showsPage(visible, page.serverId, page.key)
        const itself = visible === id
        return (
          <Fragment key={id}>
            <span
              role="button"
              tabIndex={-1}
              aria-label={page.title}
              aria-pressed={open}
              data-page-button={page.id}
              data-unread={unread[id] ? 'true' : undefined}
              className={cn('btn-icon relative', sizeClass, open && 'bg-surface-200')}
              style={{ color }}
              title={page.title}
              onClick={(e) => {
                e.stopPropagation()
                if (itself) hide()
                else show(groupId, page)
              }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <Icon className="w-4 h-4" />
              {unread[id] && (
                <span
                  className="absolute top-0 right-0 w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: color }}
                  aria-label="changed"
                />
              )}
            </span>
            {page.variants && (
              <PageVariantsMenu
                page={page}
                color={color}
                sizeClass={sizeClass}
                visibleId={visible}
                onChoose={(chosen) => show(groupId, variantPage(page, chosen))}
              />
            )}
          </Fragment>
        )
      })}
    </div>
  )
}
