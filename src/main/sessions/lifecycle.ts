/**
 * Starting and stopping a session, for whoever asks: the window over IPC
 * (`ipc-handlers/pty-handlers.ts`) and the server over its session host
 * (`sessions/host.ts`) call the same two functions, so a start is one piece
 * of wiring whatever transport brought it. Lifted out of the PTY handlers for
 * PRDCT-3239; the PTY backend itself is untouched.
 *
 * Nothing here imports Electron (PRDCT-3293): the window is a KEY, and what
 * still reaches a window (the binding, the workspace it shows, the per-window
 * sends, the flush a stop owes) goes through the session windows port
 * (`windows.ts`), which the shell implements over its registry and the
 * standalone server over a map.
 */
import {
  ptyManager,
  loginShellEnvAsync,
  type PtySpawnOptions,
  type RestartOverrides
} from '../pty-manager'
import { workspaceManager } from '../workspace-manager'
import { claudeAccountsManager } from '../claude-accounts'
import { matchWorkspaceAccount, workspaceAccountRefusal } from '../../shared/workspace-types'
import * as titleGenerator from '../title-generator'
import { clearState as clearAgentState } from '../agent-state-manager'
import { sessionWindows } from './windows'
import { sessionManager } from './session-manager'
import { dropDraftShadow, getDraftShadow } from '../../shared/draft-shadow'
import { forgetScreen, hasScreen, renderScreen, retainOutput } from './terminal-screen'
import { typeIntoTerminal, type TypingOutcome } from './typing'
import { forgetLineage, parentOf, setParent } from './lineage'
import { resumeOptions } from './resume-options'
import { accountOverrides, restartMovesTab } from '../restart-overrides'
import {
  familyOfOptions,
  isTransportSwitch,
  providerSwitchOptions,
  transportSwitchOptions,
  transportTarget
} from './provider-switch'
import { conversationIdOf } from '../../shared/runtime-choices'
import type { SessionRecord, SessionScreen } from '@clave/contract/sessions'
// ── The mobile wave, lane B: a new session's write ledger starts complete ──
import { initializeSessionWrites, sessionRegistered } from '../server/session-events'

export type SessionInfoResult = {
  id: string
  cwd: string
  folderName: string
  alive: boolean
  claudeSessionId: string | null
  piSessionId: string | null
  launchProfileId?: string
  model?: string
  piProvider?: string
  piThinking?: PtySpawnOptions['piThinking']
  /** The id of the writing style the agent was given (PRDCT-5166); absent
   *  for a tab on none. */
  writingStyle?: string
}

/** The tmux switch lives in the app's own preferences file
 *  (`clave-preferences.json`, read by the .clave handlers, which import
 *  Electron): the shell installs the reader at boot; a host with none
 *  (the standalone server) runs tmux, the default. */
let tmuxPreference: () => unknown = () => undefined
export function setTmuxPreferenceReader(reader: (() => unknown) | null): void {
  tmuxPreference = reader ?? (() => undefined)
}

/** What each terminal's reader typed since the last Enter, to see a `/clear`. */
const inputBuffers = new Map<string, string>()

/** Watch a terminal's input for `/clear`: the title generator then expects
 *  the transcript to rotate. The same bytes feed the session's draft shadow
 *  (wave 4): what the person typed since their last Enter, so a message an
 *  agent types into the tab through the server can set the draft aside and
 *  put it back, as the window did from its own keystrokes. While the agent
 *  shows a permission prompt the keys drive a dialog, not the input line. */
export function trackInput(id: string, data: string): void {
  const shadow = getDraftShadow(id)
  if (sessionManager.get(id)?.state === 'blocked') shadow.noteOpaqueInput()
  else shadow.feed(data)
  let buf = inputBuffers.get(id) ?? ''
  for (const ch of data) {
    if (ch === '\r' || ch === '\n') {
      if (/^\/clear\s*$/.test(buf.trim())) titleGenerator.notifyClear(id)
      buf = ''
    } else if (ch === '\x7f' || ch === '\b') {
      buf = buf.slice(0, -1)
    } else if (ch === '\x03' || ch === '\x15') {
      // Ctrl+C or Ctrl+U clears the line.
      buf = ''
    } else if (ch >= ' ') {
      buf += ch
    }
  }
  inputBuffers.set(id, buf)
}

/** A Claude spawn that names no account and resumes nothing (`adoptSessionId`:
 *  a Resume or a record keeps what it had) takes the account its workspace
 *  names (PRDCT-6183), by the exact label, one account. Strict: an account
 *  holding no sign-in is used all the same (the session shows that account's
 *  own sign-in message), and a label that no longer resolves throws the
 *  refusal sentence, so the spawn rejects rather than starting on another
 *  project's sign-in. */
export function withWorkspaceAccount(
  options: PtySpawnOptions | undefined,
  workspaceId: string | undefined,
  facts: {
    claudeAccountOf: (workspaceId: string) => string | undefined
    workspaceName: (workspaceId: string) => string | undefined
    accounts: () => readonly { id: string; label: string }[]
  } = {
    claudeAccountOf: (id) => workspaceManager.claudeAccountOf(id),
    workspaceName: (id) => workspaceManager.nameOf(id),
    accounts: () => claudeAccountsManager.list()
  }
): PtySpawnOptions | undefined {
  if (!workspaceId || !options) return options
  if (options.claudeProfileId !== undefined || options.adoptSessionId) return options
  if (familyOfOptions(options) !== 'claude') return options
  const label = facts.claudeAccountOf(workspaceId)
  if (label === undefined) return options
  const match = matchWorkspaceAccount(facts.accounts(), label)
  if (!match.ok) {
    throw new Error(
      workspaceAccountRefusal(facts.workspaceName(workspaceId) ?? workspaceId, label, match)
    )
  }
  return {
    ...options,
    claudeProfileId: match.account.id,
    claudeProfileLabel: match.account.label
  }
}

/** The spawn, for the window that asked (by its key; null for a windowless
 *  caller): the session, its listeners and its window binding. `pty:spawn`,
 *  `pty:restart` and the server's `StartSession` share it, so a restart on
 *  another account (ADR 0002) is the same spawn with the account changed,
 *  never a second copy of this wiring. */
export async function spawnSession(
  windowKey: string | null,
  cwd: string,
  requested?: PtySpawnOptions
): Promise<SessionInfoResult> {
  const windows = sessionWindows()
  // tmux mode is a global app setting, ON by default. Honour it unless a
  // caller overrides per-spawn or the user explicitly turned it off. (When
  // tmux isn't installed the spawn transparently falls back to a plain shell.)
  const tmuxMode = requested?.tmuxMode ?? tmuxPreference() !== false
  // Central workspace stamp: every spawn defaults to the workspace of the
  // WINDOW that asked (the registry's truth, never the state file — another
  // window may have switched or written last). Explicit values win (pin
  // launches into a hidden workspace, MCP caller inheritance, adoption); the
  // persisted last-active workspace survives only for a windowless caller.
  const workspaceId =
    requested?.workspaceId ??
    (windowKey ? windows.workspaceOf(windowKey) : null) ??
    workspaceManager.getLastActiveWorkspaceId() ??
    undefined
  // Nothing picked, in a workspace naming a Claude account (PRDCT-6183): the
  // spawn runs on that account, before the record, the stored spawn and the
  // title read the options. A window launching on a server names no account
  // (`launchOnServer`), and lands here.
  const options = withWorkspaceAccount(requested, workspaceId)
  // The spawn finds tmux and the agents on the login shell's PATH: waited
  // for here, so it never takes the synchronous read that freezes the
  // process for as long as the person's profile runs (PRDCT-3527).
  await loginShellEnvAsync()
  // The asking window is the session's HOME: its persisted key goes on the
  // record, so the next boot brings the tab back in that window (an
  // adoption or a move re-stamps through this same path).
  const session = await ptyManager.spawn(cwd, {
    ...options,
    tmuxMode,
    workspaceId,
    windowKey: windowKey ?? undefined
  })
  if (!options?.adoptSessionId) initializeSessionWrites(session.id)
  // The sender hosts the session from now on: its renderer holds the xterm
  // and receives pty:data. Adoption and re-homing rebind through this same
  // path (the adopting window is the sender).
  if (windowKey) windows.bind(session.id, windowKey)
  const isClaudeMode =
    options?.claudeMode !== false &&
    !options?.antigravityMode &&
    !options?.codexMode &&
    !options?.piMode &&
    !options?.opencodeMode &&
    !options?.vibeMode &&
    !options?.claudeAgentsMode
  const isResumed = !!options?.resumeSessionId

  // A fresh Claude session is named by its first message, by the agent it
  // runs: its resolved profile, on its account.
  if (isClaudeMode && !isResumed && session.claudeSessionId) {
    titleGenerator.scheduleTitleGeneration(
      session.id,
      session.cwd,
      session.claudeSessionId,
      windowKey,
      {
        workspaceId,
        launchProfileId: session.launchProfileId,
        claudeProfileId: options?.claudeProfileId,
        configDir: options?.configDir
      }
    )
  }

  // Attach listeners now so the channels are ready before the renderer
  // triggers the actual pty.spawn() via pty:start (or first pty:resize).
  ptyManager.attachListeners(
    session.id,
    (data) => {
      // What the terminal printed is kept for a screen read with no window
      // (wave 4, `terminal-screen.ts`), then sent to the window as always.
      retainOutput(session.id, data)
      windows.send(windowKey, `pty:data:${session.id}`, data)
    },
    (exitCode) => {
      titleGenerator.cleanup(session.id)
      inputBuffers.delete(session.id)
      forgetScreen(session.id)
      dropDraftShadow(session.id)
      forgetLineage(session.id)
      clearAgentState(session.id)
      windows.unbind(session.id)
      windows.send(windowKey, `pty:exit:${session.id}`, exitCode)
    }
  )

  if (session.claudeSessionId) {
    console.log(
      `[claude-session] PTY ${session.id} → claude session ${session.claudeSessionId}${options?.resumeSessionId ? ' (resumed)' : ' (new)'}`
    )
  }

  sessionRegistered(session.id)
  return {
    id: session.id,
    cwd: session.cwd,
    folderName: session.folderName,
    alive: session.alive,
    claudeSessionId: session.claudeSessionId ?? null,
    piSessionId: session.piSessionId ?? null,
    launchProfileId: session.launchProfileId,
    model: session.model,
    piProvider: session.piProvider,
    piThinking: session.piThinking,
    ...(session.writingStyle ? { writingStyle: session.writingStyle } : {})
  }
}

/** A terminal's size from its pane: the first call starts the process at
 *  that size (the backend defers the spawn until then), a later one resizes
 *  it. Nothing happens for a session that is not a terminal. */
export function resizeSession(id: string, cols: number, rows: number): void {
  ptyManager.resize(id, cols, rows)
}

/** Terminal bytes from the pane: watched for a `/clear`, journaled in test
 *  mode, written to the process. Nothing happens for a session that is not a
 *  terminal. */
export function writeTerminal(id: string, text: string): void {
  trackInput(id, text)
  ptyManager.write(id, text)
}

/** Stop a session: what its window owes first (a linked document flushed),
 *  then the process is killed and the window binding released. A session
 *  that never started has no exit event to unbind it, so the unbind is here
 *  too. */
export async function stopSession(id: string): Promise<void> {
  const windows = sessionWindows()
  // What the window owes goes through the server (wave 3): an app that runs
  // without a server, or a window that does not answer, must not hold the
  // close. The document keeps its last flushed revision and the tab goes.
  await windows
    .beforeStop(id)
    .catch((error) =>
      console.error('[sessions] linked document not flushed before the stop', error)
    )
  await ptyManager.kill(id)
  windows.unbind(id)
}

// ── Wave 4, lane D: what the served agent tools ask of a session (PRDCT-3377) ──

/** The last `lines` rendered lines of a terminal session's screen. Throws
 *  when the session has no screen this process kept: a chat tab, or a
 *  terminal that printed nothing yet. */
export function readScreen(id: string, lines: number): Promise<SessionScreen> {
  if (sessionManager.get(id)?.transport !== 'pty' || !hasScreen(id))
    return Promise.reject(new Error('This session has no terminal screen to read'))
  return renderScreen(id, lines)
}

/** Type a message into a terminal session as one turn and submit it, the
 *  person's draft set aside and put back (`typing.ts`). The writes go to the
 *  PTY manager directly, never through `writeTerminal`: the shadow must not
 *  read the injection as the person's typing. */
export function typeIntoSession(id: string, text: string): Promise<TypingOutcome> {
  if (!ptyManager.getSession(id)) return Promise.reject(new Error(`Unknown session: ${id}`))
  return typeIntoTerminal(id, text, {
    shadow: getDraftShadow(id),
    write: (data) => ptyManager.write(id, data)
  })
}

/** The Resume of a tab this process never spawned, from its record. */
function planFromRecord(
  record: SessionRecord | undefined,
  overrides: RestartOverrides
): { cwd: string; options: PtySpawnOptions; resumed: boolean; keepView: boolean } | null {
  if (!record) return null
  const {
    resendRejected: _resend,
    onlyIfStopped: _only,
    adapterId,
    model,
    resume,
    firstMessage,
    continuedFrom,
    viewId,
    ...requested
  } = overrides
  void _resend
  void _only
  const options = {
    ...resumeOptions(record),
    ...(record.tmuxName ? { adoptTmuxName: record.tmuxName } : {}),
    // Where the conversation came from stays on the tab across its restarts.
    ...(record.continuedFrom ? { continuedFrom: record.continuedFrom } : {}),
    // And the work it does (PRDCT-4123): the spawn reads the record back by
    // the tab's id, which misses a record keyed by its tmux name, so the
    // assignment travels with the plan.
    ...(record.work ? { work: record.work } : {}),
    ...accountOverrides(requested),
    // The open limit report (PRDCT-5399): a move to another account or
    // adapter closes it on the record, as a live tab's restart does
    // (`restartSpawn`); a Resume keeps the record's, which the spawn reads
    // back and arms again.
    ...(restartMovesTab(record, accountOverrides(requested), adapterId)
      ? { limitReported: null }
      : {})
  } as PtySpawnOptions
  // A move to another provider (PRDCT-4300) from a stopped record: the same
  // rebuild of the spawn `restartSpawn` makes for a live one.
  const switching = adapterId !== undefined && adapterId !== record.adapterId
  // The same harness on its other transport (lane D, PRDCT-4427), the same
  // rule as a live tab's (`restartSpawn`).
  const family = familyOfOptions(record)
  if (switching && isTransportSwitch(record.adapterId, adapterId, family)) {
    const conversationId = resume ?? conversationIdOf(record)
    const moved = transportSwitchOptions(
      options,
      transportTarget(
        { adapterId, viewId, model },
        conversationId,
        family,
        (conversation) =>
          !!family &&
          ptyManager.hasConversation(
            family,
            conversation,
            record.cwd,
            record.configDir,
            record.connectionId
          )
      ),
      { profileExists: (owner, profileId) => ptyManager.profileExists(owner, profileId) }
    )
    return {
      cwd: record.cwd,
      // The terminal the chat's saved profile names (transportSwitchOptions),
      // else the family's selected one in its terminal form.
      options:
        adapterId === 'pty' && family && moved.launchProfileId === undefined
          ? { ...moved, launchProfileId: ptyManager.terminalProfileFor(family, moved.workspaceId) }
          : moved,
      // What the plan resumes: a terminal started fresh or under the id
      // resumes nothing (verifier round 2, the Note).
      resumed: moved.resumeSessionId !== undefined,
      keepView: false
    }
  }
  return {
    cwd: record.cwd,
    options: switching
      ? providerSwitchOptions(options, { adapterId, model, resume, firstMessage, continuedFrom })
      : options,
    resumed: switching ? resume !== undefined : !!conversationIdOf(record),
    keepView: true
  }
}

/**
 * The same tab restarted under the same id on another account (ADR 0002):
 * the spawn read back before the kill, the process stopped and waited for,
 * the same spawn made again with the account changed and the conversation
 * resumed, the record's name and view put back (the kill took them), and
 * the chat view the tab is read in carried into the spawn (PRDCT-4495). The
 * window's `pty:restart` and the server's `RestartSession` share it. The
 * tab stays in the window that holds it unless the caller names another key.
 */
export async function restartSession(
  id: string,
  overrides: RestartOverrides,
  windowKey?: string | null
): Promise<SessionInfoResult & { resumed: boolean }> {
  // A Resume, not a move: a session still running is left alone, so a view
  // that read it stopped by mistake never cuts its turn (PRDCT-4193).
  const current = sessionManager.get(id)
  if (overrides.onlyIfStopped && current && current.state !== 'ended')
    throw new Error('This session is running; there is nothing to resume.')
  // The spawn this process made, read back; else the record. By the
  // session's id, else by its id among the adoptable ones: a terminal's
  // record is keyed by its tmux name, which the by-id read does not find for
  // a session this process never spawned (round 2, N-F2). The adoptable
  // listing is read only when the by-id read finds nothing and the record is
  // needed: for the spawn, or for the window of an unbound tab.
  const spawned = ptyManager.restartSpawn(id, overrides)
  let record: SessionRecord | undefined = ptyManager.getSessionRecord(id) ?? undefined
  let lookedUp = false
  const recordOf = (): SessionRecord | undefined => {
    if (!record && !lookedUp) {
      lookedUp = true
      record = ptyManager.listAdoptableSessions().find((r) => r.id === id)
    }
    return record
  }
  // A session this process never spawned but whose record it keeps (a tab the
  // restore placed stopped because its start was refused, PRDCT-4236 round 1
  // F3) resumes from the record, as a Clave server's own Resume does: the
  // same allowlist, the record's tmux name offered so a tmux respawn reuses
  // it and the name carries over, the account the caller names laid over it
  // (the fields it names, not the ones it leaves undefined, round 2 N-F5).
  // Until then the Resume of such a tab failed on a message naming nothing
  // but its id.
  const plan = spawned ?? planFromRecord(recordOf(), overrides)
  if (!plan) throw new Error('This session is not running and left no record to resume from.')
  const windows = sessionWindows()
  // The window that holds the tab; for a session this process never spawned
  // nothing is bound, and the record says which window placed it (round 2,
  // N-F1: a Resume under no window ran the CLI with its output going nowhere).
  // A record naming a window that has since closed goes to the primary, where
  // the restore places an orphan (round 3, R3-F1).
  const recordKey = (): string | null => {
    const placed = recordOf()?.windowKey
    return placed && windows.isLive(placed) ? placed : windows.primaryKey()
  }
  const key = windowKey !== undefined ? windowKey : (windows.windowOf(id) ?? recordKey())
  // The kill ends the old process, whose exit forgets what a dead tab
  // leaves behind (the parent link among them); the same tab comes back
  // under the same id, so its link is kept across (verifier round 1, F1).
  const parent = parentOf(id)
  // The chat view the tab is read in lives on the session the kill ends: a
  // tab put on Enclave from its menu came back in the interaction mode's view
  // after an account switch or a Resume (PRDCT-4495).
  // A move to the terminal (lane D, PRDCT-4427) leaves the chat view behind;
  // a move into a chat brings its own view in its plan.
  const viewId = plan.keepView ? current?.viewId : undefined
  // Only a process this one runs is ended. A tab with none (placed stopped
  // by a restart, PRDCT-4236) has only its record, and a kill is a close
  // for good: it would discard that record before the spawn reads it back
  // (the work assignment, the start time), and a failed spawn would leave
  // nothing to resume from.
  if (current) await ptyManager.killAndWait(id)
  windows.unbind(id)
  const info = await spawnSession(
    key,
    plan.cwd,
    viewId ? { ...plan.options, viewId } : plan.options
  )
  // A record keyed by a tmux name the new process did not take (a chat tab's
  // record is keyed by its id) would stay beside the one the spawn wrote,
  // and the next launch would bring the tab back twice.
  const staleKey = current ? undefined : record?.tmuxName
  if (staleKey && ptyManager.tmuxNameOf(id) !== staleKey) ptyManager.discardSessionRecord(staleKey)
  if (parent) setParent(id, parent)
  if (record?.displayName) {
    ptyManager.setSessionDisplayName(id, record.displayName, record.userRenamed === true)
  }
  if (record?.view) ptyManager.setSessionViewRecord(id, record.view)
  return { ...info, resumed: plan.resumed }
}
