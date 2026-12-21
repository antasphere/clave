import { publicQuestionAnswers } from '../../../src/renderer/src/lib/question-identity'
import { bindConversation } from './bind-conversation'
import type { ConversationReader, HistorySource } from './conversation-reader'
import { useFleetStore } from '../../../src/renderer/src/store/fleet-store'
import { parseResourceKey } from '@clave/contract/fleet'
import {
  isRemoteKey,
  ownerOf,
  canOpenRemotePage
} from '../../../src/renderer/src/lib/fleet-identity'
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type RefObject,
  type SetStateAction
} from 'react'
import { findById } from '../../../src/renderer/src/lib/by-id'
import { getSessionDraft, setSessionDraft } from '../../../src/renderer/src/views/draft-store'
import { ChatMarkdown } from './ChatMarkdown'
import { ChatMarkdownContext } from './chat-markdown-helpers'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ClipboardDocumentIcon,
  PaperClipIcon,
  QuestionMarkCircleIcon,
  StopIcon,
  XMarkIcon
} from '@heroicons/react/24/outline'
import type {
  Session,
  SessionInput,
  AgentState,
  CommandOption,
  HistoryItem,
  SessionEvent
} from '../../../src/shared/session-model'
import { emptyConversation, openRequests, reduceConversation, type Entry } from './reducer'
import { PermissionModeMenu } from './PermissionModeMenu'
import { ModelMenu } from './ModelMenu'
import { ConnectionChip } from './AccountChip'
import { EffortMenu } from './EffortMenu'
import { ContinuedFromCard, ProviderSwitch } from './ProviderSwitch'
import { midTurn, noteAgentName, useProviderSwitch } from './use-provider-switch'
import { providerLabel } from './models'
import { SenderChip } from './Delivery'
import { DeliveryStack } from './DeliveryStack'
import { parseDelivery } from '../../../src/shared/exchange-provenance'
import { nextPermissionMode } from './permission-mode'
import { groupEntries, visibleEntries, type ToolGroup as ToolRun } from './tools'
import { ToolGroup } from './ToolGroup'
import { ToolDisclosure } from './disclosure'
import { ExchangeContext, digestMessages, indexExchanges, recentTimelines } from './exchanges'
import { useStretchDigests, useTimelineDigests } from './digest'
import { digestKey } from '../../../src/shared/exchange-digest'
import { workDigestKey } from '../../../src/shared/work-digest'
import { digestNotes, foldStretches, rowKey, toolCount, type Row } from './stretches'
import { WorkStretch } from './WorkStretch'
import { StretchContext, recentStretches } from './stretch-context'
import { useExchangeJump } from './jump'
import { useSessionStore } from '../../../src/renderer/src/store/session-store'
import { ApprovalRun, InlineQuestion, PermissionRow, PromptDock } from './PromptDock'
import { ModeLine } from './PermissionReading'
import { usePermissionReading, withPermissionReading } from './permission-reading-context'
import { FormTail } from './FormTail'
import { isInputRequest } from './input-request'
import { isQuestion } from './approvals'
import { QuestionContext, typingWriter } from './question-context'
import type { Values } from './input-request'
import { refusedAnswer } from './refused-answer'
import {
  liveQuestionCards,
  remoteRequestFor,
  serverDock,
  withServerPending
} from './server-requests'
import { continueList } from './lists'
import { ResumePicker } from './ResumePicker'
import { McpPanel } from './McpPanel'
import { PluginPanel } from './PluginPanel'
import { hostPanelFor, hostPanelOf, type HostPanel } from './control-panels'
import { resumeHistoryEntry } from '../../../src/renderer/src/lib/session-history'
import { closeTab } from '../../../src/renderer/src/lib/close-tab'
import { useViewSessionStore } from '../../../src/renderer/src/views/session-store'
import { acceptRung } from '../../../src/renderer/src/lib/account-policy'
import { useLimitSentence } from './limit-words'
import type { HistoryListEntry } from '../../../src/preload/index.d'
import { ContextMeter, GoalChip } from './TerminalStatus'
import {
  emptyStatus,
  reduceStatus,
  standingStatus,
  relaunchRequest,
  shownWork,
  type TerminalStatus
} from './terminal-status'
import { WorkCards } from './WorkCards'
import { workStopFor } from './WorkMenu'
import { foldSubagents, noSubagents, reduceSubagents, type SubagentLogs } from './subagents'
import { claudeContextWindow } from '../../../src/shared/claude-models'
import { Attachments } from './Attachments'
import { EntryStatusCard } from './StatusCard'
import { useComposerFocus } from './focus'
import { useMessageHistory } from './history'
import { useTranscriptEnd } from './transcript'
import { useThrottledConversation } from './presentation'
import { TranscriptRows } from './rows'
import { JumpToEnd } from './JumpToEnd'
import { useEarlier, type EarlierPage } from './earlier'
import { useTranscriptSearch } from './search'
import { CurrentCardContext, currentCard } from './status-current'
import { EarlierLoading, JumpPill, PastFailed, PastTruncated } from './EarlierLoading'
import { pastHead, pastStep, type PastState } from './past'
import {
  attachmentIssue,
  MAX_TOTAL_IMAGE_BYTES,
  type Attachment
} from '../../../src/shared/attachments'
import { dropCardCopy, useComposerAttachments, type Preparation } from './composer-attachments'
import { WaitingStack } from './WaitingStack'
import { sendsWhileWorking, takenBack, useWaitingReturns } from './waiting'
import { DropDrawing } from './DropDrawing'
import { DropRefusal } from './DropRefusal'
import { serverNameOf } from '../../../src/renderer/src/lib/drop-refusal'
import { transcriptMarkdown } from './export'
import { registerTranscriptExporter } from '../../../src/renderer/src/views/transcript-export'
import { ViewEmpty } from './EmptyDrawing'
import { ServerEnded } from './ServerEnded'
import {
  failureText,
  droppedPathFallback,
  pathForMessage,
  pathsFromDataTransfer
} from '../../../src/renderer/src/lib/dropped-paths'
import { PROVIDER_LOGOS } from './provider-logo'
import { useMarkPack } from '../../../src/renderer/src/components/plugins/native-marks'

export interface ChatViewProps {
  session: Session
  onState: (state: AgentState, model: string | null) => void
  visible?: boolean
  /** The view chosen for the session in its pane, on screen or not: the one
   *  a message handed back brings its files to (PRDCT-4566). `visible` when
   *  not said, for a host that mounts this view alone. */
  active?: boolean
}
/** What a drag carries: files from a file manager or another app, or the
 *  paths Clave's own file and git panels write as text. */
const filesDrag = (dt: DataTransfer): boolean =>
  dt.types.includes('Files') ||
  dt.types.includes('text/uri-list') ||
  dt.types.includes('application/x-clave-files')
const pathsDrag = (dt: DataTransfer): boolean => dt.types.includes('text/plain')
/** When a turn happened, the way a reader wants it: relative while fresh,
 *  clock time today, the date once it is older. */
function whenLabel(at: number, now = Date.now()): string {
  const seconds = Math.round((now - at) / 1000)
  if (seconds < 45) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const then = new Date(at)
  const time = then.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const today = new Date(now)
  if (then.toDateString() === today.toDateString()) return time
  const yesterday = new Date(now - 86_400_000)
  if (then.toDateString() === yesterday.toDateString()) return `yesterday ${time}`
  return `${then.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`
}
/** The line under a turn that appears on approach: when it was said, and a copy of it. */
function TurnMeta({ at, text }: { at: number; text: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  return (
    <div className="chat-turn-meta">
      <span title={new Date(at).toLocaleString()}>{whenLabel(at)}</span>
      <button
        type="button"
        className="chat-turn-copy"
        data-copied={copied ? 'true' : undefined}
        aria-label="Copy message"
        title="Copy message"
        onClick={() => {
          void navigator.clipboard.writeText(text).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          })
        }}
      >
        {copied ? <CheckIcon /> : <ClipboardDocumentIcon />}
      </button>
    </div>
  )
}
/** The provider's mark at the end of the transcript, breathing while the
 *  agent works — from the moment it starts, before any text — and gone the
 *  moment it stops. A finished answer stands on its own; a logo resting under
 *  every reply read as the transcript's own decoration rather than a sign. */
function ProviderMark({ provider }: { provider: string }): React.JSX.Element {
  // Appearance → Agent mark: the chosen pack's mark, moving, in place of the
  // breathing logo. Same slot, same arrival and departure.
  const pack = useMarkPack()
  const Logo = PROVIDER_LOGOS[provider]
  return (
    <div
      className="chat-provider-mark"
      data-provider={provider}
      data-state="working"
      data-mark={pack ? 'pack' : undefined}
      role="status"
      aria-label={`${provider} is working`}
    >
      {pack ? (
        <pack.Agent working status="working" slot="transcript" />
      ) : Logo ? (
        <Logo />
      ) : (
        <span className="chat-provider-mark-dot" />
      )}
    </div>
  )
}
/** The "/" the composer opens on: the draft is a single line starting with a
 *  slash and no space yet — the moment a command is being named. */
const slashQuery = (draft: string): string | null => {
  const m = /^\/([\w:-]*)$/.exec(draft)
  return m ? m[1] : null
}
/** The commands a session offers, listed above the composer while a "/" is
 *  being typed; filtered by what follows the slash, walked with the arrows,
 *  taken with Tab or Enter. */
function SlashMenu({
  sessionId,
  query,
  onPick,
  onClose,
  bind
}: {
  sessionId: string
  query: string
  onPick: (command: CommandOption) => void
  onClose: () => void
  bind: (handler: ((event: React.KeyboardEvent) => boolean) | null) => void
}): React.JSX.Element {
  const [commands, setCommands] = useState<CommandOption[] | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  useEffect(() => {
    let live = true
    Promise.resolve()
      .then(() => window.electronAPI.sessionsCommands(sessionId))
      .then((list) => {
        if (live) setCommands(list)
      })
      .catch((error) => {
        if (live) setFailure(String(error))
      })
    return () => {
      live = false
    }
  }, [sessionId])
  const q = query.toLowerCase()
  const shown = (commands ?? []).filter((c) => c.name.toLowerCase().includes(q))
  const index = Math.min(active, Math.max(shown.length - 1, 0))
  // The composer's textarea keeps the focus; it hands its arrow, Tab, Enter
  // and Escape keys here while the menu is open.
  useEffect(() => {
    bind((event) => {
      // A modified key is the composer's (Shift+Enter is a newline), never the menu's.
      if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false
      if (event.key === 'ArrowDown') setActive((i) => (i + 1) % Math.max(shown.length, 1))
      else if (event.key === 'ArrowUp')
        setActive((i) => (i - 1 + Math.max(shown.length, 1)) % Math.max(shown.length, 1))
      else if ((event.key === 'Enter' || event.key === 'Tab') && shown[index]) onPick(shown[index])
      else if (event.key === 'Escape') onClose()
      else return false
      return true
    })
    return () => bind(null)
  }, [bind, shown, index, onPick, onClose])
  return (
    <div
      className="menu-surface menu-pop-mount chat-slash-menu"
      role="listbox"
      aria-label="Commands"
    >
      <div className="menu-label">Commands</div>
      {commands === null && !failure && <div className="chat-model-empty">Loading…</div>}
      {failure && <div className="chat-model-empty">Commands unavailable</div>}
      {commands?.length === 0 && (
        <div className="chat-model-empty">This session offers no commands</div>
      )}
      {commands && commands.length > 0 && shown.length === 0 && (
        <div className="chat-model-empty">No command matches “/{query}”</div>
      )}
      <div className="chat-slash-list">
        {shown.map((command, i) => (
          <button
            key={command.name}
            type="button"
            role="option"
            aria-selected={i === index}
            className="menu-item chat-slash-option"
            data-selected={i === index ? 'true' : undefined}
            onMouseEnter={() => setActive(i)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick(command)}
          >
            <span className="chat-slash-name">/{command.name}</span>
            {command.description && <span className="chat-slash-hint">{command.description}</span>}
          </button>
        ))}
      </div>
    </div>
  )
}
// Only keep the transcript pinned to its end while the reader is already
// there; a reader who scrolled up to re-read is never yanked back down
// (`useTranscriptEnd`).
const STICK_THRESHOLD = 80
const stickSlack = (): number => STICK_THRESHOLD
// The agent's name, from the harness table for every harness (PRDCT-4507).
import { agentNameOf } from '../../../src/shared/harness'
/** One turn of the transcript. Memoised on the entry itself, which the
 *  reducer replaces only when that entry changes: a streamed delta re-renders
 *  the answer it grows and nothing above it, and a keystroke in the composer
 *  re-renders no turn at all. A long conversation used to re-parse the
 *  markdown of every answer it held on each of those. */
export const EntryRow = memo(function EntryRow({
  entry,
  onError
}: {
  entry: Entry
  onError: (error: unknown) => void
}): React.JSX.Element | null {
  const streaming = entry.kind === 'assistant' && !entry.final
  if (entry.kind === 'user') {
    // A message another tab sent: its sender in a chip, its words without
    // the bracketed header, in the delivery's own tint.
    const delivery = parseDelivery(entry.text)
    const text = delivery ? delivery.body : entry.text
    return (
      <div
        className="chat-turn-wrap"
        data-side="end"
        data-interrupted={entry.interrupted ? 'true' : undefined}
      >
        <Attachments files={entry.attachments ?? []} />
        {text.trim() !== '' && (
          <article
            className="chat-turn"
            data-role="user"
            data-from={delivery ? 'tab' : undefined}
            data-interrupted={entry.interrupted ? 'true' : undefined}
          >
            {delivery && <SenderChip sender={delivery.sender} />}
            {text.replace(/\s+$/, '')}
          </article>
        )}
        {entry.interrupted && <span className="chat-turn-note">Interrupted</span>}
        <TurnMeta at={entry.at} text={text} />
      </div>
    )
  }
  if (entry.kind === 'assistant')
    // The status the answer ended on (PRDCT-5166) is drawn under its words,
    // and a message that is a card alone draws the card alone: the copy is
    // of the words, so it is offered only where there are some.
    return (
      <div className="chat-turn-wrap" data-side="start">
        {entry.text.trim() !== '' && (
          <article className="chat-turn chat-prose" data-role="assistant">
            <ChatMarkdown streaming={streaming} onError={onError}>
              {entry.text}
            </ChatMarkdown>
          </article>
        )}
        {entry.card && <EntryStatusCard entry={entry} card={entry.card} />}
        {entry.text.trim() !== '' && <TurnMeta at={entry.at} text={entry.text} />}
      </div>
    )
  if (entry.kind === 'permission')
    return isQuestion(entry.request) && !entry.answer && !entry.answeredElsewhere ? (
      <InlineQuestion entry={entry} />
    ) : (
      <PermissionRow entry={entry} />
    )
  if (entry.kind === 'error')
    // Nothing failed (PRDCT-4566): the quiet line the mode line is, small and
    // grey with no edge, never the failure's red.
    return entry.quiet ? (
      <div className="chat-notice" data-tone="quiet" role="status">
        {entry.message}
      </div>
    ) : (
      <div className="chat-notice" data-tone="error" role="alert">
        {entry.message}
      </div>
    )
  if (entry.kind === 'mode')
    return <ModeLine label={entry.label} fromLabel={entry.fromLabel} by={entry.by} />
  return null
})
/** A run of tools, re-rendered only when one of its calls changed: the run is
 *  rebuilt by `groupEntries` on every render, its calls are not. */
const ToolRow = memo(
  ToolGroup,
  (a: { group: ToolRun }, b: { group: ToolRun }) =>
    a.group.id === b.group.id &&
    a.group.tools.length === b.group.tools.length &&
    a.group.tools.every((tool, i) => tool === b.group.tools[i])
)
/** One block of the transcript as the virtualiser mounts it: the row's own
 *  box, which carries the column's rhythm (every row but the first keeps a gap
 *  above it) and the entrance, played only if the row mounted as something the
 *  column gained at its end (`TranscriptRows`), never on a later remount. */
const TranscriptRow = memo(function TranscriptRow({
  block,
  first,
  arriving,
  onError,
  rowKey
}: {
  rowKey: string
  block: Row
  first: boolean
  arriving: boolean
  onError: (error: unknown) => void
}): React.JSX.Element {
  const [arrive] = useState(arriving)
  return (
    <div
      className="chat-row"
      data-first={first ? 'true' : undefined}
      data-arrive={arrive ? 'true' : undefined}
    >
      <BlockView block={block} rowKey={rowKey} onError={onError} />
    </div>
  )
})

/** Isolated composer input and slash menu so keystrokes never re-render the
 *  transcript, context providers, or composer footer controls. */
const ChatComposerForm = memo(function ChatComposerForm({
  sessionId,
  provider,
  visible,
  closed,
  state,
  sending,
  filesBlocked,
  hostPanels,
  entries,
  permissionMode,
  textarea,
  dragging,
  attachments,
  preparations,
  imagesSupported,
  changeAttachments,
  withdraw,
  onDraftChange,
  addFiles,
  onSend,
  onInterrupt,
  switchMode,
  onOpenPanel,
  waitingSlot
}: {
  sessionId: string
  provider: string
  visible: boolean
  closed: boolean
  state: AgentState
  sending: boolean
  filesBlocked: boolean
  hostPanels: boolean
  entries: Entry[] | (() => Entry[])
  permissionMode: ReturnType<typeof reduceConversation>['permissionMode']
  textarea: RefObject<HTMLTextAreaElement | null>
  dragging: 'files' | 'paths' | null
  attachments: Attachment[]
  preparations: Preparation[]
  imagesSupported: boolean
  changeAttachments: (next: Attachment[]) => void
  withdraw: (id: string) => void
  onDraftChange: (next: string) => void
  addFiles: (sources: (File | string)[]) => Promise<void>
  onSend: (text: string) => Promise<void>
  onInterrupt: () => void
  switchMode: (mode: string) => void
  onOpenPanel: (panel: HostPanel) => void
  waitingSlot: React.JSX.Element
}): React.JSX.Element {
  const { draft, setDraft, clearBrowsing, recall } = useMessageHistory(sessionId, entries, visible)
  const slashKeys = useRef<((event: React.KeyboardEvent) => boolean) | null>(null)
  const bindSlashKeys = useCallback(
    (handler: ((event: React.KeyboardEvent) => boolean) | null): void => {
      slashKeys.current = handler
    },
    []
  )
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null)
  const query = closed ? null : slashQuery(draft)
  const slashOpen = query !== null && slashDismissed !== draft
  const pickCommand = useCallback(
    (command: CommandOption): void => {
      const picked = hostPanels ? hostPanelOf(command.name) : null
      if (picked) {
        setSlashDismissed('')
        onOpenPanel(picked)
        return
      }
      setDraft(command.insert)
      setSlashDismissed(command.insert)
      textarea.current?.focus()
    },
    [hostPanels, onOpenPanel, setDraft, textarea]
  )
  const closeSlash = useCallback((): void => setSlashDismissed(draft), [draft])
  const hasDraft = !!draft.trim() || attachments.length > 0
  const showInterrupt = state === 'working' && !(sendsWhileWorking(provider) && hasDraft)
  return (
    <>
      {slashOpen && (
        <div className="chat-slash-anchor">
          <SlashMenu
            sessionId={sessionId}
            query={query}
            onPick={pickCommand}
            onClose={closeSlash}
            bind={bindSlashKeys}
          />
        </div>
      )}
      {waitingSlot}
      <form
        className="chat-composer"
        data-dragging={dragging === 'paths' ? 'true' : undefined}
        onSubmit={(event) => {
          event.preventDefault()
          void onSend(draft)
        }}
      >
        {(attachments.length > 0 || preparations.length > 0) && (
          <div className="chat-composer-files">
            <Attachments
              files={attachments}
              imagesSupported={imagesSupported}
              onChange={changeAttachments}
            />
            {preparations.length > 0 && (
              <ul className="chat-attachments" aria-label="Preparing files">
                {preparations.map((item) => (
                  <li
                    key={item.id}
                    className="chat-attachment"
                    data-issue={item.error ? 'true' : undefined}
                  >
                    <span className="chat-attachment-text" role={item.error ? 'alert' : 'status'}>
                      <span className="chat-attachment-name">{item.name}</span>
                      <span className="chat-attachment-hint">{item.error ?? 'Preparing…'}</span>
                    </span>
                    <button
                      type="button"
                      className="chat-turn-copy chat-attachment-remove"
                      aria-label={`Remove ${item.name}`}
                      title="Remove"
                      onClick={() => withdraw(item.id)}
                    >
                      <XMarkIcon />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <textarea
          ref={textarea}
          rows={1}
          aria-label="Message"
          placeholder={state === 'ended' ? 'This session has ended' : 'Write a message…'}
          value={draft}
          disabled={closed}
          onChange={(event) => {
            clearBrowsing()
            onDraftChange(event.target.value)
          }}
          onPaste={(event) => {
            // A pasted screenshot is a file on the clipboard; text pastes as text.
            const files = Array.from(event.clipboardData.files)
            if (!files.length) return
            event.preventDefault()
            void addFiles(files)
          }}
          onKeyDown={(event) => {
            if (slashOpen && slashKeys.current?.(event)) {
              event.preventDefault()
              event.stopPropagation()
              return
            }
            const recalled = recall(event)
            if (recalled !== null) {
              setSlashDismissed(recalled)
              return
            }
            // Shift+Tab cycles the permission mode, as it does in the TUI.
            if (event.key === 'Tab' && event.shiftKey && permissionMode) {
              event.preventDefault()
              const next = nextPermissionMode(permissionMode.mode, permissionMode.modes)
              if (next) switchMode(next)
              return
            }
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void onSend(draft)
            } else if (event.key === 'Enter' && event.shiftKey && !event.nativeEvent.isComposing) {
              // A new line inside a list item carries the list on.
              const el = event.currentTarget
              const next = continueList(el.value, el.selectionStart, el.selectionEnd)
              if (!next) return
              event.preventDefault()
              // The DOM first, caret included, so the next keystroke lands
              // in the right place even before React has re-rendered; the
              // draft then matches the field and React leaves it alone.
              el.value = next.text
              el.setSelectionRange(next.caret, next.caret)
              setDraft(next.text)
            }
          }}
        />
        {/* One button that turns from send to stop and back, never two
            swapped: the same element keeps its place and its transitions,
            so the change of kind is a crossfade, not a pop. Both glyphs are
            in it; the stylesheet shows the one the kind calls for. */}
        <button
          type={showInterrupt ? 'button' : 'submit'}
          className="chat-send"
          data-kind={showInterrupt ? 'stop' : 'send'}
          aria-label={showInterrupt ? 'Interrupt' : 'Send message'}
          title={showInterrupt ? 'Interrupt' : 'Send (Enter)'}
          disabled={!showInterrupt && (closed || sending || !hasDraft || filesBlocked)}
          onClick={showInterrupt ? onInterrupt : undefined}
        >
          <ArrowUpIcon data-glyph="send" />
          <StopIcon data-glyph="stop" />
        </button>
      </form>
    </>
  )
})
/** One block as this view draws it. A card of working notes draws the
 *  blocks inside it through the same function, so a note reads as a note
 *  and a run of tools opens as it does anywhere else. */
function BlockView({
  block,
  rowKey: key,
  onError
}: {
  block: Row
  rowKey: string
  onError: (error: unknown) => void
}): React.JSX.Element {
  if (block.kind === 'work-stretch')
    return (
      <WorkStretch
        stretch={block}
        id={key}
        render={(inner, innerKey) => (
          <BlockView key={innerKey} block={inner} rowKey={innerKey} onError={onError} />
        )}
      />
    )
  if (block.kind === 'delivery-group') return <DeliveryStack group={block} id={key} />
  if (block.kind === 'tool-group') return <ToolRow group={block} />
  if (block.kind === 'approval-group') return <ApprovalRun group={block} id={key} />
  return <EntryRow entry={block} onError={onError} />
}
const EMPTY_LIVE_CARDS: ReadonlySet<Entry> = new Set<Entry>()
const EMPTY_FLOATING_TAIL: Extract<Entry, { kind: 'permission' }>[] = []
const EMPTY_STRING_SET = new Set<string>()
const EMPTY_EXCHANGE_INDEX: ReturnType<typeof indexExchanges> = new Map()
const EMPTY_TIMELINE_DIGESTS: Array<{
  key: string
  messages: ReturnType<typeof digestMessages>
}> = []
const EMPTY_STRETCH_DIGESTS: Array<{
  key: string
  notes: ReturnType<typeof digestNotes>['notes']
  tools: number
}> = []

export function ChatView({
  session,
  onState,
  visible = true,
  active = visible
}: ChatViewProps): React.JSX.Element {
  const {
    conversation,
    presentation,
    dispatch,
    getLatest: getLatestConversation
  } = useThrottledConversation(
    () => ({
      ...emptyConversation,
      state: session.state
    }),
    visible
  )
  // The footer's context meter reads the same stream the terminal's status line does.
  const [status, dispatchStatus] = useReducer(
    (current: TerminalStatus, event: SessionEvent) => reduceStatus(current, event),
    emptyStatus
  )
  // The work running now, for the cards under the composer, and each
  // subagent's own conversation for the window a card opens (`WorkCards`).
  const work = useMemo(() => shownWork(status.agents), [status.agents])
  const [subagents, dispatchSubagents] = useReducer(
    (
      logs: SubagentLogs,
      action: { event: SessionEvent } | { items: HistoryItem[] } | { sync: HistoryItem[] }
    ): SubagentLogs =>
      'event' in action
        ? reduceSubagents(logs, action.event)
        : 'sync' in action
          ? foldSubagents(noSubagents, action.sync)
          : foldSubagents(logs, action.items),
    noSubagents
  )
  const [ready, setReady] = useState(false)
  // A resumed conversation's past lives in main and arrives a page at a time,
  // the newest first: `before` is what to ask for next, null once nothing is
  // older; `pastRead` holds the empty state back until the first answer, so a
  // long conversation never flashes "Start a conversation" on its way in.
  const [before, setBefore] = useState<number | null>(null)
  const [truncated, setTruncated] = useState(false)
  // `reading` until the first answer; `failed` when a round of asking found
  // none (`readPast`): the pane says so instead of showing an empty
  // conversation, and offers to ask again (`pastHead`).
  const [past, setPast] = useState<PastState>('reading')
  const pastRead = past === 'read'
  const pastReader = useRef<ConversationReader | null>(null)
  // The draft is the host's, per session, so it survives this view being
  // unmounted and mounted again (PRDCT-2620); the attachments stay here.
  // Live draft keystrokes stay isolated inside ChatComposerForm.
  const setDraft = useCallback(
    (value: SetStateAction<string>): void => setSessionDraft(session.id, value),
    [session.id]
  )
  const [imagesSupported, setImagesSupported] = useState(false)
  const [sending, setSending] = useState(false)
  // A files drag over the pane, for the overlay; a paths drag over the composer.
  const [dragging, setDragging] = useState<'files' | 'paths' | null>(null)
  const dragDepth = useRef(0)
  const [pending, setPending] = useState<string[]>([])
  // The host's own panel, open in the dock above the composer: the /resume
  // picker, or the /mcp and /plugin panels headless Claude has no menu for.
  const [panel, setPanel] = useState<HostPanel | null>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  // The last message sent, so Escape can hand it back to the composer.
  const lastSent = useRef<{ text: string; attachments: Attachment[] } | null>(null)
  useEffect(() => {
    let live = true
    const reader = bindConversation(session.id, {
      page: (page, replace, incomplete, preserve) => {
        dispatch(replace ? { snapshot: page.items, preserve } : { prepend: page.items })
        dispatchSubagents(replace ? { sync: page.items } : { items: page.items })
        setBefore(page.before)
        setTruncated(incomplete)
        for (const event of standingStatus(page.items, replace)) dispatchStatus(event)
        setPast('read')
      },
      event: ({ event, at, current }) => {
        dispatch({ event, at, current })
        dispatchStatus(event)
        dispatchSubagents({ event })
      },
      session: (current) => {
        dispatch({
          session: {
            state: current.state,
            ...(current.run !== undefined ? { run: current.run } : {})
          }
        })
        setReady(true)
      },
      exit: (code) => dispatch({ exit: code }),
      reconnected: () => dispatch({ reconnected: true }),
      reading: () => setPast('reading'),
      failed: (error) => {
        console.error(`[conversation] the past of ${session.id} could not be read`, error)
        setPast('failed')
      }
    })
    pastReader.current = reader
    // Whether an attached image can go as image content is the adapter's
    // word; until it arrives the composer assumes not, which only ever asks
    // the reader one more question, never sends a byte the adapter refuses.
    void window.electronAPI
      .sessionsCapabilities(session.id)
      .then((capabilities) => {
        if (live) setImagesSupported(capabilities.images)
      })
      .catch(() => {})
    return () => {
      live = false
      reader.stop()
      pastReader.current = null
    }
  }, [session.id, dispatch])
  /* The pane's state is the kernel's record, the same one the sidebar follows:
     the reducer holds the last state_change the session stream carried, and a
     permission_request puts it on blocked exactly as the adapter does. The view
     never re-derives it from its own answers — a request the adapter abandoned,
     or one another consumer of this window answered, would leave this pane
     blocked with live buttons the adapter would refuse (PRDCT-2549). */
  const state = conversation.state
  const closed = !ready || state === 'ended'
  useComposerFocus(session.id, visible && !closed, textarea)
  useEffect(() => onState(state, conversation.model), [state, conversation.model, onState])
  const transcript = useTranscriptEnd(presentation.entries, stickSlack, visible)
  const fetchEarlier = useCallback<EarlierPage>(async () => {
    if (before === null) return null
    const source = pastReader.current?.source()
    if (!source) return null
    const page = await source.read(before)
    return () => {
      if (!source.current()) return
      if (page.truncated) setTruncated(true)
      dispatch({ prepend: page.items })
      dispatchSubagents({ items: page.items })
      setBefore(page.before)
    }
  }, [before, dispatch])
  const earlier = useEarlier(
    transcript,
    visible && before !== null,
    fetchEarlier,
    presentation.entries
  )
  // The whole conversation for the pane header's menu (copy, save as
  // Markdown): what this view holds, with every older page of the past read in
  // front of it first, so a long conversation is copied whole and not from
  // where the reader happened to scroll. Read from a ref, so the exporter
  // registered once per session always sees the entries as they are now.
  const exportSource = useRef<{
    before: number | null
    history?: HistorySource
  }>({ before })
  exportSource.current = { before, history: pastReader.current?.source() }
  useEffect(
    () =>
      registerTranscriptExporter(session.id, async () => {
        const { history } = exportSource.current
        let whole = getLatestConversation()
        let cursor = exportSource.current.before
        if (history && !history.current())
          throw new Error('Conversation is still loading. Try again.')
        while (cursor !== null) {
          const page = history
            ? await history.read(cursor, 2000)
            : await window.electronAPI.sessionsHistory(session.id, cursor, 2000)
          whole = reduceConversation(whole, { prepend: page.items })
          // A cursor that does not move would ask the same page forever.
          cursor = page.before !== null && page.before < cursor ? page.before : null
        }
        if (history && !history.current()) throw new Error('Conversation changed. Try again.')
        const record = findById(useViewSessionStore.getState().sessions, session.id)
        return transcriptMarkdown(whole.entries, {
          title: record?.name ?? session.title,
          agent: agentNameOf(session.provider, session.provider),
          cwd: session.cwd,
          model: whole.model,
          exportedAt: new Date(),
          truncated: history?.truncated
        })
      }),
    [session.id, session.title, session.provider, session.cwd, getLatestConversation]
  )
  const write = useCallback(
    async (input: SessionInput): Promise<void> => {
      await window.electronAPI.sessionsWrite(session.id, input)
    },
    [session.id]
  )
  const report = useCallback(
    (error: unknown): void =>
      dispatch({ event: { type: 'error', message: String(error), fatal: false } }),
    [dispatch]
  )
  // A move of the tab to another provider (PRDCT-4300): the popover and the
  // move, driven from the chip's menu.
  const providerSwitch = useProviderSwitch({
    session,
    source: () => ({
      conversation: getLatestConversation(),
      before: exportSource.current.before,
      history: exportSource.current.history
    }),
    meta: () => ({
      title: findById(useViewSessionStore.getState().sessions, session.id)?.name ?? '',
      cwd: session.cwd,
      model: getLatestConversation().model
    }),
    working: () => midTurn(getLatestConversation().state),
    visible,
    onError: report
  })
  const continuedFrom = useViewSessionStore((s) => findById(s.sessions, session.id)?.continuedFrom)
  // /resume, /mcp and /plugin are the local host's. Remote commands stay
  // with their owning agent; the native panels use this desktop's APIs.
  const hostPanels = session.provider === 'claude' && !isRemoteKey(session.id)
  const openPanel = useCallback(
    (which: HostPanel): void => {
      setDraft('')
      setPanel(which)
    },
    [setDraft]
  )
  // The pane's root, where a sidebar tab is dropped (`lib/session-drag.ts`).
  const pane = useRef<HTMLDivElement>(null)
  const {
    attachments,
    preparations,
    sessionsOver,
    addFiles,
    insertAtCaret,
    withdraw,
    changeAttachments,
    onDraftChange,
    clearSent,
    restore,
    refusal,
    dismissRefusal,
    startDrop
  } = useComposerAttachments({ sessionId: session.id, closed, setDraft, textarea, pane, report })
  // A message that waited and left unsent comes back here (PRDCT-4566).
  useWaitingReturns(session.id, conversation.returned, setDraft, attachments, restore, active)
  // The server a tab of another machine runs on, as the refusal card names it.
  const serverName = useFleetStore((s) => serverNameOf(s.connections, ownerOf(session.id)))
  // A message can go while files are still being prepared or one still
  // needs the reader's call on how to send it: neither, until they are settled.
  const filesBlocked =
    preparations.length > 0 || attachments.some((file) => attachmentIssue(file, imagesSupported))
  const send = async (text: string): Promise<void> => {
    const hasDraft = !!text.trim() || attachments.length > 0
    if (!ready || sending || state === 'ended' || !hasDraft || filesBlocked) return
    const typedPanel = hostPanels ? hostPanelFor(text) : null
    if (typedPanel) return openPanel(typedPanel)
    const imageBytes = attachments.reduce(
      (sum, file) => sum + (file.delivery === 'image' ? file.size : 0),
      0
    )
    if (imageBytes > MAX_TOTAL_IMAGE_BYTES)
      return report('Images in one message must total 20 MiB or less.')
    const files = attachments
    setSending(true)
    transcript.stick()
    try {
      await write({
        type: 'user_message',
        text,
        ...(files.length ? { attachments: files } : {})
      })
      lastSent.current = { text, attachments: files }
      setDraft((current) => (current === text ? '' : current))
      clearSent(files)
    } catch (error) {
      report(error)
    } finally {
      setSending(false)
      textarea.current?.focus()
    }
  }
  // A server's session reads what is open off the server (server-requests.ts).
  const remotePending = useFleetStore((s) => s.requests[ownerOf(session.id)])
  const answer = async (
    id: string,
    optionId: string,
    answers?: Record<string, string | string[]>
  ): Promise<void> => {
    setPending((current) => [...current, id])
    try {
      if (isRemoteKey(session.id)) {
        // The dock's id is the server's request key: the answer settles that
        // one record, and one already settled (on another Mac, or dropped by
        // the provider) is refused rather than recorded.
        // The dock names the server's key; a card inline names the provider's
        // id the stream carried. Either settles the one record.
        const request = remoteRequestFor(remotePending, session.id, id)
        if (!request?.providerRequestId) throw new Error('This request is no longer waiting.')
        const { accepted } = await window.electronAPI.fleetResolve(request.id, {
          type: 'permission',
          optionId,
          ...(answers ? { answers } : {})
        })
        if (!accepted) throw new Error('This request was already answered.')
        dispatch({
          answer: request.providerRequestId,
          optionId,
          answers: publicQuestionAnswers(request.questions, request.input, answers)
        })
        textarea.current?.focus()
        return
      }
      await write({ type: 'permission_response', id, optionId, ...(answers ? { answers } : {}) })
      const permission = getLatestConversation().entries.find(
        (entry) => entry.kind === 'permission' && entry.request.id === id
      )
      const shown =
        permission?.kind === 'permission'
          ? publicQuestionAnswers(permission.request.questions, permission.request.input, answers)
          : undefined
      dispatch({ answer: id, optionId, answers: shown })
      textarea.current?.focus()
    } catch (error) {
      // A server session's refusals are its own (above). A local one that says
      // the request is gone retires the card: nothing ran, and the live
      // request behind it takes the dock (PRDCT-4032).
      report(isRemoteKey(session.id) ? error : refusedAnswer(error, id, dispatch))
    } finally {
      setPending((current) => current.filter((value) => value !== id))
    }
  }
  // Escape while the agent works is the TUI's gesture: stop the turn. Before
  // the agent has answered anything, the message is taken back: out of the
  // transcript and into the composer to edit and resend, unless something new
  // is already being typed there. Once an answer has begun, the message is
  // part of the conversation: it stays, marked Interrupted, and the composer
  // is left as it is.
  const takeBack = (): void => {
    void write({ type: 'interrupt' }).catch(report)
    // With messages waiting, the one taken back is the one the turn started
    // on, never another tab's; the last one sent waits, and comes back with
    // them (PRDCT-4566, `takenBack`).
    const latest = getLatestConversation()
    const back = takenBack(latest.entries, latest.waiting.length > 0, lastSent.current)
    if (back.withdraw) {
      dispatch({ withdraw: true })
      if (back.message && !getSessionDraft(session.id).trim() && !attachments.length) {
        setDraft(back.message.text)
        restore(back.message.attachments)
      }
    }
    textarea.current?.focus()
  }
  /* A drop on the pane. Files and folders become attachments (main tells
     them apart, and what is neither lands as its path, the reason beside
     it); the paths Clave's own file and git panels drag as text land at the
     caret, the way the TUI pastes them (quoted only when needed, a space
     after). */
  const drop = (dt: DataTransfer): void => {
    if (filesDrag(dt)) {
      const files = Array.from(dt.files)
      void addFiles(files.length ? files : pathsFromDataTransfer(dt))
    } else if (pathsDrag(dt)) void dropPaths(pathsFromDataTransfer(dt))
  }
  /* Paths dragged as text. Each is made stable first — a transient source
     copied, a local file carried to a server's session — and one that cannot
     be (a folder under a temp root, a file the server refuses) lands as the
     path it was dropped with, the reason reported beside it. On a server's
     tab a path of this Mac means nothing to the agent: the refusal card says
     what stayed here instead (PRDCT-4329). */
  const dropPaths = async (paths: string[]): Promise<void> => {
    if (!paths.length) return
    const outcome = startDrop()
    const stable = await Promise.all(
      paths.map((p) =>
        stablePath(p).catch((failure: unknown): string | null => {
          const path = isRemoteKey(p) ? parseResourceKey('file', p).id : p
          const name = path.split(/[\\/]/).pop() || path
          if (outcome.refuse(p, failure, name)) return null
          if (droppedPathFallback(session.id, p) === 'refuse') {
            // Another server's file, dragged by its key: not this Mac's either.
            report(`${failureText(failure)} ${name} was not added to the message.`)
            return null
          }
          report(`${failureText(failure)} ${name} is in the message as a path.`)
          return path
        })
      )
    )
    const kept = stable.filter((path): path is string => path !== null)
    if (!kept.length) return
    insertAtCaret(kept.map(pathForMessage).join(' ') + ' ')
    outcome.landed()
  }
  const stablePath = async (p: string): Promise<string> => {
    if (!isRemoteKey(session.id)) {
      if (isRemoteKey(p)) throw new Error('This file belongs to another server.')
      return (await window.electronAPI.persistDroppedFile(p)) ?? p
    }
    if (isRemoteKey(p)) {
      const file = parseResourceKey('file', p)
      if (file.serverId !== ownerOf(session.id))
        throw new Error('This file belongs to another server.')
      return file.id
    }
    const file = await window.electronAPI.sessionsFiles.prepare(session.id, { path: p })
    return parseResourceKey('file', file.path).id
  }
  // What the agent waits on, oldest first: the dock shows the head of it. A
  // server's session reads it off the server's own records (server-requests.ts).
  const waitingOn = isRemoteKey(session.id)
    ? serverDock(remotePending, session.id)
    : openRequests(conversation.entries)
  // PRDCT-4331: what the permission card reads, and the mode switch.
  const { reading: permissionReading, switchMode } = usePermissionReading({
    sessionId: session.id,
    cwd: session.cwd,
    conversation,
    dispatch,
    write,
    report,
    remotePending
  })
  /* A picked conversation opens as a chat tab of its own, on this tab's launch
     profile and beside it; a tab that has said nothing yet gives its place to
     it (closed the way the header's Close does), so a /resume in a fresh tab
     reads as resuming right here. */
  const resumeConversation = async (entry: HistoryListEntry): Promise<void> => {
    const store = useViewSessionStore.getState()
    const me = findById(store.sessions, session.id)
    const group = store.groups.find((g) => g.sessionIds.includes(session.id))
    const opened = await resumeHistoryEntry(entry, {
      groupId: group?.id ?? null,
      dangerousMode: me?.dangerousMode ?? false,
      launchProfileId: me?.launchProfileId
    })
    setPanel(null)
    if (!opened) return report('Could not resume that conversation')
    if (opened === session.id || getLatestConversation().entries.length > 0) return
    await closeTab(session.id)
  }
  // Empty assistant turns (a closing frame that opened nothing) do not render;
  // consecutive tool calls fold into one row. Both views filter and group
  // through the same two functions, so a run breaks in the same place in each.
  // Keyed by each entry's ordinal (`Conversation.first`), never by position:
  // a page of the past arriving in front must not shift a key, or every turn
  // below it would render as another and the column's arrival would replay on
  // the ones at the end. Memoised, so a keystroke rebuilds none of it.
  // Then, when the reader wants it, the agent's working notes of every
  // finished turn fold into one card (`foldStretches`, PRDCT-4212): the turn
  // in progress is over once the conversation neither works nor waits.
  const foldNotes = useSessionStore((s) => s.foldWorkNotes)
  const turnOver = state !== 'working' && state !== 'blocked'
  const { blocks, liveCards, tail } = useMemo(() => {
    const entries = withServerPending(presentation.entries, remotePending, session.id)
    const ordinal = new Map<Entry, number>()
    entries.forEach((entry, i) => ordinal.set(entry, presentation.first + i))
    const live = liveQuestionCards(entries, remotePending, session.id)
    // A form the agent asked floats at the end while it is open (FormTail):
    // out of the rows, drawn after them.
    const floating = entries.filter(
      (e): e is Extract<Entry, { kind: 'permission' }> =>
        e.kind === 'permission' && live.has(e) && isInputRequest(e.request)
    )
    const floatingSet = new Set<Entry>(floating)
    const grouped = groupEntries(visibleEntries(entries).filter((e) => !floatingSet.has(e)))
    const rows: Row[] = foldNotes ? foldStretches(grouped, turnOver) : grouped
    return {
      blocks: rows.map((block) => ({
        block,
        key: rowKey(block, (entry) => ordinal.get(entry))
      })),
      liveCards: live.size ? live : EMPTY_LIVE_CARDS,
      tail: floating.length ? floating : EMPTY_FLOATING_TAIL
    }
  }, [presentation.entries, presentation.first, remotePending, session.id, foldNotes, turnOver])
  // The one status card that is still current (PRDCT-5166): the others read
  // as answered. Read from the end, on every change of the entries.
  const current = useMemo(() => currentCard(presentation.entries), [presentation.entries])
  // The reader's open tool rows, kept across the rows' unmounts (`ToolDisclosure`).
  const [disclosure] = useState(() => new Map<string, boolean>())
  // What the reader typed into a question card, kept across the rows' unmounts.
  const [questionDrafts] = useState(() => new Map<string, Values>())
  // Each message from another tab with what this session sent that tab
  // around it, for the exchange timeline's cards (`indexExchanges`).
  // The digest runs the agent the tab runs, on its account: the store's
  // record of the tab carries what the view's session does not.
  const workspaceId = useSessionStore((s) => findById(s.sessions, session.id)?.workspaceId)
  const launchProfileId = useSessionStore((s) => findById(s.sessions, session.id)?.launchProfileId)
  const claudeProfileId = useSessionStore((s) => findById(s.sessions, session.id)?.claudeProfileId)
  const configDir = useSessionStore((s) => findById(s.sessions, session.id)?.claudeConfigDir)
  const launch = useMemo(
    () => ({ workspaceId, launchProfileId, claudeProfileId, configDir }),
    [workspaceId, launchProfileId, claudeProfileId, configDir]
  )
  const exchangeIndex = useMemo(() => {
    const idx = indexExchanges(presentation.entries)
    return idx.size ? idx : EMPTY_EXCHANGE_INDEX
  }, [presentation.entries])
  const timelineRecent = useMemo(() => {
    const recent = recentTimelines(blocks)
    return recent.size ? recent : EMPTY_STRING_SET
  }, [blocks])
  const exchanges = useMemo(
    () => ({
      sessionId: session.id,
      index: exchangeIndex,
      launch,
      recent: timelineRecent
    }),
    [session.id, exchangeIndex, launch, timelineRecent]
  )
  // The digests of the conversation's latest timelines, asked for by the view
  // whether or not their cards are on screen, and filed by tab (digest.ts).
  const digestTimelines = useMemo(() => {
    if (exchanges.recent.size === 0) return EMPTY_TIMELINE_DIGESTS
    return blocks.flatMap(({ block, key }) => {
      if (block.kind !== 'delivery-group' || !exchanges.recent.has(key)) return []
      const messages = digestMessages(block, exchanges.index)
      return [{ key: digestKey(messages), messages }]
    })
  }, [blocks, exchanges])
  useTimelineDigests(session.id, digestTimelines, exchanges.launch)
  // The cards of working notes: whose tab, which are titled (the latest),
  // and the titles asked for by the view, filed by tab (digest.ts).
  const stretchRecent = useMemo(() => {
    const recent = recentStretches(blocks)
    return recent.size ? recent : EMPTY_STRING_SET
  }, [blocks])
  const stretchContext = useMemo(
    () => ({ sessionId: session.id, recent: stretchRecent, launch }),
    [session.id, stretchRecent, launch]
  )
  const stretchDigests = useMemo(() => {
    if (stretchContext.recent.size === 0) return EMPTY_STRETCH_DIGESTS
    return blocks.flatMap(({ block, key }) => {
      if (block.kind !== 'work-stretch' || !stretchContext.recent.has(key)) return []
      const { notes } = digestNotes(block)
      return [{ key: workDigestKey(notes), notes, tools: toolCount(block) }]
    })
  }, [blocks, stretchContext])
  useStretchDigests(session.id, stretchDigests, exchanges.launch)
  // The mark is the agent at work, nothing else: it leaves with the state.
  const head = pastHead(past, conversation.entries.length, state === 'ended')
  const showMark = state === 'working'
  // Find in this conversation, for the field in the pane header (search.ts).
  const searchReveal = useTranscriptSearch({
    sessionId: session.id,
    rows: blocks,
    active: visible,
    scroll: transcript.scroll,
    more: before !== null
  })
  // Another tab's card opened this one at an exchange (jump.ts).
  const jump = useExchangeJump({
    sessionId: session.id,
    rows: blocks,
    active: visible,
    more: before !== null,
    scroll: transcript.scroll
  })
  const reveal =
    jump.reveal && (!searchReveal || jump.reveal.nonce > searchReveal.nonce)
      ? jump.reveal
      : searchReveal
  const answerRef = useRef(answer)
  answerRef.current = answer
  const stableAnswer = useCallback(
    (id: string, optionId: string, answers?: Record<string, string | string[]>) =>
      answerRef.current(id, optionId, answers),
    []
  )
  const questionType = useMemo(() => typingWriter(dispatch, write), [dispatch, write])
  const questionContextValue = useMemo(
    () => ({
      answer: stableAnswer,
      busy: (id: string) => !ready || state === 'ended' || pending.includes(id),
      agent: agentNameOf(session.provider),
      remote: isRemoteKey(session.id),
      live: (entry: Entry) => liveCards.has(entry),
      drafts: questionDrafts,
      working: state === 'working',
      // PRDCT-4210: the reader's typing reaches the form's draft
      // by the same write, on this Mac or the session's server.
      type: questionType
    }),
    [
      stableAnswer,
      ready,
      state,
      pending,
      session.provider,
      session.id,
      liveCards,
      questionDrafts,
      questionType
    ]
  )
  const sendRef = useRef(send)
  sendRef.current = send
  const stableSend = useCallback((text: string) => sendRef.current(text), [])
  const interrupt = useCallback(() => {
    void write({ type: 'interrupt' }).catch(report)
  }, [write, report])
  const waitingSlot = useMemo(
    () => (
      <WaitingStack
        messages={conversation.waiting}
        takes={conversation.takes}
        agent={agentNameOf(session.provider, 'The agent')}
        onWithdraw={(id) => void write({ type: 'withdraw_message', id }).catch(report)}
      />
    ),
    [conversation.waiting, conversation.takes, session.provider, write, report]
  )
  const getHistoryEntries = useCallback(
    () => getLatestConversation().entries,
    [getLatestConversation]
  )
  const renderTranscriptRow = useCallback(
    ({ block, key }: { block: Row; key: string }, index: number, arriving: boolean) => (
      <TranscriptRow
        rowKey={key}
        key={key}
        block={block}
        first={index === 0}
        arriving={arriving}
        onError={report}
      />
    ),
    [report]
  )
  return withPermissionReading(
    permissionReading,
    <div
      ref={pane}
      className="chat-view"
      data-testid="chat-view"
      onClickCapture={(event) => {
        const href = (event.target as Element).closest('a')?.getAttribute('href')
        if (isRemoteKey(session.id) && href && /^https?:/i.test(href) && !canOpenRemotePage(href)) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
      onKeyDown={(event) => {
        // The refusal card goes first, like any card the composer raised;
        // a second Escape is the agent's.
        if (event.key === 'Escape' && refusal) {
          event.preventDefault()
          event.stopPropagation()
          dismissRefusal()
          return
        }
        if (event.key === 'Escape' && state === 'working') {
          event.preventDefault()
          takeBack()
        }
      }}
      onDragEnter={(event) => {
        if (closed || !(filesDrag(event.dataTransfer) || pathsDrag(event.dataTransfer))) return
        event.preventDefault()
        dragDepth.current += 1
        setDragging(filesDrag(event.dataTransfer) ? 'files' : 'paths')
      }}
      onDragOver={(event) => {
        if (!(filesDrag(event.dataTransfer) || pathsDrag(event.dataTransfer))) return
        event.preventDefault()
        event.dataTransfer.dropEffect = closed ? 'none' : 'copy'
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (!dragDepth.current) setDragging(null)
      }}
      onDrop={(event) => {
        event.preventDefault()
        dragDepth.current = 0
        setDragging(null)
        if (!closed) drop(event.dataTransfer)
      }}
    >
      {(dragging === 'files' || sessionsOver) && (
        <div className="chat-drop-overlay" role="status">
          <div className="chat-drop-card">
            <DropDrawing kind={sessionsOver ? 'sessions' : 'files'} />
            <p className="chat-drop-eyebrow">{dropCardCopy(sessionsOver).eyebrow}</p>
            <strong>{dropCardCopy(sessionsOver).title}</strong>
            <span>{dropCardCopy(sessionsOver).body}</span>
          </div>
        </div>
      )}
      <div className="chat-transcript">
        <div ref={transcript.scroll} className="chat-scroll">
          <div className="chat-column" role="log" aria-label="Conversation">
            {truncated && <PastTruncated />}
            {head === 'failed' && (
              <PastFailed
                onRetry={() => {
                  // Back to reading: neither the failure nor the empty state
                  // until the new round answers.
                  setPast((now) => pastStep(now, 'retry'))
                  pastReader.current?.retry()
                }}
              />
            )}
            {head === 'empty' && (
              <ViewEmpty
                kind="chat"
                eyebrow="Chat"
                title="Start a conversation"
                text="Ask in plain words, or drop a file to show what you mean. The answer is written here as it comes."
              />
            )}
            {continuedFrom && pastRead && (
              <ContinuedFromCard
                from={providerLabel(continuedFrom.provider)}
                road={continuedFrom.road}
              />
            )}
            {/* Mounted from the start, empty or not: what it gains is told apart
                from what it opened on by the rows it rendered before. */}
            <ChatMarkdownContext.Provider value={session.cwd}>
              <ToolDisclosure.Provider value={disclosure}>
                <QuestionContext.Provider value={questionContextValue}>
                  <ExchangeContext.Provider value={exchanges}>
                    <StretchContext.Provider value={stretchContext}>
                      <CurrentCardContext.Provider value={current}>
                        <TranscriptRows
                          rows={blocks}
                          settled={pastRead}
                          scroll={transcript.scroll}
                          atEnd={!transcript.away}
                          reveal={reveal}
                        >
                          {renderTranscriptRow}
                        </TranscriptRows>
                      </CurrentCardContext.Provider>
                    </StretchContext.Provider>
                  </ExchangeContext.Provider>
                  {tail.length > 0 && (
                    <FormTail>
                      {tail.map((entry) => (
                        <InlineQuestion key={entry.request.id} entry={entry} />
                      ))}
                    </FormTail>
                  )}
                </QuestionContext.Provider>
              </ToolDisclosure.Provider>
            </ChatMarkdownContext.Provider>
            {showMark && <ProviderMark provider={session.provider} />}
            {state === 'ended' && (
              <EndedNotice sessionId={session.id} exitCode={conversation.exitCode} />
            )}
          </div>
        </div>
        {jump.status ? <JumpPill status={jump.status} /> : earlier.loading && <EarlierLoading />}
        {transcript.away &&
          (waitingOn.some(isQuestion) ? (
            // A question arrived while the reader was up the transcript: the
            // card is at its end, inline (PRDCT-4157), so the way down says
            // what waits there, in place of the bare arrow.
            <button
              type="button"
              className="chat-waiting"
              onClick={transcript.jump}
              aria-label="Scroll to the question"
            >
              <QuestionMarkCircleIcon />
              {agentNameOf(session.provider, 'The agent')} asks a question
              <ArrowDownIcon />
            </button>
          ) : (
            <JumpToEnd onClick={transcript.jump} />
          ))}
      </div>
      <div className="chat-composer-wrap">
        {panel === 'resume' && (
          <ResumePicker
            cwd={session.cwd}
            exclude={
              findById(useViewSessionStore.getState().sessions, session.id)?.claudeSessionId ?? null
            }
            onPick={(entry) => void resumeConversation(entry)}
            onClose={() => {
              setPanel(null)
              textarea.current?.focus()
            }}
          />
        )}
        {panel === 'mcp' && (
          <McpPanel
            sessionId={session.id}
            onClose={() => {
              setPanel(null)
              textarea.current?.focus()
            }}
          />
        )}
        {panel === 'plugin' && (
          <PluginPanel
            sessionId={session.id}
            onClose={() => {
              setPanel(null)
              textarea.current?.focus()
            }}
          />
        )}
        {providerSwitch.state && (
          <ProviderSwitch
            from={providerLabel(session.provider)}
            target={providerSwitch.state.target}
            plan={providerSwitch.state.plan}
            landing={providerSwitch.state.landing}
            noteOffered={providerSwitch.state.noteOffered}
            noteAgent={noteAgentName(conversation.model, session.provider)}
            working={midTurn(state)}
            busy={providerSwitch.state.busy}
            error={providerSwitch.state.error}
            onContinue={(options) => void providerSwitch.confirm(options)}
            onClose={() => {
              providerSwitch.cancel()
              textarea.current?.focus()
            }}
          />
        )}
        <PromptDock
          // Only /resume hides the dock; MCP and plugin panels keep pending
          // prompts in sight. A server's session answers in this same dock, by
          // the server's own request key (server-requests.ts).
          // A question is answered where the agent asked it, inline in the
          // transcript (InlineQuestion); the dock keeps what it always held
          // best, a tool to allow, in reach above the composer.
          requests={panel === 'resume' ? [] : waitingOn.filter((r) => !isQuestion(r))}
          remote={isRemoteKey(session.id)}
          agent={agentNameOf(session.provider)}
          busy={(id) => !ready || state === 'ended' || pending.includes(id)}
          onAnswer={(id, optionId, answers) => void answer(id, optionId, answers)}
        />
        {refusal && (
          <DropRefusal
            refusal={refusal}
            server={serverName}
            onClose={() => {
              dismissRefusal()
              textarea.current?.focus()
            }}
          />
        )}
        <ChatComposerForm
          sessionId={session.id}
          provider={session.provider}
          visible={visible}
          closed={closed}
          state={state}
          sending={sending}
          filesBlocked={filesBlocked}
          hostPanels={hostPanels}
          entries={getHistoryEntries}
          permissionMode={conversation.permissionMode}
          textarea={textarea}
          dragging={dragging}
          attachments={attachments}
          preparations={preparations}
          imagesSupported={imagesSupported}
          changeAttachments={changeAttachments}
          withdraw={withdraw}
          onDraftChange={onDraftChange}
          addFiles={addFiles}
          onSend={stableSend}
          onInterrupt={interrupt}
          switchMode={switchMode}
          onOpenPanel={openPanel}
          waitingSlot={waitingSlot}
        />
        <div className="chat-composer-footer">
          <span className="chat-composer-hint">
            <button
              type="button"
              className="chat-composer-tool"
              aria-label="Add files"
              title="Add files"
              disabled={closed}
              onClick={() =>
                void window.electronAPI.sessionsFiles
                  .pick()
                  .then((paths) => addFiles(paths))
                  .catch(report)
              }
            >
              <PaperClipIcon />
            </button>
            <ContextMeter
              variant="chat"
              used={status.contextUsed}
              window={
                status.contextWindow ??
                // Named by a turn's result; until one has come, the model says it.
                claudeContextWindow(conversation.model)
              }
            />
            <GoalChip variant="chat" goal={status.goal} />
          </span>
          <div className="chat-composer-controls">
            {conversation.permissionMode && (
              <PermissionModeMenu
                mode={conversation.permissionMode.mode}
                modes={conversation.permissionMode.modes}
                disabled={closed}
                onSelect={switchMode}
              />
            )}
            <ModelMenu
              sessionId={session.id}
              model={conversation.pendingModel ?? conversation.model}
              pending={conversation.pendingModel !== null}
              disabled={closed}
              onSelect={(id) => {
                // Shown the instant it is picked (PRDCT-4273); the provider's
                // answer confirms it or, refusing, reverts the chip.
                dispatch({ pickModel: id })
                void write({ type: 'set_model', model: id }).catch(report)
              }}
              provider={session.provider}
              adapterId={session.adapterId}
              cwd={session.cwd}
              onSwitchProvider={isRemoteKey(session.id) ? undefined : providerSwitch.begin}
            />
            <ConnectionChip sessionId={session.id} />
            <EffortMenu
              sessionId={session.id}
              model={conversation.pendingModel ?? conversation.model}
              effort={conversation.effort}
              disabled={closed}
              onSelect={(id) => void write({ type: 'set_effort', effort: id }).catch(report)}
            />
          </div>
        </div>
        <WorkCards
          agents={work}
          logs={subagents}
          // A right-click stops this one card's work and nothing else
          // (PRDCT-5692): Escape and Interrupt leave it running.
          stopOf={workStopFor(session.provider)}
          onStop={(agent) => {
            if (agent.taskId) void write({ type: 'stop_task', taskId: agent.taskId }).catch(report)
          }}
          // A relaunch asks for Claude's Agent tool on a Claude model: only an
          // agent that tool started (a pane remounted since never saw the call,
          // hence the session's provider) can be launched again that way.
          canRelaunch={(agent) => agent.fromAgentTool || session.provider === 'claude'}
          onRelaunch={(agent, alias) => {
            if (!agent.taskId) return
            // Stopped first, then asked for again: the conversation made the
            // agent, and it alone holds the prompt it was given.
            void write({ type: 'stop_task', taskId: agent.taskId })
              .then(() => write({ type: 'user_message', text: relaunchRequest(agent, alias) }))
              .catch(report)
          }}
        />
      </div>
    </div>
  )
}

/**
 * Why the conversation stopped, and the way on. The CLI ends its process
 * right after an "out of credits" reply (ADR 0002): that end is the account's,
 * not the session's, so the notice names the account and the move — made
 * already in automatic mode, one click away in propose mode, or nowhere to
 * go — and never reads as a crash. Any other end is the plain exit.
 */
export function EndedNotice({
  sessionId,
  exitCode
}: {
  sessionId: string
  exitCode?: number
}): React.JSX.Element {
  const host = useViewSessionStore((s) => findById(s.sessions, sessionId))
  const limit = !!host?.limitReported
  const proposal = host?.accountProposal ?? null
  const rungs = proposal?.rungs ?? []
  const first = rungs[0]
  // "Work is out on Fable, back in 2d 5h.": the account, the cap, the return.
  const sentence = useLimitSentence(host)
  // A chat on a Clave server draws its own state, Resume included, and keeps
  // drawing it while its own Resume runs (so its failure, if any, is kept);
  // the credit states below stay the shell's words (PRDCT-4191, round 5).
  if (isRemoteKey(sessionId) && !limit)
    return (
      <ServerEnded sessionId={sessionId} exitCode={exitCode} moving={host?.restarting === true} />
    )
  if (host?.restarting) {
    return (
      <div className="chat-notice" role="status" data-chat-ended="moving">
        {first ? `Moving to ${first.label}…` : 'Moving to another account…'}
      </div>
    )
  }
  if (limit && rungs.length > 0) {
    // The rungs in order (PRDCT-4302): another account resumes the
    // conversation there with the rejected message sent again; another
    // provider reconstructs it. A dead process takes no model, so the model
    // rung is never here.
    return (
      <div className="chat-notice" role="status" data-chat-ended="limit">
        {sentence}
        {rungs.map((rung) => (
          <button
            key={`${rung.kind}:${rung.label}`}
            type="button"
            className="chat-notice-action"
            onClick={() => void acceptRung(sessionId, rung)}
            {...(rung.kind === 'account'
              ? { 'data-chat-continue-on': rung.accountId }
              : rung.kind === 'model'
                ? { 'data-chat-continue-model': rung.model }
                : { 'data-chat-continue-provider': rung.adapterId })}
          >
            {' '}
            Continue on {rung.label}
          </button>
        ))}
      </div>
    )
  }
  if (limit) {
    // A server tab never has a proposal (this Mac's policy skips it): the
    // server's other accounts are on the account chip, not in this Mac's
    // Settings (PRDCT-4328).
    return (
      <div className="chat-notice" role="status" data-chat-ended="limit">
        {sentence}{' '}
        {isRemoteKey(sessionId)
          ? 'Pick another account of this server from the account chip to continue.'
          : 'No other account has headroom: add one in Settings → Accounts to continue.'}
      </div>
    )
  }
  return (
    <div className="chat-notice" role="status" data-chat-ended="exit">
      Session ended
      {exitCode !== undefined ? ` (exit ${exitCode})` : ''}
    </div>
  )
}
