import { useCallback, type ReactNode } from 'react'
import { cn, Tooltip, TooltipContent, TooltipTrigger } from '@clave/ui/components'
import { ExclamationCircleIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { useCloseError } from '../../store/close-errors-store'
import { useInlineEdit } from '../../hooks/use-inline-edit'

/** The event a row's menu opens from: a right-click, or the keyboard's menu
 *  key turned into the same three fields. */
export type RowMenuEvent = Pick<React.MouseEvent, 'preventDefault' | 'clientX' | 'clientY'>

export interface SidebarTabItemProps {
  /** Unique identifier for this item */
  id: string
  /** Display name. The row carries no tooltip (PRDCT-5472): a folder or a
   *  path popping up under the pointer was drawn over the rows below it and
   *  over the foot panel, on every hover down the list. */
  name: string
  /** Whether this item is currently selected */
  isSelected: boolean
  onClick: (modifiers: { metaKey: boolean; shiftKey: boolean }) => void
  onContextMenu: (e: RowMenuEvent) => void
  /** Called when the name is committed after editing */
  onRename: (id: string, newName: string) => void
  /** False for a row whose name is not its own to edit (a wave or lane entry
   *  shows its unit's label): no double-click or keyboard rename, and Enter
   *  activates the row like a click. Defaults to true. */
  renameable?: boolean
  /** Called when the close button is clicked. If omitted, no close button is shown. */
  onDelete?: () => void

  /** Leading icon slot (file tabs). A session row has none: its title starts
   *  at the row's gutter and its status sits on the right, in `extraContent`. */
  icon?: ReactNode
  /** Extra content rendered between the name and the close button (e.g. LocationBadge) */
  extraContent?: ReactNode
  /** A sibling control, so focusable menus are never nested in the row button. */
  rowControl?: ReactNode

  // Group styling
  grouped?: boolean
  groupSelected?: boolean
  /** When set, applies tinted hover/selection backgrounds */
  groupColorHex?: string
  /** Fades the tab when another item is the active selection */
  dimmed?: boolean

  // Inline rename
  forceEditing?: boolean
  onEditingDone?: () => void

  // Drag and drop
  /** The tab this row is drawn under, for a nested row (PRDCT-4997): the
   *  drag reads it as standing for that tab. */
  nestedRoot?: string
  /** The row a dragged tab would be nested under right now. */
  dropOnto?: boolean
  onPointerDown?: (e: React.PointerEvent) => void
  isDragging?: boolean
}

export function SidebarTabItem({
  id,
  name,
  isSelected,
  onClick,
  onContextMenu,
  onRename,
  renameable = true,
  onDelete,
  icon,
  extraContent,
  rowControl,
  grouped,
  groupSelected,
  groupColorHex,
  dimmed,
  forceEditing,
  onEditingDone,
  onPointerDown,
  isDragging,
  nestedRoot,
  dropOnto
}: SidebarTabItemProps): React.JSX.Element {
  const {
    editing,
    editValue,
    inputRef,
    setEditValue,
    handleDoubleClick,
    handleButtonKeyDown,
    handleInputKeyDown,
    commitRename
  } = useInlineEdit({
    name,
    onCommit: (newName) => onRename(id, newName),
    onEditingDone,
    forceEditing: renameable && forceEditing
  })

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      onClick({ metaKey: e.metaKey, shiftKey: e.shiftKey })
    },
    [onClick]
  )

  // The keyboard's menu key (and Shift+F10) opens the row's menu just under
  // the row. The pop-up that listed a tab's nested tabs answered those keys
  // on each of its entries; the nested tabs are rows now (PRDCT-4998), so
  // every row answers them, which is the keyboard's one road to Attach to,
  // Detach from and the rest of the menu.
  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (!editing && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
      e.preventDefault()
      const rect = e.currentTarget.getBoundingClientRect()
      onContextMenu({
        preventDefault: () => {},
        clientX: Math.round(rect.left + 24),
        clientY: Math.round(rect.bottom)
      })
      return
    }
    if (renameable) handleButtonKeyDown(e)
  }

  const closeError = useCloseError(id)
  // Dragging takes visual priority; otherwise fade dimmed (unselected) tabs.
  const itemOpacity = isDragging ? 0.3 : dimmed ? 0.55 : undefined
  const tintBackground =
    groupColorHex && isSelected && !groupSelected && grouped ? `${groupColorHex}30` : undefined

  return (
    <div
      className={cn('relative', rowControl && 'subagent-session-row')}
      data-sidebar-item-id={id}
      data-sidebar-item-type="session"
      data-sidebar-nested-root={nestedRoot}
      onPointerDown={!editing ? onPointerDown : undefined}
    >
      <button
        onClick={handleClick}
        onContextMenu={onContextMenu}
        onKeyDown={handleKeyDown}
        data-drop-onto={dropOnto ? 'true' : undefined}
        // A selected row carries its fill at the top level and in a group
        // alike; only a group selected whole shows it on the card instead.
        // In a group without a colour, the default, this attribute is the
        // fill's one source (`.group-scope .sidebar-item[data-selected]`):
        // a grouped row without it showed nothing but darker text
        // (PRDCT-5095). A coloured group paints its tint inline as well.
        data-selected={isSelected && !groupSelected ? 'true' : undefined}
        className={cn(
          'sidebar-item group',
          groupSelected
            ? 'text-text-primary'
            : isSelected
              ? grouped
                ? 'text-text-primary'
                : ''
              : groupColorHex
                ? 'text-text-secondary'
                : ''
        )}
        style={
          tintBackground !== undefined || itemOpacity !== undefined
            ? { backgroundColor: tintBackground, opacity: itemOpacity }
            : undefined
        }
        onMouseEnter={(e) => {
          if (groupColorHex && !isSelected) {
            e.currentTarget.style.backgroundColor = `${groupColorHex}18`
          }
        }}
        onMouseLeave={(e) => {
          if (groupColorHex && !isSelected) {
            e.currentTarget.style.backgroundColor = ''
          }
        }}
      >
        {/* Icon */}
        {icon}

        {/* Its server could not close it: the mark, and why on hover. */}
        {closeError && <CloseErrorMark reason={closeError} />}

        {/* Name — double-click to rename */}
        {editing ? (
          <input
            ref={inputRef}
            value={editValue}
            onChange={(e) => setEditValue(e.target.value)}
            onBlur={commitRename}
            onKeyDown={handleInputKeyDown}
            onClick={(e) => e.stopPropagation()}
            className="flex-1 min-w-0 bg-transparent text-control font-medium text-text-primary outline-none border-none"
          />
        ) : (
          <span
            data-testid="session-tab-name"
            className="flex-1 min-w-0 text-control font-medium truncate"
            onDoubleClick={renameable ? handleDoubleClick : undefined}
          >
            {name}
          </span>
        )}

        {/* Extra content (e.g. location badge) */}
        {extraContent}

        {/* Close button. Away it takes no room; the row's hover or keyboard
            focus slides it in (`.sidebar-item-close`). In the tab order in its
            own right, so Tab reaches it; Enter and Space close the tab without
            reaching the row's own handlers (a rename on Enter, a click). */}
        {!editing && onDelete && !isDragging && (
          <span
            role="button"
            tabIndex={0}
            aria-label="Close"
            title="Close"
            onClick={(e) => {
              e.stopPropagation()
              onDelete()
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return
              e.preventDefault()
              e.stopPropagation()
              onDelete()
            }}
            className="btn-icon btn-icon-xs sidebar-item-close"
          >
            <XMarkIcon className="w-3.5 h-3.5" />
          </span>
        )}
      </button>
      {rowControl}
    </div>
  )
}

/** The mark before the title of a tab whose close failed (PRDCT-5315): the
 *  tab came back, and the tooltip says what its server answered. Closing the
 *  tab again tries again. */
function CloseErrorMark({ reason }: { reason: string }): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="tab-close-error" data-testid="tab-close-error" aria-label={reason}>
          <ExclamationCircleIcon />
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" className="max-w-64">
        <div>{reason}</div>
        <div className="mt-1.5 text-text-tertiary">
          The tab is still open. Close it again to retry.
        </div>
      </TooltipContent>
    </Tooltip>
  )
}
