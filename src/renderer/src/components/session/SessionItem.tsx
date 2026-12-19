import { FleetBadge } from '../fleet/FleetControls'
import { memo } from 'react'
import { Tooltip, TooltipTrigger, TooltipContent } from '@clave/ui/components'
import { useSessionStore, type Session } from '../../store/session-store'
import { useArtefactStore } from '../../store/artefact-store'
import { useLocationStore } from '../../store/location-store'
import {
  CheckCircleIcon,
  ExclamationTriangleIcon,
  MinusCircleIcon,
  QuestionMarkCircleIcon,
  WindowIcon
} from '@heroicons/react/24/outline'
import { ClaudeVariantGlyph } from '../icons/cli-logos'
import { SidebarTabItem, type RowMenuEvent } from './SidebarTabItem'
import { claudeUsageForModel, capOutLabel, capStatus } from '../../store/usage-store'
import { accountProviderOf, sessionAccountId } from '../../lib/switch-account'
import { useSessionAccountSummary } from '../../lib/session-accounts'
import { tabStatusPresentation, type TabGlyph } from '../../lib/tab-status'
import { AccountMenuHeader } from '../layout/AccountMenuHeader'
import { useMarkPack } from '../plugins/native-marks'
import { tokenColor } from '../../lib/marks'
import { NestToggle } from './NestToggle'

/** The event a session row's menu opens from: the row's own (a right-click,
 *  or the keyboard's menu key turned into the same three fields). */
export type SessionMenuEvent = RowMenuEvent

/** A warning on a row whose account is about to stop it (ADR 0002), before
 *  the next turn fails. Hovering shows the account card the tab's context menu
 *  opens with. Its own component, subscribed to the usage mirror, because the
 *  row itself only re-renders on its session object. */
export function AccountLimitBadge({ session }: { session: Session }): React.JSX.Element | null {
  const provider = accountProviderOf(session)
  // The tab's OWNER's account's usage, that one entry alone: a read of
  // another account does not redraw the row's badge. A tab on a server
  // reads the server's (PRDCT-4328), loaded as the row draws.
  const read = useSessionAccountSummary(session, provider)
  const accountId = provider ? sessionAccountId(session, provider) : ''
  const summary = provider ? claudeUsageForModel(read, session.model) : undefined
  const stopping = capStatus(summary)?.stopping ?? null
  if (!provider || !session.alive || !stopping) return null
  // The cap that stops THIS tab, named with its return (PRDCT-4254).
  const words = capOutLabel(stopping)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="tab-limit-warning" data-account-limit={accountId} aria-label={words}>
          <ExclamationTriangleIcon />
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" className="max-w-64">
        <AccountMenuHeader session={session} />
        <div className="mt-1.5 text-text-tertiary">
          {words}. Right-click the tab to switch it to another account.
        </div>
      </TooltipContent>
    </Tooltip>
  )
}

function LocationBadge({ locationId }: { locationId: string }): React.JSX.Element | null {
  const location = useLocationStore((s) => s.locations.find((l) => l.id === locationId))
  if (!location || location.type !== 'remote') return null
  return (
    <span
      className="badge flex-shrink-0 bg-surface-100 text-text-tertiary truncate max-w-[120px]"
      title={location.name}
    >
      {location.name}
    </span>
  )
}

// Distinguish `claude agents` without touching the brand logo: a faint
// trailing glyph after the name. Plain Claude Code stays unmarked as the
// baseline; skip-permissions gets no glyph.
function getClaudeVariant(session: Session): 'agents' | null {
  if (session.sessionType === 'agent') return null
  if (session.claudeAgentsMode) return 'agents'
  return null
}

/** Whether the row is an agent's (a provider session): the rows the Appearance
 *  page's agent mark pack draws on. Never a plain terminal, never an OpenClaw
 *  remote agent; a remote provider session counts, as its logo once did. */
function isProviderRow(session: Session): boolean {
  return (
    session.sessionType !== 'agent' &&
    !!(
      session.antigravityMode ||
      session.codexMode ||
      session.piMode ||
      session.opencodeMode ||
      session.vibeMode ||
      session.claudeMode ||
      session.claudeAgentsMode
    )
  )
}

const GLYPHS: Record<Exclude<TabGlyph, 'spinner'>, typeof CheckCircleIcon> = {
  check: CheckCircleIcon,
  minus: MinusCircleIcon,
  question: QuestionMarkCircleIcon
}

/** The row's status, in the trailing slot (PRDCT-3933): one glyph from
 *  `tabStatusPresentation`, the same signal the provider logo used to carry
 *  before the title, now on the right where the eye looks for it. The slot
 *  stays when there is nothing to say, so the badges before it keep their
 *  column. Background work is the row's counter, never the glyph's.
 *  Appearance → Agent mark: a plugin's mark pack stands in for the glyph on
 *  an agent row (never on a plain terminal). Its mark moves while the agent
 *  works and takes the status colour as its ink, so the row keeps saying the
 *  same things in a different voice. Exported: a pane's header draws this
 *  same component before its title, so the tab and the pane it opens say the
 *  state with one glyph rather than a glyph in one place and a dot in the
 *  other. */
export function SessionStatus({
  session,
  placeholder = false
}: {
  session: Session
  /** Draw an empty grey ring when there is nothing to say (a pane header);
   *  the sidebar leaves the slot empty. */
  placeholder?: boolean
}): React.JSX.Element {
  const { status, glyph, tone, label, agents } = tabStatusPresentation(session)
  const pack = useMarkPack()
  const Mark = pack && isProviderRow(session) ? pack.Agent : null
  const markInk =
    status === 'needs-you'
      ? tokenColor('--color-status-waiting')
      : status === 'unread'
        ? tokenColor('--color-status-working')
        : undefined
  const Glyph = glyph && glyph !== 'spinner' ? GLYPHS[glyph] : null
  return (
    <span
      className="sidebar-tab-status"
      data-status={status}
      data-tone={tone}
      data-glyph={Mark ? undefined : (glyph ?? undefined)}
      data-mark={Mark ? 'pack' : undefined}
      title={label ?? undefined}
      role={label ? 'img' : undefined}
      aria-label={label ?? undefined}
      aria-hidden={label ? undefined : true}
    >
      {Mark ? (
        <Mark working={status === 'working'} status={status} color={markInk} slot="tab" />
      ) : glyph === 'spinner' ? (
        <>
          <span className="sidebar-tab-spinner" />
          {/* The subagents still at work, inside the ring rather than beside
              it: one signal, not a spinner and a counter. */}
          {agents ? (
            <span className="sidebar-tab-agents" data-agents={agents}>
              {agents > 9 ? '9+' : agents}
            </span>
          ) : null}
        </>
      ) : Glyph ? (
        <Glyph />
      ) : placeholder ? (
        <span className="sidebar-tab-placeholder" />
      ) : null}
    </span>
  )
}

/** A row carrying an attached web view (session.view) gets the way to it
 *  beside its status: the glyph grows on hover, and a click (or Enter, or
 *  Space) selects the tab as a click on the row does and shows its page
 *  beside the chat, in front of its artefact and again if the person had
 *  closed it (PRDCT-6508). A span, not a button: the row is already a button. */
function SessionViewButton({ session }: { session: Session }): React.JSX.Element | null {
  const view = session.view
  if (!view) return null
  const openView = (e: React.SyntheticEvent): void => {
    e.stopPropagation()
    useSessionStore.getState().selectSession(session.id)
    useArtefactStore.getState().showPage(session.id)
  }
  const label = view.title || 'Open view'
  return (
    <span
      className="sidebar-tab-view"
      data-view=""
      role="button"
      tabIndex={0}
      aria-label={label}
      title={label}
      onClick={openView}
      onPointerDown={(e: React.PointerEvent) => e.stopPropagation()}
      onKeyDown={(e: React.KeyboardEvent) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        // The glyph sits inside the row's button: without this, the browser
        // turns the same Enter or Space into a click on the row, which shows
        // the terminal again right after the view opened (verifier, round 1).
        e.preventDefault()
        openView(e)
      }}
    >
      <WindowIcon />
    </span>
  )
}

interface SessionItemProps {
  session: Session
  isSelected: boolean
  onClick: (modifiers: { metaKey: boolean; shiftKey: boolean }) => void
  onContextMenu: (e: SessionMenuEvent) => void
  grouped?: boolean
  groupSelected?: boolean
  groupColorHex?: string
  dimmed?: boolean
  forceEditing?: boolean
  onEditingDone?: () => void
  onPointerDown?: (e: React.PointerEvent) => void
  isDragging?: boolean
  onDelete?: () => void
  /** The tabs drawn under this one (PRDCT-4998): a count before the status
   *  folds and unfolds them. */
  nested?: Session[]
  nestOpen?: boolean
  onToggleNest?: () => void
  /** The tab this row is drawn under, for a nested row. */
  nestedRoot?: string
  /** A dragged tab would be nested under this row. */
  dropOnto?: boolean
}

function SessionItemImpl({
  session,
  isSelected,
  onClick,
  onContextMenu,
  grouped,
  groupSelected,
  groupColorHex,
  dimmed,
  forceEditing,
  onEditingDone,
  onPointerDown,
  isDragging,
  onDelete,
  nested,
  nestOpen = false,
  onToggleNest,
  nestedRoot,
  dropOnto
}: SessionItemProps): React.JSX.Element {
  const renameSession = useSessionStore((s) => s.renameSession)

  return (
    <SidebarTabItem
      id={session.id}
      name={session.name}
      isSelected={isSelected}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onRename={renameSession}
      onDelete={onDelete}
      extraContent={
        <>
          <AccountLimitBadge session={session} />
          {session.locationId && session.sessionType !== 'local' ? (
            <LocationBadge locationId={session.locationId} />
          ) : getClaudeVariant(session) ? (
            <ClaudeVariantGlyph variant={getClaudeVariant(session)!} />
          ) : null}
          {nested?.length && onToggleNest ? (
            <NestToggle parent={session} nested={nested} open={nestOpen} onToggle={onToggleNest} />
          ) : null}
          <FleetBadge sessionId={session.id} />
          <SessionViewButton session={session} />
          <SessionStatus session={session} />
        </>
      }
      grouped={grouped}
      groupSelected={groupSelected}
      groupColorHex={groupColorHex}
      dimmed={dimmed}
      forceEditing={forceEditing}
      onEditingDone={onEditingDone}
      onPointerDown={onPointerDown}
      isDragging={isDragging}
      nestedRoot={nestedRoot}
      dropOnto={dropOnto}
    />
  )
}

// The Sidebar passes fresh inline callbacks on every render, but they are thin
// wrappers over stable, live-state-reading handlers, so comparing only the data
// object and scalar props (and ignoring the functions) is safe. This stops a row
// from re-rendering when an unrelated session's status flips.
export const SessionItem = memo(SessionItemImpl, (prev, next) => {
  return (
    prev.session === next.session &&
    prev.isSelected === next.isSelected &&
    prev.grouped === next.grouped &&
    prev.groupSelected === next.groupSelected &&
    prev.groupColorHex === next.groupColorHex &&
    prev.dimmed === next.dimmed &&
    prev.forceEditing === next.forceEditing &&
    prev.isDragging === next.isDragging &&
    prev.nested === next.nested &&
    prev.nestOpen === next.nestOpen &&
    prev.nestedRoot === next.nestedRoot &&
    prev.dropOnto === next.dropOnto
  )
})
