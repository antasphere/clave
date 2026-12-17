import type React from 'react'
import { memo, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  Virtualizer,
  type VirtualizerHandle,
  type CustomContainerComponent,
  type CustomContainerComponentProps,
  type CustomItemComponent,
  type CustomItemComponentProps
} from 'virtua'
import type { Reveal } from './search'
import { scrollPlainRowIntoView, VIRTUALIZE_THRESHOLD } from './rows-plain'

const PLAIN_CONTAINER_STYLE: React.CSSProperties = { display: 'flex', flexDirection: 'column' }
const EMPTY_CONTAINER_STYLE: React.CSSProperties = {}
const PLAIN_ITEM_STYLE: React.CSSProperties = { position: 'relative' }
const NOOP_REF = (): void => {}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  ) {
    return true
  }
  return el instanceof HTMLElement && el.isContentEditable
}

/** The rows' box, sized and positioned by the virtualiser; the class is what
 *  the stylesheet hangs the column's rhythm and entrance on. */
function RowsBox({ style, children, ref }: CustomContainerComponentProps): React.JSX.Element {
  return (
    <div ref={ref} className="chat-rows" style={style}>
      {children}
    </div>
  )
}

/** A row's box, carrying its index: the pane's search finds the row it
 *  scrolled to by it, to mark the words there (search.ts). */
function RowItem({ style, index, children, ref }: CustomItemComponentProps): React.JSX.Element {
  return (
    <div ref={ref} style={style} data-row-index={index}>
      {children}
    </div>
  )
}

/** What changed between the rows last rendered and these. */
interface Change<T> {
  rows: readonly T[]
  keys: ReadonlySet<string>
  settled: boolean
  /** Rows went in front of the ones already there: a page of the past. */
  shift: boolean
  /** Rows the column gained at its end, once the past had been read. */
  arriving: ReadonlySet<string>
}

const EMPTY_ARRIVING: ReadonlySet<string> = new Set<string>()

function compare<T extends { key: string }>(
  before: Change<T> | null,
  rows: readonly T[],
  settled: boolean
): Change<T> {
  if (before && before.rows.length === rows.length) {
    let sameKeys = true
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].key !== before.rows[i].key) {
        sameKeys = false
        break
      }
    }
    if (sameKeys) {
      return { rows, keys: before.keys, settled, shift: false, arriving: EMPTY_ARRIVING }
    }
  }
  const keys = new Set(rows.map((row) => row.key))
  const arriving = new Set<string>()
  let shift = false
  if (before) {
    const first = rows.findIndex((row) => before.keys.has(row.key))
    const last = rows.findLastIndex((row) => before.keys.has(row.key))
    shift = first > 0
    if (before.settled)
      rows.forEach((row, i) => {
        if (i > last && !before.keys.has(row.key)) arriving.add(row.key)
      })
  }
  return { rows, keys, settled, shift, arriving }
}

/** The transcript's rows, only those near the viewport mounted: a long
 *  conversation keeps a screen or so of turns in the document rather than
 *  every markdown answer and tool run it ever held. The scroller stays the
 *  view's own `.chat-scroll`, so `useTranscriptEnd` and `useEarlier` keep
 *  measuring the element they always did.
 *
 *  Two things are read off the rows last rendered: whether this render put
 *  rows in front of them (a page of the past: `shift`, which keeps the
 *  reader's place from the end while the rows above are laid out), and which
 *  rows it added at the end once the view had read its past (`settled`).
 *  Those arrive: `children` is told so, and a row freezes that at its mount,
 *  since virtualised, a row mounts again each time it scrolls back into view
 *  and must not play its entrance again. The rows a view opens on and a page
 *  put in front later are the past, never arrivals.
 *
 *  The column's top padding sits above the rows and the virtualiser is not
 *  told of it: its idea of what is in view is off by that padding, well
 *  inside the buffer it renders around the viewport. */
function TranscriptRowsInner<T extends { key: string }>({
  rows,
  settled,
  scroll,
  atEnd = true,
  as,
  item,
  holdAbove = false,
  reveal = null,
  children
}: {
  rows: readonly T[]
  settled: boolean
  scroll: RefObject<HTMLDivElement | null>
  /** Whether the reader is currently following the transcript's end. Used to
   *  preserve bottom pinning vs scrolled-up offset across a short-to-virtual
   *  handoff. */
  atEnd?: boolean
  /** Keep the row just above the viewport mounted. A row can paint past its
   *  own box: the Terminal view's pinned question is pushed out by the next
   *  one and hangs in the gap above it, still on screen after its exchange's
   *  box has left the top. The virtualiser keeps its buffer only in the
   *  direction of the scroll, so it unmounted that row there and then, and the
   *  question blinked out mid-push. */
  holdAbove?: boolean
  as?: CustomContainerComponent
  item?: CustomItemComponent
  /** A row to bring into view and keep mounted: the pane search's match. */
  reveal?: Reveal | null
  children: (row: T, index: number, arrive: boolean) => React.ReactElement
}): React.JSX.Element {
  // Information from the previous render, kept the way React keeps it: in
  // state, updated during render when the rows change.
  const [change, setChange] = useState(() => compare(null, rows, settled))
  let current = change
  if (change.rows !== rows || change.settled !== settled) {
    current = compare(change, rows, settled)
    setChange(current)
  }
  const { shift, arriving } = current
  const [virtualized, setVirtualized] = useState(() => rows.length > VIRTUALIZE_THRESHOLD)
  // An empty or still-loading transcript jumping past the threshold has no
  // interactive row state or scroll offset to hand off; mount Virtualizer
  // directly on that render instead of committing hundreds of plain rows first.
  const startVirtualized =
    !virtualized && rows.length > VIRTUALIZE_THRESHOLD && (!settled || change.rows.length === 0)
  if (startVirtualized) {
    setVirtualized(true)
  }
  const isVirtualized = virtualized || startVirtualized
  const plainContainer = useRef<HTMLElement | null>(null)
  const handoff = useRef<{ atEnd: boolean; top: number } | null>(null)
  const handle = useRef<VirtualizerHandle>(null)
  const [held, setHeld] = useState<number | null>(null)

  // Latch onto Virtualizer when an already-rendered short conversation grows
  // past the threshold. If an editable control inside the plain rows currently
  // owns focus, defer the switch until focus leaves so in-progress text and
  // caret position are never disrupted mid-edit (passive focus on disclosure
  // summaries/buttons must not pin a growing transcript unvirtualized). If a
  // focused row is removed without firing focusout, the next rows.length change
  // re-runs this effect and sees focus has left.
  useLayoutEffect(() => {
    if (isVirtualized || rows.length <= VIRTUALIZE_THRESHOLD) return
    const capture = (): void => {
      const scroller = scroll.current
      if (!scroller) return
      handoff.current = { atEnd, top: scroller.scrollTop }
    }
    const container = plainContainer.current
    const active = typeof document !== 'undefined' ? document.activeElement : null
    if (container && active && container.contains(active) && isEditableElement(active)) {
      let rafId: number | null = null
      const commit = (): void => {
        container.removeEventListener('focusout', onFocusOut)
        capture()
        setVirtualized(true)
      }
      const onFocusOut = (event: FocusEvent): void => {
        const next = event.relatedTarget
        if (next instanceof Element && container.contains(next) && isEditableElement(next)) return
        if (next instanceof Node) {
          commit()
          return
        }
        // When `relatedTarget` is null (blur or programmatic focus handoff),
        // defer one frame so an internal focus transition finishes before
        // deciding whether an editable control inside the plain rows still has focus.
        if (rafId !== null) cancelAnimationFrame(rafId)
        rafId = requestAnimationFrame(() => {
          rafId = null
          const currentActive = document.activeElement
          if (!container.contains(currentActive) || !isEditableElement(currentActive)) commit()
        })
      }
      container.addEventListener('focusout', onFocusOut)
      return () => {
        container.removeEventListener('focusout', onFocusOut)
        if (rafId !== null) cancelAnimationFrame(rafId)
      }
    }
    capture()
    setVirtualized(true)
    return undefined
  }, [isVirtualized, rows.length, scroll, atEnd])

  // Restore the reader's scroll position across a plain -> Virtualizer handoff.
  useLayoutEffect(() => {
    if (!isVirtualized || handoff.current === null) return
    const saved = handoff.current
    handoff.current = null
    const scroller = scroll.current
    if (!scroller) return
    if (saved.atEnd) {
      if (rows.length > 0) handle.current?.scrollToIndex(rows.length - 1, { align: 'end' })
      scroller.scrollTop = scroller.scrollHeight
    } else if (saved.top > 0) {
      // Set scrollTop synchronously rather than calling handle.scrollTo, which
      // schedules a deferred virtua jump that can overwrite a subsequent scroll.
      scroller.scrollTop = saved.top
    }
  }, [isVirtualized, rows.length, scroll])

  const onScroll = holdAbove
    ? (offset: number): void => {
        const first = handle.current?.findItemIndex(offset) ?? 0
        const above = first > 0 ? first - 1 : null
        if (above !== held) setHeld(above)
      }
    : undefined
  useEffect(() => {
    if (!reveal || reveal.index >= rows.length) return
    if (isVirtualized) {
      handle.current?.scrollToIndex(reveal.index, { align: reveal.align })
    } else if (scroll.current) {
      const rowEl = scroll.current.querySelector<HTMLElement>(`[data-row-index="${reveal.index}"]`)
      scrollPlainRowIntoView(scroll.current, rowEl, reveal.index, reveal.align)
    }
    // Only a new request scrolls; rows arriving must not pull the reader back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal?.nonce])

  if (!isVirtualized) {
    const Container = as ?? RowsBox
    const Item = item ?? RowItem
    return (
      <Container
        ref={(node) => {
          plainContainer.current = node
        }}
        // Omit `display: flex` while empty so `.chat-rows:empty { display: none; }`
        // still hides the container and collapses the column's gap.
        style={rows.length > 0 ? PLAIN_CONTAINER_STYLE : EMPTY_CONTAINER_STYLE}
      >
        {rows.map((row, index) => (
          <Item key={row.key} ref={NOOP_REF} index={index} style={PLAIN_ITEM_STYLE}>
            {children(row, index, arriving.has(row.key))}
          </Item>
        ))}
      </Container>
    )
  }

  const keep = [
    ...(held !== null && held < rows.length ? [held] : []),
    ...(reveal && reveal.index < rows.length ? [reveal.index] : [])
  ]
  return (
    <Virtualizer
      ref={handle}
      data={rows}
      scrollRef={scroll}
      shift={shift}
      as={as ?? RowsBox}
      item={item ?? RowItem}
      onScroll={onScroll}
      keepMounted={keep.length ? [...new Set(keep)].sort((a, b) => a - b) : undefined}
    >
      {(row: T, index: number) => children(row, index, arriving.has(row.key))}
    </Virtualizer>
  )
}

export const TranscriptRows = memo(TranscriptRowsInner) as typeof TranscriptRowsInner
