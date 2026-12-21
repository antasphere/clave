import { randomUUID } from 'node:crypto'
import path from 'node:path'
import {
  buildAgentArgv,
  chatStartEffort,
  isCodexRung,
  profileModel,
  profileNamesModel,
  profileSetsPermissions,
  sanitizeCarriedLaunchProfile,
  type LauncherFamily
} from '../shared/agent-launch'
import { HARNESS_BY_ID, sanitizeHarnessSettings } from '../shared/harness'
import { preferencesManager } from './preferences-manager'
import { findExecutable } from './shell-launch'
import { accountOverrides, restartMovesTab } from './restart-overrides'
import { setPlanRecorder } from './plan-record'
import { dismissSessionOffers } from './copy-offer-manager'
import { terminalJournal } from './terminal-journal'
import {
  clearConnectionReport,
  connectionReportPath,
  lastConnectionReport,
  lastHookState,
  setConnectionReportListener
} from './agent-state-manager'
import {
  ptyBackend,
  accountTokenForSpawn,
  buildSpawnEnv,
  codexHomeForSpawn,
  getLoginShellEnv,
  type PtySession,
  type PtySpawnOptions
} from './sessions/adapters/pty-backend'
import {
  piSessionLookupEnv,
  providerInjectionForSpawn,
  type ProviderSpawnFields
} from './provider-injection-spawn'
// PRDCT-4551: the ledger of starts the usage per connection is counted by.
import { recordHarnessStart } from './usage-ledger'
import {
  OPENCODE_CONFIG_ENV,
  opencodeConfiguredModel,
  recordedChatModel
} from './provider-injection'
import { connectionVariableNames } from './connection-handover'
import { ledgerLineForReport } from './connection-watch'
import { lineageOf } from './sessions/lineage'
import { limitLiftedBy, limitReportOf } from './sessions/limit-report'
import { sanitizeLimitReport, type LimitReport } from '../shared/limit-report'
import { recordedChatMode, runtimeChoices } from '../shared/runtime-choices'
import { appliedStyleFile, decideLaunchStyle } from './writing-styles/launch'
import { withOpencodeInstructions } from './clave-tools-launch'

/** The runtime choices a restart carries (PRDCT-4191): the record's, which
 *  the provider's acknowledgements keep current, over the launch's. A record
 *  that never heard the provider changes nothing of the spawn's own. */
function restartRuntime(
  record: {
    model?: string
    dangerousMode?: boolean
    permissionMode?: string
    effort?: string
  } | null,
  previous: { model?: string; dangerousMode?: boolean; permissionMode?: string; effort?: string }
): Pick<
  PtySpawnOptions,
  'model' | 'dangerousMode' | 'permissionMode' | 'effort' | 'allowDangerous'
> {
  if (!record) return {}
  const runtime = runtimeChoices({ ...previous, ...record })
  return {
    ...(runtime.model !== undefined ? { model: runtime.model } : {}),
    dangerousMode: runtime.dangerousMode,
    ...(runtime.permissionMode !== undefined ? { permissionMode: runtime.permissionMode } : {}),
    ...(runtime.allowDangerous ? { allowDangerous: true } : {}),
    ...(runtime.effort !== undefined ? { effort: runtime.effort } : {})
  }
}
/** The rung a harness's launches start on when the spawn names none: the
 *  person's setting, kept only when it is a rung of that harness's ladder.
 *  Read off the preferences as `getLaunchSettings` reads them, without its
 *  Electron half: the session host runs in the standalone server too. */
function permissionDefaultFor(family: LauncherFamily): string | undefined {
  // Vibe's is read where the app wrote it (`personVibeRung`): a server the
  // app starts keeps preferences of its own, which hold no copy, and a Vibe
  // tab with nothing said runs on Vibe's own default, which may never ask.
  const rung =
    family === 'vibe'
      ? personVibeRung()
      : sanitizeHarnessSettings(preferencesManager.get('harnessSettings'))[family]
          ?.permissionDefault
  return rung && HARNESS_BY_ID[family].permissionRungs.some((entry) => entry.id === rung)
    ? rung
    : undefined
}
import { sanitizeWork, type WorkAssignment } from '@clave/contract/work-rules'
import { sanitizeTabProjects, type TabProjects } from '@clave/contract/tab-projects-rules'
import type { ContinuedFrom } from '@clave/contract/sessions'
import {
  familyOfOptions,
  isTransportSwitch,
  providerSwitchOptions,
  transportSwitchOptions,
  transportTarget
} from './sessions/provider-switch'
import { codexRoot, findCodexThreadForSession, hasCodexRollout } from './session-history/codex'
import { findPiSession } from './session-history/pi'
import { vibeSessionWritten } from './vibe-cli'
import { ptyAdapter } from './sessions/adapters/pty-adapter'
import { ClaudeAdapter, findTranscript } from './sessions/adapters/claude-adapter'
import { CodexAdapter } from './sessions/adapters/codex-adapter'
import { AcpAdapter } from './sessions/adapters/acp-adapter'
import { PiRpcAdapter } from './sessions/adapters/pi-rpc-adapter'
import {
  readAntigravityStartMode,
  readProfileSettings,
  settingsFileThatAsks
} from './antigravity-cli'
import { personAntigravityRung, personVibeRung } from './antigravity-setting'
import {
  ANTIGRAVITY_LADDER,
  antigravityProfileFlags,
  isAntigravityMode,
  resolveAntigravityMode
} from '../shared/antigravity-mode'
import {
  VIBE_GOAL_BUSY_NOTICE,
  VIBE_GOAL_PAUSED_NOTICE,
  VIBE_GOAL_STOPPED_NOTICE,
  VIBE_LADDER,
  VIBE_OWN_COMMANDS,
  VIBE_SIGN_IN_HINT,
  vibeAcpProgram,
  vibeChatMode,
  vibeChatPick,
  vibeGoal,
  vibeTrustNotice,
  type VibeMode
} from '../shared/vibe'
import { EchoAdapter } from './sessions/adapters/echo-adapter'
import { installE2eHooks } from './sessions/e2e-hooks'
import { noteSize } from './sessions/terminal-screen'
import { sessionManager } from './sessions/session-manager'
import * as titleGenerator from './title-generator'
import * as decisionRunner from './decisions/runner'
import * as exchangeDigest from './exchange-digest'
import { rememberedChatEffort, rememberedChatModel } from './sessions/chat-model-default'
import { sessionConnectionChanged, sessionModelChanged } from './server/session-events'
import { initialChatView } from './sessions/chat-view-default'
import {
  defaultViewFor,
  eventsProfile,
  isEchoLaunchProfile,
  launchProfileManager
} from './launch-profile-manager'
import type { Session, UserMessageInput } from '../shared/session-model'

// Keep all existing helper/type imports stable while the process engine lives
// behind the adapter. No renderer PTY channel or spawn result changes.
export * from './sessions/adapters/pty-backend'
const echoAdapter = new EchoAdapter()
// The suite's way to inject a frame into an echo session, in test mode only
// (`sessions/e2e-hooks.ts`); outside test mode nothing is installed.
installE2eHooks({ echo: { inject: (id, stream) => echoAdapter.inject(id, stream) } })
const claudeAdapter = new ClaudeAdapter()
sessionManager.registerAdapter(ptyAdapter)
sessionManager.registerAdapter(echoAdapter)
sessionManager.registerAdapter(claudeAdapter)
const codexAdapter = new CodexAdapter()
sessionManager.registerAdapter(codexAdapter)
// Lane D (PRDCT-4427): OpenCode in the chat view, over the Agent Client
// Protocol its own binary speaks (`opencode acp`).
const opencodeChatAdapter = new AcpAdapter({
  id: 'opencode-chat',
  provider: 'opencode',
  label: 'OpenCode',
  // PRDCT-4507: Clave's own tools, in OpenCode's inline configuration.
  claveTools: 'opencode'
})
sessionManager.registerAdapter(opencodeChatAdapter)
// Antigravity in the chat view, over the Agent Client Protocol server its own
// binary ships (`agy acp`). Its ladder (ask, accept edits, plan, auto) is the
// session's `mode` config option, set from the launch's rung, else the mode
// the CLI itself starts on (Auto): the chat shows and switches it, and the
// model's level with it.
const antigravityChatAdapter = new AcpAdapter({
  id: 'antigravity-chat',
  provider: 'antigravity',
  label: 'Antigravity',
  claveTools: 'acp-http',
  sessionOptions: true,
  ladder: ANTIGRAVITY_LADDER
})
sessionManager.registerAdapter(antigravityChatAdapter)
// Mistral Vibe in the chat view, over the Agent Client Protocol binary its
// CLI ships beside it (`vibe-acp`). Its approval policies are the session's
// `mode` option, set from the launch's when one was named; with none, Vibe
// decides (its config's default, or the mode a session loaded back kept).
// Clave's own tools reach it as an HTTP MCP server of the session.
const vibeChatAdapter = new AcpAdapter({
  id: 'vibe-chat',
  provider: 'vibe',
  label: 'Vibe',
  claveTools: 'acp-http',
  sessionOptions: true,
  ladder: VIBE_LADDER,
  openNotice: vibeTrustNotice,
  signInHint: VIBE_SIGN_IN_HINT,
  // A session loaded back runs on the model and the level it kept.
  keepsOnLoad: true,
  // Its goals (PRDCT-6853): the command its list does not name, the goal
  // read off its own tools, and the turns it then starts by itself.
  ownCommands: VIBE_OWN_COMMANDS,
  goals: {
    read: vibeGoal,
    pausedNotice: VIBE_GOAL_PAUSED_NOTICE,
    stoppedNotice: VIBE_GOAL_STOPPED_NOTICE,
    busyNotice: VIBE_GOAL_BUSY_NOTICE
  }
})
sessionManager.registerAdapter(vibeChatAdapter)
/** The chats whose record keeps the mode that was picked, never the one a
 *  default gave (`AcpAdapter.chosenMode`): the agents with a ladder of their
 *  own over the protocol. */
const LADDER_CHATS: Readonly<Record<string, AcpAdapter>> = {
  'antigravity-chat': antigravityChatAdapter,
  'vibe-chat': vibeChatAdapter
}
// Lane D (PRDCT-4427): Pi in the chat view, over Pi's own rpc mode
// (`pi --mode rpc`).
// PRDCT-4507: Clave's own tools, through Clave's Pi extension.
const piChatAdapter = new PiRpcAdapter({
  id: 'pi-chat',
  provider: 'pi',
  label: 'Pi',
  claveTools: true
})
sessionManager.registerAdapter(piChatAdapter)
// PRDCT-4540: a Pi tab's own report of its connection (Clave's Pi extension,
// read by the state folder's watch on the Mac and on a Clave server) goes on
// the tab's record, which `clave_list` reads, and to the windows.
// PRDCT-5399: a plan a terminal Claude tab writes goes on its record before
// the windows are told, so a window away at the time shows its button.
setPlanRecorder((id, planPath) => {
  ptyBackend.setSessionPlanFile(id, planPath)
})
setConnectionReportListener((id, leftFor, at) => {
  ptyBackend.setSessionConnectionLeft(id, leftFor)
  sessionConnectionChanged(id, leftFor)
  // Usage follows the report (PRDCT-4551): off the connection, the tab's Pi
  // session goes on the ledger with none; back on it, with the connection.
  // At the time the extension decided, when its line says: the request that
  // made the change is then counted to the side it went to.
  const line = ledgerLineForReport(ptyBackend.getSessionRecord(id), leftFor)
  if (line) recordHarnessStart({ ...line, at })
})

/** The chat adapters whose tab keeps a session record (lane D, PRDCT-4427). */
type ChatRecordAdapter =
  | 'claude-chat'
  | 'codex-chat'
  | 'antigravity-chat'
  | 'opencode-chat'
  | 'pi-chat'
  | 'vibe-chat'
const CHAT_RECORD_ADAPTERS = new Set<string>([
  'claude-chat',
  'codex-chat',
  'antigravity-chat',
  'opencode-chat',
  'pi-chat',
  'vibe-chat'
])

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The CLI's own word on its account's limit moved to `sessions/limit-report.ts`
 *  (PRDCT-4302), where it reads WHICH cap was hit; re-exported for the callers
 *  that only ask whether it was. */
export { limitReportOf, providerEventReportsLimit } from './sessions/limit-report'

/** What a restart on another account changes: the account fields, and
 *  whether the message the limit rejected goes again on the new account. */
export interface RestartOverrides {
  claudeProfileId?: string
  claudeProfileLabel?: string
  codexAccountId?: string
  codexAccountLabel?: string
  resendRejected?: boolean
  /** A Resume: refused while the session runs (PRDCT-4193). */
  onlyIfStopped?: boolean
  /** The tab comes back on another provider (PRDCT-4300): the adapter, the
   *  model, the thread to resume there or the first message to send, and
   *  the note the first card reads (`sessions/provider-switch.ts`). */
  adapterId?: string
  model?: string
  resume?: string
  firstMessage?: string
  continuedFrom?: ContinuedFrom
  /** Lane D (PRDCT-4427): the view the tab opens in after a move onto its
   *  family's chat adapter (`<pluginId>/<viewId>`); ignored on a move to the
   *  terminal. */
  viewId?: string
}

/** Whether Pi wrote the session `id` (it does at the first message), looked
 *  for in the agent directory the tab's Pi runs in: what decides a Pi tab,
 *  chat or terminal, resumes it (`--session`) or starts under its id
 *  (`--session-id`). */
export function piSessionWritten(
  id: string,
  cwd: string,
  lookupEnv: Record<string, string | undefined>
): boolean {
  return findPiSession(id, cwd, lookupEnv) !== null
}

/** A connection's spawn fields a terminal's options take: the chat's own
 *  `modelProvider` stays out of them. */
function processFields(fields: ProviderSpawnFields): Omit<ProviderSpawnFields, 'modelProvider'> {
  const rest = { ...fields }
  delete rest.modelProvider
  return rest
}

class PtyManager {
  private eventSessions = new Map<string, PtySession>()
  private listeners = new Map<string, () => void>()
  /** What each live session was spawned with, so a restart on another
   *  account (ADR 0002) rebuilds the same spawn with the account changed. */
  private spawns = new Map<string, { cwd: string; options?: PtySpawnOptions }>()
  /** PRDCT-4551: the connection an OpenCode chat was started on, set before
   *  its process starts: its session id arrives from the protocol, possibly
   *  before the spawn returns, and goes on the ledger with it. */
  private opencodeChatConnections = new Map<string, { connectionId?: string; label?: string }>()
  /** A Codex chat session's thread, from the app-server's own meta. */
  private codexThreads = new Map<string, string>()
  /** An OpenCode chat session's id, from the ACP agent's own meta (lane D,
   *  PRDCT-4427). */
  private opencodeSessions = new Map<string, string>()
  /** An Antigravity chat's conversation, from the ACP agent's own meta: the
   *  id `session/load` and `agy --conversation` resume. */
  private antigravitySessions = new Map<string, string>()
  /** A Vibe chat's session, from the ACP agent's own meta: the id
   *  `session/load` and `vibe --resume` resume. */
  private vibeSessions = new Map<string, string>()
  /** The provider a Pi or OpenCode chat on a connection names its models
   *  under, so the model it reports reaches the record bare (PRDCT-4427). */
  private chatModelProviders = new Map<string, string>()
  private limitListeners = new Set<(sessionId: string, report: LimitReport) => void>()
  /** The limit report still open on a session (ADR 0002, PRDCT-4302): the
   *  message the CLI's report rejected, whatever cap the CLI typed (its enum
   *  has no Fable value and types a Fable rejection as a plain week, so the
   *  WINDOW decides the rung from its read, never main). Closed when that
   *  message goes again on another model, when a restart carries it, or when
   *  the person writes something else. While it is open, the next model the
   *  provider confirms resends that one message. */
  private openReports = new Map<string, UserMessageInput>()
  /** The sessions whose window holds a limit report (PRDCT-4415): reported,
   *  and no turn served since. The provider's next word that the account
   *  serves again closes it there, whatever closed `openReports` here. */
  private reported = new Set<string>()
  /** A report the restart now under way carries across its kill (PRDCT-4422):
   *  the window keeps a report through a restart on the same account (a
   *  Resume once the cap is back, an agent update), so main must still know
   *  it is open when the new process serves its first turn. One-shot: the
   *  kill that follows consumes it. */
  private carriedReports = new Set<string>()
  private clearedListeners = new Set<(sessionId: string) => void>()
  /** The message a chat session's account rejected, kept from the CLI's own
   *  report to the restart that resends it on the next account. */
  private rejected = new Map<string, UserMessageInput>()

  /** A chat session's CLI reported its account's limit (ADR 0002), and which
   *  cap it hit (PRDCT-4302). */
  onLimitReported(listener: (sessionId: string, report: LimitReport) => void): () => void {
    this.limitListeners.add(listener)
    return () => this.limitListeners.delete(listener)
  }

  /** The account served a session a turn again after its limit report
   *  (PRDCT-4415): the window closes the report it holds. */
  onLimitCleared(listener: (sessionId: string) => void): () => void {
    this.clearedListeners.add(listener)
    return () => this.clearedListeners.delete(listener)
  }

  async spawn(cwd: string, options?: PtySpawnOptions): Promise<PtySession> {
    // The journal (test mode only) sees every spawn here, below IPC and the
    // server alike, before anything can refuse it: the specs that assert a
    // launch read it where they used to tap `pty:spawn` inside main.
    terminalJournal()?.spawn(cwd, options)
    const family = options?.piMode
      ? 'pi'
      : options?.opencodeMode
        ? 'opencode'
        : options?.vibeMode
          ? 'vibe'
          : options?.antigravityMode
            ? 'antigravity'
            : options?.codexMode
              ? 'codex'
              : options?.claudeAgentsMode || options?.claudeMode !== false
                ? 'claude'
                : null
    const carried =
      family && options?.launchProfile
        ? sanitizeCarriedLaunchProfile(options.launchProfile)
        : undefined
    if (options?.launchProfile && family && !carried)
      throw new Error('The carried launch profile is not valid')
    if (carried && carried.family !== family)
      throw new Error(`Launch profile "${carried.name}" is for ${carried.family}, not ${family}`)
    options = { ...options, launchProfile: carried ?? undefined }
    // The person's permission default (Settings → Harnesses, PRDCT-4423,
    // PRDCT-4424) for a spawn that names no mode and does not skip the
    // permissions: the launcher's, an agent's and a routine's launches alike;
    // a mode the spawn names (a routine's own, a restart's) wins. The rung is
    // checked against the harness's ladder; its bypass rung is the dangerous
    // flag, never a mode passed as such.
    // A profile that sets its own permissions keeps them (verifier, round 2).
    const ownProfile = family
      ? (carried ??
        launchProfileManager.resolve(family, options?.workspaceId, options?.launchProfileId))
      : undefined
    // Antigravity's mode is one rule (`shared/antigravity-mode.ts`), since
    // "nothing said" runs in Auto there: what was said is kept apart from
    // what it resolves to, so the record pins a pick and never a default,
    // and each spawn resolves the default again. No skip-permissions flag:
    // `dangerousMode` never takes the place of a setting.
    let antigravityLaunchMode: string | undefined
    let antigravityAskSettings: string | undefined
    if (family === 'antigravity' && ownProfile) {
      // A setting sent in both spellings, for a server older than
      // `permissionDefault`: here it is the setting, never a pick.
      if (options.permissionModeFromSetting)
        options = {
          ...options,
          permissionMode: undefined,
          permissionDefault: options.permissionDefault ?? options.permissionMode,
          permissionModeFromSetting: undefined
        }
      const flags = antigravityProfileFlags([
        ...ownProfile.command.slice(1),
        ...ownProfile.additionalArgs
      ])
      const named = options.permissionMode ?? this.recordedAntigravityMode(options.adoptSessionId)
      const said = flags.settings === undefined ? {} : readProfileSettings(flags.settings, cwd)
      const inChat = eventsProfile(carried?.id ?? options.launchProfileId ?? ownProfile.id)
      const capped = said.strict || (said.rules && !!inChat)
      antigravityLaunchMode = resolveAntigravityMode({
        named,
        setting: personAntigravityRung(options.permissionDefault),
        profile: flags,
        settingsStart: said.start,
        cap: capped ? 'default' : undefined,
        cliDefault: capped ? readAntigravityStartMode(getLoginShellEnv()) : undefined,
        routine: options.link?.kind === 'routine'
      })
      if (
        !inChat &&
        antigravityLaunchMode === 'default' &&
        flags.settings !== undefined &&
        !flags.settings.trimStart().startsWith('{')
      )
        antigravityAskSettings = settingsFileThatAsks(flags.settings, cwd)
      options = {
        ...options,
        dangerousMode: false,
        permissionMode: (named === undefined
          ? undefined
          : isAntigravityMode(named)
            ? named
            : antigravityLaunchMode) as PtySpawnOptions['permissionMode']
      }
    } else if (
      family &&
      !options.claudeAgentsMode &&
      !options.dangerousMode &&
      !options.permissionMode &&
      !(ownProfile && profileSetsPermissions(ownProfile))
    ) {
      const rung = permissionDefaultFor(family)
      if (rung === HARNESS_BY_ID[family].bypassRung) options = { ...options, dangerousMode: true }
      else if (rung)
        options = {
          ...options,
          // The spawn options still type Claude's modes alone; the argv
          // builder takes each harness's own rung.
          permissionMode: rung as PtySpawnOptions['permissionMode']
        }
    }
    // A routine's run on Vibe that nothing above gave a policy asks: nobody
    // is at the keyboard, and Vibe's own default may be auto-approve.
    if (
      family === 'vibe' &&
      options.link?.kind === 'routine' &&
      !options.dangerousMode &&
      !options.permissionMode &&
      !(ownProfile && profileSetsPermissions(ownProfile))
    )
      options = { ...options, permissionMode: 'ask' as PtySpawnOptions['permissionMode'] }
    const profileId =
      carried?.id ??
      options?.launchProfileId ??
      (family ? launchProfileManager.resolve(family, options?.workspaceId).id : undefined)
    const echo = isEchoLaunchProfile(profileId)
    if (carried && !echo) {
      const program = carried.command[0].includes('/')
        ? path.resolve(cwd, carried.command[0])
        : carried.command[0]
      if (!findExecutable(program, getLoginShellEnv().PATH))
        throw new Error(
          `Program "${carried.command[0]}" was not found on this server (launch profile "${carried.name}")`
        )
    }
    if (profileId === 'dev-echo-adapter' && !echo) throw new Error('Echo adapter is disabled')
    const events = eventsProfile(profileId)
    if (events?.adapterId === 'claude-chat' && process.platform === 'win32')
      throw new Error('Claude chat sessions are not supported on Windows')
    const adapter = events
      ? sessionManager.getAdapter(events.adapterId)
      : echo
        ? echoAdapter
        : ptyAdapter
    if (!adapter) throw new Error(`Adapter unavailable: ${events?.adapterId}`)
    const isEvents = !!events || echo
    // The writing style the tab starts with (PRDCT-5166), decided here as the
    // permission default is, for every launch alike: a refusal (a style the
    // launch names and the machine does not have, or one it names for a tab
    // that cannot take one) ends the spawn before any process starts. A chat on an adapter that hands no style on (the echo
    // fixture, a plugin's) runs on none. From here on `writingStyle` is the
    // id of the style applied, or nothing, and `writingStyleText` its text:
    // a restart carries the first, each harness is given the second.
    const styleAnswer =
      isEvents && (echo || !CHAT_RECORD_ADAPTERS.has(adapter.id))
        ? ({ ok: true, style: null } as const)
        : decideLaunchStyle({
            family,
            agentsMode: options?.claudeAgentsMode === true,
            chat: isEvents,
            named: options?.writingStyle,
            adopting: !!options?.adoptSessionId,
            recorded:
              options?.adoptSessionId && options.writingStyle === undefined
                ? this.recordedWritingStyle(options.adoptSessionId)
                : undefined,
            routine: options?.link?.kind === 'routine',
            windows: process.platform === 'win32'
          })
    if (!styleAnswer.ok) throw new Error(styleAnswer.reason)
    const style = styleAnswer.style
    options = { ...options, writingStyle: style?.id, writingStyleText: style?.text }
    // A Pi terminal asked to resume a session Pi never wrote (it ended before
    // its first message) starts fresh under the same id instead: `pi
    // --session <id>` finds nothing, says "No session found matching" and
    // exits, on every Resume. The chat's guard, below, is the same check.
    if (
      !isEvents &&
      family === 'pi' &&
      options?.resumeSessionId &&
      UUID_RE.test(options.resumeSessionId) &&
      !piSessionWritten(options.resumeSessionId, cwd, piSessionLookupEnv(options.connectionId))
    )
      options = { ...options, piSessionId: options.resumeSessionId, resumeSessionId: undefined }
    // A Vibe terminal the same way: Vibe keeps no session for a tab that never
    // ran a turn, and `vibe --resume <id>` then says "Session not found" and
    // exits. It starts fresh under the same id.
    if (
      !isEvents &&
      family === 'vibe' &&
      options?.resumeSessionId &&
      UUID_RE.test(options.resumeSessionId) &&
      !vibeSessionWritten(options.resumeSessionId, getLoginShellEnv(), cwd)
    )
      options = { ...options, vibeSessionId: options.resumeSessionId, resumeSessionId: undefined }
    // A fresh chat that names no model starts on the one its profile names,
    // else the one last picked in a chat composer (#423, PRDCT-5505: the
    // last pick, passed as the CLI's own flag, overrode a profile's model).
    // A profile that names one Clave does not pass on (a Vertex id) gets no
    // last pick either: the CLI reads the profile's own. A
    // restored or resumed tab keeps its own, and a launch that names a model
    // (MCP, a .clave file) gets exactly that.
    // A Pi or OpenCode chat on a stored connection is not: the connection
    // decides what an open naming no model starts on, as its terminal does
    // (`providerInjectionForSpawn`, PRDCT-4496), never a model last picked on
    // another provider.
    const onConnection =
      !!options?.connectionId && (adapter.id === 'pi-chat' || adapter.id === 'opencode-chat')
    const startModel =
      events &&
      !onConnection &&
      !options?.model &&
      !options?.adoptSessionId &&
      !options?.resumeSessionId
        ? profileNamesModel(ownProfile)
          ? profileModel(ownProfile)
          : rememberedChatModel(adapter.id)
        : undefined
    if (startModel) options = { ...options, model: startModel }
    // The effort a chat starts on (#423, PRDCT-5505): the launch's (a
    // routine's, an agent's open, a restored tab's record), else its
    // profile's own, else the one last picked in a composer, which until
    // then came after the profile's own `--effort` and won. The record says
    // it from the first frame; the provider's own word overwrites it.
    const effort = isEvents
      ? chatStartEffort({
          named: options?.effort,
          profile: ownProfile,
          remembered: rememberedChatEffort(adapter.id)
        })
      : undefined
    if (isEvents && effort !== options?.effort) options = { ...options, effort }
    const session: PtySession = isEvents
      ? {
          // A restored chat tab keeps its id, as a restored terminal does: the
          // sidebar layout, MCP addressing and capture all key on it.
          id:
            options?.adoptSessionId && UUID_RE.test(options.adoptSessionId)
              ? options.adoptSessionId
              : randomUUID(),
          cwd,
          folderName: cwd.split('/').pop() || cwd,
          alive: true,
          ptyProcess: null,
          launchProfileId: profileId,
          model: options?.model,
          // The style the chat's record names (PRDCT-5166), on the record's
          // own condition, so the spawn's answer says the style applied.
          ...(options?.writingStyle && options.writingStyleText
            ? { writingStyle: options.writingStyle }
            : {})
        }
      : ptyAdapter.prepare(cwd, {
          ...options,
          antigravityLaunchMode,
          antigravityAskSettings,
          // The account's token, decrypted here where the spawn is already
          // asynchronous, for the synchronous plan below (and only for a
          // Claude session: accountTokenForSpawn opens the store for no other).
          oauthToken: await accountTokenForSpawn(
            options?.claudeAgentsMode ? 'claude-agents' : family === 'claude' ? 'claude' : null,
            options?.claudeProfileId
          ),
          // A Pi or OpenCode tab's stored connection, opened the same way and
          // for those two alone (PRDCT-4496). A Pi tab on one that names no
          // model (neither the open nor its profile) comes back with the model
          // it starts on, which the spread puts on its command line and record.
          ...processFields(
            await providerInjectionForSpawn(family, {
              connectionId: options?.connectionId,
              model: options?.model ?? (family === 'pi' ? ownProfile?.pi?.model : undefined)
            })
          )
        })
    // A live tmux session this process takes BACK (an app relaunch, a move
    // from another window) is born with the word its hooks last wrote, not
    // idle: the hook watch forwards a change only, so a tab adopted while its
    // agent works read idle until the agent's next word (PRDCT-3289). A dead
    // record relaunched fresh, and a chat, start idle as before.
    const reattached =
      !isEvents &&
      options?.tmuxMode === true &&
      !!options?.adoptTmuxName &&
      !!options?.adoptSessionId
    const record: Session = {
      id: session.id,
      cwd,
      provider: isEvents
        ? adapter.provider
        : options?.piMode
          ? 'pi'
          : options?.opencodeMode
            ? 'opencode'
            : options?.vibeMode
              ? 'vibe'
              : options?.codexMode
                ? 'codex'
                : options?.antigravityMode
                  ? 'antigravity'
                  : options?.claudeAgentsMode
                    ? 'claude-agents'
                    : options?.claudeMode === false
                      ? 'terminal'
                      : 'claude',
      transport: isEvents ? 'events' : 'pty',
      adapterId: adapter.id,
      windowKey: options?.windowKey ?? '',
      state: reattached ? (lastHookState(session.id) ?? 'idle') : 'idle',
      createdAt: Date.now(),
      // A session taken back keeps the name its record holds (PRDCT-5686), as a
      // relaunch puts it back (`lifecycle.ts`): registered under its folder, a
      // named tab was listed by its folder to every agent after a restart. Read
      // only: the record, its event and `userRenamed` are left as they are.
      title:
        (reattached ? ptyBackend.getSessionRecord(session.id)?.displayName?.trim() : undefined) ||
        session.folderName,
      groupId: options?.link?.kind === 'group-terminal' ? options.link.groupId : undefined,
      // The tab's own view when a restart carries it; else the view a new
      // chat opens in (the interaction mode's, `initialChatView`), or the
      // profile's default for a terminal. The pane's picker overwrites it on
      // the record from there on.
      viewId:
        options?.viewId ??
        (isEvents ? initialChatView(defaultViewFor(profileId)) : defaultViewFor(profileId))
    }
    // A Pi or OpenCode chat on a stored connection opens it the way the
    // terminal does (PRDCT-4496): its variables on the process alone, Pi's
    // provider on its command line, never on the record. Read from the
    // options at every spawn, so a key fixed in Settings reaches the next
    // Resume; a refusal (gone, no key) ends the spawn here, before any
    // process starts. A chat on no connection keeps the login shell's
    // environment as it was.
    const chatConnection: ProviderSpawnFields =
      isEvents &&
      options?.connectionId &&
      (adapter.id === 'opencode-chat' || adapter.id === 'pi-chat')
        ? await providerInjectionForSpawn(adapter.id === 'pi-chat' ? 'pi' : 'opencode', {
            connectionId: options.connectionId,
            model: options.model ?? (adapter.id === 'pi-chat' ? ownProfile?.pi?.model : undefined)
          })
        : {}
    // The model a Pi chat on a connection starts on when none was picked, the
    // terminal's by the same rule: on its command line, its record and its
    // session, as a picked one is.
    if (chatConnection.model) {
      options = { ...options, model: chatConnection.model }
      session.model = chatConnection.model
    }
    if (chatConnection.modelProvider)
      this.chatModelProviders.set(session.id, chatConnection.modelProvider)
    else this.chatModelProviders.delete(session.id)
    const chatEnvAccount = chatConnection.providerEnv
      ? { providerEnv: chatConnection.providerEnv }
      : {}
    // Pi keeps its sessions under the directory it runs in: the connection's,
    // when the chat names one, so the guard below looks there.
    const piHome = chatConnection.providerEnv?.PI_CODING_AGENT_DIR
    const piLookupEnv = piHome
      ? { ...getLoginShellEnv(), PI_CODING_AGENT_DIR: piHome }
      : getLoginShellEnv()
    // A restored chat tab that never got a message has an id but no
    // transcript (Claude) or rollout (Codex), and resuming it fails: it
    // relaunches fresh under the same id instead. An OpenCode chat's id is
    // passed as given: the ACP adapter falls back to a new session, with a
    // notice, when the agent refuses the load (lane D, PRDCT-4427).
    const resume =
      options?.resumeSessionId &&
      ((adapter.id === 'claude-chat' &&
        !findTranscript(options.resumeSessionId, cwd, options.configDir)) ||
        (adapter.id === 'codex-chat' &&
          !hasCodexRollout(options.resumeSessionId, codexRoot(getLoginShellEnv()))) ||
        // Lane D (PRDCT-4427): a Pi session exists once Pi wrote its file
        // (at the first message); until then the chat starts under its id.
        (adapter.id === 'pi-chat' && !piSessionWritten(options.resumeSessionId, cwd, piLookupEnv)))
        ? undefined
        : options?.resumeSessionId
    if (isEvents && adapter.id === 'claude-chat') {
      session.claudeSessionId = options?.resumeSessionId ?? options?.claudeSessionId ?? randomUUID()
      claudeAdapter.configure(session.id, {
        ...options,
        launchProfileId: profileId,
        claudeSessionId: session.claudeSessionId
      })
    }
    if (isEvents && adapter.id === 'codex-chat') {
      // The account's home reaches the app-server the way it reaches a
      // Codex terminal: synced now, set on the process (ADR 0002). The
      // launch's prompt rides along as it does for Claude chat: a workspace
      // session's prompt used to reach a Claude tab and never a Codex one.
      codexAdapter.configure(
        session.id,
        carried ?? launchProfileManager.resolve('codex', options?.workspaceId, profileId),
        buildSpawnEnv(getLoginShellEnv(), {
          codexHome: codexHomeForSpawn('codex', options?.codexAccountId)
        }),
        options?.initialPrompt,
        // The writing style, as the thread's developer instructions
        // (PRDCT-5166); no argument at all for a tab without one.
        ...((options?.writingStyleText ? [options.writingStyleText] : []) as [] | [string])
      )
    }
    // Lane D (PRDCT-4427): the binary and `acp` alone. A saved profile's
    // `additionalArgs` (`--auto`, a `--session`) are the TUI's words, not the
    // protocol's; the ACP agent asks its permissions over the protocol.
    if (isEvents && adapter.id === 'opencode-chat') {
      const opencodeProfile =
        carried ?? launchProfileManager.resolve('opencode', options?.workspaceId, profileId)
      this.opencodeChatConnections.set(session.id, {
        connectionId: options?.connectionId,
        label: options?.connectionLabel
      })
      // The writing style (PRDCT-5166): an instruction file named in the
      // inline configuration, which Clave's own server is merged into later
      // (`withClaveTools`), the file kept. Carried past a login profile as a
      // connection's variables are.
      const opencodeEnv = buildSpawnEnv(getLoginShellEnv(), chatEnvAccount)
      const styledEnv = options?.writingStyleText
        ? withOpencodeInstructions(opencodeEnv, appliedStyleFile(options.writingStyleText))
        : opencodeEnv
      const carriedVariables = [
        ...(chatConnection.providerEnv && options?.connectionId
          ? connectionVariableNames(chatConnection.providerEnv)
          : []),
        ...(options?.writingStyleText ? [OPENCODE_CONFIG_ENV] : [])
      ]
      opencodeChatAdapter.configure(session.id, {
        command: [opencodeProfile.command[0] ?? 'opencode', 'acp'],
        env: styledEnv,
        initialPrompt: options?.initialPrompt,
        // Carried past a login profile when started through the shell.
        ...(carriedVariables.length ? { connectionVariables: [...new Set(carriedVariables)] } : {})
      })
    }
    // `agy acp` alone: a saved profile's `additionalArgs` are the TUI's words,
    // and the rung reaches the session over the protocol (below).
    // The rung: the launch's, else the saved profile's own `--mode`, which a
    // terminal on the same profile runs in.
    let antigravityMode: string | undefined
    let antigravityStartMode: string | undefined
    if (isEvents && adapter.id === 'antigravity-chat') {
      const antigravityProfile =
        carried ?? launchProfileManager.resolve('antigravity', options?.workspaceId, profileId)
      antigravityMode = antigravityLaunchMode
      const env = buildSpawnEnv(getLoginShellEnv(), {})
      // `agy acp` opens, and reopens, every session on ask-for-everything,
      // whatever the CLI's own default: the chat sets that default itself.
      if (!antigravityMode) antigravityStartMode = readAntigravityStartMode(env)
      antigravityChatAdapter.configure(session.id, {
        command: [antigravityProfile.command[0] ?? 'agy', 'acp'],
        env,
        initialPrompt: options?.initialPrompt,
        // The writing style, sent with the conversation's first message: agy
        // takes no instructions at launch (PRDCT-5166).
        ...(options?.writingStyleText ? { styleText: options.writingStyleText } : {})
      })
    }
    // `vibe-acp` alone, the protocol binary beside the profile's `vibe`: a
    // saved profile's `additionalArgs` are the TUI's words. Its policy is the
    // terminal's rule on the same profile (`vibeChatMode`), and reaches the
    // session over the protocol (below).
    let vibeChatStart: VibeMode | undefined
    let vibeChatPicked: VibeMode | undefined
    if (isEvents && adapter.id === 'vibe-chat') {
      const vibeProfile =
        carried ?? launchProfileManager.resolve('vibe', options?.workspaceId, profileId)
      const said = {
        dangerous: options?.dangerousMode === true,
        mode: options?.permissionMode
      }
      vibeChatStart = vibeChatMode(
        [...vibeProfile.command.slice(1), ...vibeProfile.additionalArgs],
        said
      )
      vibeChatPicked = vibeChatPick(vibeChatStart, said)
      vibeChatAdapter.configure(session.id, {
        command: [vibeAcpProgram(vibeProfile.command[0])],
        env: buildSpawnEnv(getLoginShellEnv(), {}),
        initialPrompt: options?.initialPrompt,
        // The writing style, sent with the conversation's first message:
        // `vibe-acp` takes no instructions at launch (PRDCT-5166).
        ...(options?.writingStyleText ? { styleText: options.writingStyleText } : {})
      })
    }
    // Lane D (PRDCT-4427): Pi's chat runs Pi's own command line, built as the
    // terminal's is (`buildAgentArgv`), in rpc mode. The session id is
    // Clave's: resumed (`--session`) when Pi wrote its file, else started
    // under it (`--session-id`), the id the terminal resumes later. The state
    // extension is the terminal's, never the chat's.
    if (isEvents && adapter.id === 'pi-chat') {
      const piProfile =
        carried ?? launchProfileManager.resolve('pi', options?.workspaceId, profileId)
      session.piSessionId = options?.resumeSessionId ?? randomUUID()
      // PRDCT-4551: the ledger of starts the usage is counted by.
      recordHarnessStart({
        harness: 'pi',
        sessionId: session.piSessionId,
        connectionId: options?.connectionId,
        label: options?.connectionLabel
      })
      const argv = buildAgentArgv({
        kind: 'pi',
        profile: piProfile,
        sessionId: resume ? undefined : session.piSessionId,
        resumeSessionId: resume,
        model: options?.model,
        provider: chatConnection.piProvider ?? options?.piProvider,
        thinking: options?.piThinking,
        // The writing style, on the rpc command line as on the TUI's (PRDCT-5166).
        appendSystemPrompt: options?.writingStyleText
      })
      piChatAdapter.configure(session.id, {
        command: [...argv, '--mode', 'rpc'],
        env: buildSpawnEnv(getLoginShellEnv(), chatEnvAccount),
        initialPrompt: options?.initialPrompt,
        // The chat offers and runs the connection's provider's models alone,
        // and its variables, named here, cross a login profile when Pi is
        // started through the shell (PRDCT-4496).
        ...(chatConnection.piProvider && chatConnection.providerEnv
          ? {
              connection: {
                provider: chatConnection.piProvider,
                variables: connectionVariableNames(chatConnection.providerEnv)
              },
              // PRDCT-4540: where Clave's extension reports its requests.
              connectionReportFile: connectionReportPath(session.id)
            }
          : {})
      })
    }
    const handle = isEvents
      ? await adapter.spawn({
          ...record,
          options: {
            resume,
            // An OpenCode chat on a connection opens its session on the model
            // its configuration names, in OpenCode's `provider/model`: that is
            // the model the adapter expects, so it switches nothing and says
            // nothing about a bare id OpenCode would not list.
            model:
              (adapter.id === 'opencode-chat'
                ? opencodeConfiguredModel(chatConnection.providerEnv)
                : undefined) ?? options?.model,
            effort,
            // The echo fixture takes its launch prompt here; Claude's,
            // Codex's, OpenCode's and Pi's come through their configure above.
            ...(echo && options?.initialPrompt ? { initialPrompt: options.initialPrompt } : {}),
            // Lane D (PRDCT-4427): the ACP agent asks its permissions over
            // the protocol; a launch that skips them answers allow itself.
            autoApprove:
              adapter.id === 'opencode-chat' && options?.dangerousMode === true ? true : undefined,
            // Antigravity's rung (PRDCT-4424) or Vibe's policy, the value of
            // the agent's `mode` option.
            mode: antigravityMode ?? vibeChatStart,
            defaultMode: antigravityStartMode,
            pickedMode:
              adapter.id === 'antigravity-chat' ? options?.permissionMode : vibeChatPicked,
            permissionMode: options?.dangerousMode
              ? adapter.provider === 'codex'
                ? 'never'
                : adapter.provider === 'claude'
                  ? 'bypassPermissions'
                  : undefined
              : // ADR 0004: the mode a routine asks under when its permissions
                // stay on; the CLI spells the ask-every-time mode `manual`.
                adapter.provider === 'claude' && options?.permissionMode
                ? options.permissionMode === 'default'
                  ? 'manual'
                  : options.permissionMode
                : undefined,
            // Bypass kept reachable to a Claude chat resumed in another mode
            // when its launch had it (PRDCT-4191).
            allowDangerous:
              adapter.provider === 'claude' && options?.allowDangerous === true ? true : undefined,
            // What `--yolo` means to a Codex terminal: no approvals AND no
            // sandbox. The app-server takes the two separately, and without
            // this a dangerous chat ran in the config's sandbox.
            sandbox:
              options?.dangerousMode && adapter.provider === 'codex'
                ? 'danger-full-access'
                : undefined,
            // A Codex chat's rung (PRDCT-4424): the thread's sandbox and
            // approval policy, over the profile's flags (`codexRungPolicy`).
            permissionRung:
              adapter.provider === 'codex' &&
              !options?.dangerousMode &&
              isCodexRung(options?.permissionMode)
                ? options.permissionMode
                : undefined
          }
        })
      : session
    try {
      sessionManager.adopt(record, handle, adapter, { model: options?.model ?? null })
    } catch (error) {
      await adapter.kill(handle)
      throw error
    }
    // PRDCT-4540: a Pi terminal taken back still running reports where its
    // process last went (its adoption rewrote the record); a fresh one starts
    // on its connection, its old report gone.
    if (!isEvents && family === 'pi') {
      if (reattached) lastConnectionReport(session.id)
      else clearConnectionReport(session.id)
    }
    if (isEvents) this.eventSessions.set(session.id, session)
    if (isEvents) session.startedAt = Date.now()
    this.spawns.set(session.id, { cwd, options })
    if (isEvents && CHAT_RECORD_ADAPTERS.has(adapter.id))
      this.writeChatRecord(
        adapter.id as ChatRecordAdapter,
        session,
        profileId,
        // A Vibe chat's record names the policy that was picked from its
        // first write, in Vibe's own word, as every later write-back does:
        // never the launch's word as given (Claude's `plan`, a mode its
        // profile asks more than), and none when nothing was picked.
        adapter.id === 'vibe-chat'
          ? { ...options, permissionMode: vibeChatPicked as PtySpawnOptions['permissionMode'] }
          : options,
        resume
      )
    // A fresh conversation is named by its first message (the terminal path
    // reads it off the transcript; a chat tab's crosses `sessions:write`). A
    // resumed one keeps the name it was saved under. The title runs the agent
    // the tab runs when that agent is Claude, on the tab's account; the title
    // generator's resolver names Claude for another agent's tab (Codex, a
    // plugin), never that agent's own command.
    if (isEvents && !resume)
      titleGenerator.scheduleChatTitle(session.id, {
        workspaceId: options?.workspaceId,
        launchProfileId: profileId,
        claudeProfileId: options?.claudeProfileId,
        configDir: options?.configDir
      })
    return session
  }

  /** A chat tab's session record: what brings it back after a quit, an
   *  update or a crash. Claude's resumes its `claudeSessionId`; Codex's resumes
   *  the thread the app-server opened, which is known only once the thread is
   *  up — a resumed tab carries it from the start, a fresh one gets it from
   *  its first `session_meta` (attachListeners). Without a record the tab is
   *  simply gone at the next launch, which is what every Codex chat tab was. */
  private writeChatRecord(
    adapterId: ChatRecordAdapter,
    session: PtySession,
    profileId: string | undefined,
    options: PtySpawnOptions | undefined,
    resume: string | undefined
  ): void {
    const codex = adapterId === 'codex-chat'
    // Lane D (PRDCT-4427): each family's own fields, the Claude account's for
    // a Claude chat alone (an OpenCode chat has no account of either kind).
    const claude = adapterId === 'claude-chat'
    const opencode = adapterId === 'opencode-chat'
    const antigravity = adapterId === 'antigravity-chat'
    const pi = adapterId === 'pi-chat'
    const vibe = adapterId === 'vibe-chat'
    // A restored tab rewrites the record it was restored from: the name lives
    // only there, so it must be carried over or the tab survives one restart
    // with its name and comes back as its folder at the next.
    const previous = options?.adoptSessionId ? ptyBackend.getSessionRecord(session.id) : null
    // The open limit report the tab comes back with (PRDCT-5399): the one a
    // restart decided (null when it moved the tab), else the record's, which
    // a restore at launch brings back. Armed again in this process's memory,
    // which the record outlives, so the first turn served closes both.
    const report =
      options?.limitReported !== undefined
        ? sanitizeLimitReport(options.limitReported)
        : sanitizeLimitReport(previous?.limitReported)
    if (report) this.reported.add(session.id)
    ptyBackend.writeEventSessionRecord({
      adapterId,
      transport: 'events',
      id: session.id,
      claudeSessionId: claude ? session.claudeSessionId : undefined,
      codexThreadId: codex ? resume : undefined,
      opencodeSessionId: opencode ? resume : undefined,
      antigravitySessionId: antigravity ? resume : undefined,
      // A Vibe chat's session, the one a terminal resumes too; a fresh chat
      // gets it from its first `session_meta` (attachListeners).
      vibeSessionId: vibe ? resume : undefined,
      // Lane D (PRDCT-4427): a Pi chat's session, Clave's own id from the
      // start, and the provider and thinking it was launched on.
      piSessionId: pi ? session.piSessionId : undefined,
      piProvider: pi ? options?.piProvider : undefined,
      piThinking: pi ? options?.piThinking : undefined,
      // The stored connection a Pi or OpenCode chat runs on (PRDCT-4496), so
      // a restored tab opens it again; its name only, never its value.
      connectionId: pi || opencode ? options?.connectionId : undefined,
      connectionLabel: pi || opencode ? options?.connectionLabel : undefined,
      cwd: session.cwd,
      folderName: session.folderName,
      displayName: previous?.displayName,
      userRenamed: previous?.userRenamed,
      claudeMode: claude,
      antigravityMode: antigravity,
      permissionDefault: antigravity ? options?.permissionDefault : undefined,
      codexMode: codex,
      piMode: pi,
      opencodeMode: opencode,
      vibeMode: vibe,
      claudeAgentsMode: false,
      // Whether bypass is available to the chat: launched skipping the
      // permissions, or resumed in another mode with bypass kept reachable.
      dangerousMode: options?.dangerousMode === true || options?.allowDangerous === true,
      model: options?.model,
      launchProfileId: profileId,
      launchProfile: options?.launchProfile,
      configDir: claude ? options?.configDir : undefined,
      claudeProfileId: claude ? options?.claudeProfileId : undefined,
      claudeProfileLabel: claude ? options?.claudeProfileLabel : undefined,
      codexAccountId: codex ? options?.codexAccountId : undefined,
      codexAccountLabel: codex ? options?.codexAccountLabel : undefined,
      workspaceId: options?.workspaceId,
      windowKey: options?.windowKey,
      // What this session is the hidden half of (a routine's run, ADR 0004):
      // the PTY record carried it, the events record did not, and a chat run
      // came back as a sidebar tab at the next boot (round 1, F2).
      link: options?.link,
      spawnedBy: lineageOf(session.id, options?.spawnedBy, previous?.spawnedBy),
      // The opener, nested or not (PRDCT-4192), the same way.
      openedBy: lineageOf(session.id, options?.openedBy, previous?.openedBy),
      // What the chat starts running on (PRDCT-4191): the launch's mode and
      // effort when the spawn names them; the provider's own word overwrites
      // them as it comes (`setSessionRuntime`, attachListeners).
      ...(options?.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {}),
      ...(options?.effort !== undefined ? { effort: options.effort } : {}),
      // Which work it does (PRDCT-4123): a restart's, else the record's.
      work: sanitizeWork(options?.work) ?? sanitizeWork(previous?.work),
      // Which projects it works on (PRDCT-5179), the same way.
      projects: sanitizeTabProjects(options?.projects) ?? sanitizeTabProjects(previous?.projects),
      // The open limit report (PRDCT-5399): a restart's word, else the
      // record's (a restore). Nothing for a tab with none.
      ...(report ? { limitReported: report } : {}),
      // The writing style the agent was given (PRDCT-5166), by its id, so the
      // tab keeps it at every later launch; nothing for a tab given none.
      ...(options?.writingStyle && options.writingStyleText
        ? { writingStyle: options.writingStyle }
        : {}),
      // Where the conversation came from (PRDCT-4300): a restart's, else the
      // record's, so a converted tab keeps its card across an account switch.
      ...((options?.continuedFrom ?? previous?.continuedFrom)
        ? { continuedFrom: options?.continuedFrom ?? previous?.continuedFrom }
        : {})
    })
  }

  attachListeners(
    id: string,
    onData: (data: string) => void,
    onExit: (code: number) => void
  ): void {
    this.listeners.get(id)?.()
    if (!sessionManager.get(id)) return
    const decoder = new TextDecoder()
    const stopStream = sessionManager.subscribe(id, (stream) => {
      if (stream.kind === 'event' && stream.event.type === 'session_meta') {
        // A meta naming no model means "the provider's default": it refines
        // nothing, so it never erases a model already known here.
        const session = this.eventSessions.get(id)
        if (session && stream.event.model) {
          // A Pi or OpenCode chat on a connection reports its own provider's
          // model as `provider/model`; the tab names it bare, as the
          // launcher, `clave_launch_options` and `clave_list` do (PRDCT-4427).
          const model = recordedChatModel(this.chatModelProviders.get(id), stream.event.model)
          const changed = session.model !== model
          session.model = model
          // On the record too (PRDCT-4191): a Resume relaunches on it.
          ptyBackend.setSessionRuntime(id, { model })
          // And to the windows (PRDCT-4256): the sidebar's store used to keep
          // the launch model for the tab's whole life, so its foot judged the
          // caps by a model the chat had long left.
          sessionModelChanged(id, model)
          // A family's cap rejected a turn and the model changed (the policy's
          // model rung, or the person from the chip): the message the cap
          // rejected goes again on the new model, once, while the report is
          // still open and the message is still the person's last (PRDCT-4302).
          if (changed) this.resendOnModelChange(id)
        }
        // The thread the app-server opened: what a restart resumes.
        if (sessionManager.get(id)?.adapterId === 'codex-chat' && stream.event.providerSessionId) {
          this.codexThreads.set(id, stream.event.providerSessionId)
          ptyBackend.setSessionCodexThreadId(id, stream.event.providerSessionId)
        }
        // The Antigravity conversation the ACP agent opened.
        if (
          sessionManager.get(id)?.adapterId === 'antigravity-chat' &&
          stream.event.providerSessionId
        ) {
          this.antigravitySessions.set(id, stream.event.providerSessionId)
          ptyBackend.setSessionAntigravitySessionId(id, stream.event.providerSessionId)
        }
        // The Vibe session the ACP agent opened.
        if (sessionManager.get(id)?.adapterId === 'vibe-chat' && stream.event.providerSessionId) {
          this.vibeSessions.set(id, stream.event.providerSessionId)
          ptyBackend.setSessionVibeSessionId(id, stream.event.providerSessionId)
        }
        // Lane D (PRDCT-4427): the OpenCode session the ACP agent opened.
        if (
          sessionManager.get(id)?.adapterId === 'opencode-chat' &&
          stream.event.providerSessionId
        ) {
          this.opencodeSessions.set(id, stream.event.providerSessionId)
          ptyBackend.setSessionOpencodeSessionId(id, stream.event.providerSessionId)
          // PRDCT-4551: an OpenCode chat's session is known here, from the
          // protocol: its start goes on the ledger now, on its connection.
          const spawned = this.opencodeChatConnections.get(id)
          recordHarnessStart({
            harness: 'opencode',
            sessionId: stream.event.providerSessionId,
            connectionId: spawned?.connectionId,
            label: spawned?.label
          })
        }
      }
      // The mode and the effort the chat runs at, as the provider says them
      // (PRDCT-4191): kept on the record, so the tab comes back in them.
      if (stream.kind === 'event' && this.eventSessions.has(id)) {
        if (stream.event.type === 'permission_mode') {
          // An Antigravity or a Vibe chat's record holds what was picked,
          // never the mode a default gave: pinned, that default (agy's Auto,
          // a Vibe config's auto-approve) would outlive a change of the
          // setting or of the CLI's own.
          const ladderChat = LADDER_CHATS[sessionManager.get(id)?.adapterId ?? '']
          const mode = recordedChatMode(
            stream.event.mode,
            ladderChat ? { picked: ladderChat.chosenMode(id) } : undefined
          )
          if (mode !== undefined) ptyBackend.setSessionRuntime(id, { permissionMode: mode })
        } else if (stream.event.type === 'effort')
          ptyBackend.setSessionRuntime(id, { effort: stream.event.effort })
      }
      if (stream.kind === 'event' && stream.event.type === 'provider_event') {
        const report = limitReportOf(stream.event.provider, stream.event.payload)
        if (report) {
          const last = claudeAdapter.lastUserMessage(id)
          if (last) this.rejected.set(id, last)
          // The message the cap rejected is owed on whichever way on the
          // window takes: the account rung's restart carries it, a model
          // change resends it.
          if (last) this.openReports.set(id, last)
          this.reported.add(id)
          // On the tab's record first (PRDCT-5399): a window away when the
          // news goes out reads it there, and one reading the server right
          // after it agrees with what it heard.
          ptyBackend.setSessionLimitReported(id, report)
          for (const listener of this.limitListeners) listener(id, report)
        } else if (
          this.reported.has(id) &&
          limitLiftedBy(stream.event.provider, stream.event.payload)
        ) {
          this.reported.delete(id)
          ptyBackend.setSessionLimitReported(id, null)
          for (const listener of this.clearedListeners) listener(id)
        }
      }
      if (stream.kind === 'pty') onData(decoder.decode(stream.data, { stream: true }))
    })
    const stopExit = sessionManager.subscribeExit(id, (code) => {
      const session = this.getSession(id)
      if (session) session.alive = false
      onExit(code)
    })
    this.listeners.set(id, () => {
      stopStream()
      stopExit()
    })
  }

  /** The message a cap rejected goes again on the model the provider just
   *  confirmed (PRDCT-4302), once, while that report is still open on the
   *  session and the message is still the person's last: the CLI's own advice
   *  was to switch model, and the question was never answered. The account
   *  rung's restart carries it instead (`initialInput`) and closes the
   *  report; a hand switch with no open report never resends. */
  private resendOnModelChange(id: string): void {
    const owed = this.openReports.get(id)
    if (!owed) return
    this.openReports.delete(id)
    if (claudeAdapter.lastUserMessage(id) !== owed) return
    if (!sessionManager.get(id)) return
    sessionManager.write(id, owed)
    this.rejected.delete(id)
  }

  start(id: string, cols: number, rows: number): void {
    if (!sessionManager.get(id)) return
    // The size the pane gave is what a screen read renders at (wave 4).
    noteSize(id, cols, rows)
    sessionManager.resize(id, cols, rows)
  }
  resize(id: string, cols: number, rows: number): void {
    if (!sessionManager.get(id)) return
    noteSize(id, cols, rows)
    sessionManager.resize(id, cols, rows)
  }
  write(id: string, data: string): void {
    terminalJournal()?.write(id, data)
    if (sessionManager.get(id)?.transport === 'pty')
      sessionManager.write(id, new TextEncoder().encode(data))
  }
  async kill(id: string, killTmuxSession = true): Promise<void> {
    if (!sessionManager.get(id)) {
      // A stopped tab, placed by a restart and never resumed (PRDCT-4236),
      // has no process here: only its record. A close for good takes the
      // record too, or the next launch brings the closed tab back. Found by
      // its id, since a record may be keyed by its tmux name.
      if (killTmuxSession) {
        const record = ptyBackend.listAdoptableSessions().find((r) => r.id === id)
        if (record) ptyBackend.discardSessionRecord(record.tmuxName ?? record.id)
      }
      return
    }
    // A chat tab closed for good takes its record with it, first, so a kill
    // that throws cannot leave a closed tab to be offered back at the next
    // launch. On quit (killTmuxSession false) the record stays for the restore.
    if (killTmuxSession && this.eventSessions.has(id)) ptyBackend.discardSessionRecord(id)
    if (!killTmuxSession && !this.eventSessions.has(id)) ptyAdapter.detach({ id })
    else await sessionManager.kill(id)
    this.listeners.get(id)?.()
    this.listeners.delete(id)
    if (this.eventSessions.has(id)) titleGenerator.cleanup(id)
    this.eventSessions.delete(id)
    if (killTmuxSession) {
      this.spawns.delete(id)
      this.codexThreads.delete(id)
      this.opencodeSessions.delete(id)
      this.antigravitySessions.delete(id)
      this.vibeSessions.delete(id)
      this.chatModelProviders.delete(id)
      this.rejected.delete(id)
      this.openReports.delete(id)
      if (!this.carriedReports.delete(id)) this.reported.delete(id)
      // Copy offers are surfaced in the tab's own header: once the tab is
      // gone they are unreachable, so their values leave memory with it.
      dismissSessionOffers(id)
    }
    sessionManager.forget(id)
  }

  /** The launch a helper run for this session runs as (PRDCT-4331, the
   *  permission explainer): the session's workspace, profile and account.
   *  Empty for a session this process did not spawn. */
  launchContextOf(id: string): {
    workspaceId?: string
    launchProfileId?: string
    claudeProfileId?: string
    configDir?: string
  } {
    const options = this.spawns.get(id)?.options
    if (!options) return {}
    return {
      workspaceId: options.workspaceId,
      launchProfileId: options.launchProfile?.id ?? options.launchProfileId,
      claudeProfileId: options.claudeProfileId,
      configDir: options.configDir
    }
  }

  /** The profile a move to the terminal lands on (lane D, PRDCT-4427): left
   *  to the spawn (undefined) when the family's selected profile is a
   *  terminal; its terminal form when the selection is a chat (a saved
   *  profile's `chat:<family>:<id>` is `<id>`; the built-in chat or a
   *  plugin's adapter is the family's built-in terminal), or the move would
   *  land in a chat again. */
  terminalProfileFor(family: LauncherFamily, workspaceId?: string): string | undefined {
    let selected: string
    try {
      selected = launchProfileManager.resolve(family, workspaceId).id
    } catch {
      return `builtin-${family}`
    }
    const events = eventsProfile(selected)
    if (!events) return undefined
    return events.sourceProfileId ?? `builtin-${family}`
  }

  /** Whether the family's CLI has this conversation on disk (lane D,
   *  PRDCT-4427): what decides a terminal resumes it or starts without it.
   *  Claude's transcript, Pi's session file (written at the first message),
   *  Codex's rollout; an OpenCode session is resumed by id from OpenCode's
   *  own storage, with no file of ours to check. */
  hasConversation(
    family: LauncherFamily,
    conversationId: string,
    cwd: string,
    configDir?: string,
    connectionId?: string
  ): boolean {
    if (family === 'claude') return findTranscript(conversationId, cwd, configDir) !== null
    // A Pi tab on a stored connection runs in the connection's directory, so
    // its session file is looked for there (PRDCT-4496).
    if (family === 'pi')
      return piSessionWritten(conversationId, cwd, piSessionLookupEnv(connectionId))
    if (family === 'codex') return hasCodexRollout(conversationId, codexRoot(getLoginShellEnv()))
    // Vibe's session folder, written at the first turn (`shared/vibe.ts`).
    if (family === 'vibe') return vibeSessionWritten(conversationId, getLoginShellEnv(), cwd)
    // OpenCode and Antigravity find a session by its id in their own
    // storage: no file of theirs to check.
    return family === 'opencode' || family === 'antigravity'
  }

  /** The writing style a tab launched again kept on its record
   *  (PRDCT-5166), read before the spawn rewrites it: a restore at boot or an
   *  adoption, whose spawn names none. A tmux-backed record is keyed by its
   *  name, so the adoptable listing finds it when the id does not. */
  private recordedWritingStyle(id: string): string | undefined {
    const record =
      ptyBackend.getSessionRecord(id) ??
      ptyBackend.listAdoptableSessions().find((entry) => entry.id === id)
    return record?.writingStyle
  }

  /** The mode an Antigravity tab's own record holds, for a spawn that lost
   *  it (an app older than its server drops `accept-edits`). Another
   *  provider's record says nothing about this ladder. */
  private recordedAntigravityMode(id: string | undefined): string | undefined {
    if (!id) return undefined
    const record =
      ptyBackend.getSessionRecord(id) ??
      ptyBackend.listAdoptableSessions().find((entry) => entry.id === id)
    return record?.antigravityMode ? record.permissionMode : undefined
  }

  /** Whether the person still has a saved profile `id` for the family (lane
   *  D, PRDCT-4427, verifier round 2): a transport switch names a saved
   *  profile, or its chat form, only while it exists. A read of the store,
   *  never a resolve, which throws on a chat form that is gone. */
  profileExists(family: LauncherFamily, id: string): boolean {
    return launchProfileManager
      .getPreferences()
      .customProfiles.some((profile) => profile.id === id && profile.family === family)
  }

  /** The conversation a session would resume: Claude's session id, a Codex
   *  chat's thread, or the rollout a Codex terminal wrote (found by its cwd
   *  and start). Null when the session has nothing to resume. */
  conversationIdOf(id: string): string | null {
    const session = this.getSession(id)
    if (!session) return null
    if (session.claudeSessionId) return session.claudeSessionId
    // Lane D (PRDCT-4427): a Pi chat's or a Pi terminal's session, the same
    // id either way.
    if (session.piSessionId) return session.piSessionId
    const chatThread = this.codexThreads.get(id)
    if (chatThread) return chatThread
    // Lane D (PRDCT-4427): an OpenCode chat's session.
    const opencodeSession = this.opencodeSessions.get(id)
    if (opencodeSession) return opencodeSession
    const antigravitySession = this.antigravitySessions.get(id)
    if (antigravitySession) return antigravitySession
    // A Vibe chat's session, as the ACP agent named it.
    const vibeSession = this.vibeSessions.get(id)
    if (vibeSession) return vibeSession
    const spawn = this.spawns.get(id)
    // An Antigravity terminal's conversation: the one it resumed, else the
    // one its record kept (a chat moved to the terminal carries it there).
    if (spawn?.options?.antigravityMode)
      return (
        spawn.options.resumeSessionId ??
        ptyBackend.getSessionRecord(id)?.antigravitySessionId ??
        null
      )
    // Lane D (PRDCT-4427, verifier round 1 Major 1): an OpenCode terminal's
    // session, the one it was started on (`--session <id>`), else the one its
    // record kept; the chat's map entry went with the chat's kill.
    if (spawn?.options?.opencodeMode)
      return (
        spawn.options.resumeSessionId ?? ptyBackend.getSessionRecord(id)?.opencodeSessionId ?? null
      )
    // A Vibe terminal's session: the one its record says it runs on (Clave
    // named it at the start), else the one it was asked to resume.
    if (spawn?.options?.vibeMode)
      return ptyBackend.getSessionRecord(id)?.vibeSessionId ?? spawn.options.resumeSessionId ?? null
    if (spawn?.options?.codexMode && session.startedAt) {
      return findCodexThreadForSession(
        session.cwd,
        session.startedAt,
        codexRoot(getLoginShellEnv())
      )
    }
    return null
  }

  /**
   * The spawn that brings a session back on another account (ADR 0002): the
   * same cwd, agent and profile, the conversation resumed, the tab's id kept
   * so the sidebar, the MCP addressing and the capture stay on it. Read
   * BEFORE the kill: the kill forgets the spawn. Null for a session this
   * process did not spawn (nothing to rebuild from).
   */
  restartSpawn(
    id: string,
    overrides: RestartOverrides
  ): { cwd: string; options: PtySpawnOptions; resumed: boolean; keepView: boolean } | null {
    const spawn = this.spawns.get(id)
    if (!spawn) return null
    // A restart closes the report: the resend, when one is owed, rides it.
    this.openReports.delete(id)
    // The window's report stays open across it until a turn is served.
    if (this.reported.has(id)) this.carriedReports.add(id)
    const conversationId = this.conversationIdOf(id)
    const previous = spawn.options ?? {}
    // `onlyIfStopped` is the lifecycle's precondition, never a spawn option;
    // the provider fields are the switch's (below), never spread as strings.
    const {
      resendRejected,
      onlyIfStopped: _onlyIfStopped,
      adapterId,
      model,
      resume,
      firstMessage,
      continuedFrom: continued,
      viewId,
      ...requested
    } = overrides
    void _onlyIfStopped
    const account = accountOverrides(requested)
    const record = ptyBackend.getSessionRecord(id)
    // A move to another provider (PRDCT-4300): the same tab, the other
    // adapter, the conversation converted there or carried as a message.
    const switching = adapterId !== undefined && adapterId !== record?.adapterId
    // The open limit report (PRDCT-5399): a move to another account or
    // adapter closes it on the record now, the moment the window closes its
    // own, or a read between the move and the first answer would put the
    // « out » pill back; the memory above still waits for that answer, so
    // the windows present still hear it close. A restart on the same
    // account carries it, read now: the kill takes the record.
    const limitReported = restartMovesTab(
      { ...previous, adapterId: record?.adapterId },
      account,
      adapterId
    )
      ? null
      : record?.limitReported
    const options: PtySpawnOptions = {
      ...previous,
      adoptSessionId: id,
      // A fresh tmux name: the old session may still be dying (see
      // killAndWait) and `-A` on its name would reattach the old process.
      adoptTmuxName: undefined,
      resumeSessionId: conversationId ?? undefined,
      claudeSessionId: undefined,
      piSessionId: undefined,
      // The prompt and the command ran once already.
      initialPrompt: undefined,
      initialCommand: undefined,
      autoExecute: undefined,
      // The message the limit rejected, when the move is the limit's doing:
      // the reader asked once and gets the answer on the next account.
      initialInput: resendRejected ? this.rejected.get(id) : undefined,
      // The tab it is nested under: the record's when it has one, read now,
      // else the spawn's own. The kill takes the record before the spawn
      // could read it (#259, V1-F1), and since PRDCT-4997 a tab nested or
      // taken out after its spawn wrote the record alone, so the spawn's
      // options would bring the old link back, as the work line below says
      // for work. A session with no record keeps the spawn's.
      spawnedBy: record ? record.spawnedBy : previous.spawnedBy,
      // The opener the same way (PRDCT-5678): a handover re-points it on the
      // record alone, and the spawn's would bring the old opener back.
      openedBy: record ? record.openedBy : previous.openedBy,
      // Which work it does (PRDCT-4123): the record's, read now, for the same
      // reason. Never the spawn's own options: a restart carried one into
      // them, and a change of work since (a handover accepted, a lane left)
      // wrote the record alone, so a second restart would bring the old back.
      work: ptyBackend.getSessionRecord(id)?.work,
      // Which projects it works on (PRDCT-5179): the record's, for the same
      // reason; a reading made since the spawn wrote the record alone.
      projects: ptyBackend.getSessionRecord(id)?.projects,
      // The open limit report, as decided above (PRDCT-5399).
      limitReported,
      // The writing style it was given (PRDCT-5166), read now for the same
      // reason; the spawn applies it again, never the machine's default.
      writingStyle: record ? record.writingStyle : previous.writingStyle,
      writingStyleText: undefined,
      // The mode, the model and the effort the chat was RUNNING on
      // (PRDCT-4191), from the record the provider's words were written to,
      // for the same reason: the spawn's options are the launch's.
      ...restartRuntime(ptyBackend.getSessionRecord(id), previous),
      // Where the conversation came from, kept across every later restart
      // (an account switch of a converted tab): the record's, read before
      // the kill takes it.
      ...(record?.continuedFrom ? { continuedFrom: record.continuedFrom } : {}),
      ...account
    }
    // The same harness on its other transport (lane D, PRDCT-4427): chat to
    // terminal or back, the conversation resumed the way its CLI resumes it.
    // The chat view the tab was read in does not follow it into a terminal.
    const from = record?.adapterId ?? sessionManager.get(id)?.adapterId
    const family = familyOfOptions(previous)
    if (switching && isTransportSwitch(from, adapterId, family)) {
      const moved = transportSwitchOptions(
        options,
        transportTarget(
          { adapterId, viewId, model },
          resume ?? conversationId ?? undefined,
          family,
          (conversation) =>
            !!family &&
            this.hasConversation(
              family,
              conversation,
              spawn.cwd,
              options.configDir,
              options.connectionId
            )
        ),
        { profileExists: (owner, profileId) => this.profileExists(owner, profileId) }
      )
      return {
        cwd: spawn.cwd,
        // The terminal the chat's saved profile names (transportSwitchOptions),
        // else the family's selected one in its terminal form.
        options:
          adapterId === 'pty' && family && moved.launchProfileId === undefined
            ? { ...moved, launchProfileId: this.terminalProfileFor(family, moved.workspaceId) }
            : moved,
        // What the plan resumes: a terminal started fresh or under the id
        // resumes nothing (verifier round 2, the Note).
        resumed: moved.resumeSessionId !== undefined,
        keepView: false
      }
    }
    if (switching) {
      return {
        cwd: spawn.cwd,
        options: providerSwitchOptions(options, {
          adapterId,
          model,
          resume,
          firstMessage,
          continuedFrom: continued
        }),
        resumed: resume !== undefined,
        keepView: true
      }
    }
    return { cwd: spawn.cwd, options, resumed: conversationId !== null, keepView: true }
  }

  /** `kill`, resolved once a tmux-backed process is really gone. */
  async killAndWait(id: string): Promise<void> {
    const tmuxName = ptyBackend.tmuxNameOf(id)
    await this.kill(id, true)
    if (tmuxName) await ptyBackend.waitForTmuxSessionGone(tmuxName)
  }
  /** Every session detached or stopped, the way the quit and the last
   *  window's close want it. The one-shot title jobs go with the sessions
   *  (PRDCT-3375): a `claude -p` still running would otherwise outlive the
   *  app's quit and the standalone server's stop, both of which end here.
   *  `quit: true` also shuts the title door (no job starts from then on);
   *  the last window's close on macOS is not a quit, and the tabs reopened
   *  from the Dock must still be named (round 2 of the lane's verifier). */
  async killAll({ quit = false }: { quit?: boolean } = {}): Promise<void> {
    if (quit) titleGenerator.shutdown()
    else titleGenerator.cancelAll()
    exchangeDigest.cancelAll(quit)
    // The decisions' requests to Jev go with them (PRDCT-5179), the same way.
    if (quit) decisionRunner.shutdown()
    else decisionRunner.cancelAll()
    await Promise.all(sessionManager.list().map((session) => this.kill(session.id, false)))
  }
  getSession(id: string): PtySession | undefined {
    return this.eventSessions.get(id) ?? ptyBackend.getSession(id)
  }
  getAllSessions(): { id: string; cwd: string; folderName: string; alive: boolean }[] {
    return [...ptyBackend.getAllSessions(), ...this.eventSessions.values()].map(
      ({ id, cwd, folderName, alive }) => ({ id, cwd, folderName, alive })
    )
  }
  tmuxNameOf(id: string): string | null {
    return ptyBackend.tmuxNameOf(id)
  }
  /** The tab's name, on its record and on the live tab. Answers whether the
   *  record holds the name now: false when the session keeps no record or the
   *  write was refused (PRDCT-5678: a handover lists only what it wrote). */
  setSessionDisplayName(id: string, name: string | null, userRenamed: boolean): boolean {
    // An automatic title the record refuses over a rename (PRDCT-5678)
    // leaves the live title on the renamed name too.
    const outcome = ptyBackend.setSessionDisplayName(id, name, userRenamed)
    if (outcome === 'dropped') return false
    const session = this.getSession(id)
    if (session) sessionManager.update(id, { title: name?.trim() || session.folderName })
    return outcome === 'kept'
  }
  setSessionWindowKey(id: string, windowKey: string): void {
    if (sessionManager.get(id)) sessionManager.update(id, { windowKey })
    ptyBackend.setSessionWindowKey(id, windowKey)
  }
  /** Which work the session does, on its record (PRDCT-4123); false when it
   *  keeps no record. The host's `changeWork` is the only caller. */
  setSessionWork(id: string, work: WorkAssignment | null): boolean {
    return ptyBackend.setSessionWork(id, work)
  }
  /** Which projects the tab works on, on its record (PRDCT-5179); false when
   *  it keeps no record. The decisions' host is the only caller. */
  setSessionProjects(id: string, projects: TabProjects | null): boolean {
    return ptyBackend.setSessionProjects(id, projects)
  }
  /** Every record's work assignment, read without side effects (PRDCT-4123). */
  listWorkAssignments(): ReturnType<typeof ptyBackend.listWorkAssignments> {
    return ptyBackend.listWorkAssignments()
  }
  /** The tab the session is nested under, on its record (PRDCT-4997); false
   *  when it keeps no record. The host's `nest` is the only caller. The
   *  record alone is written, as for the work: a respawn reads the link from
   *  the record (`restartSpawn`), never from the spawn's own options, so a
   *  tab taken out does not come back nested. */
  setSessionSpawnedBy(id: string, under: string | null): boolean {
    return ptyBackend.setSessionSpawnedBy(id, under)
  }
  /** Every record as the nesting rule reads it, without side effects
   *  (PRDCT-4997). */
  listNestRecords(): ReturnType<typeof ptyBackend.listNestRecords> {
    return ptyBackend.listNestRecords()
  }
  /** Every record as the handover rule reads it, without side effects
   *  (PRDCT-5678). */
  listHandoverRecords(): ReturnType<typeof ptyBackend.listHandoverRecords> {
    return ptyBackend.listHandoverRecords()
  }
  /** The tab that opened the session, on its record (PRDCT-5678); false when
   *  it keeps no record or the opener is no session id. The host's
   *  `handOver` is the only caller. The record alone is written, as for the
   *  nest link: a respawn reads the opener from the record (`restartSpawn`),
   *  never from the spawn's own options, so a re-pointed opener stays. */
  setSessionOpenedBy(id: string, openedBy: string | null): boolean {
    return ptyBackend.setSessionOpenedBy(id, openedBy)
  }
  /** The persisted record of a live session, as it is now. */
  getSessionRecord = ptyBackend.getSessionRecord.bind(ptyBackend)
  /** The launch a session this process spawned runs on (PRDCT-4327): what a
   *  host's digests read when the session keeps no record of it. Null for a
   *  session it did not spawn. */
  spawnLaunchOf(id: string): {
    workspaceId?: string
    launchProfileId?: string
    claudeProfileId?: string
    configDir?: string
  } | null {
    const options = this.spawns.get(id)?.options
    if (!options) return null
    return {
      workspaceId: options.workspaceId,
      launchProfileId: options.launchProfileId,
      claudeProfileId: options.claudeProfileId,
      configDir: options.configDir
    }
  }
  setSessionViewRecord = ptyBackend.setSessionViewRecord.bind(ptyBackend)
  setSessionWorkspace = ptyBackend.setSessionWorkspace.bind(ptyBackend)
  setSessionClaudeSessionId = ptyBackend.setSessionClaudeSessionId.bind(ptyBackend)
  listAdoptableSessions = ptyBackend.listAdoptableSessions.bind(ptyBackend)
  /** The recorded session ids, read without pruning (PRDCT-4448). Asked of the backend at
   *  the call, not bound at load: a test's backend need not know it. */
  recordedSessionIds = (): string[] => ptyBackend.recordedSessionIds()
  /** PRDCT-4500: every record's page, read without pruning, asked at the call like the ids. */
  recordedPages = (): { url: string; ports?: number[] }[] => ptyBackend.recordedPages()
  discardSessionRecord = ptyBackend.discardSessionRecord.bind(ptyBackend)
}
export const ptyManager = new PtyManager()
