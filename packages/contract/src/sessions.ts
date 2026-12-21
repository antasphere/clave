/**
 * The sessions domain of the wire contract: the session record, what a view
 * writes to a session, what a session streams back, and the commands and
 * queries that reach them.
 *
 * Ported field by field from `src/shared/session-model.ts` (zod), which stays
 * the renderer's copy until a lane moves the renderer onto this one. The two
 * must agree: `session-model.test.ts` holds the zod side, `sessions.test.ts`
 * here holds this one, and a change to one event is a change to both files.
 */
import { Schema } from 'effect'
import { INPUT_KINDS } from './input-kinds'
import { SessionPosition } from './session-position'
import { Command, Query } from '@structure-ai/cqrs'
import { CapabilityUnavailable } from './errors'
import { LaunchProfileView } from './settings/launch-profiles'
import { WorkAssignment, WorkChange, WorkChangeRefused, WorkRename, WorkUpdate } from './work'
import { TabProjects } from './tab-projects'

export const AgentState = Schema.Literal('idle', 'working', 'blocked', 'done', 'ended')
export type AgentState = typeof AgentState.Type
export const Transport = Schema.Literal('pty', 'events')
export type Transport = typeof Transport.Type

export const Session = Schema.Struct({
  id: Schema.NonEmptyString,
  provider: Schema.NonEmptyString,
  transport: Transport,
  cwd: Schema.String,
  windowKey: Schema.String,
  groupId: Schema.optional(Schema.String),
  /** The current persisted workspace stamp, when the session's record has one. */
  workspaceId: Schema.optional(Schema.String),
  state: AgentState,
  createdAt: Schema.Number,
  adapterId: Schema.NonEmptyString,
  title: Schema.String,
  /** The view this session is read in, `<pluginId>/<viewId>`. Absent means
   *  the host picks the first view that renders this transport. */
  viewId: Schema.optional(Schema.NonEmptyString),
  /** Which process under this id this is: 1 at the first spawn, one more at
   *  every spawn under the same id since the host started (a Resume, a move
   *  to another account). A `state_change` carries the run it belongs to, so
   *  a pane that hears an `ended` of run 1 after the `idle` of run 2 knows it
   *  for the old process's word (PRDCT-4191). Absent on a host before this
   *  field and on a stopped record, which runs nothing. */
  run: Schema.optional(Schema.Number),
  /** When a turn last came to rest under this id, on the host's clock
   *  (`finishesTurn`, PRDCT-5397): a client compares it with the value it last
   *  read from the same host, never with its own clock, and marks the tab
   *  unread when it changed, a whole turn having run while it was away.
   *  Absent until a turn has ended since the host started. */
  turnEndedAt: Schema.optional(Schema.Number)
})
export type Session = typeof Session.Type

// ── Attachments (src/shared/attachments.ts) ──

export const MAX_ATTACHMENTS = 10

const AttachmentLabel = Schema.optional(
  Schema.String.pipe(Schema.minLength(1), Schema.maxLength(32))
)
export const FileAttachment = Schema.Struct({
  id: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(128)),
  /** `Image #1`, `File #2`: the record's name in the message text, `[Image #1]`. */
  label: AttachmentLabel,
  path: Schema.String.pipe(
    Schema.minLength(1),
    Schema.maxLength(4096),
    Schema.filter((value) => !value.includes('\0'), { message: () => 'a path holds no NUL byte' })
  ),
  name: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(255)),
  mimeType: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(128)),
  size: Schema.NonNegativeInt,
  delivery: Schema.Literal('reference', 'image', 'folder'),
  /** A folder's top-level item count; folders only. */
  entries: Schema.optional(Schema.NonNegativeInt)
})
export type FileAttachment = typeof FileAttachment.Type
/** Another Clave tab dragged onto the composer: delivered to the agent as a
 *  line it can act on with the Clave tools, never as a file. */
export const SessionAttachment = Schema.Struct({
  id: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(128)),
  label: AttachmentLabel,
  delivery: Schema.Literal('session'),
  sessionId: Schema.String.pipe(Schema.pattern(/^[a-zA-Z0-9_-]{1,128}$/)),
  name: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(255)),
  agent: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(64)),
  cwd: Schema.String.pipe(Schema.maxLength(4096)),
  /** The machine the tab runs on, by name, when it is not the receiving tab's. */
  machine: Schema.optional(Schema.String.pipe(Schema.minLength(1), Schema.maxLength(128))),
  /** False when the receiving agent's Clave tools cannot reach the tab. */
  reachable: Schema.optional(Schema.Literal(false))
})
export type SessionAttachment = typeof SessionAttachment.Type
export const MAX_GROUP_SESSIONS = 100
/** A sidebar group dragged onto the composer (PRDCT-5032): its id, the
 *  `groupId` the Clave tools take, its name and its tabs as they stood. */
export const GroupAttachment = Schema.Struct({
  id: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(128)),
  label: AttachmentLabel,
  delivery: Schema.Literal('group'),
  groupId: Schema.String.pipe(Schema.pattern(/^[a-zA-Z0-9_-]{1,128}$/)),
  name: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(255)),
  sessions: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String.pipe(Schema.pattern(/^[a-zA-Z0-9_-]{1,128}$/)),
      name: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(255)),
      agent: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(64))
    })
  ).pipe(Schema.maxItems(MAX_GROUP_SESSIONS)),
  machine: Schema.optional(Schema.String.pipe(Schema.minLength(1), Schema.maxLength(128))),
  reachable: Schema.optional(Schema.Literal(false))
})
export type GroupAttachment = typeof GroupAttachment.Type
export const Attachment = Schema.Union(FileAttachment, SessionAttachment, GroupAttachment)
export type Attachment = typeof Attachment.Type
export const Attachments = Schema.Array(Attachment).pipe(Schema.maxItems(MAX_ATTACHMENTS))

/** An image as the provider receives it, base64; main's own, never a renderer's. */
export const ProviderImage = Schema.Struct({
  name: Schema.String,
  mimeType: Schema.String,
  data: Schema.String
})
export type ProviderImage = typeof ProviderImage.Type

// ── What a view writes ──

/**
 * The id a client mints for a message it sends (the mobile wave, lane B;
 * decision 10 of the spec): 8 to 64 characters of letters, digits, dot,
 * underscore, colon and dash. A second write with the same id on the same
 * session answers the first write's outcome and writes nothing
 * (`packages/server/src/sessions/writes.ts`), and the event the message
 * becomes carries the id into the history, which is what rebuilds the
 * server's ledger after a restart and what `GetSessionWriteStatus` reads.
 */
export const ClientMessageId = Schema.String.pipe(
  Schema.minLength(8),
  Schema.maxLength(64),
  Schema.pattern(/^[A-Za-z0-9._:-]+$/, { message: () => 'Invalid client message id' })
)
export type ClientMessageId = typeof ClientMessageId.Type
export const UserMessage = Schema.Struct({
  type: Schema.Literal('user_message'),
  text: Schema.String,
  /** The files the reader attached, as the transcript shows them: never bytes. */
  attachments: Schema.optional(Attachments),
  parent: Schema.optional(Schema.String),
  /** The form this message carries the answers of (the request's provider
   *  id, PRDCT-4157): the person's Approve or Skip on a hosted form, written
   *  to the agent as their next message so an idle agent wakes with the
   *  answers. A view draws the form's record row for it, never a bubble. */
  form: Schema.optional(Schema.String),
  /** The id the sending client minted, when it minted one. */
  clientMessageId: Schema.optional(ClientMessageId)
})
export type UserMessage = typeof UserMessage.Type
export const PreparedPrompt = Schema.Struct({
  text: Schema.String,
  images: Schema.Array(ProviderImage)
})
export type PreparedPrompt = typeof PreparedPrompt.Type
export const UserMessageInput = Schema.Struct({
  ...UserMessage.fields,
  prepared: Schema.optional(PreparedPrompt)
})
export type UserMessageInput = typeof UserMessageInput.Type
export const PermissionResponse = Schema.Struct({
  type: Schema.Literal('permission_response'),
  id: Schema.String,
  optionId: Schema.String,
  /** A request carrying `questions`: the question's key → the chosen label(s)
   *  or the reader's own words; a hosted multi-select answers with the labels
   *  as an array, a provider's own question with one string. */
  answers: Schema.optional(
    Schema.Record({
      key: Schema.String,
      value: Schema.Union(Schema.String, Schema.Array(Schema.String))
    })
  )
})
/** What the person typed into a form still open (PRDCT-4210), written by the
 *  card as the fields change, debounced: the form's draft takes it, so the
 *  agent's read and its own submit see the person's values. `id` is the
 *  form's provider id; an emptied field is `''`. Never published back to the
 *  views as the agent's fill; never reaches a provider. */
export const PermissionDraft = Schema.Struct({
  type: Schema.Literal('permission_draft'),
  id: Schema.String,
  answers: Schema.Record({
    key: Schema.String,
    value: Schema.Union(Schema.String, Schema.Array(Schema.String))
  })
})
export const Interrupt = Schema.Struct({ type: Schema.Literal('interrupt') })
export const SetModel = Schema.Struct({
  type: Schema.Literal('set_model'),
  model: Schema.NullOr(Schema.String),
  /** Whether the pick becomes the next chat's default; absent means yes (PRDCT-4302). */
  remember: Schema.optional(Schema.Boolean)
})
export type SetModel = typeof SetModel.Type
/** A level as a provider spells it: a short lowercase word (src/shared/effort.ts). */
export const Effort = Schema.String.pipe(
  Schema.pattern(/^[a-z][a-z0-9_-]{0,31}$/, { message: () => 'Invalid reasoning effort' })
)
export const SetEffort = Schema.Struct({ type: Schema.Literal('set_effort'), effort: Effort })
export type SetEffort = typeof SetEffort.Type
export const SetPermissionMode = Schema.Struct({
  type: Schema.Literal('set_permission_mode'),
  mode: Schema.String
})
export const StopTask = Schema.Struct({
  type: Schema.Literal('stop_task'),
  taskId: Schema.NonEmptyString
})
/** Take back a message that still waits for the agent (PRDCT-4566), by the id
 *  its `waiting_messages` entry carries: it is never sent. Mirrors
 *  `session-model.ts`. */
export const WithdrawMessage = Schema.Struct({
  type: Schema.Literal('withdraw_message'),
  id: Schema.NonEmptyString
})
export const SessionInput = Schema.Union(
  UserMessageInput,
  PermissionResponse,
  PermissionDraft,
  Interrupt,
  SetModel,
  SetEffort,
  SetPermissionMode,
  StopTask,
  WithdrawMessage
)
export type SessionInput = typeof SessionInput.Type

/** What reaches a session over the wire: a typed input, or raw bytes for a
 *  terminal, base64 on the wire and `Uint8Array` in memory. The one input the
 *  wire does not carry is a `prepared` prompt: that field is the host's to
 *  build from attachment records, never a caller's to supply, so it is not in
 *  the wire's own union and the boundary drops it from a write that carries
 *  it (a struct ignores what it does not declare). */
export const SessionBytes = Schema.Struct({
  type: Schema.Literal('bytes'),
  data: Schema.Uint8ArrayFromBase64
})
export const SessionWireInput = Schema.Union(
  UserMessage,
  PermissionResponse,
  PermissionDraft,
  Interrupt,
  SetModel,
  SetEffort,
  SetPermissionMode,
  StopTask,
  WithdrawMessage
)
export type SessionWireInput = typeof SessionWireInput.Type
export const SessionWrite = Schema.Union(SessionWireInput, SessionBytes)
export type SessionWrite = typeof SessionWrite.Type

// ── What a provider offers ──

export const PermissionModeOption = Schema.Struct({ id: Schema.String, label: Schema.String })
export type PermissionModeOption = typeof PermissionModeOption.Type
export const InputKind = Schema.Literal(...INPUT_KINDS)
export const AgentQuestion = Schema.Struct({
  /** Stable answer key; older providers without IDs use the question text. */
  id: Schema.optional(Schema.NonEmptyString),
  question: Schema.String,
  header: Schema.optional(Schema.String),
  options: Schema.Array(
    Schema.Struct({ label: Schema.String, description: Schema.optional(Schema.String) })
  ),
  multiSelect: Schema.optional(Schema.Boolean),
  /** A hosted choice closed to its options (PRDCT-4322): no own words. */
  optionsOnly: Schema.optional(Schema.Boolean),
  /** A hosted input request's question (clave_request_input, PRDCT-4157):
   *  the kind of value asked for, and the field's own words. Absent on a
   *  provider's native question, which is a choice among its options. The
   *  one rule for whether an answer fits is `input-kinds.ts`. */
  kind: Schema.optional(InputKind),
  hint: Schema.optional(Schema.String),
  placeholder: Schema.optional(Schema.String),
  default: Schema.optional(Schema.String),
  optional: Schema.optional(Schema.Boolean),
  /** A `link` question: the address to open, and the words on the button
   *  that says the reader is back. */
  url: Schema.optional(Schema.String),
  confirm: Schema.optional(Schema.String),
  /** A `number` question's bounds. */
  min: Schema.optional(Schema.Number),
  max: Schema.optional(Schema.Number)
})
export type AgentQuestion = typeof AgentQuestion.Type
export const EffortOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  hint: Schema.optional(Schema.String)
})
export type EffortOption = typeof EffortOption.Type
export const ModelOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  hint: Schema.optional(Schema.String),
  resolved: Schema.optional(Schema.String),
  efforts: Schema.optional(Schema.Array(EffortOption)),
  defaultEffort: Schema.optional(Schema.String)
})
export type ModelOption = typeof ModelOption.Type
export const CommandOption = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  insert: Schema.String
})
export type CommandOption = typeof CommandOption.Type
/** One control request a view may send a live session's provider, the zod
 *  `SessionControlSchema` on the wire. The set is closed on purpose: the
 *  provider's control channel also changes the permission mode and the like,
 *  and none of that may pass here. */
export const SessionControl = Schema.Union(
  Schema.Struct({ type: Schema.Literal('mcp_status') }),
  Schema.Struct({
    type: Schema.Literal('mcp_toggle'),
    server: Schema.NonEmptyString,
    enabled: Schema.Boolean
  }),
  Schema.Struct({ type: Schema.Literal('mcp_reconnect'), server: Schema.NonEmptyString }),
  Schema.Struct({ type: Schema.Literal('mcp_authenticate'), server: Schema.NonEmptyString }),
  Schema.Struct({ type: Schema.Literal('mcp_clear_auth'), server: Schema.NonEmptyString }),
  Schema.Struct({ type: Schema.Literal('reload_plugins') })
)
export type SessionControl = typeof SessionControl.Type
/** The provider's answer to a control request, as it gave it. */
export const SessionControlResult = Schema.Record({ key: Schema.String, value: Schema.Unknown })
export type SessionControlResult = typeof SessionControlResult.Type
export const BackgroundTask = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literal('shell', 'agent', 'other'),
  description: Schema.String,
  command: Schema.optional(Schema.String),
  toolUseId: Schema.optional(Schema.String),
  startedAt: Schema.Number,
  outputFile: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String)
})
export type BackgroundTask = typeof BackgroundTask.Type
/** A message written to the session that the agent has not taken yet
 *  (PRDCT-4566): the adapter's id for it, the text as written, its files,
 *  and the id its sending client minted, when it minted one: the server's
 *  write ledger reads it to keep such a message `pending` until the agent
 *  takes it, and to record it `rejected` when it is handed back. */
export const WaitingMessage = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  attachments: Schema.optional(Attachments),
  clientMessageId: Schema.optional(ClientMessageId)
})
export type WaitingMessage = typeof WaitingMessage.Type

// ── What a session streams ──

export const SessionEvent = Schema.Union(
  UserMessage,
  Schema.Struct({
    type: Schema.Literal('assistant_text'),
    delta: Schema.String,
    final: Schema.Boolean,
    parent: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    type: Schema.Literal('tool_call'),
    id: Schema.String,
    name: Schema.String,
    input: Schema.Unknown,
    parent: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    type: Schema.Literal('tool_result'),
    id: Schema.String,
    output: Schema.Unknown,
    error: Schema.optional(Schema.Boolean),
    parent: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    type: Schema.Literal('permission_request'),
    id: Schema.String,
    description: Schema.String,
    options: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
    toolName: Schema.optional(Schema.String),
    input: Schema.optional(Schema.Unknown),
    detail: Schema.optional(Schema.String),
    questions: Schema.optional(Schema.Array(AgentQuestion))
  }),
  Schema.Struct({
    type: Schema.Literal('state_change'),
    state: AgentState,
    /** The run of the process whose state this is (`Session.run`); absent
     *  from an adapter's own frame, stamped by the host that publishes it. */
    run: Schema.optional(Schema.Number)
  }),
  Schema.Struct({
    type: Schema.Literal('session_meta'),
    model: Schema.NullOr(Schema.String),
    providerSessionId: Schema.NullOr(Schema.String)
  }),
  Schema.Struct({ type: Schema.Literal('effort'), effort: Schema.NullOr(Schema.String) }),
  /** `notice`: the latest of its kind replaces the one before under the same
   *  name (an OpenCode chat's retry, PRDCT-4427). `quiet`: nothing failed, a
   *  plain fact of the turn (another tab's message left unsent, PRDCT-4566),
   *  drawn as a quiet line of the conversation; a view that does not know the
   *  flag still draws the words. Mirrors `session-model.ts`. */
  Schema.Struct({
    type: Schema.Literal('error'),
    message: Schema.String,
    fatal: Schema.Boolean,
    notice: Schema.optional(Schema.String),
    quiet: Schema.optional(Schema.Boolean)
  }),
  Schema.Struct({ type: Schema.Literal('turn_interrupted') }),
  Schema.Struct({ type: Schema.Literal('permission_withdrawn'), id: Schema.String }),
  /** A hosted form's answers changed under the card (PRDCT-4157): the agent
   *  set fields from what the person said (`clave_input_set`), or the form
   *  was approved and `sent` carries every answer to the views that did not
   *  send them. `answers` is the patch, by the question's key. */
  Schema.Struct({
    type: Schema.Literal('permission_updated'),
    id: Schema.String,
    answers: Schema.Record({
      key: Schema.String,
      value: Schema.Union(Schema.String, Schema.Array(Schema.String))
    }),
    sent: Schema.optional(Schema.Boolean),
    /** The fields are what the person typed (PRDCT-4210), handed to a view
     *  that subscribes late so its card starts from them: never the agent's
     *  fill, so nothing lands, flashes or says it was filled in. */
    typed: Schema.optional(Schema.Boolean),
    /** The agent's word under a field it could not fill, by the question's key. */
    notes: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.String }))
  }),
  /** What a permission request does, read where the session runs
   *  (PRDCT-4331): the level, the plain sentence, whether it matches the
   *  person's ask, or why no sentence came. Keyed by the request's id. */
  Schema.Struct({
    type: Schema.Literal('permission_explained'),
    id: Schema.String,
    level: Schema.optional(Schema.Literal('reads', 'project', 'outside', 'irreversible')),
    sentence: Schema.optional(Schema.String),
    asked: Schema.optional(Schema.Literal('yes', 'no', 'unclear')),
    failed: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    type: Schema.Literal('context_usage'),
    used: Schema.Number,
    window: Schema.NullOr(Schema.Number),
    parent: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    type: Schema.Literal('subagent_model'),
    parent: Schema.String,
    model: Schema.String
  }),
  Schema.Struct({
    type: Schema.Literal('permission_mode'),
    mode: Schema.String,
    modes: Schema.Array(PermissionModeOption)
  }),
  Schema.Struct({ type: Schema.Literal('background_tasks'), tasks: Schema.Array(BackgroundTask) }),
  Schema.Struct({
    type: Schema.Literal('provider_event'),
    provider: Schema.String,
    payload: Schema.Unknown
  }),
  /** The messages the agent has not taken yet (PRDCT-4566), whole each time
   *  the list changes; a taken one is then a `user_message` of its own.
   *  `takes`: after the running turn (`turn`) or at the next step (`step`).
   *  `returned`: the ones that just left it unsent, for the composer. Mirrors
   *  `session-model.ts`. */
  Schema.Struct({
    type: Schema.Literal('waiting_messages'),
    messages: Schema.Array(WaitingMessage),
    takes: Schema.Literal('turn', 'step'),
    returned: Schema.optional(
      Schema.Struct({
        why: Schema.Literal('withdrawn', 'stopped', 'ended', 'refused'),
        messages: Schema.Array(WaitingMessage)
      })
    )
  }),
  /** The calls the conversation's own turn is still waiting on, as the host
   *  holds them (PRDCT-5397): told whole to a view that subscribes, never
   *  part of the transcript, so a view whose connection dropped, or that
   *  opens while a subagent runs, draws the work the turn waits on as it is.
   *  Mirrors `session-model.ts`. */
  Schema.Struct({
    type: Schema.Literal('open_calls'),
    /** The host's clock when it told them: a view reads the calls' times as
     *  ages at that moment, never against its own clock. */
    now: Schema.Number,
    calls: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        input: Schema.Unknown,
        startedAt: Schema.Number,
        lastActiveAt: Schema.Number,
        toolCount: Schema.Number,
        contextUsed: Schema.NullOr(Schema.Number),
        model: Schema.NullOr(Schema.String)
      })
    )
  }),
  /** The goal the session works on by itself, turn after turn (PRDCT-6853),
   *  as the agent last said it, or null once it has none. Told whole at each
   *  change. Mirrors `session-model.ts`. */
  Schema.Struct({
    type: Schema.Literal('goal'),
    goal: Schema.NullOr(
      Schema.Struct({
        objective: Schema.String,
        status: Schema.Literal('active', 'paused', 'blocked', 'complete', 'limited', 'stopped')
      })
    )
  })
)
export type SessionEvent = typeof SessionEvent.Type

/** One frame of a session's stream: terminal bytes (base64 on the wire,
 *  `Uint8Array` in memory) or one typed event. */
export const SessionStream = Schema.Union(
  Schema.Struct({ kind: Schema.Literal('pty'), data: Schema.Uint8ArrayFromBase64 }),
  Schema.Struct({
    kind: Schema.Literal('event'),
    event: SessionEvent,
    position: Schema.optional(SessionPosition)
  })
)
export type SessionStream = typeof SessionStream.Type
export type SessionStreamEncoded = typeof SessionStream.Encoded

export const HistoryItem = Schema.Struct({
  event: SessionEvent,
  at: Schema.optional(Schema.Number)
})
export type HistoryItem = typeof HistoryItem.Type
export const HistoryPage = Schema.Struct({
  items: Schema.Array(HistoryItem),
  before: Schema.NullOr(Schema.Number)
})
export type HistoryPage = typeof HistoryPage.Type

// ── Starting and stopping ──

/** Who owns a session that is not a tab of its own, as the shell records it
 *  (`src/shared/session-link.ts`): a group's terminal, a pane's attached web
 *  view, a toolbar command. */
export const SessionLink = Schema.Union(
  Schema.Struct({
    kind: Schema.Literal('group-terminal'),
    groupId: Schema.String,
    terminalId: Schema.String
  }),
  Schema.Struct({ kind: Schema.Literal('session-view'), ownerId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('toolbar'), key: Schema.String }),
  /** A routine's run (ADR 0004): never a sidebar row, the server's to run and to stop. */
  Schema.Struct({
    kind: Schema.Literal('routine'),
    routineKey: Schema.String,
    runId: Schema.String
  })
)
export type SessionLink = typeof SessionLink.Type

/**
 * What a client asks a session to start with: the preload's `spawnSession`
 * options, field by field, every one optional. A field the shell adds for
 * itself (a restart's resend) is not here: the wire never carries it.
 */
export const SpawnOptions = Schema.Struct({
  dangerousMode: Schema.optional(Schema.Boolean),
  model: Schema.optional(Schema.String),
  claudeMode: Schema.optional(Schema.Boolean),
  antigravityMode: Schema.optional(Schema.Boolean),
  codexMode: Schema.optional(Schema.Boolean),
  piMode: Schema.optional(Schema.Boolean),
  opencodeMode: Schema.optional(Schema.Boolean),
  vibeMode: Schema.optional(Schema.Boolean),
  claudeAgentsMode: Schema.optional(Schema.Boolean),
  resumeSessionId: Schema.optional(Schema.String),
  claudeSessionId: Schema.optional(Schema.String),
  piSessionId: Schema.optional(Schema.String),
  launchProfileId: Schema.optional(Schema.String),
  /** The definition named by launchProfileId in the asking Mac's list. The
   * server runs it as given and stores none. Absent, the server resolves the
   * id against its own built-ins and list as before. */
  launchProfile: Schema.optional(LaunchProfileView),
  piProvider: Schema.optional(Schema.String),
  /** A level as Pi spells it (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`). */
  piThinking: Schema.optional(Schema.String),
  initialCommand: Schema.optional(Schema.String),
  autoExecute: Schema.optional(Schema.Boolean),
  initialPrompt: Schema.optional(Schema.String),
  // ── ADR 0004: what a routine run declares beyond a tab's launch ──
  /** Claude's reasoning effort to start on (`--effort`); a chat defaults to the last picked. */
  effort: Schema.optional(Schema.String),
  /** The permission rung a session without `dangerousMode` starts on, by the
   *  CLI's own name: Claude's `--permission-mode` values (`auto` and `dontAsk`
   *  joined so a Resume brings a chat back in the mode it was running,
   *  PRDCT-4191), Codex's sandbox names (`workspace-write`, …), Antigravity's
   *  modes (`accept-edits`, …), Vibe's approval policies (`smart-approve`,
   *  …): the harness table (`shared/harness.ts`) owns
   *  the ladders, and the spawn validates the rung against the harness it
   *  launches (PRDCT-4424; until 11 November 2026 the five Claude names were
   *  the whole list and every other rung was refused on the wire). */
  permissionMode: Schema.optional(Schema.String.pipe(Schema.maxLength(64))),
  /** A Claude Code plugin folder loaded for this session alone (`--plugin-dir`). */
  pluginDir: Schema.optional(Schema.String),
  /** One paragraph appended to Claude's system prompt (`--append-system-prompt`). */
  appendSystemPrompt: Schema.optional(Schema.String),
  /** The writing style the tab starts with (PRDCT-5166): a style of the
   *  machine by its id or its exact name, or `none`. Absent, the machine's
   *  default at a first launch and the record's own for a tab launched again
   *  (`src/shared/writing-styles.ts`). */
  writingStyle: Schema.optional(Schema.String.pipe(Schema.maxLength(64))),
  tmuxMode: Schema.optional(Schema.Boolean),
  adoptTmuxName: Schema.optional(Schema.String),
  adoptSessionId: Schema.optional(Schema.String),
  configDir: Schema.optional(Schema.String),
  claudeProfileId: Schema.optional(Schema.String),
  claudeProfileLabel: Schema.optional(Schema.String),
  codexAccountId: Schema.optional(Schema.String),
  codexAccountLabel: Schema.optional(Schema.String),
  workspaceId: Schema.optional(Schema.String),
  link: Schema.optional(SessionLink),
  /** The caller when `clave_open_session` uses `attachToParent: true`:
   *  folds the tab under its parent and restores the messaging link at boot.
   *  Absent for separate tabs, including agent opens without attachment. */
  spawnedBy: Schema.optional(Schema.String),
  /** The tab whose agent opened this one through `clave_open_session`,
   *  whether or not it is nested under it (PRDCT-4192): what "parent" and the
   *  reach rule read once the host's memory of the open is gone (a restart).
   *  Always written by an agent's open; absent for a tab a person opened. */
  openedBy: Schema.optional(Schema.String),
  /** Bypass stays reachable to a Claude chat resumed in another mode when
   *  its launch had it (`--allow-dangerously-skip-permissions`), PRDCT-4191. */
  allowDangerous: Schema.optional(Schema.Boolean),
  // Lane C of the harness wave (PRDCT-4496): the stored connection a Pi or OpenCode tab runs on; never its value.
  connectionId: Schema.optional(Schema.String),
  connectionLabel: Schema.optional(Schema.String),
  /** Antigravity's permission setting in the app that asked (Settings →
   *  Harnesses): a default below the profile, never a pick, for a server that
   *  cannot read that app's. */
  permissionDefault: Schema.optional(Schema.String.pipe(Schema.maxLength(64))),
  /** `permissionMode` repeats that setting, for a server older than
   *  `permissionDefault`, which reads the mode alone: not a pick. */
  permissionModeFromSetting: Schema.optional(Schema.Boolean)
})
export type SpawnOptions = typeof SpawnOptions.Type

/** What a started session answers with: the shell's `SessionInfo`, the
 *  record a sidebar tab is made from. */
export const SessionInfo = Schema.Struct({
  id: Schema.NonEmptyString,
  cwd: Schema.String,
  folderName: Schema.String,
  alive: Schema.Boolean,
  claudeSessionId: Schema.NullOr(Schema.String),
  piSessionId: Schema.NullOr(Schema.String),
  launchProfileId: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  piProvider: Schema.optional(Schema.String),
  piThinking: Schema.optional(Schema.String),
  /** The id of the writing style the agent was given (PRDCT-5166); absent
   *  for a tab on none. */
  writingStyle: Schema.optional(Schema.String)
})
export type SessionInfo = typeof SessionInfo.Type

// ── Failures ──

/** No session carries that id on this server. */
export class SessionNotFound extends Schema.TaggedError<SessionNotFound>()('SessionNotFound', {
  id: Schema.String
}) {}

/** The session's provider refused the write, or the shell could not prepare
 *  it (a file an attachment names is gone): the message is the provider's or
 *  the shell's own, and the composer keeps its draft. */
export class SessionWriteRefused extends Schema.TaggedError<SessionWriteRefused>()(
  'SessionWriteRefused',
  { id: Schema.String, message: Schema.String }
) {}

/** The shell could not stop the session: what the kill threw, in its words. */
export class SessionStopFailed extends Schema.TaggedError<SessionStopFailed>()(
  'SessionStopFailed',
  { id: Schema.String, message: Schema.String }
) {}

/** The shell could not start the session: a path that is not there, a
 *  provider that refused, an adapter that is disabled. */
export class SessionStartFailed extends Schema.TaggedError<SessionStartFailed>()(
  'SessionStartFailed',
  { message: Schema.String }
) {}

// ── Commands and queries ──

/** The sessions the server knows, every one or those of one window. A server
 *  that runs no sessions says so rather than answering an empty list a window
 *  would take for "none open". */
export const ListSessions = Query.define('ListSessions', {
  payload: Schema.Struct({ windowKey: Schema.optional(Schema.String) }),
  success: Schema.Array(Session),
  failure: CapabilityUnavailable
})
/** One session by id. */
export const GetSession = Query.define('GetSession', {
  payload: Schema.Struct({ id: Schema.String }),
  success: Session,
  failure: SessionNotFound
})
/**
 * Start a session in `cwd` for the window named by `windowKey` (the asking
 * window is the session's home; a windowless caller passes none and the
 * shell falls back as it does for an agent's launch). A server with no
 * terminal process answers `CapabilityUnavailable`.
 */
export const StartSession = Command.define('StartSession', {
  payload: Schema.Struct({
    cwd: Schema.String,
    windowKey: Schema.optional(Schema.String),
    options: Schema.optional(SpawnOptions)
  }),
  success: SessionInfo,
  failure: Schema.Union(CapabilityUnavailable, SessionStartFailed)
})
/** Stop a session: its process ended, its record released. Idempotent on a
 *  session already gone, as the shell's own kill is. */
export const StopSession = Command.define('StopSession', {
  payload: Schema.Struct({ id: Schema.String }),
  success: Schema.Void,
  failure: Schema.Union(CapabilityUnavailable, SessionStopFailed)
})
/** What a write answers (the mobile wave, lane B): `accepted` with when the
 *  provider took it; `pending` for a message the session holds in its waiting
 *  list, not taken by its agent yet (an OpenCode or a Pi agent at work,
 *  PRDCT-4566: `GET /sessions/writes` then reads `accepted` once the agent
 *  takes it, `rejected` if it is handed back unsent), and for a second write
 *  of a client message id whose first write has not settled yet, which
 *  writes nothing. */
export const WriteAnswer = Schema.Struct({
  status: Schema.Literal('accepted', 'pending'),
  at: Schema.optional(Schema.Number)
})
export type WriteAnswer = typeof WriteAnswer.Type
/** A second write of a client message id whose outcome the server cannot
 *  tell (it stopped between the dispatch and the provider's answer): refused
 *  and written nowhere, so a resend is always a new id and always the
 *  person's. */
export class SessionWriteUnknown extends Schema.TaggedError<SessionWriteUnknown>()(
  'SessionWriteUnknown',
  { id: Schema.String, clientMessageId: Schema.String, message: Schema.String }
) {}
/** Hand a session what a view wrote: a typed input or terminal bytes. A
 *  user message's attachments are prepared by the shell at the write, from
 *  the files they name. A user message carrying a `clientMessageId` is
 *  written once: a second write with an accepted id answers the first
 *  write's result, with a pending one answers pending, with a rejected one
 *  is refused with the recorded reason, with an unknown one is refused as
 *  unknown; none of them writes anything. */
export const WriteSession = Command.define('WriteSession', {
  payload: Schema.Struct({ id: Schema.String, input: SessionWrite }),
  success: Schema.Union(WriteAnswer, Schema.Void),
  failure: Schema.Union(SessionNotFound, SessionWriteRefused, SessionWriteUnknown)
})
/**
 * A terminal's size, from the pane that shows it. The first call starts the
 * process at the pane's real size (the shell defers the spawn until a size
 * is known, so an agent's banner is laid out for the real width), a later
 * one resizes it; a session that is not a terminal takes it and does
 * nothing. A server whose terminal process is missing refuses it with
 * `CapabilityUnavailable`; a size the terminal refused is `SessionWriteRefused`.
 */
export const ResizeSession = Command.define('ResizeSession', {
  payload: Schema.Struct({
    id: Schema.String,
    cols: Schema.Int.pipe(Schema.positive()),
    rows: Schema.Int.pipe(Schema.positive())
  }),
  success: Schema.Void,
  failure: Schema.Union(SessionNotFound, CapabilityUnavailable, SessionWriteRefused)
})
/** The view a session is read in, `<pluginId>/<viewId>`; null hands it back
 *  to the host's default. Answers the record as it stands. */
export const SetSessionView = Command.define('SetSessionView', {
  payload: Schema.Struct({ id: Schema.String, viewId: Schema.NullOr(Schema.NonEmptyString) }),
  success: Session,
  failure: Schema.Union(SessionNotFound, SessionWriteRefused)
})
/** The models the session may switch to; empty when its provider offers none. */
export const GetSessionModels = Query.define('GetSessionModels', {
  payload: Schema.Struct({ id: Schema.String }),
  success: Schema.Array(ModelOption),
  failure: SessionNotFound
})
/** The commands the composer offers under "/"; empty when the provider has none. */
export const GetSessionCommands = Query.define('GetSessionCommands', {
  payload: Schema.Struct({ id: Schema.String }),
  success: Schema.Array(CommandOption),
  failure: SessionNotFound
})
/** Send the session's provider one control request and answer what it
 *  answered. A command, not a query: most of them change state (a server
 *  turned off, a sign-in started, the plugins reloaded). */
export const ControlSession = Command.define('ControlSession', {
  payload: Schema.Struct({ id: Schema.String, request: SessionControl }),
  success: SessionControlResult,
  failure: Schema.Union(SessionNotFound, SessionWriteRefused)
})
/** What the session's adapter takes beyond text. */
export const SessionCapabilities = Schema.Struct({ images: Schema.Boolean })
export type SessionCapabilities = typeof SessionCapabilities.Type
export const GetSessionCapabilities = Query.define('GetSessionCapabilities', {
  payload: Schema.Struct({ id: Schema.String }),
  success: SessionCapabilities,
  failure: SessionNotFound
})
/** A page of a resumed conversation's past, newest first, ending at `before`
 *  (its end when absent), about `limit` events long. A GET carries its
 *  numbers as strings, so they are decoded from strings here. */
export const GetSessionHistory = Query.define('GetSessionHistory', {
  payload: Schema.Struct({
    id: Schema.String,
    before: Schema.optional(Schema.NumberFromString.pipe(Schema.nonNegative(), Schema.int())),
    limit: Schema.optional(Schema.NumberFromString.pipe(Schema.nonNegative(), Schema.int()))
  }),
  success: HistoryPage,
  failure: SessionNotFound
})

// ── Wave 4, lane C: the session records, and a session's release (PRDCT-3376) ──

/**
 * PRDCT-4500: the loopback ports a page names beside its own address: an API
 * its scripts call on another port of the same machine. A window attached to
 * this server reaches a loopback port of the server only when a page of the
 * server names it (its own address, or this list), so the list is what an
 * agent declares to have a second port carried. Sixteen at most.
 */
export const PagePorts = Schema.Array(
  Schema.Number.pipe(Schema.int(), Schema.between(1, 65535))
).pipe(Schema.maxItems(16))
export type PagePorts = typeof PagePorts.Type

/** The page behind a tab's dashboard icon, as the record keeps it. */
export const SessionRecordView = Schema.Struct({
  url: Schema.String,
  title: Schema.optional(Schema.String),
  command: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
  /** PRDCT-4500: the other loopback ports of this machine the page calls (`PagePorts`). */
  ports: Schema.optional(PagePorts)
})
export type SessionRecordView = typeof SessionRecordView.Type

/** Where a restarted tab's conversation came from (PRDCT-4300): the provider
 *  it ran on before the tab changed provider, and how it crossed, converted
 *  into the new provider's own storage or carried as a handoff message. The
 *  first card of the tab reads it; the record keeps it. */
export const ContinuedFrom = Schema.Struct({
  provider: Schema.String,
  road: Schema.Literal('converted', 'handoff')
})
export type ContinuedFrom = typeof ContinuedFrom.Type

/** The limit report a tab's record keeps open (PRDCT-5399): the cap its CLI
 *  reported, as `session.limit_reported` says it, and when it comes back. */
export const RecordLimitReport = Schema.Struct({
  scope: Schema.Union(
    Schema.Literal('shared'),
    Schema.Literal('credits'),
    Schema.Literal('unknown'),
    Schema.Struct({ family: Schema.String })
  ),
  resetsAt: Schema.optional(Schema.Number)
})
export type RecordLimitReport = typeof RecordLimitReport.Type

/**
 * A session's persisted record: what survives a quit and what a window brings
 * a tab back from. The shell's `SessionRecord` (`src/main/sessions/adapters/
 * pty-backend.ts`) field by field, with the two the listing adds: `live`,
 * whether the backing tmux session still runs, and `running`, set only on a
 * record asked for by id whose process this host already runs. A field the
 * schema does not name is DROPPED on the wire, silently: the test beside the
 * shell's type (`src/main/sessions/records-contract.test.ts`) holds the two
 * copies together.
 */
export const SessionRecord = Schema.Struct({
  id: Schema.NonEmptyString,
  adapterId: Schema.optional(Schema.String),
  transport: Schema.optional(Transport),
  tmuxName: Schema.optional(Schema.String),
  claudeSessionId: Schema.optional(Schema.String),
  piSessionId: Schema.optional(Schema.String),
  cwd: Schema.String,
  folderName: Schema.String,
  displayName: Schema.optional(Schema.String),
  userRenamed: Schema.optional(Schema.Boolean),
  claudeMode: Schema.Boolean,
  antigravityMode: Schema.Boolean,
  codexMode: Schema.Boolean,
  piMode: Schema.Boolean,
  /** Optional on the wire: a record from a host before OpenCode has none. */
  opencodeMode: Schema.optional(Schema.Boolean),
  /** Optional on the wire: a record from a host before Mistral Vibe has none. */
  vibeMode: Schema.optional(Schema.Boolean),
  claudeAgentsMode: Schema.Boolean,
  dangerousMode: Schema.Boolean,
  model: Schema.optional(Schema.String),
  launchProfileId: Schema.optional(Schema.String),
  /** What a stopped session's Resume relaunches with. */
  launchProfile: Schema.optional(LaunchProfileView),
  piProvider: Schema.optional(Schema.String),
  piThinking: Schema.optional(Schema.String),
  configDir: Schema.optional(Schema.String),
  claudeProfileId: Schema.optional(Schema.String),
  claudeProfileLabel: Schema.optional(Schema.String),
  codexAccountId: Schema.optional(Schema.String),
  codexAccountLabel: Schema.optional(Schema.String),
  codexThreadId: Schema.optional(Schema.String),
  startedAt: Schema.optional(Schema.Number),
  workspaceId: Schema.optional(Schema.String),
  windowKey: Schema.optional(Schema.String),
  view: Schema.optional(SessionRecordView),
  link: Schema.optional(SessionLink),
  spawnedBy: Schema.optional(Schema.String),
  /** The tab whose agent opened this one, nested or not (PRDCT-4192). */
  openedBy: Schema.optional(Schema.String),
  /** The permission mode the chat was last running in, as the provider
   *  reported it (`bypassPermissions` included), so a Resume brings it back
   *  in that mode and not the one it was launched on (PRDCT-4191). */
  permissionMode: Schema.optional(Schema.String),
  /** The reasoning effort the chat was last running at, the same way. */
  effort: Schema.optional(Schema.String),
  work: Schema.optional(WorkAssignment),
  /** Which projects the tab works on, as Jev last read it (PRDCT-5179). */
  projects: Schema.optional(TabProjects),
  /** The conversation came from another provider (PRDCT-4300). */
  continuedFrom: Schema.optional(ContinuedFrom),
  /** The id of the writing style the tab was opened with (PRDCT-5166);
   *  absent for a tab on no style. */
  writingStyle: Schema.optional(Schema.String),
  /** Lane D (PRDCT-4427): the OpenCode session a chat tab resumes (PRDCT-4427),
   *  the id `opencode --session` takes in a terminal. */
  opencodeSessionId: Schema.optional(Schema.String),
  /** The Antigravity conversation a chat tab resumes, the id
   *  `agy --conversation` takes in a terminal. */
  antigravitySessionId: Schema.optional(Schema.String),
  /** The Vibe session a tab runs, named by Clave at its start: the id
   *  `vibe --session-id` and `vibe --resume` take in a terminal, and the one
   *  its chat loads. */
  vibeSessionId: Schema.optional(Schema.String),
  live: Schema.optional(Schema.Boolean),
  running: Schema.optional(Schema.Boolean),
  // Lane C of the harness wave (PRDCT-4496): the stored connection a Pi or OpenCode tab runs on; never its value.
  connectionId: Schema.optional(Schema.String),
  connectionLabel: Schema.optional(Schema.String),
  /** The Antigravity setting the tab was launched with, a default. */
  permissionDefault: Schema.optional(Schema.String),
  /** PRDCT-4540: the provider the tab's process last sent a request to when
   *  that request was not on its connection (Clave's Pi extension reports
   *  it); absent while it is on it. `connectionId` stays the one its next
   *  start uses. */
  connectionLeftFor: Schema.optional(Schema.String),
  /** PRDCT-5399: the limit report still open on the tab, from its CLI's
   *  report to the first turn its account serves again, so a window that was
   *  away when it was told reads it here. A listing says it on every record,
   *  null when none is open: a record without the key comes from a host that
   *  predates it, and a window keeps what the live events told it. */
  limitReported: Schema.optional(Schema.NullOr(RecordLimitReport)),
  /** PRDCT-5399: the plan the tab's agent last wrote, the same way. */
  planFilePath: Schema.optional(Schema.NullOr(Schema.String))
})
export type SessionRecord = typeof SessionRecord.Type

/**
 * The records a window may bring back: every record whose session this host
 * does not run (a tmux survivor to reattach, a dead record to offer), with
 * `live` said on each; or, with `ids`, those records whatever their window
 * plus the records of the sessions this host runs by those ids, marked
 * `running`. Which of them a WINDOW takes is the shell's rule (its own, plus
 * the orphans for the primary), applied by the caller: the server knows no
 * windows. The ids travel comma-joined, since a query's payload is decoded
 * from the URL and a single repeated key would not read as an array.
 */
export const ListAdoptableRecords = Query.define('ListAdoptableRecords', {
  payload: Schema.Struct({ ids: Schema.optional(Schema.split(',')) }),
  success: Schema.Array(SessionRecord),
  failure: CapabilityUnavailable
})
/** Destroy a surviving session nobody brings back: its tmux session when it
 *  has one, then its record. `key` is the record's file key, the tmux name
 *  or the session id. Nothing happens for a key no record carries. */
export const DiscardSessionRecord = Command.define('DiscardSessionRecord', {
  payload: Schema.Struct({ key: Schema.NonEmptyString }),
  success: Schema.Void,
  failure: CapabilityUnavailable
})

/** Why a session could not be released for a move: not running here, or
 *  running on a plain pty whose scrollback would die with the detach. */
export const ReleaseRefusal = Schema.Struct({
  sessionId: Schema.String,
  reason: Schema.Literal('not-live', 'not-tmux')
})
export type ReleaseRefusal = typeof ReleaseRefusal.Type
export const ReleaseOutcome = Schema.Struct({
  released: Schema.Array(Schema.String),
  refused: Schema.Array(ReleaseRefusal)
})
export type ReleaseOutcome = typeof ReleaseOutcome.Type
/**
 * Let go of live sessions so another window can take them in: each tmux-backed
 * session is detached from its process (the tmux session and the record
 * survive, as at a quit) and unbound from its window; the window that takes
 * it starts it again with `adoptSessionId`, which re-stamps the record. A
 * session that is not tmux-backed is refused; with `fallbackWindowKey` its
 * record is re-stamped to that window and the session detached all the same,
 * the way a closing window hands its plain sessions to the primary (the
 * record is offered there at the next boot).
 */
export const ReleaseSessions = Command.define('ReleaseSessions', {
  payload: Schema.Struct({
    ids: Schema.Array(Schema.NonEmptyString),
    fallbackWindowKey: Schema.optional(Schema.NonEmptyString)
  }),
  success: ReleaseOutcome,
  failure: CapabilityUnavailable
})

// ── Wave 4, lane D: the last agent tools (PRDCT-3377) ──
// What `clave_rename`, `clave_set_session_view`, `clave_read_session`,
// `clave_send_to_session` and `clave_switch_account` need of a session that
// the window used to do itself. Each one answers on the record the server
// keeps, and the windows follow through the events in `events.ts`.

/** A tab's name, set by the person or by an agent: kept on the record and
 *  protected from the auto-title, as a rename in the sidebar is. */
export const RenameSession = Command.define('RenameSession', {
  payload: Schema.Struct({ id: Schema.String, name: Schema.String }),
  success: Session,
  failure: SessionNotFound
})

/** The page on a tab's row (the view behind its dashboard icon): what it
 *  shows, and the command that serves it when the page is down. */
export const SessionPage = Schema.Struct({
  url: Schema.String,
  title: Schema.optional(Schema.String),
  command: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
  /** PRDCT-4500: the other loopback ports of this machine the page calls (`PagePorts`). */
  ports: Schema.optional(PagePorts)
})
export type SessionPage = typeof SessionPage.Type
/** Put a page on a tab's row, or take it off with null. The session that
 *  serves the page is the caller's to start and stop (a session linked
 *  `session-view` to this one); its id rides along for the windows, since
 *  the record never keeps it. */
export const SetSessionPage = Command.define('SetSessionPage', {
  payload: Schema.Struct({
    id: Schema.String,
    page: Schema.NullOr(SessionPage),
    servingSessionId: Schema.NullOr(Schema.String)
  }),
  success: Schema.Void,
  failure: SessionNotFound
})

/** The session has no screen to read: a chat tab, or a terminal whose
 *  output this host never kept. */
export class SessionScreenUnavailable extends Schema.TaggedError<SessionScreenUnavailable>()(
  'SessionScreenUnavailable',
  { id: Schema.String, message: Schema.String }
) {}
/** The last lines of a terminal as a reader would see them, trailing blank
 *  rows dropped. */
export const SessionScreen = Schema.Struct({
  lines: Schema.Array(Schema.String),
  cols: Schema.Int,
  rows: Schema.Int
})
export type SessionScreen = typeof SessionScreen.Type
/** The last `lines` rendered lines of a terminal session (100 by default,
 *  500 at most). A GET carries its number as a string. */
export const ReadSessionScreen = Query.define('ReadSessionScreen', {
  payload: Schema.Struct({
    id: Schema.String,
    lines: Schema.optional(Schema.NumberFromString.pipe(Schema.int(), Schema.between(1, 500)))
  }),
  success: SessionScreen,
  failure: Schema.Union(SessionNotFound, SessionScreenUnavailable)
})

/** How the person's half-typed draft was handled around a typed message:
 *  nothing to do, set aside and put back, or put back on a best guess. */
export const DraftHandling = Schema.Literal(
  'none',
  'stashed-restored',
  'stashed-restored-best-effort'
)
export type DraftHandling = typeof DraftHandling.Type
/** Type a message into an agent tab as ONE turn and submit it: a terminal
 *  tab gets it as a bracketed paste with the draft set aside and put back,
 *  a chat tab as a user message. `from` names the tab it came from, for the
 *  marker the windows show. The text is written as given: the caller
 *  sanitizes it and stamps its provenance. */
export const TypeIntoSession = Command.define('TypeIntoSession', {
  payload: Schema.Struct({
    id: Schema.String,
    text: Schema.String,
    from: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    /** The submit was written after the paste; whether the tab lived to
     *  take it is read off the session after. */
    submitted: Schema.Boolean,
    draftHandling: DraftHandling
  }),
  failure: Schema.Union(SessionNotFound, SessionWriteRefused)
})

/** The account a session restarts on: the Claude account or the Codex
 *  account, by id and label, as the spawn options carry them. */
export const AccountOverride = Schema.Struct({
  claudeProfileId: Schema.optional(Schema.String),
  claudeProfileLabel: Schema.optional(Schema.String),
  codexAccountId: Schema.optional(Schema.String),
  codexAccountLabel: Schema.optional(Schema.String)
})
export type AccountOverride = typeof AccountOverride.Type
/** A restart that changes the tab's provider (PRDCT-4300): the adapter it
 *  comes back on, the model, the conversation to resume there when one was
 *  written in that provider's storage (a converted Codex thread), else the
 *  first message to send on the fresh conversation (the handoff), and the
 *  note the first card reads. Absent, the restart keeps its provider. */
export const ProviderOverride = Schema.Struct({
  adapterId: Schema.NonEmptyString,
  model: Schema.optional(Schema.String),
  resume: Schema.optional(Schema.String),
  firstMessage: Schema.optional(Schema.String),
  continuedFrom: Schema.optional(ContinuedFrom),
  /** Lane D (PRDCT-4427): the view the tab opens in after a move onto a chat
   *  adapter (`<pluginId>/<viewId>`); ignored on a move to the terminal. */
  viewId: Schema.optional(Schema.NonEmptyString)
})
export type ProviderOverride = typeof ProviderOverride.Type
/** Correlates one caller's answer and event; never a spawn override. */
export const RestartRequestId = Schema.String.pipe(
  Schema.minLength(1),
  Schema.maxLength(128),
  Schema.pattern(/^[A-Za-z0-9._:-]+$/)
)
export const RestartedSession = Schema.Struct({
  requestId: Schema.optional(RestartRequestId),
  ...SessionInfo.fields,
  /** The conversation came along; false means the tab started fresh. */
  resumed: Schema.Boolean
})
export type RestartedSession = typeof RestartedSession.Type
/** The same tab restarted under the same id on another account (ADR 0002):
 *  its process stopped, the same spawn made again, the conversation resumed
 *  where the agent can resume it. `resendRejected` sends the message the old
 *  account's limit rejected again on the new one. A session this host did
 *  not spawn cannot be restarted and answers `SessionStartFailed`. */
export const RestartSession = Command.define('RestartSession', {
  payload: Schema.Struct({
    id: Schema.String,
    account: AccountOverride,
    requestId: Schema.optional(RestartRequestId),
    resendRejected: Schema.optional(Schema.Boolean),
    /** A Resume, not a move: refused when the session is running, so a
     *  client reading a stale view never cuts a live turn (PRDCT-4193). */
    onlyIfStopped: Schema.optional(Schema.Boolean),
    /** The tab comes back on another provider (PRDCT-4300). */
    provider: Schema.optional(ProviderOverride)
  }),
  success: RestartedSession,
  failure: Schema.Union(SessionNotFound, CapabilityUnavailable, SessionStartFailed)
})

// ── Wave 6, lane A: what the window keeps on a tab's record (PRDCT-3526) ──

/** A tab's name as the record keeps it: null is "no name" (the folder's),
 *  `userRenamed` protects it from the auto-title. */
export const SessionRecordName = Schema.Struct({
  displayName: Schema.NullOr(Schema.String),
  userRenamed: Schema.Boolean
})
export type SessionRecordName = typeof SessionRecordName.Type
/** What the window keeps on a tab's record, each field only when sent: its
 *  name, the page on its row (null takes it off), the conversation a
 *  `/clear` rotated it to, and the workspace it was moved to (null for
 *  none). */
export const SessionRecordFields = Schema.Struct({
  name: Schema.optional(SessionRecordName),
  page: Schema.optional(Schema.NullOr(SessionRecordView)),
  claudeSessionId: Schema.optional(Schema.NonEmptyString),
  workspaceId: Schema.optional(Schema.NullOr(Schema.String)),
  /** Claim an orphan for a desktop window without replacing its process.
   *  The expected stamp makes a stale discovery unable to undo a move. */
  window: Schema.optional(
    Schema.Struct({ key: Schema.NonEmptyString, expectedKey: Schema.NullOr(Schema.String) })
  )
})
export type SessionRecordFields = typeof SessionRecordFields.Type
/**
 * Keep what the window decided about a tab on the record the next launch
 * restores it from (`SessionRecordFields`). Quiet on purpose: the window that sends it
 * already shows it, so nothing is published, unlike `RenameSession` and
 * `SetSessionPage`, which an agent sends for the windows to follow. A tab
 * with no record keeps nothing, as before. Under the separate server the
 * window's rename reached main's copy of the records only, and the name was
 * gone at the next launch; a `/clear` and a workspace move the same way
 * (round 1 of the lane's verifier).
 */
export const KeepOnSessionRecord = Command.define('KeepOnSessionRecord', {
  payload: Schema.Struct({ id: Schema.String, ...SessionRecordFields.fields }),
  success: Schema.Void,
  failure: CapabilityUnavailable
})

// ── PRDCT-4123: which work a session does ──

/**
 * Change the work assignment of one session: assign it to a wave or a lane,
 * complete it, leave it, offer a handover, cancel that offer, or accept it.
 * The rules are `work-rules.ts`'s, applied over every record the host keeps;
 * the answer is every record rewritten, the subject's first, and the windows
 * follow through `session.work_changed`, one event per record. An accepted
 * handover also renames: the successor takes its predecessor's name X, the
 * predecessor becomes `(g/N) X` and the earlier holders of the role are
 * renumbered `(k/N) X` (`takeoverRenames`, the one naming of a handover,
 * PRDCT-5678), each told as `session.renamed`, and re-points the openers as a
 * handover made in one call does (`handoverOpeners`), each told as
 * `session.opener_changed`.
 */
export const ChangeSessionWork = Command.define('ChangeSessionWork', {
  payload: Schema.Struct({ id: Schema.String, change: WorkChange }),
  success: Schema.Struct({
    changed: Schema.Array(WorkUpdate),
    renamed: Schema.Array(WorkRename),
    // An older server sends none: read as none (PRDCT-5678).
    openers: Schema.optionalWith(
      Schema.Array(Schema.Struct({ id: Schema.String, openedBy: Schema.NullOr(Schema.String) })),
      { default: () => [] }
    )
  }),
  failure: Schema.Union(SessionNotFound, WorkChangeRefused, CapabilityUnavailable)
})

// ── PRDCT-4997: which tab a tab is nested under ──

/** The records refused the nesting: the rule's own words (`nest-rules.ts`). */
export class NestRefused extends Schema.TaggedError<NestRefused>()('NestRefused', {
  id: Schema.String,
  message: Schema.String
}) {}

/**
 * Nest a session under another tab, or take it out with `under: null`: the
 * record's `spawnedBy` is rewritten, and nothing else (the tab keeps running,
 * `openedBy` stays who opened it). The rule is `nest-rules.ts`'s, applied
 * over every record the host keeps; `changed` is false when the record
 * already said so. The windows follow through `session.nested`, published
 * only when the record changed.
 */
export const NestSession = Command.define('NestSession', {
  payload: Schema.Struct({ id: Schema.String, under: Schema.NullOr(Schema.String) }),
  success: Schema.Struct({
    id: Schema.String,
    under: Schema.NullOr(Schema.String),
    changed: Schema.Boolean
  }),
  failure: Schema.Union(SessionNotFound, NestRefused, CapabilityUnavailable)
})

// ── PRDCT-5678: a tab hands over to a successor ──

/** The records refused the handover: the rule's own words
 *  (`handover-rules.ts`), the work rules' for a role. */
export class HandoverRefused extends Schema.TaggedError<HandoverRefused>()('HandoverRefused', {
  id: Schema.String,
  message: Schema.String
}) {}

/** What a handover does (`HandoverPlan` in `handover-rules.ts`): each list
 *  only what differs from the records, in the order it is written. */
export const HandoverPlan = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  kind: Schema.Literal('fold', 'role'),
  name: Schema.String,
  changed: Schema.Boolean,
  renamed: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  nested: Schema.Array(Schema.Struct({ id: Schema.String, under: Schema.NullOr(Schema.String) })),
  openers: Schema.Array(
    Schema.Struct({ id: Schema.String, openedBy: Schema.NullOr(Schema.String) })
  ),
  work: Schema.Array(WorkUpdate),
  fold: Schema.Array(Schema.String),
  placeSuccessor: Schema.Literal('before', 'after')
})
export type HandoverPlan = typeof HandoverPlan.Type

/**
 * The tab `to` takes over from the tab `from`, in one operation: when `from`
 * works on no wave or lane, `to` takes its name and its place, and `from`
 * with the earlier sessions folded under it are nested under `to`, numbered
 * `(k/N) <name>`; when `from` holds a role, the role is transferred (an
 * offer and its accept, `work-rules.ts`) and the chain named the same way.
 * Either way the tab that opened `from` is `to`'s "parent" from now on, and
 * the tabs `from` opened answer `to`. `name` is the name `to` takes, else
 * `from`'s. The rule is `handover-rules.ts`'s, applied over every record the
 * host keeps; the answer is the plan, `changed` false when it was already
 * made. The windows follow through `session.work_changed`,
 * `session.renamed`, `session.nested` and `session.opener_changed`, in that
 * order, published only when the records changed.
 */
export const HandOverSession = Command.define('HandOverSession', {
  payload: Schema.Struct({
    from: Schema.String,
    to: Schema.String,
    name: Schema.optional(Schema.String)
  }),
  success: HandoverPlan,
  failure: Schema.Union(SessionNotFound, HandoverRefused, CapabilityUnavailable)
})

/** What a successor not opened yet will inherit from `from`: the name, the
 *  tab it is nested under, the tab that opened `from`, and the shape the
 *  handover will take. Refused as `HandOverSession` refuses on `from`'s side,
 *  so a road that opens a successor refuses before it starts one. With it,
 *  the launch `from` was running on, read off its record (PRDCT-5678): a
 *  server released before it sends none. */
export const HandoverLaunch = Schema.Struct({
  cwd: Schema.String,
  mode: Schema.String,
  model: Schema.optional(Schema.String),
  profile: Schema.optional(Schema.String),
  dangerous: Schema.optional(Schema.Boolean),
  permissionMode: Schema.optional(Schema.String),
  allowDangerous: Schema.optional(Schema.Boolean),
  effort: Schema.optional(Schema.String),
  style: Schema.optional(Schema.String)
})
export const HandoverPreview = Schema.Struct({
  name: Schema.String,
  under: Schema.NullOr(Schema.String),
  openedBy: Schema.NullOr(Schema.String),
  workspaceId: Schema.NullOr(Schema.String),
  kind: Schema.Literal('fold', 'role'),
  launch: Schema.optional(HandoverLaunch)
})
export const PreviewHandOver = Query.define('PreviewHandOver', {
  payload: Schema.Struct({ from: Schema.String }),
  success: HandoverPreview,
  failure: Schema.Union(SessionNotFound, HandoverRefused, CapabilityUnavailable)
})

// ── The mobile wave, lane B: nothing is sent twice (decision 10 of the spec,
// the seam `seam-write-status.md` of 29 October 2026 shared with lanes C and D) ──

/**
 * What became of a message a client minted an id for, as the server's
 * complete per-session ledger and its own history of writes say it:
 * `accepted` (the provider took it; `at` is when), `pending` (received, not
 * settled yet), `rejected` (the provider refused it, the session handed it
 * back unsent before its agent read it, or the server restarted before the
 * dispatch; `reason` is one short sentence, never the message's
 * text), `absent` (the ledger is intact and complete and never saw the id:
 * the write never arrived, and the client may complete the same send with
 * the same id), `unknown` (the ledger is missing, unreadable or incomplete,
 * or the server stopped between the dispatch and the provider's answer: the
 * client sends nothing by itself, the person decides with a new id).
 */
export const WriteStatus = Schema.Literal('accepted', 'pending', 'rejected', 'absent', 'unknown')
export type WriteStatus = typeof WriteStatus.Type
export const WriteStatusView = Schema.Struct({
  status: WriteStatus,
  at: Schema.optional(Schema.Number),
  reason: Schema.optional(Schema.String)
})
export type WriteStatusView = typeof WriteStatusView.Type
/**
 * `GET /sessions/writes?id=<session>&clientMessageId=<id>`: what a client
 * asks before it retries a write whose outcome it never heard, so a message
 * sent over a flaky connection lands once. Answered from the ledger alone,
 * whether or not the session still runs.
 */
export const GetSessionWriteStatus = Query.define('GetSessionWriteStatus', {
  payload: Schema.Struct({ id: Schema.String, clientMessageId: ClientMessageId }),
  success: WriteStatusView
})
