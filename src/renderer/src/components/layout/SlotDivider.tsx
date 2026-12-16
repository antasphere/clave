/**
 * The divider of the slot beside a tab's chat (PRDCT-4474): the line between
 * the session and its document, artefact or page (PRDCT-6508), dragged or
 * moved by the arrow keys a twentieth of the pane at a time. One component
 * for the three slots, so they cannot drift apart. `onSplit` is given the
 * session's share of the pane asked for, and keeps it in its bounds.
 */
export function SlotDivider({
  label,
  split,
  onSplit,
  focusable = true
}: {
  label: string
  /** The session's share of the pane now. */
  split: number
  onSplit: (value: number) => void
  /** False while the slot is mounted but hidden: no stop for Tab in it. */
  focusable?: boolean
}): React.JSX.Element {
  return (
    <div
      className="linked-document-divider"
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      tabIndex={focusable ? 0 : -1}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          onSplit(split + (event.key === 'ArrowLeft' ? -0.05 : 0.05))
        }
      }}
      onPointerDown={(event) => {
        event.preventDefault()
        const parent = event.currentTarget.parentElement?.parentElement
        if (!parent) return
        const bounds = parent.getBoundingClientRect()
        const move = (e: PointerEvent): void => onSplit((e.clientX - bounds.left) / bounds.width)
        const up = (): void => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
      }}
    />
  )
}
