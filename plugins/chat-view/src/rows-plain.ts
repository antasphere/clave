import type { Reveal } from './search'

/** Short conversations render directly in normal flow instead of mounting a
 *  `virtua` Virtualizer (whose ResizeObserver + synchronous `flushSync` /
 *  `scrollBy` causes 350-550ms freezes when revealing a 10-pane group). Once a
 *  transcript exceeds this count and no row inside it holds focus, it latches
 *  onto `Virtualizer` and hands off the scroll position. */
export const VIRTUALIZE_THRESHOLD = 24

/** Scroll `scroller` directly to bring `rowEl` into view without scrolling
 *  ancestor containers (`scrollIntoView` can scroll outer layout frames). */
export function scrollPlainRowIntoView(
  scroller: Pick<HTMLElement, 'scrollTop' | 'clientHeight' | 'getBoundingClientRect'>,
  rowEl: Pick<HTMLElement, 'getBoundingClientRect'> | null,
  index: number,
  align: Reveal['align']
): void {
  if (index === 0 && align === 'start') {
    scroller.scrollTop = 0
    return
  }
  if (!rowEl) return
  const scrollerRect = scroller.getBoundingClientRect()
  const rowRect = rowEl.getBoundingClientRect()
  const topInScroller = scroller.scrollTop + (rowRect.top - scrollerRect.top)
  if (align === 'start') {
    scroller.scrollTop = Math.max(0, topInScroller)
  } else {
    scroller.scrollTop = Math.max(0, topInScroller - (scroller.clientHeight - rowRect.height) / 2)
  }
}
