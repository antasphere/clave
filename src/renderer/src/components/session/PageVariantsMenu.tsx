import { useRef, useState } from 'react'
import { CheckIcon, ChevronDownIcon } from '@heroicons/react/24/outline'
import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@clave/ui/components'
import type { PageVariantsData } from '../../../../preload/index.d'
import { pageId } from '../../lib/page-dots'
import type { GroupPage } from '../../store/session-types'

/** Where the list of a page's variants stands while its menu is open. */
export type PageVariantsAsk =
  | { phase: 'loading' }
  | { phase: 'ready'; variants: PageVariantsData['variants']; current: string | null }
  | { phase: 'failed'; message: string }

/**
 * The list of a page's variants, asked of its server each time the menu
 * opens and never before (PRDCT-6489): nothing is kept between two opens, and
 * an answer that comes after the menu closed (or opened again) is dropped.
 */
export function usePageVariants(
  serverId: string,
  key: string
): { ask: PageVariantsAsk | null; open: boolean; setOpen: (open: boolean) => void } {
  const [open, setOpenState] = useState(false)
  const [ask, setAsk] = useState<PageVariantsAsk | null>(null)
  const turn = useRef(0)
  const setOpen = (next: boolean): void => {
    const mine = ++turn.current
    setOpenState(next)
    if (!next) {
      setAsk(null)
      return
    }
    setAsk({ phase: 'loading' })
    const list = window.electronAPI?.pages?.variants
    const asked = list
      ? Promise.resolve().then(() => list(serverId, key))
      : Promise.reject(new Error('This window cannot reach the page’s server.'))
    asked.then(
      (answer) => {
        if (turn.current === mine)
          setAsk({ phase: 'ready', variants: answer.variants, current: answer.current })
      },
      (error: unknown) => {
        if (turn.current === mine)
          setAsk({
            phase: 'failed',
            message: error instanceof Error && error.message ? error.message : String(error)
          })
      }
    )
  }
  return { ask, open, setOpen }
}

/**
 * The arrow beside the button of a page that offers variants (PRDCT-6489), and
 * the menu it opens: one row per variant, the one the page itself shows
 * checked, the one on screen drawn selected. A row chosen shows that variant
 * as a page of its own.
 */
export function PageVariantsMenu({
  page,
  color,
  sizeClass,
  visibleId,
  onChoose
}: {
  page: GroupPage
  color: string | undefined
  /** The size class of the page's own button: the arrow takes its height. */
  sizeClass: string
  /** The page on screen (`pageId`), or null. */
  visibleId: string | null
  onChoose: (variant: PageVariantsData['variants'][number]) => void
}): React.JSX.Element {
  const { ask, open, setOpen } = usePageVariants(page.serverId, page.key)
  const id = pageId(page.serverId, page.key)
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <span
          role="button"
          tabIndex={-1}
          aria-label={`${page.title}: choose`}
          aria-haspopup="menu"
          data-page-variants={page.id}
          className={cn('btn-icon', sizeClass, open && 'bg-surface-200')}
          // The page's button's height, half its width.
          style={{ color, width: 'auto', minWidth: 0, aspectRatio: '1 / 2', padding: 0 }}
          title={`${page.title}: choose`}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <ChevronDownIcon className="w-2.5 h-2.5" />
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent animated open={open} side="bottom" align="start" data-page-menu={id}>
        {ask === null || ask.phase === 'loading' ? (
          <DropdownMenuItem disabled data-page-variants-state="loading">
            <span className="flex-1">Loading…</span>
          </DropdownMenuItem>
        ) : ask.phase === 'failed' ? (
          <DropdownMenuItem disabled data-page-variants-state="failed">
            <span className="flex-1 whitespace-normal">{ask.message}</span>
          </DropdownMenuItem>
        ) : ask.variants.length === 0 ? (
          <DropdownMenuItem disabled data-page-variants-state="empty">
            <span className="flex-1">Nothing to choose yet</span>
          </DropdownMenuItem>
        ) : (
          ask.variants.map((variant) => {
            const current = variant.id === ask.current
            return (
              <DropdownMenuItem
                key={variant.id}
                data-page-variant={variant.id}
                data-selected={
                  visibleId === pageId(page.serverId, variant.key) ? 'true' : undefined
                }
                aria-current={current ? 'true' : undefined}
                onSelect={() => {
                  setOpen(false)
                  onChoose(variant)
                }}
              >
                <span className="flex-1 truncate">{variant.label}</span>
                {current && <CheckIcon className="w-3.5 h-3.5 flex-shrink-0 text-text-tertiary" />}
              </DropdownMenuItem>
            )
          })
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
