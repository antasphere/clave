import type {
  Session,
  SessionStream,
  SessionInput,
  SessionEvent,
  ModelOption,
  CommandOption,
  SessionControl,
  HistoryPage
} from '../shared/session-model'
import type { DayActivity } from '../shared/activity-fold'
import type { AttachmentPreview, AttachmentSource, FileAttachment } from '../shared/attachments'
import type { AntasphereAccountStatus } from '../shared/antasphere-account-types'
import type {
  GithubResult,
  MergeMethod,
  PullDiffFile,
  PullRef,
  PullRequestView,
  ReviewEvent
} from '../shared/github-pull'
import type { WorkAssignment, WorkChange, WorkChangeResult } from '@clave/contract/work-rules'
import type { TabProjects } from '@clave/contract/tab-projects-rules'
import type { NestResult } from '@clave/contract/nest-rules'
import type { HandoverPlan, HandoverPreview } from '@clave/contract/handover-rules'
import type { TimelinePage } from '@clave/contract/timeline'

/** Additive wire contract for adapter stream consumers. Existing PTY IPC is unchanged. */
export interface ActivityAnswer {
  days: DayActivity[]
  now: number
  skipped: number
  file: string
}

export interface SessionIPC {
  'sessions:list': { args: []; result: Session[] }
  'sessions:subscribe': { args: [sessionId: string]; result: Session }
  'sessions:unsubscribe': { args: [sessionId: string]; result: void }
  'sessions:write': { args: [sessionId: string, input: Uint8Array | SessionInput]; result: void }
  'sessions:capabilities': { args: [sessionId: string]; result: { images: boolean } }
  'sessions:history': {
    args: [sessionId: string, before?: number, limit?: number]
    result: HistoryPage
  }
  'sessions:timeline': {
    args: [sessionId: string, before?: number, limit?: number]
    result: TimelinePage | null
  }
}
export interface SessionIPCEvents {
  [channel: `sessions:stream:${string}`]: SessionStream
  [channel: `sessions:exit:${string}`]: number
}

import type { FleetDesktopAPI } from './fleet-types'
import type { ServerPairingChange, ServerPairings } from '@clave/contract/fleet'
import type { LinkedDocumentsAPI } from '../shared/linked-documents'
import type { ExtensionsInventory, MutationResult, MutationScope } from '../shared/extensions-types'
import type {
  WindowIdentity,
  Workspace,
  WorkspaceStamp,
  WorkspaceState
} from '../shared/workspace-types'
import type { DownloadProgress, ReleaseNote, UpdaterState } from '../shared/updater-types'
import type { LimitReport } from '../shared/limit-report'
import type { AgentUpdateId, AgentUpdatesState } from '../shared/agent-updates'
import type {
  Artefact,
  ArtefactDeck,
  ArtefactShareRequest,
  ArtefactShareResult,
  ArtefactVersions,
  SlidelessAccounts,
  SlidelessSignIn,
  SlidelessState
} from '@clave/contract/artefacts/model'
import type { GitRangeDirection } from '../shared/git-range'
import type {
  HelperAccount,
  HelperPreference,
  HelperPreferencePatch
} from '../shared/helper-preferences'
import type { ElevenLabsModelId, ElevenLabsVoice, IntegrationsStatus } from '../shared/elevenlabs'
import type { DecisionPreference, DecisionPreferencePatch } from '../shared/decision-preferences'
import type { WritingStyleDraft, WritingStylesView } from '../shared/writing-styles'
/** Why a tab got no new reading: the wire's reasons
 *  (`DECISION_FAILURE_REASONS` of `@clave/contract/decisions`, which this
 *  file cannot import: the web typecheck would follow it into the HTTP
 *  framework). `src/preload/index.ts` holds the two lists equal. */
export type DecisionFailureReason =
  | 'no-key'
  | 'disabled'
  | 'nothing'
  | 'refused'
  | 'unreachable'
  | 'limit'
  | 'unreadable'
  | 'failed'
  | 'cancelled'
// Lane C of the harness wave (PRDCT-4496): the models catalogue
import type { ModelsCatalogView } from '@clave/contract/settings/models-catalog-view'
// Lane C of the harness wave (PRDCT-4496): a connection's usage line
import type { ProviderUsageLineView } from '@clave/contract/settings/provider-usage-view'
import type {
  HarnessUsageRange,
  HarnessUsageView
} from '@clave/contract/settings/harness-usage-view'
import type {
  LaunchProfile,
  LaunchProfilePreferences,
  LauncherFamily,
  PiThinkingLevel
} from '../shared/agent-launch'

export type { DownloadProgress, ReleaseNote, UpdaterState, WindowIdentity }
export type { LaunchProfile, LaunchProfilePreferences, LauncherFamily, PiThinkingLevel }
export type { HelperAccount, HelperPreference, HelperPreferencePatch }
export type { ElevenLabsModelId, ElevenLabsVoice, IntegrationsStatus }
export type { DecisionPreference, DecisionPreferencePatch, TabProjects }

/** One tab's answer to `readTabProjects` (PRDCT-5179): the reading its
 *  record now holds (null when none), and why no new one was made, absent
 *  when one was or the record's was still good. */
export interface TabProjectsRead {
  sessionId: string
  projects: TabProjects | null
  reason?: DecisionFailureReason
}

/** Main's answer to `windowSetWorkspace`. Any window may show any workspace;
 *  only an unknown one is refused. */
export type SetWorkspaceResult =
  | { ok: true }
  | { ok: false; reason: 'unknown-workspace' | 'no-window' }

/** Main's answer to a state write (layout, pins). */
/** A registry or pins write that landed: the state as the write left it,
 *  with its stamp; the writer folds it like a change (PRDCT-3405). */
export type WorkspaceWritten = {
  ok: true
  workspaces: Workspace[]
  pins: unknown[]
} & WorkspaceStamp
/** Why the server refused an add (PRDCT-5822); `message` says it plainly. */
export type WorkspaceAddRefusal =
  | 'not-absolute'
  | 'not-a-folder'
  | 'overlap'
  | 'key-taken'
  | 'key-mismatch'
  | 'invalid-key'
  | 'invalid-profile'
  | 'too-broad'
  | 'invalid-account'
  | 'default-account'
  | 'unknown-account'
  | 'ambiguous-account'
/** An add: the workspace (created, or the one the root already was) with
 *  the state the add left, or a refusal in one sentence. */
export type WorkspaceAddResult =
  | (WorkspaceWritten & { created: boolean; accountChanged?: boolean; workspace: Workspace })
  | { ok: false; reason: WorkspaceAddRefusal; message: string }
/** A pins write: landed, or refused. */
export type WriteResult = WorkspaceWritten | { ok: false; reason: 'invalid-key' | 'no-window' }

export interface HistoryLedgerRow {
  v: 1
  kind: 'placed' | 'closed'
  ts: string
  sessionId: string
  claudeSessionId: string | null
  name: string
  cwd: string
  mode:
    | 'claude'
    | 'antigravity'
    | 'codex'
    | 'pi'
    | 'opencode'
    | 'vibe'
    | 'claude-agents'
    | 'terminal'
  model: string | null
  workspaceId: string | null
  groupId: string | null
  groupName: string | null
  /** What the tab was launched on (PRDCT-4236): a reopen from the History
   *  comes back the same way. The renderer fills `dangerous` and the account;
   *  main adds the mode and the effort from the session's record. */
  dangerous?: boolean
  permissionMode?: string
  effort?: string
  accountId?: string
  accountLabel?: string
}

/** The launch a History entry remembers, field by field from its latest row. */
export type HistoryLaunch = Pick<
  HistoryLedgerRow,
  'dangerous' | 'permissionMode' | 'effort' | 'accountId' | 'accountLabel'
>

export type HistorySearchScope = 'human' | 'agent' | 'tools'

export interface HistorySearchHit {
  claudeSessionId: string
  ts: string | null
  scope: HistorySearchScope
  excerpt: string
}

/** A chat provider a tab can be moved to (PRDCT-4300). */
export interface ProviderChoice {
  adapterId: string
  /** The provider's own name (`claude`, `codex`, a plugin's id). */
  provider: string
  /** How the person reads it: Claude, Codex. */
  label: string
}
/** The road a provider switch would take, said before Continue (PRDCT-4300). */
export type ProviderSwitchPlan = {
  from: { adapterId: string; provider: string }
  to: { adapterId: string; provider: string }
} & ({ road: 'convert'; codexVersion: string } | { road: 'handoff'; reason: string })
/** What a restart may change about the tab: its account, the message the
 *  limit rejected sent again, and (PRDCT-4300) the provider it comes back
 *  on with what the conversation does there. */
export interface RestartOverridesInput {
  claudeProfileId?: string
  claudeProfileLabel?: string
  codexAccountId?: string
  codexAccountLabel?: string
  /** Send the message the limit rejected again on the new account. */
  resendRejected?: boolean
  /** A Resume, not a move: refused while the session runs (PRDCT-4193). */
  onlyIfStopped?: boolean
  /** The adapter the tab comes back on; absent keeps its provider. */
  adapterId?: string
  model?: string
  /** The conversation to resume in the new provider's storage (a converted thread). */
  resume?: string
  /** The first message of the fresh conversation when nothing is resumed (the handoff). */
  firstMessage?: string
  continuedFrom?: { provider: string; road: 'converted' | 'handoff' }
  /** Lane D (PRDCT-4427): the view the tab opens in after a move onto a chat
   *  adapter (`<pluginId>/<viewId>`); ignored on a move to the terminal. */
  viewId?: string
}

/** The server a History row's conversation ran on (PRDCT-4321): absent for
 *  this Mac's own. `online` is whether it answered this list; an offline
 *  server's rows are its last answer, kept, and cannot be resumed. `held`
 *  is what the server said of the conversation (a tab runs it, a stopped tab
 *  holds it, no tab does); null when the row comes from this Mac's own
 *  record of a server tab and the server's answer does not list it (a
 *  server older than its History, a tab it ran before it kept one) or the
 *  server did not answer. */
export interface HistoryServerRef {
  id: string
  name: string
  online: boolean
  held: 'running' | 'stopped' | 'closed' | null
}

export interface HistoryListEntry {
  /** `server`: a conversation a server's own History listed (PRDCT-4321). */
  source: 'ledger' | 'transcript' | 'server'
  server?: HistoryServerRef
  /** The launch profile a server's conversation ran on (PRDCT-4321). */
  launchProfileId?: string
  /** Which CLI's conversation this is; resume exists for claude only. */
  provider: 'claude' | 'codex' | 'pi' | 'antigravity' | 'vibe'
  agentProvider?: string | null
  thinking?: PiThinkingLevel | null
  projectDir?: string
  claudeSessionId: string
  sessionId: string
  name: string
  cwd: string
  mode: HistoryLedgerRow['mode']
  model: string | null
  workspaceId: string | null
  groups: { id: string; name: string; firstAt: string }[]
  firstSeenAt: string
  lastSeenAt: string
  closedAt: string | null
  launch?: HistoryLaunch
  transcript: {
    exists: boolean
    path: string
    cwd: string | null
    firstAt: string | null
    title: string | null
    lastPrompt: string | null
    lastHumanAt: string | null
    modifiedAt: string | null
    sizeBytes: number
  }
  title: string
  lastHumanAt: string
}

/** One turn of a live tab's conversation, as the message trail shows it:
 *  the human message and the first line of the agent's final answer. */
export interface ConversationTurn {
  ts: string | null
  userText: string
  replyHead: string | null
}

/** What a window is told to take in: session ids to adopt (their records
 *  carry the rest) and, on a window close or a group move, groups. */
export interface RehomePayload {
  sessionIds: string[]
  layout: { groups: unknown[]; displayOrder: string[] } | null
  /** A deliberate move takes focus in its new window; a close hand-over does not. */
  focus: boolean
}

/** A window's sidebar as the server holds it (`@clave/contract/sidebar`'s
 *  LayoutSnapshot); the groups are the renderer's `SessionGroup` objects. */
export interface SidebarLayoutSnapshot {
  windowKey: string
  revision: number
  groups: unknown[]
  displayOrder: string[]
}
export type SidebarSaveResult =
  | { ok: true; layout: SidebarLayoutSnapshot }
  | { ok: false; reason: 'no-window' }
  | { ok: false; reason: 'conflict'; current: SidebarLayoutSnapshot }
export interface SidebarLayoutChanged {
  _tag: 'sidebar.layout_changed'
  layout: SidebarLayoutSnapshot
  /** Absent on the preload's catch-up read: a change whose cause nobody
   *  heard is taken in and selects nothing (PRDCT-3428). */
  cause?: 'save' | 'command' | 'move' | 'window-closed' | 'orphans'
}

/** The outcome of moving sessions to another window. */
export interface MoveResult {
  moved: string[]
  refused: { sessionId: string; reason: 'not-live' | 'not-tmux' | 'same-window' }[]
}

/** Endpoint identity stamped on exchange-capture events; mirrors the
 *  contract's EndpointIdentity (src/main/exchange-capture/contract). `model`
 *  is additive (v2): the model the tab was opened with, null = the CLI's
 *  default. Clave never emits the contract's `gemini` mode. */
export interface ExchangeEndpoint {
  sessionId: string
  name: string
  mode: 'claude' | 'antigravity' | 'codex' | 'vibe' | 'claude-agents' | 'terminal'
  cwd: string
  claudeSessionId: string | null
  groupId: string | null
  groupName: string | null
  model: string | null
}

export interface SecretRequestView {
  id: string
  callerSessionId?: string
  description: string
  action:
    | { type: 'run'; command: string; cwd: string; envVar: string }
    | { type: 'env-file'; file: string; key: string }
  status: 'pending' | 'running' | 'completed' | 'failed' | 'dismissed' | 'expired'
  createdAt: number
  expiresAt: number
  outcome?: {
    ok: boolean
    exitCode?: number | null
    stdout?: string
    stderr?: string
    error?: string
    envFile?: { file: string; key: string; created: boolean }
  }
}

export interface CopyOfferView {
  id: string
  callerSessionId: string
  label: string
  preview: string
  truncated: boolean
  lineCount: number
  charCount: number
  sensitive: boolean
  createdAt: number
  copiedAt?: number
}

export interface ClaveFileGroupData {
  name: string
  cwd: string
  color: string | null
  toolbar?: boolean
  category?: string
  logo?: string
  /** Group-level default prompt: what sessions launched from the live group's
   *  `+` start on. Mirrors `ClaveGroup.prompt` in `@clave/contract/workspace-files`. */
  prompt?: string
  /** The group's web view when no terminal serves it: an http(s) URL or a page on disk. */
  view?: string
  sessions: {
    cwd: string
    name: string
    claudeMode: boolean
    antigravityMode: boolean
    codexMode: boolean
    piMode?: boolean
    opencodeMode?: boolean
    vibeMode?: boolean
    claudeAgentsMode?: boolean
    dangerousMode: boolean
    prompt?: string
    rootSession?: boolean
    /** The account by label, or `any` (ADR 0002). */
    account?: string
    /** The prompt the add-ons wrapped (PRDCT-6246): read only, never written. */
    launchPrompt?: string
  }[]
  terminals: {
    command: string
    commandMode: 'prefill' | 'auto'
    color: string
    icon?: string
    cwd?: string
    autoLaunchLocalhost?: boolean
    persistent?: boolean
    serverUrl?: string
    /** Bind this terminal's `serverUrl` as the group's web view at launch. */
    groupView?: boolean
  }[]
  /** The group's routines (ADR 0004): elevated as a whole; mirrors `ClaveRoutine` of the contract. */
  routines?: ClaveFileRoutineData[]
  /** The group's pages (PRDCT-6246): its own and its add-ons' (`source`), each with its server `key`. */
  pages?: ClaveFilePageData[]
  /** The add-ons the server applied to the group (PRDCT-6246). */
  addons?: Array<{ id: string; slug: string; recordPath: string; workspace?: string }>
}

/** A page of a group (PRDCT-6246); mirrors `ClavePage` of the contract. */
export interface ClaveFilePageData {
  id: string
  title: string
  icon?: string
  color?: string
  build?: string
  folder?: string
  watch?: string[]
  /** The server's name for it; never written. */
  key?: string
  /** `addon:<id>` for an add-on's page; never written. */
  source?: string
  /** An add-on's page declared for its workspace's toolbar (PRDCT-6340); never written. */
  placement?: 'toolbar'
  /** An add-on's page that offers variants (PRDCT-6489); never written. */
  variants?: boolean
}

/** A routine as the file carries it (ADR 0004), its paths absolute once read. */
export interface ClaveFileRoutineData {
  name: string
  schedule: string
  prompt: string
  params?: Record<string, string>
  skill?: string
  cwd?: string | null
  agent?: string
  form?: string
  model?: string
  effort?: string
  thinking?: string
  provider?: string
  profile?: string
  account?: string
  dangerousMode?: boolean
  permissionMode?: string
  icon?: string
  color?: string
  catchUp?: boolean
  timeoutMinutes?: number
  scope?: string
  report?: { template: string; schema?: string; width?: number; height?: number }
}

export type ClaveFileReadResult =
  | ({ type: 'single' } & ClaveFileGroupData)
  | { type: 'multi'; groups: ClaveFileGroupData[] }

export interface ClaveFileWriteData {
  name?: string
  cwd?: string | null
  color?: string | null
  toolbar?: boolean
  category?: string
  logo?: string
  prompt?: string
  view?: string
  sessions?: {
    cwd: string
    name: string
    claudeMode: boolean
    antigravityMode: boolean
    codexMode: boolean
    piMode?: boolean
    opencodeMode?: boolean
    vibeMode?: boolean
    claudeAgentsMode?: boolean
    dangerousMode: boolean
    prompt?: string
    rootSession?: boolean
    account?: string
  }[]
  terminals?: {
    command: string
    commandMode: 'prefill' | 'auto'
    color: string
    icon?: string
    cwd?: string | null
    autoLaunchLocalhost?: boolean
    persistent?: boolean
    serverUrl?: string
    groupView?: boolean
  }[]
  routines?: ClaveFileRoutineData[]
  pages?: ClaveFilePageData[]
  groups?: Array<{
    name: string
    cwd: string | null
    color: string | null
    toolbar?: boolean
    category?: string
    logo?: string
    prompt?: string
    view?: string
    sessions: {
      cwd: string
      name: string
      claudeMode: boolean
      antigravityMode: boolean
      codexMode: boolean
      piMode?: boolean
      opencodeMode?: boolean
      vibeMode?: boolean
      claudeAgentsMode?: boolean
      dangerousMode: boolean
      prompt?: string
      rootSession?: boolean
      account?: string
    }[]
    terminals: {
      command: string
      commandMode: 'prefill' | 'auto'
      color: string
      icon?: string
      cwd?: string | null
      autoLaunchLocalhost?: boolean
      persistent?: boolean
      serverUrl?: string
      groupView?: boolean
    }[]
    routines?: ClaveFileRoutineData[]
    pages?: ClaveFilePageData[]
  }>
}

export interface SessionInfo {
  id: string
  cwd: string
  folderName: string
  alive: boolean
  claudeSessionId: string | null
  piSessionId: string | null
  launchProfileId?: string
  model?: string
  piProvider?: string
  piThinking?: PiThinkingLevel
  /** The id of the writing style the agent was given (PRDCT-5166); absent
   *  for a tab on none. */
  writingStyle?: string
}

/** Who owns a session that is not a tab of its own — mirrors SessionLink in
 *  the main process. Absent on a record = an ordinary tab. */
export type SessionLink =
  | { kind: 'group-terminal'; groupId: string; terminalId: string }
  | { kind: 'session-view'; ownerId: string }
  | { kind: 'toolbar'; key: string }
  /** A routine's run (ADR 0004): the server's, never a sidebar row. */
  | { kind: 'routine'; routineKey: string; runId: string }

export interface SessionRecord {
  /** How the session's process talks: a terminal (`pty`) or a chat's
   *  structured events (`events`). Absent on a record older than the field. */
  transport?: 'pty' | 'events'
  /** The session is one this process already runs (wave 3): a window asking
   *  for it by id takes it in from the record alone, with no spawn. Absent on
   *  an adoptable record, whose process the window reattaches itself. */
  running?: boolean
  /** Backing tmux session when there is one; absent = plain record (relaunch-only). */
  tmuxName?: string
  id: string
  claudeSessionId?: string
  piSessionId?: string
  cwd: string
  folderName: string
  /** Tab label the user last saw (rename or auto-title); absent → folderName. */
  displayName?: string
  /** True when displayName came from an explicit rename (blocks auto-titling). */
  userRenamed?: boolean
  claudeMode: boolean
  antigravityMode: boolean
  codexMode: boolean
  piMode: boolean
  opencodeMode: boolean
  /** Optional: a record from a host that predates Vibe has none. */
  vibeMode?: boolean
  claudeAgentsMode: boolean
  dangerousMode: boolean
  /** Model the session was launched on (claude/codex); re-applied on re-spawn. */
  model?: string
  launchProfileId?: string
  launchProfile?: LaunchProfile
  piProvider?: string
  piThinking?: PiThinkingLevel
  configDir?: string
  claudeProfileId?: string
  claudeProfileLabel?: string
  codexAccountId?: string
  codexAccountLabel?: string
  // Lane C of the harness wave (PRDCT-4496): the stored connection a Pi or OpenCode tab runs on; never its value.
  connectionId?: string
  connectionLabel?: string
  /** Antigravity's permission setting, a default and never a pick. */
  permissionDefault?: string
  /** PRDCT-4540: the provider the process went to off its connection. */
  connectionLeftFor?: string
  /** PRDCT-5399: the limit report still open on the tab, and the plan its
   *  agent last wrote. A listing says both on every record, null for none;
   *  a record without the key comes from a host that predates them. */
  limitReported?: LimitReport | null
  planFilePath?: string | null
  /** The thread a Codex chat tab resumes on relaunch. */
  codexThreadId?: string
  /** Lane D (PRDCT-4427): the OpenCode session an OpenCode chat tab resumes
   *  on relaunch. */
  opencodeSessionId?: string
  /** The Antigravity conversation a chat tab resumes on relaunch. */
  antigravitySessionId?: string
  /** The Mistral Vibe session a tab resumes on relaunch. */
  vibeSessionId?: string
  /** Workspace this session belongs to (stamped at spawn, inferred from cwd
   *  for legacy records). Absent → unstamped; the renderer assigns active. */
  workspaceId?: string
  /** The window this session lives in (its persisted key). */
  windowKey?: string
  /** Attached web view behind the row's dashboard icon; restored at adoption.
   *  The serving session id never persists — the start action respawns it. */
  view?: { url: string; title?: string; command?: string; cwd?: string }
  /** What this session is the hidden half of (a group terminal, a session
   *  view's server, a toolbar button). Absent = a tab. The boot restore puts
   *  a linked session back where it belongs instead of in the sidebar. */
  link?: SessionLink
  /** The tab whose agent opened this one: the boot restore folds it under
   *  that parent again and `"parent"` still reaches it. Absent = a user's tab. */
  spawnedBy?: string
  /** The same tab, nested under it or not (PRDCT-4192): what the name tie-break
   *  reads after a restart. Absent = a user's tab. */
  openedBy?: string
  /** The permission mode and the effort the chat was last running in, as the
   *  provider reported them (PRDCT-4191); a Resume brings them back. */
  permissionMode?: string
  effort?: string
  /** Which wave or lane the tab works on, its role and its standing
   *  (PRDCT-4123). Absent = an ordinary tab. */
  work?: WorkAssignment
  /** Which projects the tab works on, as Jev last read it (PRDCT-5179).
   *  Absent = never read. */
  projects?: TabProjects
  /** The conversation came from another provider (PRDCT-4300): which, and
   *  whether it was converted into this provider's storage or carried as a
   *  handoff message. */
  continuedFrom?: { provider: string; road: 'converted' | 'handoff' }
  /** The id of the writing style the tab was opened with (PRDCT-5166);
   *  absent for a tab on no style. */
  writingStyle?: string
  /** True → reattach to a still-running tmux session. False → the tmux server
   *  died (reboot) but the sidecar survived; re-spawn fresh (Claude resumes). */
  live?: boolean
}

export interface DirEntry {
  name: string
  path: string
  type: 'file' | 'directory'
  size?: number
}

export interface FileStat {
  type: 'file' | 'directory'
  size: number
  modified: number
}

export interface FileReadResult {
  content: string
  truncated: boolean
  size: number
  binary: boolean
}

export interface UsageWindow {
  key: string
  label: string
  /** 'session' | 'weekly_all' | 'weekly_scoped' | whatever the service adds. */
  kind: string
  /** What a scoped cap is scoped to ('Fable', 'Opus'), else null. */
  scope: string | null
  usedPercentage: number
  resetsAt: number | null
  severity: 'normal' | 'warning' | 'critical' | null
}

export interface UsageLimits {
  windows: UsageWindow[]
  fetchedAt: number
  message?: string
}

/** A Claude account as the renderer sees it: never the token itself. */
export interface ClaudeAccount {
  id: string
  label: string
  hasToken: boolean
  /** When the token was captured, or null without one. */
  tokenSetAt: number | null
  /** When the token is assumed to stop working (a year), or null. */
  tokenExpiresAt: number | null
  /** The service refused the token on its last read. */
  tokenInvalid: boolean
}

// ── Lane B (harness wave): provider connections ──
/** The wire format a provider endpoint speaks (`@clave/contract/settings`). */
export type ProviderWireFormat = 'anthropic-messages' | 'openai-chat' | 'openai-responses'
/** The ten cards of the catalogue (`@clave/contract/settings`, `PROVIDER_COMPANIES`). */
export type ProviderCompanyId =
  | 'moonshot'
  | 'zai'
  | 'mistral'
  | 'deepseek'
  | 'minimax'
  | 'alibaba'
  | 'openrouter'
  | 'vercel-ai-gateway'
  | 'ollama'
  | 'generic'
/** A provider connection as the renderer sees it (PRDCT-4426), field by
 *  field the contract's `ProviderConnectionView`: never the key. */
export interface ProviderConnection {
  id: string
  label: string
  company: ProviderCompanyId
  kind: 'key'
  /** The pool this connection belongs to: the company's id. */
  pool: ProviderCompanyId
  endpoints: { wireFormat: ProviderWireFormat; baseUrl: string }[]
  /** False for Ollama, which takes no key. */
  needsKey: boolean
  hasKey: boolean
  keySetAt: number | null
  createdAt: number
}
/** A new card: a company of the catalogue, Ollama at a base URL, or a generic endpoint. */
export interface ProviderConnectionAddInput {
  company: ProviderCompanyId
  label?: string
  baseUrl?: string
  wireFormat?: ProviderWireFormat
}

/** A Codex account as the renderer sees it (ADR 0002): a home per account,
 *  the Default being the machine's own `~/.codex`. */
export interface CodexAccount {
  id: string
  label: string
  kind: 'chatgpt' | 'apiKey'
  hasCredential: boolean
}

/** A login in flight, or just finished: never the credential it captured. */
export interface AccountLoginJob {
  id: string
  provider: 'claude' | 'codex'
  accountId: string
  status: 'running' | 'done' | 'failed' | 'cancelled'
  url: string | null
  awaitingCode: boolean
  message: string | null
  startedAt: number
}

export interface PiUsageTotals {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
  cost: number
  sessions: number
  range: 'today' | '7d' | '30d' | 'all'
}

export interface UsageError {
  error: string
  /** The service refused the credential itself. */
  reason?: 'unauthorized'
}

export interface GitFileStatus {
  path: string
  status:
    | 'staged'
    | 'modified'
    | 'deleted'
    | 'untracked'
    | 'staged-modified'
    | 'staged-deleted'
    | 'renamed'
  staged: boolean
}

/** The worktree reading of a checkout (PRDCT-2356); absent on a repo that is its own checkout. */
export interface GitWorktreeInfo {
  /** Absolute path of the main checkout this worktree belongs to. */
  of: string
  /** The ref the branch was cut from, or null when it cannot be named. */
  base: string | null
  /** `base` as the badge shows it, the remote prefix dropped. */
  baseLabel: string
  /** Commits the worktree has that the base does not. */
  ahead: number
  /** Commits the base gained that the worktree lacks. */
  behind: number
  /** The worktree's work is already in the base, by merge, fast-forward or squash. */
  merged: boolean
  /** When the branch was created (a detached checkout: the directory's birth), epoch ms, or null. */
  createdAt: number | null
  /** The head commit's moment (epoch ms) and subject. */
  lastCommit: { at: number; subject: string } | null
}

export interface GitStatusResult {
  isRepo: boolean
  branch: string
  ahead: number
  behind: number
  hasUpstream: boolean
  files: GitFileStatus[]
  repoRoot: string
  worktree?: GitWorktreeInfo
}

export interface GitCommitResult {
  hash: string
  branch: string
}

export interface GitLogEntry {
  hash: string
  shortHash: string
  message: string
  author: string
  date: string
  refs: string[]
}

export interface GitCommitFileStatus {
  path: string
  status: 'A' | 'M' | 'D' | 'R' | 'C' | 'T'
  insertions: number
  deletions: number
}

export interface GitPushGroup {
  id: string
  pushedAt: string
  commits: GitLogEntry[]
  summary?: {
    title: string
    description: string
  }
}

export interface GitJourneyResult {
  local: GitLogEntry[]
  pushGroups: GitPushGroup[]
  fallbackMode: boolean
  branch: string
  hasMore: boolean
}

export type {
  GitBatchOp,
  GitBatchPhase,
  GitBatchProgress,
  GitBatchProgressFn
} from '../shared/git-batch'
import type { GitBatchProgress } from '../shared/git-batch'
import type { MicAccessState } from '../shared/mic'
import type { TriagePrepareResult, TriageSnapshot } from '../shared/triage'
import type {
  OnboardingAgent,
  InstallableAgentId,
  OnboardingInstallResult,
  OnboardingState
} from '../shared/onboarding'
import type { DigestDone, DigestRequest, DigestResult } from '../shared/exchange-digest'
import type { WorkDigestDone, WorkDigestRequest, WorkDigestResult } from '../shared/work-digest'
import type { SpokenDone, SpokenRequest, SpokenResult } from '../shared/spoken-rendering'
import type { SpeakRequest, SpeakResult } from '../shared/speech'
import type { PageTitleDone, PageTitleRequest, PageTitleResult } from '../shared/page-title'
import type {
  ServerInstallProgress,
  ServerInstallResult,
  ServerInstallStatus,
  TailnetScan
} from '../shared/server-setup-types'

export interface MagicSyncResult {
  repoPath: string
  actions: string[]
  error: string | null
}

export interface MagicPullResult {
  repoPath: string
  pulled: boolean
  error: string | null
}

export interface PluginSecretPrompt {
  id: string
  pluginId: string
  title: string
  description?: string
}
/** A page's state on its server (PRDCT-6246); mirrors `PageState` of the contract. */
export interface PageStateData {
  key: string
  phase: 'idle' | 'building' | 'ready' | 'failed'
  /** The folder holds a page a window can show. */
  rendered: boolean
  /** The build's last lines, oldest first. */
  log: string[]
  /** When the folder last changed, epoch ms. */
  changedAt: number | null
  error: string | null
}

/** The variants a page offers (PRDCT-6489); mirrors `PageVariants` of the contract.
 *  Each is a page of its own, `key` its page key. */
export interface PageVariantsData {
  variants: { id: string; label: string; key: string }[]
  /** The id the page itself shows when no variant is chosen. */
  current: string | null
}

/** The window's road to a group's pages (PRDCT-6246), on the server that serves them. */
export interface PagesAPI {
  /** Hold a page (its first open builds it); call again with the holdId before
   *  ttlMs runs out. `url` is one this window can frame, null until the folder holds a page. */
  hold(
    serverId: string,
    key: string,
    holdId?: string
  ): Promise<{ holdId: string; state: PageStateData; url: string | null; ttlMs: number | null }>
  release(serverId: string, key: string, holdId: string): Promise<void>
  /** Build the page again now (the view's reload). */
  rebuild(serverId: string, key: string): Promise<PageStateData>
  state(serverId: string, key: string): Promise<PageStateData>
  /** The variants a page offers, its list command run now (PRDCT-6489). */
  variants(serverId: string, key: string): Promise<PageVariantsData>
  /** A page's build moved or its folder changed (`updated`), on any server. */
  onChanged(
    callback: (
      serverId: string,
      event: { key: string; state: PageStateData; updated: boolean }
    ) => void
  ): () => void
}

/** The window's road to the artefacts (PRDCT-4474). */
export interface ArtefactsAPI {
  /** Every artefact this window can show: this Mac's own server's, and each connected server's, their session ids as the window keys them. */
  list(): Promise<Artefact[]>
  /** Hold the preview of one of a session's artefacts (`target`, else its front one);
   *  call again with the holdId before ttlMs runs out. The url is one this window can frame. */
  hold(
    sessionId: string,
    holdId?: string,
    target?: string
  ): Promise<{ url: string; holdId: string; ttlMs: number }>
  release(sessionId: string, holdId: string): Promise<void>
  saveVersion(sessionId: string, target?: string): Promise<{ version: number; created: boolean }>
  /** The versions one of the session's artefacts keeps, from its running preview (PRDCT-4494). */
  versions(sessionId: string, target?: string): Promise<ArtefactVersions>
  /** The session lets go of one of its artefacts (`target`), or of all, for every window and Mac. */
  close(sessionId: string, target?: string): Promise<void>
  /** A session's artefacts changed: its front one (null once none is left) and, from a
   *  server that keeps several (PRDCT-5022), all of them, oldest first, the front last. */
  onChanged(
    callback: (change: {
      sessionId: string
      artefact: Artefact | null
      artefacts?: readonly Artefact[]
    }) => void
  ): () => void
  /** The preview died under its holders: hold again. */
  onPreviewExited(callback: (sessionId: string) => void): () => void
  /** The agent asked to present the session's artefact in a window of its own (PRDCT-4980). */
  onPresentRequested(callback: (sessionId: string) => void): () => void
  /** The Slideless copy of a machine: this Mac when serverId is absent, else a connected server. */
  slidelessState(serverId?: string): Promise<SlidelessState>
  installSlideless(serverId?: string): Promise<SlidelessState>
  onSlidelessState(
    callback: (change: { serverId: string | null; state: SlidelessState }) => void
  ): () => void
  /** The Slideless accounts of a machine (PRDCT-4266): this Mac when serverId is absent, else a
   *  connected server. When they cannot be listed, `error` says why (and `needsUpdate` when an
   *  update of Clave's Slideless is the cure). */
  slidelessAccounts(serverId?: string): Promise<SlidelessAccounts>
  /** The accounts with each sign-in tried on its site. */
  checkSlidelessAccounts(serverId?: string): Promise<SlidelessAccounts>
  addSlidelessSite(url: string, serverId?: string): Promise<SlidelessAccounts>
  /** The machine's « New links go to »: one of its sites (an origin), or none. */
  setNewLinksSite(origin: string | null, serverId?: string): Promise<SlidelessAccounts>
  /** Run the fix a site's profile offers when it asks nothing (`check`, `remove_profile`). */
  runSlidelessFix(origin: string, kind: string, serverId?: string): Promise<SlidelessAccounts>
  /** Start a site's e-mail code sign-in: answered when the code is asked (`code_asked`), or at
   *  its end. `hub` answers a `pick_hub` fix, `email` a `pick_login` one (and any other's address). */
  startSlidelessSignIn(
    origin: string,
    options: { email?: string; hub?: string },
    serverId?: string
  ): Promise<SlidelessSignIn>
  /** Give a sign-in its code: answered at its end (`done` or `failed`). */
  answerSlidelessSignIn(id: string, code: string, serverId?: string): Promise<SlidelessSignIn>
  cancelSlidelessSignIn(id: string, serverId?: string): Promise<void>
  /** Sign a site in with a key, given to the command on its input. */
  pasteSlidelessKey(origin: string, key: string, serverId?: string): Promise<SlidelessAccounts>
  /** The deck and the links Clave made of one of a session's artefacts (PRDCT-4266). */
  artefactDeck(sessionId: string, target: string): Promise<ArtefactDeck>
  /** Push the artefact to its deck and make a link with the settings asked: `deck_gone` when
   *  the deck Clave knew is no longer on its site (then `newDeck` is the person's call). */
  shareArtefact(
    sessionId: string,
    target: string,
    request: ArtefactShareRequest
  ): Promise<ArtefactShareResult>
  /** Revoke one of the links Clave made to the artefact's deck. */
  revokeArtefactLink(sessionId: string, target: string, tokenId: string): Promise<ArtefactDeck>
}

/** A session's deck alone in a window of its own (PRDCT-4980). */
export interface PresentationAPI {
  /** Show the preview at `url` (a loopback address this window holds) in the
   *  session's presentation window, a plain window on this window's display
   *  (PRDCT-5167); a second call moves it to `url` and brings it forward.
   *  False: this window is not the one presenting it (another window of this
   *  Mac is, or the person closed that presentation), and it should let go. */
  show(sessionId: string, url: string, title: string, presentationId: string): Promise<boolean>
  /** Close the session's presentation, if this window is the one presenting it. */
  close(sessionId: string): Promise<void>
  /** A presentation this window presents was closed (Escape, or by hand). */
  onClosed(callback: (closed: { sessionId: string; presentationId: string }) => void): () => void
}

export interface ElectronAPI extends FleetDesktopAPI {
  /** What the server said it cannot do (a declared CapabilityUnavailable on a
   *  routed call), or null once a routed call succeeds again. The page shows
   *  it where the sessions would be (ServerNotice). */
  onServerRefusal: (
    callback: (refusal: { capability: string; message: string } | null) => void
  ) => () => void
  /** The window's server connection opened, or came back after a loss: the
   *  moment to ask again for a read that was lost (PRDCT-3526). Never heard
   *  by a window on IPC for good. */
  onServerConnected: (callback: () => void) => () => void
  sessionsList: () => Promise<Session[]>
  /** Which tab opened which, as main keeps it across a window reload
   *  (`sessions/lineage.ts`, PRDCT-4193): child session id or key → opener
   *  id. The window's name tie-break reads it after a reload, when its own
   *  memory of the opens is gone. */
  lineageParents: () => Promise<Record<string, string>>
  /** Register stream/exit listeners first, then await this before writing. */
  sessionsSubscribe: (id: string) => Promise<Session>
  /** Release this view's subscription, then remove its stream/exit listeners. */
  sessionsUnsubscribe: (id: string) => Promise<void>
  sessionsWrite: (id: string, input: Uint8Array | SessionInput) => Promise<void>
  /** Set the view a session is read in (`<pluginId>/<viewId>`), null to clear
   *  it; returns the updated record. */
  sessionsSetView: (id: string, viewId: string | null) => Promise<Session>
  sessionsModels: (id: string) => Promise<ModelOption[]>
  // ── PRDCT-4300: provider then model, and the conversation moves ──
  /** The chat providers this Mac can run a tab on: the built-in adapters
   *  present in this build (Claude, Codex, the echo fixture when enabled). */
  adaptersList: () => Promise<ProviderChoice[]>
  /** A provider's models with no session of it open: asked of the CLI once
   *  per boot (Claude's initialize on a short-lived process, Codex's
   *  model/list on its app-server) and cached. */
  adaptersModels: (adapterId: string, cwd: string) => Promise<ModelOption[]>
  /** Which road a move of this tab to `adapterId` would take, before any
   *  byte is written: convert through the session bridge, or a handoff
   *  message, with the reason in the person's words. */
  providerSwitchPlan: (sessionId: string, adapterId: string) => Promise<ProviderSwitchPlan>
  /** Convert this tab's conversation into a Codex thread in the account's
   *  home and read it back through the real Codex; refused with a reason
   *  when the thread did not come back whole. */
  providerSwitchConvert: (
    sessionId: string,
    target: { codexAccountId?: string; model?: string }
  ) => Promise<{ ok: true; threadId: string } | { ok: false; reason: string }>
  /** Write the full conversation beside the work (`<userData>/handoffs/<id>.md`)
   *  and read the worktree's `git diff --stat`, for the handoff message. */
  providerSwitchHandoff: (
    sessionId: string,
    tape: string
  ) => Promise<{ path: string; diffStat: string | null }>
  sessionsCommands: (id: string) => Promise<CommandOption[]>
  /** One control request to the session's provider, from the closed set the
   *  native panels send (the MCP servers, the plugins); answers the provider's
   *  own response. */
  sessionsControl: (id: string, request: SessionControl) => Promise<Record<string, unknown>>
  sessionsCapabilities: (id: string) => Promise<{ images: boolean }>
  /** A resumed conversation's past: the page ending at `before` (the end when
   *  absent), oldest first, with what to ask for the page older than it. */
  sessionsHistory: (id: string, before?: number, limit?: number) => Promise<HistoryPage>
  sessionsTimeline: (id: string, before?: number, limit?: number) => Promise<TimelinePage | null>
  sessionsFiles: {
    prepare(sessionId: string, source: AttachmentSource): Promise<FileAttachment>
    pick(): Promise<string[]>
    preview(file: FileAttachment): Promise<AttachmentPreview>
    open(file: FileAttachment): Promise<void>
  }
  onSessionStream: (id: string, callback: (stream: SessionStream) => void) => () => void
  onSessionStreamExit: (id: string, callback: (code: number) => void) => () => void

  pluginsList: () => Promise<import('../main/plugins/plugin-store').PluginRecord[]>
  /** Open a plugin's surface view on one session. The returned lease is the
   *  only name a later call gives; the session id never travels again. */
  pluginsViewLease: (
    pluginId: string,
    viewId: string,
    sessionId: string
  ) => Promise<{ leaseId: string; url: string; sessionId: string }>
  /** One call from a guest page, relayed by the pane holding the lease. Main
   *  re-checks the plugin's grants on every one of them. */
  pluginsViewRequest: (leaseId: string, method: string, params?: unknown) => Promise<unknown>
  pluginsViewRevoke: (leaseId: string) => Promise<void>
  onPluginViewEvent: (leaseId: string, callback: (event: SessionEvent) => void) => () => void
  pluginsEnable: (
    id: string,
    grants: import('@clave/plugin-sdk').PluginPermission[]
  ) => Promise<void>
  pluginsDisable: (id: string) => Promise<void>
  pluginsLink: (folder?: string) => Promise<string | null>
  pluginsRemove: (id: string) => Promise<void>
  pluginsCommand: (id: string, command: string) => Promise<void>
  /** Run a plugin's action on a target; answers the page it opens, if any. */
  pluginsInvokeAction: (
    pluginId: string,
    actionId: string,
    target: import('@clave/plugin-sdk').PluginActionTarget
  ) => Promise<import('@clave/plugin-sdk').PluginActionResult>
  /** The rows a plugin's action shows for a target before it runs. */
  pluginsPreviewAction: (
    pluginId: string,
    actionId: string,
    target: import('@clave/plugin-sdk').PluginActionTarget
  ) => Promise<import('@clave/plugin-sdk').PluginActionPreviewRow[]>
  pluginsPanel: (id: string, panel: string) => Promise<{ url: string }>
  /** Report the focused session to the plugin host, which pushes it to plugins as
   *  `context.changed`. Null clears this window's report. */
  pluginsContext: (sessionId: string | null) => Promise<void>
  pluginsSecrets: () => Promise<PluginSecretPrompt[]>
  pluginsSecretReply: (id: string, value: string | null) => Promise<void>
  onPluginsChanged: (callback: () => void) => () => void
  /** `process.platform` of the main process. The renderer reads it only to
   *  decide whether to hold room for window buttons drawn inside our own
   *  chrome — macOS does, Windows and Linux do not. */
  platform: NodeJS.Platform

  launchProfilesList: () => Promise<LaunchProfilePreferences>
  launchProfileUpsert: (profile: LaunchProfile) => Promise<LaunchProfilePreferences>
  launchProfileDelete: (profileId: string) => Promise<LaunchProfilePreferences>
  launchProfileSetGlobal: (
    family: LauncherFamily,
    profileId: string | null
  ) => Promise<LaunchProfilePreferences>
  launchProfileSetWorkspace: (
    workspaceId: string,
    family: LauncherFamily,
    profileId: string | null
  ) => Promise<LaunchProfilePreferences>
  /** This Mac's helpers (PRDCT-4330): every declared one with its switch,
   *  model and account; a write answers the whole list. A server's are
   *  `fleetHelpers` / `fleetHelperSet`. */
  helpersList: () => Promise<HelperPreference[]>
  helperSet: (helperId: string, patch: HelperPreferencePatch) => Promise<HelperPreference[]>
  /** This Mac's decisions (PRDCT-5179): every declared one with its switch;
   *  a write answers the whole list. A server's are `fleetDecisions` /
   *  `fleetDecisionSet`. */
  decisionsList: () => Promise<DecisionPreference[]>
  decisionSet: (decisionId: string, patch: DecisionPreferencePatch) => Promise<DecisionPreference[]>
  /** This Mac's writing styles (PRDCT-5166): the built-in styles and its
   *  own, the default a tab starts with, and Claude Code's output style.
   *  Every write answers the whole view. A server's are `fleetWritingStyles`
   *  and the `fleetWritingStyle*` members. */
  writingStylesList: () => Promise<WritingStylesView>
  writingStyleSave: (draft: WritingStyleDraft) => Promise<WritingStylesView>
  writingStyleDelete: (id: string) => Promise<WritingStylesView>
  writingStyleSetDefault: (id: string | null) => Promise<WritingStylesView>
  writingStyleImportClaude: () => Promise<WritingStylesView>
  /** This Mac's integrations (PRDCT-4410): the ElevenLabs key sealed on the
   *  machine, its account check, the voice and model. Every write answers
   *  the status, which never carries the key. A server's are
   *  `fleetIntegrations` and the `fleetElevenLabs*` members. */
  integrationsRead: () => Promise<IntegrationsStatus>
  elevenLabsSetKey: (apiKey: string) => Promise<IntegrationsStatus>
  elevenLabsCheck: () => Promise<IntegrationsStatus>
  elevenLabsRemove: () => Promise<IntegrationsStatus>
  elevenLabsSetVoice: (
    voiceId: string,
    voiceName: string,
    modelId: ElevenLabsModelId | undefined
  ) => Promise<IntegrationsStatus>
  elevenLabsVoices: () => Promise<{ voices: ElevenLabsVoice[] }>
  /** A voice's preview sample, fetched by this Mac's server (PRDCT-4411).
   *  A failure is a result, never a rejection. */
  elevenLabsPreview: (voiceId: string) => Promise<SpeakResult>
  /** This Mac's Jev key (PRDCT-5179), the same road as the ElevenLabs key:
   *  every write answers the status of both, never the key. A server's are
   *  the `fleetJev*` members. */
  jevSetKey: (apiKey: string) => Promise<IntegrationsStatus>
  jevCheck: () => Promise<IntegrationsStatus>
  jevRemove: () => Promise<IntegrationsStatus>
  spawnSession: (
    cwd: string,
    options?: {
      dangerousMode?: boolean
      model?: string
      claudeMode?: boolean
      antigravityMode?: boolean
      codexMode?: boolean
      piMode?: boolean
      opencodeMode?: boolean
      vibeMode?: boolean
      claudeAgentsMode?: boolean
      resumeSessionId?: string
      claudeSessionId?: string
      piSessionId?: string
      launchProfileId?: string
      launchProfile?: LaunchProfile
      piProvider?: string
      piThinking?: PiThinkingLevel
      initialCommand?: string
      autoExecute?: boolean
      initialPrompt?: string
      tmuxMode?: boolean
      adoptTmuxName?: string
      adoptSessionId?: string
      configDir?: string
      claudeProfileId?: string
      claudeProfileLabel?: string
      /** The Codex account (ADR 0002); codex mode only. */
      codexAccountId?: string
      codexAccountLabel?: string
      /** The mode a Claude session asks under short of bypass, and the
       *  reasoning effort (PRDCT-4191/4236): a resume brings them back. */
      permissionMode?: 'default' | 'acceptEdits' | 'plan' | 'auto' | 'dontAsk'
      effort?: string
      /** Bypass kept reachable to a session resumed in another mode. */
      allowDangerous?: boolean
      workspaceId?: string
      /** Spawning the hidden half of something else — persisted on the record
       *  so the next launch restores it as that half, not as a tab. */
      link?: SessionLink
      /** The tab whose agent opened this one — persisted on the record. */
      spawnedBy?: string
      /** The same tab, nested or not (PRDCT-4192) — persisted on the record. */
      openedBy?: string
      // Lane C of the harness wave (PRDCT-4496): the stored connection a Pi or OpenCode tab runs on; never its value.
      connectionId?: string
      connectionLabel?: string
      /** Antigravity's permission setting, a default and never a pick. */
      permissionDefault?: string
      /** `permissionMode` repeats that setting, for an older server. */
      permissionModeFromSetting?: boolean
      /** The writing style the tab starts with (PRDCT-5166): a style's id or
       *  exact name, or `none`; absent, the machine's default. */
      writingStyle?: string
    }
  ) => Promise<SessionInfo>
  writeSession: (id: string, data: string) => void
  startSession: (id: string, cols: number, rows: number) => void
  resizeSession: (id: string, cols: number, rows: number) => void
  killSession: (id: string) => Promise<void>
  listSessions: () => Promise<SessionInfo[]>
  setSessionDisplayName: (
    id: string,
    displayName: string | null,
    userRenamed: boolean
  ) => Promise<void>
  setSessionViewRecord: (
    id: string,
    view: { url: string; title?: string; command?: string; cwd?: string } | null
  ) => Promise<void>
  /** PRDCT-4123: one change to the tab's work assignment, through the
   *  server; answers every record rewritten, the tab's own first, and the
   *  names an accepted handover gave. */
  sessionsChangeWork: (id: string, change: WorkChange) => Promise<WorkChangeResult>
  /** PRDCT-4997: nest the tab under another tab, or take it out with null,
   *  through the server; a refusal rejects with the rule's sentence. */
  sessionsNest: (id: string, under: string | null) => Promise<NestResult>
  /** PRDCT-5678: hand the tab `from` over to the tab `to` through the
   *  server (the rule decides, the records are written, the windows told);
   *  a refusal rejects with the rule's sentence, marked. */
  sessionsHandOver: (from: string, to: string, name?: string) => Promise<HandoverPlan>
  /** PRDCT-5678: what a successor of `from` would inherit, refused as the
   *  handover would refuse on `from`'s side. */
  sessionsPreviewHandOver: (from: string) => Promise<HandoverPreview>
  setSessionWorkspace: (id: string, workspaceId: string | null) => Promise<void>
  tmuxAvailable: () => Promise<boolean>
  listSessionRecords: (filter?: { ids?: string[] }) => Promise<SessionRecord[]>
  /** Claim local running orphan chats for the primary window, without spawning. */
  adoptRunningChats: () => Promise<SessionRecord[]>
  onSessionRegistered: (callback: () => void) => () => void
  /** The attached server's surviving records for this window (restore top-up);
   *  empty in-process. */
  listServerRestoreRecords: () => Promise<SessionRecord[]>
  /** Whether the server holds a record this window would bring back, asked
   *  through main so the window does not connect to find out (PRDCT-3527). */
  serverHasRestoreRecords: () => Promise<boolean>
  /** Whether the boot's `listSessionRecords()` read is every adoptable record
   *  (inside the app) or the server's come after it through the top-up
   *  (attached, or while main has named no server yet). The boot's layout
   *  merge keeps the saved layout's session ids as survivors when it is not
   *  (PRDCT-3432). */
  bootRecordsComplete: () => Promise<boolean>
  discardSessionRecord: (key: string) => Promise<void>
  onSessionRehome: (callback: (payload: RehomePayload) => void) => () => void
  onSessionRemovedForRehome: (callback: (sessionId: string) => void) => () => void
  onGroupRemovedForMove: (callback: (groupId: string) => void) => () => void
  ackRehomed: (sessionIds: string[]) => void
  // ── Wave 4, lane D: what the served agent tools did to a session (push only) ──
  onSessionRenamed: (callback: (payload: { id: string; name: string }) => void) => () => void
  /** PRDCT-4123: a tab's work assignment changed on its record; null when it
   *  belongs to no wave or lane any more. */
  onSessionWorkChanged: (
    callback: (payload: { id: string; work: WorkAssignment | null }) => void
  ) => () => void
  /** PRDCT-5179: which projects a tab works on was read again; null when
   *  its record holds no reading. */
  onSessionProjectsRead: (
    callback: (payload: { id: string; projects: TabProjects | null }) => void
  ) => () => void
  /** PRDCT-4997: the tab a tab is nested under changed on its record; null
   *  when it was taken out. */
  onSessionNested: (callback: (payload: { id: string; under: string | null }) => void) => () => void
  /** PRDCT-5678: the tab a tab answers as its opener changed on its record
   *  (a handover re-pointed it); null when it answers nobody now. */
  onSessionOpenerChanged: (
    callback: (payload: { id: string; openedBy: string | null }) => void
  ) => () => void
  onSessionPageChanged: (
    callback: (payload: {
      id: string
      page: { url: string; title?: string; command?: string; cwd?: string } | null
      servingSessionId: string | null
    }) => void
  ) => () => void
  onSessionTyped: (callback: (payload: { id: string; from: string | null }) => void) => () => void
  onSessionRestarting: (callback: (payload: { id: string }) => void) => () => void
  /** The session runs on `model` now, as its provider said it (PRDCT-4256). */
  onSessionModelChanged: (callback: (payload: { id: string; model: string }) => void) => () => void
  /** PRDCT-4540: the tab's process went off its connection, or back on it. */
  onSessionConnectionChanged: (
    callback: (payload: { id: string; leftFor: string | null }) => void
  ) => () => void
  onSessionRestarted: (
    callback: (payload: {
      id: string
      resumed: boolean
      requestId?: string
      account: {
        claudeProfileId?: string
        claudeProfileLabel?: string
        codexAccountId?: string
        codexAccountLabel?: string
      }
    }) => void
  ) => () => void
  onPinnedGroupLaunched: (
    callback: (payload: { pinnedId: string; groupId: string; windowKey: string }) => void
  ) => () => void
  onSessionData: (id: string, callback: (data: string) => void) => () => void
  onSessionExit: (id: string, callback: (exitCode: number) => void) => () => void
  /** A chat session's CLI reported its account's limit and which cap it hit
   *  (ADR 0002, PRDCT-4302); both transports. */
  onSessionLimitReported: (
    callback: (payload: { id: string; report: LimitReport }) => void
  ) => () => void
  /** The account served that session a turn again after its limit report
   *  (PRDCT-4415): the report is closed; both transports. */
  onSessionLimitCleared: (callback: (payload: { id: string }) => void) => () => void
  onSessionAutoTitle: (sessionId: string, callback: (title: string) => void) => () => void
  onPlanDetected: (sessionId: string, callback: (planPath: string) => void) => () => void
  onClearDetected: (
    sessionId: string,
    callback: (newClaudeSessionId: string | null) => void
  ) => () => void
  onAgentState: (sessionId: string, callback: (state: string) => void) => () => void
  onMcpCommand: (
    callback: (msg: { requestId: string; command: string; payload: unknown }) => void
  ) => () => void
  mcpRespond: (response: {
    requestId: string
    ok: boolean
    result?: unknown
    error?: string
  }) => void
  captureExchangeMessage: (payload: {
    ts: string
    sender: ExchangeEndpoint
    target: ExchangeEndpoint
    text: string
    provenance: string
    delivered: boolean
  }) => void
  captureTabSpawn: (payload: {
    ts: string
    spawner: ExchangeEndpoint
    session: ExchangeEndpoint
    prompt: string | null
    model: string | null
  }) => void
  captureSessionState: (payload: {
    ts: string
    session: ExchangeEndpoint
    state: 'working' | 'idle' | 'blocked' | 'exited'
    previous: 'working' | 'idle' | 'blocked' | 'exited' | null
    source: 'hooks' | 'pty'
  }) => void
  captureTabClosed: (payload: {
    ts: string
    session: ExchangeEndpoint
    by: 'user' | 'agent' | 'app'
    closer: ExchangeEndpoint | null
  }) => void
  /** The activity record (PRDCT-3384, PRDCT-3385): one `DayActivity` per
   *  local day of the range, inclusive, and the push when a row lands. */
  activityQuery: (from: string, to: string, detail?: boolean) => Promise<ActivityAnswer>
  onActivityChanged: (callback: () => void) => () => void
  /** A run state the renderer alone sees (a Codex terminal's title), reported
   *  so main holds one state per session. */
  sessionsReportState: (id: string, state: 'idle' | 'working' | 'blocked') => Promise<void>
  /** Session history (PRDCT-1738). A ledger row per placement change,
   *  fire-and-forget; the folded list for the dialog. */
  historyStamp: (row: HistoryLedgerRow) => void
  /** The ledger told what a closing tab runs on, from its record, before the
   *  record goes (PRDCT-4236): awaited before the kill, never a reason to fail it. */
  historyRestamp: (sessionId: string) => Promise<void>
  historyList: () => Promise<{ entries: HistoryListEntry[]; skippedLines: number }>
  /** The message trail's read: a live tab's conversation as turns.
   *  `configDir` is the tab's own account directory, when it ran with one:
   *  its transcript lives there rather than under `~/.claude`. */
  historyConversation: (
    cwd: string,
    claudeSessionId: string,
    provider?: 'claude' | 'pi',
    configDir?: string
  ) => Promise<{ exists: boolean; turns: ConversationTurn[] }>
  /** Click-to-scroll: tmux-backed tabs are driven in main (`tmux: true`);
   *  plain ones answer `tmux: false` and the caller scans xterm's buffer. */
  scrollSessionToText: (
    id: string,
    needle: string,
    fromBottom: number
  ) => Promise<{ tmux: boolean }>
  /** A scoped substring search through the named sessions' transcripts;
   *  hits stream through `onHistorySearchHits`, the promise carries the end. */
  historySearch: (request: {
    requestId: string
    query: string
    scopes: HistorySearchScope[]
    claudeSessionIds: string[]
  }) => Promise<{ requestId: string; filesSearched: number; truncated: boolean }>
  historySearchCancel: (requestId: string) => void
  onHistorySearchHits: (
    callback: (progress: { requestId: string; hits: HistorySearchHit[] }) => void
  ) => () => void
  /** A `/clear` rotated the tab's transcript: the record follows the new id
   *  so a restart resumes the conversation the user is actually in. */
  setSessionClaudeSessionId: (id: string, claudeSessionId: string) => Promise<void>
  secretList: () => Promise<SecretRequestView[]>
  secretSubmit: (id: string, secret: string) => Promise<SecretRequestView>
  secretDismiss: (id: string) => Promise<SecretRequestView>
  onSecretRequestsChanged: (callback: (requests: SecretRequestView[]) => void) => () => void
  /**
   * A session's HTML artefact (PRDCT-4474), on the server the session runs
   * on: this Mac's own server for its own sessions, a connected server for
   * its sessions, their ids keyed as the window keys them.
   */
  artefacts: ArtefactsAPI
  /** A group's pages (PRDCT-6246), on the server that read its `.clave`. */
  pages: PagesAPI
  presentation: PresentationAPI
  linkedDocuments: LinkedDocumentsAPI
  // ── ADR 0004: the routines a server schedules, read and driven from the toolbar ──
  // ── Issue #407: the relay address and the relay client's state (Settings → Mobile) ──
  mobileRelayRead: () => Promise<string>
  mobileRelaySet: (url: string) => Promise<string>
  mobileRelayStatus: () => Promise<import('../shared/mobile-relay-types').MobileRelayStatus>
  routinesList: () => Promise<import('@clave/contract/routines/model').RoutinesListing>
  routinesRunNow: (key: string) => Promise<import('@clave/contract/routines/model').RoutineRun>
  routinesDismiss: (runId: string) => Promise<void>
  /** The run's conversation continued: in the panel (the session re-homed to this window) or as a tab (a new session this window places). */
  routinesOpenDiscussion: (runId: string, mode: 'panel' | 'tab') => Promise<{ sessionId: string }>
  // ── PRDCT-4242: the routines the server keeps in its own store ──
  routinesCreate: (
    input: import('@clave/contract/routines/model').RoutineCreateInput
  ) => Promise<import('@clave/contract/routines/model').RoutineView>
  routinesUpdate: (
    key: string,
    patch: import('@clave/contract/routines/model').RoutinePatch
  ) => Promise<import('@clave/contract/routines/model').RoutineView>
  routinesDelete: (key: string) => Promise<void>
  routinesPause: (
    key: string,
    paused: boolean
  ) => Promise<import('@clave/contract/routines/model').RoutineView>
  /** This Mac's own name as a server (PRDCT-4241): what a routine's runsOn places it by. */
  routinesOwnName: () => Promise<string>
  /** Set this Mac's own name as a server; answers the name in force. */
  routinesSetOwnName: (name: string) => Promise<string>
  onRoutinesChanged: (callback: () => void) => () => void
  /** A connected server's run deck written under this Mac's user data and
   *  registered with the preview protocol (PRDCT-4149): its `clave-preview://` URL. */
  routinesCacheRemoteDeck: (
    serverId: string,
    runId: string,
    html: string
  ) => Promise<{ url: string }>
  copyOfferList: () => Promise<CopyOfferView[]>
  copyOfferCopy: (id: string) => Promise<CopyOfferView>
  copyOfferDismiss: (id: string) => Promise<void>
  copyOfferDismissSession: (sessionId: string) => Promise<void>
  onCopyOffersChanged: (callback: (offers: CopyOfferView[]) => void) => () => void
  saveDiscussion: (
    cwd: string,
    claudeSessionId: string,
    sessionName: string,
    extras?: { sessionType?: string | null; locationId?: string | null }
  ) => Promise<{ success: boolean; error?: string }>
  savePlan: (
    cwd: string,
    claudeSessionId: string,
    sessionName: string,
    extras?: { sessionType?: string | null; locationId?: string | null }
  ) => Promise<{ success: boolean; error?: string }>
  /** Ask where to save a conversation written as Markdown, and write it.
   *  `error: 'cancelled'` when the reader closed the dialog. */
  saveTranscript: (
    markdown: string,
    fileName: string
  ) => Promise<{ success: boolean; error?: string; path?: string }>
  openExternal: (url: string) => Promise<void>
  /** The exchange timeline's digest: what the reader needs from a run of
   *  messages other tabs sent. A failure is a result, never a rejection. */
  exchangeDigest: (request: DigestRequest) => Promise<DigestResult>
  /** Every digest already read for a tab, by the key of its messages. */
  exchangeDigestsOf: (sessionId: string) => Promise<Record<string, DigestDone>>
  /** The title of a card of the agent's working notes, and whether a note
   *  needs the reader (PRDCT-4212). A failure is a result, never a rejection. */
  workDigest: (request: WorkDigestRequest) => Promise<WorkDigestResult>
  /** Every work digest already read for a tab, by the key of its notes. */
  workDigestsOf: (sessionId: string) => Promise<Record<string, WorkDigestDone>>
  /** Folio: a finished answer written for the ear, to be read aloud, keyed
   *  by its clipped markdown (`spokenKey`). A failure is a result, never a
   *  rejection. */
  spokenRendering: (request: SpokenRequest) => Promise<SpokenResult>
  /** Every spoken rendering already read for a tab, by key. */
  spokenRenderingsOf: (sessionId: string) => Promise<Record<string, SpokenDone>>
  /** Folio: the title of a page, from the reader's clipped message
   *  (`pageTitleKey`). A failure is a result, never a rejection. */
  /** Folio: a part of a page's spoken rendering in the ElevenLabs voice of
   *  the server the tab runs on (PRDCT-4411). A failure is a result with its
   *  reason (no key, no voice, refused, credits spent…), never a rejection. */
  speakText: (request: SpeakRequest) => Promise<SpeakResult>
  /** Which projects these tabs work on (PRDCT-5179), read by the server that
   *  owns them with its Jev key and kept on each tab's record. The ids of one
   *  call share one owner. « No key » and « switched off » are each tab's
   *  `reason`, never a rejection. */
  readTabProjects: (sessionIds: string[]) => Promise<{ tabs: TabProjectsRead[] }>
  pageTitle: (request: PageTitleRequest) => Promise<PageTitleResult>
  /** Every page title already read for a tab, by key. */
  pageTitlesOf: (sessionId: string) => Promise<Record<string, PageTitleDone>>
  /** The GitHub pull request panel's reads and writes, through the user's own
   *  `gh`. A failure is a result, never a rejection: the panel names the kind. */
  githubPull: (ref: PullRef) => Promise<GithubResult<PullRequestView>>
  githubPullDiff: (ref: PullRef) => Promise<GithubResult<PullDiffFile[]>>
  githubPullComment: (ref: PullRef, body: string) => Promise<GithubResult<void>>
  githubPullReview: (ref: PullRef, event: ReviewEvent, body: string) => Promise<GithubResult<void>>
  githubPullMerge: (ref: PullRef, method: MergeMethod) => Promise<GithubResult<void>>
  checkPort: (port: number) => Promise<boolean>
  /** HTTP liveness probe (any HTTP response = true). Stricter than checkPort:
   *  proves a server answers, not just that something bound the port. */
  probeServerUrl: (url: string, timeoutMs?: number) => Promise<boolean>
  /** The browser profile a server's loopback page is shown in (PRDCT-4500):
   *  its partition, set up on the first call. Rejects for an unknown server. */
  serverViewProfile: (serverId: string) => Promise<{ partition: string }>
  /** Whether the server shows a page at `url`, an http address on its own
   *  loopback, asked through the server (PRDCT-4500). */
  /** `not-carried`: the server answered and has no road for its own pages (an older Clave). */
  probeServerViewUrl: (
    serverId: string,
    url: string,
    timeoutMs: number
  ) => Promise<'up' | 'down' | 'not-carried'>
  // ── Lane B (server wave): a Mac as a server, the tailnet scan ──
  /** The tailnet's machines and which of them answer as a Clave server. */
  serverSetupScan: () => Promise<TailnetScan>
  /** What this Mac has installed as a server, and whether it runs. */
  serverSetupInstallStatus: () => Promise<ServerInstallStatus>
  /** Installs (or updates) this Mac's server and saves it as a connection;
   *  a second call while one runs answers the same run. */
  serverSetupInstall: () => Promise<ServerInstallResult>
  /** Puts this Mac's server token on the clipboard; the token never crosses to the window. */
  serverSetupCopyToken: () => Promise<void>
  onServerSetupProgress: (callback: (progress: ServerInstallProgress) => void) => () => void
  openPath: (filePath: string) => Promise<string>
  /** Register an HTML file with the clave-preview protocol; returns the URL an
   *  in-app preview iframe loads it from (assets scoped to the file's directory). */
  registerHtmlPreview: (filePath: string) => Promise<{ url: string }>
  openFolderDialog: (defaultPath?: string) => Promise<string | null>
  /** A native file picker; the chosen path, or null when the person cancelled (PRDCT-4157). */
  openFileDialog: (defaultPath?: string) => Promise<string | null>
  onUpdateAvailable: (callback: (version: string) => void) => () => void
  onUpdateDownloaded: (callback: (version: string) => void) => () => void
  onDownloadProgress: (callback: (progress: DownloadProgress) => void) => () => void
  onDownloadError: (callback: (message: string) => void) => () => void
  onUpdaterState: (callback: (state: UpdaterState) => void) => () => void
  onOpenSettingsSection: (callback: (section: string) => void) => () => void
  /** The menu's "Debug Clave…" asks this window to open its triage. */
  onOpenTriage: (callback: () => void) => () => void
  onboardingGetState: () => Promise<OnboardingState>
  onboardingAgents: (fresh?: boolean) => Promise<OnboardingAgent[]>
  onboardingInstall: (id: InstallableAgentId) => Promise<OnboardingInstallResult>
  onboardingComplete: () => Promise<void>
  onboardingSetChatView: (viewId: string) => Promise<void>
  onboardingCreateFolder: (parent: string, name: string) => Promise<string>
  onOpenOnboarding: (callback: () => void) => () => void
  onMissionControlEntered: (callback: () => void) => () => void
  onMissionControlExited: (callback: () => void) => () => void
  missionControlGetEnabled: () => Promise<boolean>
  missionControlSetEnabled: (enabled: boolean) => Promise<void>
  setAppIcon: (icon: string) => Promise<void>
  /** A trackpad haptic (macOS Force Touch); fire-and-forget, no-op elsewhere. */
  hapticTick: (pattern?: 'alignment' | 'generic' | 'level') => void
  getUsername: () => Promise<string | null>
  getAppVersion: () => Promise<string>
  installUpdate: () => Promise<void>
  startDownload: (attempt?: 'first' | 'retry') => Promise<void>
  openUpdaterLog: () => Promise<string>
  openReleasesPage: () => Promise<void>
  cancelDownload: () => Promise<void>
  getUpdaterState: () => Promise<UpdaterState>
  checkForUpdates: () => Promise<UpdaterState>
  /** "Receive pre-release builds": persisted, applied, and a check run at once. */
  setPrereleaseUpdates: (enabled: boolean) => Promise<UpdaterState>
  /** The agent CLIs Clave keeps current (`src/main/agent-updates/`). */
  getAgentUpdates: () => Promise<AgentUpdatesState>
  checkAgentUpdates: () => Promise<AgentUpdatesState>
  updateAgent: (id: AgentUpdateId) => Promise<AgentUpdatesState>
  setAgentAutoUpdate: (enabled: boolean) => Promise<AgentUpdatesState>
  onAgentUpdatesState: (callback: (state: AgentUpdatesState) => void) => () => void
  getPathForFile: (file: File) => string
  persistDroppedFile: (sourcePath: string) => Promise<string | null>
  showNotification: (options: {
    title: string
    body: string
    sessionId: string
  }) => Promise<'shown' | 'skipped-focused' | 'unsupported'>
  onNotificationClicked: (callback: (sessionId: string) => void) => () => void
  listFiles: (cwd: string) => Promise<{ files: string[]; truncated: boolean }>
  readDir: (rootCwd: string, dirPath: string) => Promise<DirEntry[]>
  existsSync: (rootCwd: string, relPath: string) => boolean
  readFile: (rootCwd: string, filePath: string) => Promise<FileReadResult>
  statFile: (rootCwd: string, filePath: string) => Promise<FileStat>
  writeFile: (rootCwd: string, filePath: string, content: string) => Promise<void>
  createFile: (rootCwd: string, filePath: string) => Promise<void>
  createDirectory: (rootCwd: string, dirPath: string) => Promise<void>
  showItemInFolder: (fullPath: string) => Promise<void>
  watchDir: (cwd: string, dirs?: string[]) => Promise<void>
  unwatchDir: () => Promise<void>
  onFsChanged: (callback: (cwd: string, changedDirs: string[]) => void) => () => void
  // The sidebar on the server (PRDCT-3241): this window's layout with the
  // revision a write must name; a stale write is refused with the current
  // snapshot; every change, whoever made it, arrives on the listener.
  sidebarLayoutLoad: () => Promise<SidebarLayoutSnapshot>
  sidebarLayoutSave: (
    data: { groups: unknown[]; displayOrder: string[] },
    baseRevision?: number
  ) => Promise<SidebarSaveResult>
  onSidebarLayoutChanged: (callback: (event: SidebarLayoutChanged) => void) => () => void
  // The state and every write result carry the state's stamp (wave 5,
  // lane A, PRDCT-3405): the window drops a fold that is not newer than the
  // last stamp it loaded, wrote or took in.
  // ── Paired workspaces (PRDCT-4151) ──
  serverPairingsLoad: () => Promise<ServerPairings>
  serverPairingsChange: (change: ServerPairingChange) => Promise<ServerPairings>
  onServerPairingsChanged: (callback: (state: ServerPairings) => void) => () => void
  workspaceLoad: () => Promise<WorkspaceState>
  workspaceUpdateRegistry: (
    workspaces: Workspace[]
  ) => Promise<WorkspaceWritten | { ok: false; reason: 'invalid' }>
  /** The server adds the workspace (PRDCT-5822): checks the folder, trusts
   *  it, mints the id; the answer carries the state it left, stamped. */
  workspaceAdd: (input: {
    rootDir: string
    key?: string
    /** The Claude account's label (PRDCT-6183). */
    claudeAccount?: string
    name?: string
    profileFile?: string | null
  }) => Promise<WorkspaceAddResult>
  workspaceUpdatePins: (scope: string | null | 'all', pins: unknown[]) => Promise<WriteResult>
  workspaceSetLastActive: (workspaceId: string | null) => Promise<{ ok: true }>
  onWorkspaceStateChanged: (
    callback: (state: { workspaces: Workspace[]; pins: unknown[] } & WorkspaceStamp) => void
  ) => () => void
  windowIdentity: () => Promise<WindowIdentity | null>
  onWindowIdentityChanged: (callback: (identity: WindowIdentity) => void) => () => void
  windowIsFullScreen: () => Promise<boolean>
  onWindowFullScreenChanged: (callback: (fullScreen: boolean) => void) => () => void
  windowSetWorkspace: (workspaceId: string | null) => Promise<SetWorkspaceResult>
  windowList: () => Promise<WindowIdentity[]>
  windowOpen: (workspaceId?: string) => Promise<{ windowId: number }>
  windowMoveSessions: (sessionIds: string[], targetWindowId: number) => Promise<MoveResult>
  windowMoveGroup: (group: unknown, targetWindowId: number) => Promise<MoveResult & { ok: boolean }>
  getUsageLimits: (
    accountId?: string,
    options?: { force?: boolean }
  ) => Promise<UsageLimits | UsageError>
  getClaudeUsageSnapshot: () => Promise<Record<string, UsageLimits | UsageError>>
  onClaudeAccountUsage: (
    callback: (update: { accountId: string; result: UsageLimits | UsageError }) => void
  ) => () => void
  claudeAccountsList: () => Promise<ClaudeAccount[]>
  /** Accounts whose config-dir shape was dropped at this boot: they need a login. */
  claudeAccountsMigrated: () => Promise<string[]>
  claudeAccountAdd: (input: { label: string }) => Promise<ClaudeAccount>
  claudeAccountUpdate: (
    id: string,
    updates: { label?: string }
  ) => Promise<ClaudeAccount | undefined>
  claudeAccountReorder: (ids: string[]) => Promise<void>
  claudeAccountRemove: (id: string) => Promise<boolean>
  /** Stores the token and reads the account's limits with it in one call. */
  claudeAccountSetToken: (id: string, token: string) => Promise<UsageLimits | UsageError>
  claudeAccountClearToken: (id: string) => Promise<void>
  onClaudeAccountsChanged: (callback: (accounts: ClaudeAccount[]) => void) => () => void
  codexAccountsList: () => Promise<CodexAccount[]>
  codexAccountAdd: (input: { label: string; kind?: 'chatgpt' | 'apiKey' }) => Promise<CodexAccount>
  codexAccountUpdate: (id: string, updates: { label?: string }) => Promise<CodexAccount | undefined>
  codexAccountReorder: (ids: string[]) => Promise<void>
  codexAccountRemove: (id: string) => Promise<boolean>
  codexAccountClearCredential: (id: string) => Promise<void>
  onCodexAccountsChanged: (callback: (accounts: CodexAccount[]) => void) => () => void
  accountLoginStart: (provider: 'claude' | 'codex', accountId: string) => Promise<AccountLoginJob>
  accountLoginApiKey: (accountId: string, apiKey: string) => Promise<AccountLoginJob>
  accountLoginInput: (jobId: string, text: string) => Promise<void>
  accountLoginCancel: (jobId: string) => Promise<void>
  accountLoginList: () => Promise<AccountLoginJob[]>
  onAccountLoginProgress: (callback: (job: AccountLoginJob) => void) => () => void
  /** The Antasphere account (PRDCT-3259): a status in every direction, never a credential. */
  antasphereAccountGet: () => Promise<AntasphereAccountStatus>
  antasphereAccountSignIn: () => Promise<AntasphereAccountStatus>
  antasphereAccountCancel: () => Promise<AntasphereAccountStatus>
  antasphereAccountSignOut: () => Promise<AntasphereAccountStatus>
  antasphereAccountDismiss: () => Promise<AntasphereAccountStatus>
  onAntasphereAccountChanged: (callback: (status: AntasphereAccountStatus) => void) => () => void
  getCodexUsageLimits: (
    accountId?: string,
    options?: { force?: boolean }
  ) => Promise<UsageLimits | UsageError>
  getAntigravityUsageLimits: (options?: { force?: boolean }) => Promise<UsageLimits | UsageError>
  getVibeUsageLimits: (options?: { force?: boolean }) => Promise<UsageLimits | UsageError>
  getCodexUsageSnapshot: () => Promise<Record<string, UsageLimits | UsageError>>
  onCodexAccountUsage: (
    callback: (update: { accountId: string; result: UsageLimits | UsageError }) => void
  ) => () => void
  /** The same tab restarted on another account, its conversation resumed;
   *  `resumed` false means it started fresh (nothing found to resume). */
  restartSession: (
    id: string,
    overrides: RestartOverridesInput,
    requestId?: string
  ) => Promise<(SessionInfo & { resumed: boolean; requestId?: string }) | { error: string }>
  getPiUsage: (range: PiUsageTotals['range']) => Promise<PiUsageTotals>
  gitCheckIgnored: (cwd: string, paths: string[]) => Promise<string[]>
  getGitStatus: (cwd: string) => Promise<GitStatusResult>
  /** The `origin` remote of a checkout, as git keeps it, null without one;
   *  a server's checkout answers through its own git (PRDCT-4151). */
  gitRemoteUrl: (cwd: string) => Promise<string | null>
  getGitStatusBatch: (paths: string[]) => Promise<Array<{ path: string; status: GitStatusResult }>>
  gitFetch: (cwd: string) => Promise<void>
  gitFetchBatch: (paths: string[]) => Promise<void>
  /** Watch the repos a panel shows (PRDCT-3775); resolves with the ones that
   *  are watched — the rest are the panel's to poll. The set replaces the
   *  subscriber's previous one. */
  gitWatchRepos: (subscriberId: string, paths: string[]) => Promise<string[]>
  gitUnwatchRepos: (subscriberId: string) => Promise<void>
  /** A burst of changes in watched repos, one entry per repo that changed. */
  onGitReposChanged: (callback: (repos: string[]) => void) => () => void
  discoverGitRepos: (
    cwd: string,
    force?: boolean
  ) => Promise<{
    repos: Array<{ name: string; path: string; worktreeOf?: string | null }>
    truncated: boolean
  }>
  gitStage: (cwd: string, files: string[]) => Promise<void>
  gitUnstage: (cwd: string, files: string[]) => Promise<void>
  gitCommit: (cwd: string, message: string) => Promise<GitCommitResult>
  gitPush: (cwd: string) => Promise<void>
  gitPublishBranch: (cwd: string) => Promise<void>
  gitPull: (cwd: string, strategy?: 'auto' | 'merge' | 'rebase' | 'ff-only') => Promise<void>
  gitDiscard: (
    cwd: string,
    files: Array<{ path: string; status: string; staged: boolean }>
  ) => Promise<void>
  gitDiff: (cwd: string, filePath: string, staged: boolean, isUntracked: boolean) => Promise<string>
  gitLog: (cwd: string, maxCount?: number) => Promise<GitLogEntry[]>
  gitOutgoingCommits: (cwd: string) => Promise<GitLogEntry[]>
  gitIncomingCommits: (cwd: string) => Promise<GitLogEntry[]>
  gitRangeFiles: (cwd: string, direction: GitRangeDirection) => Promise<GitCommitFileStatus[]>
  gitRangeDiff: (cwd: string, direction: GitRangeDirection, filePath: string) => Promise<string>
  gitCommitFiles: (cwd: string, hash: string) => Promise<GitCommitFileStatus[]>
  gitCommitDiff: (cwd: string, hash: string, filePath: string) => Promise<string>
  gitGenerateCommitMessage: (cwd: string) => Promise<string>
  gitMagicSync: (repoPaths: string[]) => Promise<MagicSyncResult[]>
  gitMagicPull: (repoPaths: string[]) => Promise<MagicPullResult[]>
  /** The discovery sweep: fetch every listed repo, so the ↓ badges are true. */
  gitRefreshRemotes: (
    repoPaths: string[]
  ) => Promise<Array<{ repoPath: string; error: string | null }>>
  /** Progress for BOTH batch ops — the payload's `op` says which. */
  onGitBatchProgress: (callback: (progress: GitBatchProgress) => void) => () => void
  gitJourney: (cwd: string, maxCount?: number) => Promise<GitJourneyResult>
  gitSummarizePush: (
    cwd: string,
    commitMessages: string[],
    diffStats: string
  ) => Promise<{ title: string; description: string }>

  // Locations
  locationList: () => Promise<import('../shared/remote-types').Location[]>
  locationAdd: (
    loc: unknown,
    password?: string
  ) => Promise<import('../shared/remote-types').Location>
  locationUpdate: (id: string, updates: unknown) => Promise<void>
  locationRemove: (id: string) => Promise<void>
  locationTestConnection: (id: string) => Promise<{
    success: boolean
    error?: string
    openclawVersion?: string
    openclawPort?: number
    openclawToken?: string
  }>
  locationInstallPlugin: (
    id: string
  ) => Promise<{ success: boolean; output?: string; error?: string }>

  // SSH / Remote Terminal
  sshConnect: (locationId: string) => Promise<void>
  sshDisconnect: (locationId: string) => Promise<void>
  sshExec: (
    locationId: string,
    command: string
  ) => Promise<{ stdout: string; stderr: string; code: number }>
  sshOpenShell: (locationId: string, cwd?: string) => Promise<string>
  sshShellWrite: (shellId: string, data: string) => void
  sshShellResize: (shellId: string, cols: number, rows: number) => void
  sshShellClose: (shellId: string) => Promise<void>
  onSshShellData: (shellId: string, callback: (data: string) => void) => () => void
  onSshShellExit: (shellId: string, callback: (exitCode: number) => void) => () => void
  onSshConnectionClosed: (callback: (locationId: string) => void) => () => void

  // Remote FS (SFTP)
  sftpReadDir: (
    locationId: string,
    dirPath: string
  ) => Promise<import('../shared/remote-types').RemoteDirEntry[]>
  sftpReadFile: (locationId: string, filePath: string) => Promise<string>
  sftpStat: (
    locationId: string,
    filePath: string
  ) => Promise<{ isDirectory: boolean; isFile: boolean; size: number; mtime: number }>

  // Agents
  agentList: (locationId: string) => Promise<import('../shared/remote-types').Agent[]>
  agentConnect: (locationId: string) => Promise<void>
  agentDisconnect: (locationId: string) => Promise<void>
  agentSessions: (locationId: string) => Promise<unknown>
  agentChatHistory: (locationId: string, sessionKey: string) => Promise<unknown>
  agentSend: (
    agentId: string,
    locationId: string,
    content: string
  ) => Promise<import('../shared/remote-types').ChatMessage>
  onAgentMessage: (agentId: string, callback: (message: unknown) => void) => () => void
  onAgentsUpdated: (callback: (locationId: string, agents: unknown[]) => void) => () => void

  // .clave files
  readClaveFile: (absolutePath: string, rootDir?: string) => Promise<ClaveFileReadResult | null>
  writeClaveFile: (
    absolutePath: string,
    data: ClaveFileWriteData,
    rootDir?: string
  ) => Promise<void>
  watchClaveFile: (absolutePath: string) => Promise<void>
  unwatchClaveFile: (absolutePath: string) => Promise<void>
  onClaveFileChanged: (callback: (filePath: string) => void) => () => void
  saveFileDialog: (
    defaultName: string,
    filters: { name: string; extensions: string[] }[]
  ) => Promise<string | null>
  getDownloadsPath: () => Promise<string>
  getUserDataPath: () => Promise<string>
  claveFileExists: (absolutePath: string) => Promise<boolean>
  discoverClaveFiles: (
    folderPath: string
  ) => Promise<{ name: string; path: string; rootDir: string | null }[]>
  discoverClaveFilesRecursive: (
    rootDir: string,
    config?: { patterns?: string[]; exclude?: string[]; maxDepth?: number; workspaceId?: string }
  ) => Promise<{ name: string; path: string; rootDir: string }[]>
  readAutoDiscoverConfig: (filePath: string) => Promise<{
    enabled: boolean
    patterns?: string[]
    exclude?: string[]
    maxDepth?: number
  } | null>
  readImageAsDataUrl: (absolutePath: string) => Promise<string | null>
  skinsList: () => Promise<import('@clave/skins/types').SkinState>
  skinsActivate: (id: string) => Promise<import('@clave/skins/types').SkinState>
  skinsImport: (source?: string) => Promise<import('@clave/skins/types').SkinState>
  skinsRemove: (id: string) => Promise<import('@clave/skins/types').SkinState>
  onSkinsChanged: (callback: (state: import('@clave/skins/types').SkinState) => void) => () => void
  preferencesGet: (key: string) => Promise<unknown>
  preferencesSet: (key: string, value: unknown) => Promise<void>
  onRecommendedAccountChanged: (callback: (enabled: boolean) => void) => () => void
  launchSettingsGet: () => Promise<import('../shared/harness').LaunchSettings>
  launchSettingsSet: (
    patch: import('../shared/harness').LaunchSettingsPatch
  ) => Promise<import('../shared/harness').LaunchSettings>
  onLaunchSettingsChanged: (
    callback: (settings: import('../shared/harness').LaunchSettings) => void
  ) => () => void
  launchRememberedModel: (adapterId: string) => Promise<string | null>
  getMicAccess: () => Promise<MicAccessState>
  requestMicAccess: () => Promise<MicAccessState>
  openMicPrivacySettings: () => Promise<void>
  openSoundSettings: () => Promise<void>
  keymapsLoad: () => Promise<unknown>
  keymapsSave: (value: unknown) => Promise<unknown>
  keymapsImport: () => Promise<string | null>
  keymapsExport: (json: string) => Promise<boolean>
  onKeymapsChanged: (callback: (value: unknown) => void) => () => void
  /** Folio's updates (PRDCT-4832): this window's status, told to main, which
   *  holds the update key system-wide while any window is active. */
  updatesReport: (status: {
    active: boolean
    playing: boolean
    speaking: boolean
    oldestAt: number | null
  }) => void
  /** Route the update key to the window it concerns; whether one was. */
  updatesToggle: () => Promise<boolean>
  onUpdatesToggle: (callback: () => void) => () => void
  /** Whether ANOTHER window is speaking (a reading or a line): one voice at a
   *  time across windows. */
  onUpdatesElsewhere: (callback: (speaking: boolean) => void) => () => void
  /** The person started a reading in another window: stop this one's. */
  onUpdatesYield: (callback: () => void) => () => void
  updatesKeyEverywhere: {
    get: () => Promise<boolean>
    set: (value: boolean) => Promise<boolean>
  }
  trustWorkspaceRoot: (root: string) => Promise<void>
  untrustWorkspaceRoot: (root: string) => Promise<void>
  listTrustedRoots: () => Promise<string[]>
  extensionsGetInventory: (configDir?: string) => Promise<ExtensionsInventory>
  extensionsInstallPlugin: (
    pluginId: string,
    scope: MutationScope,
    configDir?: string
  ) => Promise<MutationResult>
  extensionsUninstallPlugin: (
    pluginId: string,
    scope: MutationScope,
    configDir?: string
  ) => Promise<MutationResult>
  extensionsSetPluginEnabled: (
    pluginId: string,
    enabled: boolean,
    scope: MutationScope,
    configDir?: string
  ) => Promise<MutationResult>
  extensionsAddMarketplace: (source: string, configDir?: string) => Promise<MutationResult>
  extensionsRemoveMarketplace: (name: string, configDir?: string) => Promise<MutationResult>
  telemetryGetState: () => Promise<{
    enabled: boolean
    installId: string | null
    lastPingAt: string | null
    noticeShown: boolean
  }>
  telemetrySetEnabled: (enabled: boolean) => Promise<void>
  telemetrySetNoticeShown: () => Promise<void>
  feedbackGetState: () => Promise<{ collapsed: boolean }>
  feedbackSetCollapsed: () => Promise<void>
  feedbackSubmit: (submission: {
    email: string
    message?: string
  }) => Promise<{ ok: true } | { ok: false; error: string }>
  /** Collect a read-only snapshot of this running app and write the private
   *  triage bundle (context, playbook, snapshot). Never rejects for a source
   *  that fails: the failure is in the snapshot and in `warnings`. */
  triagePrepare: () => Promise<TriagePrepareResult>
  /** The same snapshot, collected without writing anything. */
  triageSnapshot: () => Promise<TriageSnapshot>

  // ── Lane C: settings behind ports ──

  // ── Lane F: the shell ──

  // ── Lane B (harness wave): provider connections ──
  /** This Mac's provider connections (PRDCT-4426); a server's are `fleetProviderConnections`. */
  providerConnectionsList: () => Promise<ProviderConnection[]>
  /** What each of this machine's Pi connections starts on when an open names
   *  no model, by connection id (PRDCT-4496, `piStartModel`), over the
   *  connections passed (the ones the window lists), else main's own. */
  providerPiStartModels: (
    connections?: readonly ProviderConnection[]
  ) => Promise<Record<string, import('../shared/pi-start-model').PiStartModel>>
  /** Refuses (the sentence in the error) an unknown company, a generic one
   *  without its base URL and wire format, or a base URL that is not http(s). */
  providerConnectionAdd: (input: ProviderConnectionAddInput) => Promise<ProviderConnection>
  /** Refuses an unknown connection ("No such connection."). */
  providerConnectionRename: (id: string, label: string) => Promise<ProviderConnection>
  /** Removing a connection forgets its key with it. False for an unknown id. */
  providerConnectionRemove: (id: string) => Promise<boolean>
  /** The key goes in here and comes back in nothing: the answer says `hasKey`. */
  providerConnectionSetKey: (id: string, apiKey: string) => Promise<ProviderConnection>
  /** The whole list after any change, never a key. */
  onProviderConnectionsChanged: (
    callback: (connections: ProviderConnection[]) => void
  ) => () => void
  // Lane C of the harness wave (PRDCT-4496): the models catalogue
  /** The models catalogue of the window's server (this Mac's when it has
   *  none): the providers of those ids in their order, every one when none is
   *  named, fetched again first with `force`. A failed fetch is `stale` with
   *  its `error`, never a rejection. A saved server's is `fleetModelsCatalog`. */
  modelsCatalogRead: (input?: {
    providerIds?: string[]
    force?: boolean
  }) => Promise<ModelsCatalogView>

  // Lane C of the harness wave (PRDCT-4496): a connection's usage line
  /** The usage line of that stored provider connection on the window's server
   *  (this Mac's when it has none), read again first with `force`. A failed
   *  read or an unknown connection is the unknown line with its reason, never
   *  a rejection. A saved server's is `fleetProviderUsage`. */
  providerUsageRead: (input: {
    connectionId: string
    force?: boolean
  }) => Promise<ProviderUsageLineView>
  // PRDCT-4551: what Pi and OpenCode tabs used, per connection
  /** The Pi and OpenCode usage per connection of the tabs the window's server
   *  runs (this Mac's when it has none), over the range. A saved server's is
   *  `fleetHarnessUsage`. */
  harnessUsageRead: (input: { range: HarnessUsageRange }) => Promise<HarnessUsageView>
}

declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}
