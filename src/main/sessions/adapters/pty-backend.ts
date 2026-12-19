import type { UserMessageInput } from '../../../shared/session-model'
import { isRecordedMode } from '../../../shared/runtime-choices'
import { migrateSessionAdapterRecord } from '../../session-records-index'
import { execFile, execFileSync } from 'child_process'
import { randomUUID } from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import {
  DEFAULT_TERMINAL_COLS,
  DEFAULT_TERMINAL_ROWS,
  INITIAL_COMMAND_DELAY_MS
} from '../../constants'
import { connectionReportPath, stateFilePath } from '../../agent-state-manager'
import { lazyTerminalPorts, unpackedPath } from '../../ports/terminals'
import { readJson } from '../../ports/storage'
import type { TerminalProcess } from '../../ports/terminal'
import { workspaceManager } from '../../workspace-manager'
import { launchProfileManager } from '../../launch-profile-manager'
import { claudeAccountsManager, DEFAULT_CLAUDE_ACCOUNT_ID } from '../../claude-accounts'
import { codexAccountsManager, DEFAULT_CODEX_ACCOUNT_ID } from '../../codex-accounts'
import { resolvePosixShellLaunch, shellSingleQuote } from '../../shell-launch'
import { CODEX_TITLE_CONFIG } from '../../../shared/codex-state'
import { PROVIDER_KEY_ENV_VARS } from '../../models-catalog-overlay'
import {
  CLAVE_TAB_CREDENTIAL_ENV_VARS,
  connectionHandover,
  connectionVariableNames
} from '../../connection-handover'
import {
  CLAVE_MCP_CONFIG_FILE_ENV,
  CLAVE_TAB_MCP_TOKEN_ENV,
  readClaveMcpEndpoint,
  withOpencodeClaveTools,
  withOpencodeInstructions
} from '../../clave-tools-launch'
import { appliedStyleFile } from '../../writing-styles/launch'
import { CLAVE_CONNECTION_REPORT_FILE_ENV, connectionWatchNames } from '../../connection-watch'
import { isValidModelName } from '../../../shared/model-name'
import { tmuxKillSessionArgs } from '../../tmux-args'
import { lineageOf } from '../lineage'
// PRDCT-4551: an OpenCode terminal's session named at its start, and the ledger.
import { newOpencodeSessionId } from '../../opencode-session-id'
import { recordHarnessStart } from '../../usage-ledger'
import { sanitizeWork, type WorkAssignment } from '@clave/contract/work-rules'
import { sanitizeTabProjects, type TabProjects } from '@clave/contract/tab-projects-rules'
import type { NestRecord } from '@clave/contract/nest-rules'
import type { HandoverRecord } from '@clave/contract/handover-rules'
import type { ContinuedFrom } from '@clave/contract/sessions'
import { sameReport, sanitizeLimitReport, type LimitReport } from '../../../shared/limit-report'
import {
  buildAgentArgv,
  withStyleText,
  type AgentKind,
  type LaunchProfile,
  type PiThinkingLevel
} from '../../../shared/agent-launch'
import { antigravityWindowsArgs } from '../../../shared/agent-launch'
import { sanitizePagePorts } from '../page-ports'

const isWindows = process.platform === 'win32'

export { shellSingleQuote }

/**
 * Claude session ids are UUIDs. They are interpolated into the shell command
 * string used to spawn the CLI, so a value carrying shell metacharacters (from
 * a poisoned tmux sidecar or persisted session state) would be code execution.
 * Restrict to the UUID-safe alphabet.
 */
export function isValidClaudeSessionId(id: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(id)
}

/** Pi accepts model patterns in addition to ids. Keep the field free-form as
 * advertised while refusing empty/control-bearing values and flag smuggling;
 * shellSingleQuote remains the command-injection boundary. */
function isValidPiOptionValue(value: string): boolean {
  return (
    value.length <= 200 &&
    value.trim() === value &&
    !value.startsWith('-') &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f]/.test(value)
  )
}

/**
 * Clave's Pi extension (`resources/pi-clave-state.js`), the `--extension` a
 * Pi tab starts with: under the resources folder the entry named
 * (`TerminalPorts.resourcesDir`), unpacked from the asar when packaged, since
 * Pi cannot read inside it. Never from this module's own `__dirname`: built,
 * this code sits in a bundle chunk, and a path relative to it named a folder
 * that does not exist in any layout (PRDCT-4496).
 */
export function piStateExtensionPath(): string {
  return unpackedPath(path.join(lazyTerminalPorts.resourcesDir, 'pi-clave-state.js'))
}

/**
 * Build the `--settings` argument that wires Claude Code lifecycle hooks to a
 * per-session state file owned by agent-state-manager. Returns the raw JSON
 * argument; the shared argv renderer quotes it as one shell token. Returns null
 * on Windows (hooks use POSIX `printf`/`grep`; the app ships macOS-only).
 *
 * State words written: idle (start), working (prompt/tool activity), blocked
 * (permission/elicitation prompt), done (turn complete), ended (session end).
 * `--settings` merges with (never replaces) the user's own settings.
 *
 * `resetOutputStyle` is for a tab with a writing style (PRDCT-5166): the
 * person's own Claude Code output style is set back to `default` for this
 * tab alone, so it does not fight the style. Where there are no hooks, the
 * reset is the whole argument.
 */
export function buildClaudeHookSettingsArg(
  claveSessionId: string,
  options?: { resetOutputStyle?: boolean }
): string | null {
  const reset = options?.resetOutputStyle === true ? { outputStyle: 'default' } : {}
  if (isWindows) return options?.resetOutputStyle ? JSON.stringify(reset) : null
  const statePath = stateFilePath(claveSessionId)
  const q = JSON.stringify(statePath) // double-quoted shell token for the path
  // Recreate the parent dir on every write: the hook path is baked in at spawn,
  // so a vanished userData dir (cleanup script, manual delete) must not turn
  // every lifecycle hook into a visible "No such file or directory" error.
  const qDir = JSON.stringify(path.dirname(statePath))
  const write = (word: string): { hooks: { type: 'command'; command: string }[] } => ({
    hooks: [{ type: 'command', command: `mkdir -p ${qDir} && printf ${word} > ${q}` }]
  })
  const settings = {
    ...reset,
    hooks: {
      SessionStart: [write('idle')],
      UserPromptSubmit: [write('working')],
      PreToolUse: [write('working')],
      PostToolUse: [write('working')],
      // Notification fires for both permission prompts and ~60s idle. Only the
      // permission/elicitation case is a real "blocked"; match the payload text
      // (robust to the exact field name) and ignore the idle case.
      Notification: [
        {
          hooks: [
            {
              type: 'command',
              command: `grep -qiE "permission|elicitation" && mkdir -p ${qDir} && printf blocked > ${q} || true`
            }
          ]
        }
      ],
      Stop: [write('done')],
      SessionEnd: [write('ended')]
    }
  }
  return JSON.stringify(settings)
}

let loginShellEnv: Record<string, string> | null = null

export function getUserShell(): string {
  if (isWindows) {
    return process.env.COMSPEC || 'cmd.exe'
  }
  return process.env.SHELL || '/bin/zsh'
}

/**
 * The folder Anthropic's native installer puts `claude` in. It goes at the
 * END of the login PATH Clave spawns with, so it never shadows a command the
 * profile already places, and so a process that read its environment before
 * the CLI was installed (the separate server, booted before the first-run
 * walk's one-click install) still finds it without a restart, whatever the
 * installer did or did not write to the profile. A folder that is not there
 * costs a PATH lookup nothing.
 */
export function withNativeAgentDirs(
  env: Record<string, string>,
  home: string = process.env.HOME || ''
): Record<string, string> {
  if (isWindows || !home) return env
  const dir = path.join(home, '.local', 'bin')
  const dirs = (env.PATH || '').split(':').filter(Boolean)
  if (!dirs.includes(dir)) env.PATH = [...dirs, dir].join(':')
  return env
}

function parseEnvOutput(output: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const entry of output.split('\0')) {
    const idx = entry.indexOf('=')
    if (idx > 0) {
      env[entry.slice(0, idx)] = entry.slice(idx + 1)
    }
  }
  return env
}

/**
 * Pre-cache the login shell environment asynchronously.
 * On Windows, we just use the current process env (no login shell concept).
 * On macOS/Linux, call the login shell so that PATH and other vars are populated.
 */
export function preloadLoginShellEnv(): void {
  void loginShellEnvAsync()
}

let loginShellEnvPending: Promise<Record<string, string>> | null = null

/**
 * The login shell environment without ever blocking the main process: the
 * cache when it is there, else the one in-flight read (started here when
 * nothing started it yet). Background work that can wait, such as the agent
 * updater, asks this instead of `getLoginShellEnv`, whose sync fallback
 * freezes the app for as long as the person's profile takes.
 */
export function loginShellEnvAsync(): Promise<Record<string, string>> {
  if (loginShellEnv !== null) return Promise.resolve(loginShellEnv)
  if (isWindows) {
    loginShellEnv = { ...process.env } as Record<string, string>
    return Promise.resolve(loginShellEnv)
  }
  if (loginShellEnvPending) return loginShellEnvPending
  loginShellEnvPending = new Promise((resolve) => {
    execFile(
      getUserShell(),
      ['-lic', 'env -0'],
      {
        encoding: 'utf-8',
        maxBuffer: 10 * 1024 * 1024
      },
      (err, stdout) => {
        if (loginShellEnv === null) {
          // Not already set by the sync fallback.
          const env = err ? {} : parseEnvOutput(stdout)
          loginShellEnv = withNativeAgentDirs(
            Object.keys(env).length > 0 ? env : ({ ...process.env } as Record<string, string>)
          )
        }
        resolve(loginShellEnv)
      }
    )
  })
  return loginShellEnvPending
}

/**
 * Read the login shell environment again, after something changed what the
 * profile exports: an agent CLI installed from the first-run walk
 * (`onboarding.ts`) adds its folder to the PATH in the person's profile, and
 * the cached copy predates it. The old copy keeps serving until the new one
 * is read, so nothing falls back to the blocking read meanwhile.
 */
export async function refreshLoginShellEnv(): Promise<Record<string, string>> {
  if (isWindows) return loginShellEnvAsync()
  const env = await new Promise<Record<string, string> | null>((resolve) => {
    execFile(
      getUserShell(),
      ['-lic', 'env -0'],
      { encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024 },
      (err, stdout) => resolve(err ? null : parseEnvOutput(stdout))
    )
  })
  if (env && Object.keys(env).length > 0) loginShellEnv = withNativeAgentDirs(env)
  return loginShellEnvAsync()
}

export function getLoginShellEnv(): Record<string, string> {
  if (loginShellEnv !== null) return loginShellEnv

  if (isWindows) {
    loginShellEnv = { ...process.env } as Record<string, string>
    return loginShellEnv
  }

  // Sync fallback if async preload hasn't finished yet
  try {
    const output = execFileSync(getUserShell(), ['-lic', 'env -0'], {
      encoding: 'utf-8',
      maxBuffer: 10 * 1024 * 1024
    })
    const env = parseEnvOutput(output)
    loginShellEnv = withNativeAgentDirs(
      Object.keys(env).length > 0 ? env : ({ ...process.env } as Record<string, string>)
    )
  } catch {
    loginShellEnv = withNativeAgentDirs({ ...process.env } as Record<string, string>)
  }
  return loginShellEnv
}

// ---------------------------------------------------------------------------
// tmux integration (opt-in, macOS/Linux)
//
// When enabled, a session's agent runs *inside* a named tmux session. The
// node-pty process is merely the tmux client; the agent lives in the tmux
// server (a daemon), so it survives the client dying — i.e. the app quitting
// or crashing. Re-opening the same session slot reattaches the live process,
// and it can also be reached from any terminal via `tmux -L clave attach`.
// ---------------------------------------------------------------------------

/** Dedicated tmux socket so Clave's sessions never collide with the user's
 *  default tmux server (and a stray `tmux kill-server` can't nuke their work). */
const TMUX_SOCKET = 'clave'

// undefined = not probed yet, null = tmux not installed, string = absolute path
let tmuxPathCache: string | null | undefined
let tmuxConfigPathCache: string | null = null
/** The tmux config, as the storage port names it. */
export const TMUX_CONFIG_DOCUMENT = 'clave.tmux.conf'
/** The folder of the session records, as the storage port names it. */
export const SESSION_RECORDS_FOLDER = 'session-records'

/** Resolve tmux against the *login* shell PATH (Homebrew lives in /opt/homebrew
 *  which is usually absent from Electron's process.env.PATH). Uses the already
 *  preloaded login-shell env instead of spawning another `-lic` shell, so it
 *  doesn't block the main thread on the user's rc files. */
function detectTmux(): string | null {
  if (tmuxPathCache !== undefined) return tmuxPathCache
  if (isWindows) {
    tmuxPathCache = null
    return null
  }
  // Before the login shell has answered, the tmux the last launch found, so
  // a launch's records listing (which asks tmux which sessions still run)
  // does not wait two seconds on the person's profile or freeze on its
  // synchronous read (PRDCT-3527). Not cached: the login PATH decides as soon
  // as it is read.
  if (loginShellEnv === null) {
    const remembered = rememberedTmux()
    if (remembered) return remembered
  }
  const env = getLoginShellEnv()
  const pathDirs = (env.PATH || process.env.PATH || '').split(':')
  for (const dir of pathDirs) {
    if (!dir) continue
    const candidate = path.join(dir, 'tmux')
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      tmuxPathCache = candidate
      rememberTmux(candidate)
      return candidate
    } catch {
      // not here, keep looking
    }
  }
  tmuxPathCache = null
  return null
}

/** Where the last tmux found is remembered, as the storage port names it. */
export const TMUX_PATH_DOCUMENT = 'tmux-path.json'

function rememberedTmux(): string | null {
  try {
    const raw = lazyTerminalPorts.storage.read(TMUX_PATH_DOCUMENT)
    const found = raw ? (JSON.parse(raw) as { path?: unknown }).path : null
    if (typeof found !== 'string' || !path.isAbsolute(found)) return null
    fs.accessSync(found, fs.constants.X_OK)
    return found
  } catch {
    return null
  }
}

function rememberTmux(found: string): void {
  try {
    const raw = lazyTerminalPorts.storage.read(TMUX_PATH_DOCUMENT)
    if (raw && (JSON.parse(raw) as { path?: unknown }).path === found) return
    lazyTerminalPorts.storage.write(TMUX_PATH_DOCUMENT, JSON.stringify({ path: found }))
  } catch {
    // Remembering is a shortcut for the next launch, never a failure of this one.
  }
}

/** Resolves once `detectTmux` can answer without the synchronous login-shell
 *  read: at once when tmux is already found, the login shell has answered, or
 *  the last launch's tmux is remembered; else when the login shell answers
 *  (PRDCT-3527). Main's handlers wait on this, never on the read itself. */
export async function whenTmuxResolvable(): Promise<void> {
  if (tmuxPathCache !== undefined || loginShellEnv !== null || isWindows) return
  if (rememberedTmux()) return
  await loginShellEnvAsync()
}

export function isTmuxAvailable(): boolean {
  return detectTmux() !== null
}

/**
 * Jump a tmux-backed pane to a past message (the message trail's click):
 * enter copy-mode and search upward for the text, `fromBottom` times — the
 * way a repeated prompt ("continue") is told apart from its newer twins.
 * tmux owns the scrollback for these sessions (xterm's buffer only ever held
 * the visible screen), so this is the one way to scroll them; the search also
 * highlights the match, and scrolling back down exits copy-mode like the
 * wheel does. tmux exits 0 whether or not the text was found, so the return
 * only says the command was issued.
 */
export function scrollTmuxSessionToText(
  tmuxName: string,
  needle: string,
  fromBottom: number
): boolean {
  const tmuxPath = detectTmux()
  if (!tmuxPath) return false
  // Literal text search; strip control characters, and leading dashes so the
  // needle can never be read as a flag. A substring still matches.
  const text = needle
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/^[-\s]+/, '')
    .trim()
    .slice(0, 120)
  if (text.length < 3) return false
  const times = Math.max(1, Math.min(50, Math.floor(fromBottom)))
  const args = ['-L', TMUX_SOCKET, 'copy-mode', '-e', '-t', tmuxName]
  for (let i = 0; i < times; i++) {
    args.push(';', 'send-keys', '-t', tmuxName, '-X', 'search-backward-text', text)
  }
  execFile(tmuxPath, args, (err) => {
    if (err) console.error('[pty] tmux scroll-to-text failed', err)
  })
  return true
}

/** Minimal, predictable config for embedded agent terminals. Passed via `-f`
 *  so the user's ~/.tmux.conf can't change behaviour (no surprise keybindings,
 *  no `destroy-unattached on` killing our sessions, no status bar stealing a
 *  row). Truecolor is forwarded and ESC latency dropped for snappy TUIs. */
/**
 * The per-session account variables a tmux-backed session must carry.
 *
 * A tmux server copies its OWN global environment into every new session,
 * not the creating client's: only the variables named in `update-environment`
 * cross from the client (and are removed from the session when the client
 * lacks them, which is what a Default-account session wants). Clave's server
 * is shared by every session and outlives the app, so a per-session account
 * would otherwise reach only the very first session the server ever ran.
 * Passing them as shell assignments or `new-session -e` would put the token
 * in the process list for the session's whole life; this keeps it in the
 * environment alone. A Pi or OpenCode tab's stored connection travels the
 * same way (PRDCT-4496): every key variable a harness reads, the inline
 * OpenCode config and the connection's Pi agent directory, and the private
 * names its values cross the login profile under (`connectionHandover`).
 */
export const TMUX_SESSION_ENV_VARS: readonly string[] = [
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CODEX_HOME',
  ...PROVIDER_KEY_ENV_VARS,
  'OPENCODE_CONFIG_CONTENT',
  'PI_CODING_AGENT_DIR',
  ...CLAVE_TAB_CREDENTIAL_ENV_VARS,
  // PRDCT-4507: an OpenCode tab's token for Clave's own tools.
  CLAVE_TAB_MCP_TOKEN_ENV
]

/** The `set-option` calls that bring a live server's `update-environment` up
 *  to TMUX_SESSION_ENV_VARS; none when it already lists them. Pure, for the
 *  test: the config file only reaches a server at its first start. */
export function tmuxEnvironmentReconcileArgs(current: readonly string[]): string[][] {
  const present = new Set(current.map((v) => v.trim()))
  return TMUX_SESSION_ENV_VARS.filter((name) => !present.has(name)).map((name) => [
    'set-option',
    '-ga',
    'update-environment',
    name
  ])
}

function getTmuxConfigPath(): string {
  if (tmuxConfigPathCache) return tmuxConfigPathCache
  const conf = [
    'set -g default-terminal "tmux-256color"',
    'set -as terminal-features ",xterm-256color:RGB"',
    'set -g destroy-unattached off',
    'set -g status off',
    'set -g history-limit 50000',
    'set -sg escape-time 10',
    'set -g focus-events on',
    // Forward each pane's OSC title to its attached xterm. Codex includes its
    // runtime state here, including when a surviving session is reattached.
    'set -g set-titles on',
    'set -g set-titles-string "#{pane_title}"',
    // Mouse on, but with scrollback wiring: a bare `set -g mouse on` makes the
    // wheel send arrow keys to the shell (it mangles the prompt). Instead, the
    // wheel scrolls tmux's scrollback (entering copy-mode) unless the app inside
    // the pane wants the mouse itself (#{mouse_any_flag}), in which case we pass
    // the event through. Drag copies the selection to the macOS clipboard; scroll
    // back down (or finishing a selection) returns to the live prompt. We do NOT
    // bind MouseDown1Pane to cancel: the press fires before the drag, so canceling
    // on it jumps to the bottom and makes highlighting scrollback text impossible.
    'set -g mouse on',
    'bind -n WheelUpPane if -Ft= "#{mouse_any_flag}" "send -M" "if -Ft= \'#{pane_in_mode}\' \'send -X -N 3 scroll-up\' \'copy-mode -e\'"',
    'bind -n WheelDownPane if -Ft= "#{mouse_any_flag}" "send -M" "if -Ft= \'#{pane_in_mode}\' \'send -X -N 3 scroll-down\' \'send -M\'"',
    'bind -T copy-mode    MouseDragEnd1Pane send -X copy-pipe-and-cancel pbcopy',
    'bind -T copy-mode-vi MouseDragEnd1Pane send -X copy-pipe-and-cancel pbcopy',
    // If a second client (e.g. an external `tmux attach`) joins, follow the
    // most-recently-active client's size instead of shrinking to the smallest.
    'set -g window-size latest',
    // The account variables travel from the creating client into the new
    // session (see TMUX_SESSION_ENV_VARS); without this a session on a
    // running server gets the server's environment, never the account's.
    ...TMUX_SESSION_ENV_VARS.map((name) => `set -ga update-environment ${name}`),
    ''
  ].join('\n')
  // Written through the storage port, read back by tmux by path (`-f`): the
  // one document of this layer another program is pointed at.
  try {
    lazyTerminalPorts.storage.write(TMUX_CONFIG_DOCUMENT, conf)
    tmuxConfigPathCache = lazyTerminalPorts.storage.pathOf(TMUX_CONFIG_DOCUMENT)
  } catch {
    // Fall back to running without a config file rather than failing the spawn.
    return ''
  }
  return tmuxConfigPathCache
}

function agentModeTag(options?: PtySpawnOptions): string {
  if (options?.piMode) return 'pi'
  if (options?.opencodeMode) return 'opencode'
  if (options?.vibeMode) return 'vibe'
  if (options?.antigravityMode) return 'antigravity'
  if (options?.codexMode) return 'codex'
  if (options?.claudeAgentsMode) return 'agents'
  if (options?.claudeMode === false) return 'shell'
  return 'claude'
}

/** Tiny stable hash (djb2) → base36, so the same session slot maps to the same
 *  tmux session name across app restarts (enabling reattach on re-open). */
function shortHash(input: string): string {
  let h = 5381
  for (let i = 0; i < input.length; i++) {
    h = (h * 33) ^ input.charCodeAt(i)
  }
  return (h >>> 0).toString(36).slice(0, 6)
}

/** Deterministic, human-readable, tmux-legal session name (no `.` or `:`). */
function baseTmuxName(cwd: string, modeTag: string): string {
  const folder = (cwd.split('/').pop() || 'clave')
    .replace(/[^A-Za-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 24)
  return `clave-${folder}-${shortHash(`${cwd}|${modeTag}`)}`
}

// --- Sidecar metadata + orphan management -------------------------------------
//
// tmux sessions outlive the app, so the tmux server itself is our source of
// truth for "what was running". For each tmux-backed session we drop a tiny
// JSON sidecar describing how to recreate its tab. On launch the renderer asks
// for the adoptable list: we cross-check sidecars against the live tmux server,
// hand back the survivors (to be reattached as tabs), prune sidecars whose
// session is gone, and reap any stray `clave-*` session that has no sidecar —
// so nothing can pile up invisibly.

/** Who owns a session that is not a tab of its own (SessionRecord.link).
 *  The boot restore reads it to bring the session back as that half instead
 *  of as a top-level tab — see `lib/boot-adoption.ts` in the renderer, which
 *  owns the rules. */
export type SessionLink =
  /** A group's quick-launch terminal (the icons on a group row). */
  | { kind: 'group-terminal'; groupId: string; terminalId: string }
  /** The hidden process serving a single session's attached web view. */
  | { kind: 'session-view'; ownerId: string }
  /** A toolbar button's persistent terminal — never a sidebar row at all;
   *  `key` is the `${pinId}:${terminalIndex}` of the toolbar registry. */
  | { kind: 'toolbar'; key: string }
  /** A routine's run (ADR 0004): the hidden session the server started for
   *  one occurrence; never a sidebar row, never adopted by a window at boot. */
  | { kind: 'routine'; routineKey: string; runId: string }

/** What the renderer needs to recreate + reattach a surviving session's tab.
 *
 *  Historically this metadata only existed for tmux-backed sessions (the
 *  "sidecar"). It is now a SESSION RECORD written for every local session,
 *  tmux or not: plain sessions can't be reattached (their process dies with
 *  the app), but the record lets the launch flow offer to RELAUNCH them —
 *  fresh shell in the same cwd, Claude conversations resumed via
 *  claudeSessionId — which is exactly the dead-tmux path that always existed. */
export interface SessionRecord {
  adapterId?: string
  transport?: 'pty' | 'events'
  /** Backing tmux session, when there is one. Absent = plain record: the
   *  session runs (ran) directly on a PTY and is only ever relaunched. */
  tmuxName?: string
  /** Original PTY session id, reused on adoption so the Claude lifecycle-hook
   *  state file (keyed by this id) keeps matching after reattach. */
  id: string
  claudeSessionId?: string
  piSessionId?: string
  cwd: string
  folderName: string
  /** The tab label as the user sees it — a manual rename or an auto-generated
   *  title. Absent means the tab still shows `folderName`. Kept in the sidecar
   *  (not just renderer memory) so a crash or reboot can't revert the name. */
  displayName?: string
  /** True when `displayName` came from an explicit rename, which protects it
   *  from being overwritten by the auto-title generator after re-adoption. */
  userRenamed?: boolean
  claudeMode: boolean
  antigravityMode: boolean
  codexMode: boolean
  piMode: boolean
  /** Optional: a record written before OpenCode has none. */
  opencodeMode?: boolean
  /** Optional: a record written before Mistral Vibe has none. */
  vibeMode?: boolean
  claudeAgentsMode: boolean
  dangerousMode: boolean
  /** Model the session was launched on (claude/codex), so a dead-sidecar
   *  re-spawn after a reboot relaunches the CLI on the same model. */
  model?: string
  launchProfileId?: string
  /** Keeps Resume on the carried command; absent when this server resolved its own list. */
  launchProfile?: LaunchProfile
  piProvider?: string
  piThinking?: PiThinkingLevel
  /** Claude account/profile this session runs under, so the badge + config dir
   *  survive an app restart and re-adoption. */
  configDir?: string
  claudeProfileId?: string
  claudeProfileLabel?: string
  /** Codex account this session runs on (ADR 0002): the home its
   *  `CODEX_HOME` points at. Absent = the machine's own `~/.codex`. */
  codexAccountId?: string
  codexAccountLabel?: string
  /** The stored connection a Pi or OpenCode tab runs on (PRDCT-4496), so a
   *  Resume opens it again; never its value. */
  connectionId?: string
  connectionLabel?: string
  /** PRDCT-4540: the provider the process last went to off its connection,
   *  as Clave's Pi extension reported it; absent while it is on it. Every
   *  start writes the record afresh, so a restart begins on the connection. */
  connectionLeftFor?: string
  /** The limit report still open on the tab (PRDCT-5399): which cap its CLI
   *  reported and when it comes back, kept from the report to the first turn
   *  the account serves again, so a window that was away when it was told
   *  reads it here. A restart onto another account, provider or view closes
   *  it (`restartSpawn`); a restart on the same account and a restore carry
   *  it. Absent while none is open; null only in a listing, where it says the
   *  host knows the field (`sessions/records.ts`). */
  limitReported?: LimitReport | null
  /** The plan the tab's agent last wrote (PRDCT-5399), as its transcript
   *  named it, so a window that was away when it was detected shows its
   *  button. Absent until one is; null only in a listing, as above. */
  planFilePath?: string | null
  /** The thread a Codex chat tab resumes: the app-server's own id, from the
   *  tab's first `session_meta`. Absent until the thread is up, and for every
   *  other kind of session. */
  codexThreadId?: string
  /** Lane D (PRDCT-4427): the OpenCode session a chat tab resumes, the id
   *  `opencode --session` takes in a terminal; from the tab's first
   *  `session_meta`. */
  opencodeSessionId?: string
  /** The Antigravity conversation a chat tab resumes (`session/load`), the id
   *  `agy --conversation` takes in a terminal; from the chat's first
   *  `session_meta`, or the one a terminal resumed. */
  antigravitySessionId?: string
  /** The Vibe session the tab runs, named by Clave at its start: the id
   *  `vibe --session-id` started and `vibe --resume` takes. */
  vibeSessionId?: string
  /** When the process was first started, carried across adoption: what a
   *  Codex terminal's thread is found by (the rollout it wrote after this). */
  startedAt?: number
  /** Workspace this session belongs to. Stamped at spawn from the active
   *  workspace (or an explicit caller override) and carried forward across
   *  adoption rewrites. Legacy records without it are annotated at list time
   *  by inferring from cwd against registered workspace roots. */
  workspaceId?: string
  /** The WINDOW this session lives in (PRDCT-1703): the persisted key of the
   *  window that spawned or last adopted it. At boot each window adopts its
   *  own records; a record whose window no longer exists is an orphan the
   *  primary window takes. Rewritten on every adoption, so a move between
   *  windows (detach + re-adopt) re-stamps it. Legacy records without it are
   *  orphans, adopted by the primary. */
  windowKey?: string
  /** Attached web view (renderer session.view): the page behind the row's
   *  dashboard icon, restored at adoption. The hidden serving session's id is
   *  deliberately absent — it never survives a restart; the view's start
   *  action respawns the command. Mirrors displayName: renderer state dies
   *  with the window, the record is what survives. `ports` (PRDCT-4500) are
   *  the other loopback ports the page calls, kept so a window attached to
   *  this server may still have them carried after a restart. */
  view?: { url: string; title?: string; command?: string; cwd?: string; ports?: number[] }
  /** What this session IS — absent means an ordinary tab, which is every
   *  session the user opened and every record written before this field
   *  existed. A session spawned as the hidden half of something else (a
   *  group's quick-launch terminal, a session view's serving process, a
   *  toolbar server button) carries the identity of that owner here.
   *
   *  Without it the record is indistinguishable from a tab's, and the next
   *  launch brings a dev server back as a mystery tab in the sidebar while
   *  its owner shows "not running" and starts a duplicate. The renderer's
   *  own links do not close that gap: the toolbar's is in-memory, the
   *  session view's is deliberately not persisted, and the group's lives in
   *  the sidebar layout, which drops it with the group. */
  link?: SessionLink
  /** The tab whose agent opened this one (#259): what folds the tab under
   *  its parent in the sidebar and what `"parent"` resolves to in the agent
   *  tools. The renderer's `spawnedBy` and main's lineage map are both
   *  memory, gone at a quit; this is what brings the link back. Absent for a
   *  tab the user opened. Carried forward across adoption like the name. */
  spawnedBy?: string
  /** The tab whose agent opened this one through `clave_open_session`,
   *  nested under it or not (PRDCT-4192): what "parent" and the name tie-break
   *  read once the host's memory of the open is gone. `spawnedBy` keeps
   *  meaning nesting. Always written by an agent's open; absent for a tab a
   *  person opened. Carried forward across adoption like spawnedBy. */
  openedBy?: string
  /** The permission mode the chat was last running in, as the provider
   *  reported it (`bypassPermissions` included), written back on every
   *  `permission_mode` event so a Resume brings the mode back and not the
   *  launch's (PRDCT-4191). Absent until the provider has said. */
  permissionMode?: string
  /** The Antigravity setting the tab was launched with, for a server that
   *  cannot read the app's (`antigravity-setting.ts`): a default, not a mode. */
  permissionDefault?: string
  /** The reasoning effort the chat was last running at, the same way. */
  effort?: string
  /** Which wave or lane this session works on, its role and its standing
   *  (PRDCT-4123): carried across adoption like spawnedBy, changed only
   *  through the server's ChangeSessionWork. */
  work?: WorkAssignment
  /** Which projects the tab works on, as Jev last read it (PRDCT-5179):
   *  carried across adoption and restarts like work, written only by the
   *  server's ReadTabProjects. */
  projects?: TabProjects
  /** The conversation came from another provider (PRDCT-4300): which, and
   *  whether it was converted into this provider's storage or carried as a
   *  handoff message. The tab's first card reads it. */
  continuedFrom?: ContinuedFrom
  /** The id of the writing style the tab was opened with (PRDCT-5166,
   *  `src/shared/writing-styles.ts`): written at its first launch when a
   *  style was applied, carried across adoption like the name, and read at
   *  every later launch of the same tab, so a tab keeps its style. Absent
   *  for a tab on no style. */
  writingStyle?: string
  /** Populated only on the listAdoptableSessions() path (not persisted in
   *  the record). True when the backing tmux session is still running (app
   *  quit/reopen, no reboot) → reattach to the live process. False when the
   *  tmux server died (e.g. a shutdown/reboot killed it) but the sidecar
   *  metadata survives → re-spawn fresh (Claude resumes via claudeSessionId). */
  live?: boolean
  /** Populated only when a window asks for the record of a session this
   *  process already runs (the agent tools' served terminal, wave 3): the
   *  window takes such a session in from the record alone, with no spawn. */
  running?: boolean
}

/** tmux session names we create are always `clave-<sanitized>`. Validate before
 *  using a name in a filesystem path or a kill-session call — it crosses the IPC
 *  boundary on the adoption/discard paths. */
function isValidTmuxName(name: string): boolean {
  return /^clave-[A-Za-z0-9_-]+$/.test(name)
}

/** Plain records are keyed by the PTY session id (a UUID). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** An OpenCode session id as its CLI takes it on `--session` (`ses_…`). */
const OPENCODE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/** A record file's basename: the tmux name for tmux-backed sessions, the
 *  session id for plain ones. Everything that touches the filesystem or a
 *  kill-session call validates through this. */
function isValidRecordKey(key: string): boolean {
  return isValidTmuxName(key) || UUID_RE.test(key)
}

function recordKeyOf(meta: SessionRecord): string {
  return meta.tmuxName ?? meta.id
}

let recordsDirMigratedFor: string | null = null

/** The records folder's absolute path, for the one reader that walks it by
 *  path (the MCP config sweep). Everything in this file reads and writes the
 *  records as documents of the storage port. */
export function sessionRecordsDir(): string {
  const storage = lazyTerminalPorts.storage
  const dir = storage.pathOf(SESSION_RECORDS_FOLDER)
  if (recordsDirMigratedFor !== dir) {
    recordsDirMigratedFor = dir
    // One-time move: records used to live in clave-tmux-sessions/ back when
    // only tmux-backed sessions had them.
    const legacy = storage.pathOf('clave-tmux-sessions')
    try {
      if (!fs.existsSync(dir) && fs.existsSync(legacy)) fs.renameSync(legacy, dir)
    } catch {
      // Fall through — worst case the legacy dir stays and records start fresh.
    }
  }
  return dir
}

/** A record's document name for the storage port. */
function recordDocument(key: string): string {
  return `${SESSION_RECORDS_FOLDER}/${key}.json`
}

/** Persist restore metadata. Returns false if it couldn't be written — the
 *  tmux path then falls back to a non-tmux spawn so we never create a tmux
 *  session we can't track (and would later be unable to adopt or clean up). */
function writeSessionRecord(meta: SessionRecord): boolean {
  const key = recordKeyOf(meta)
  if (!isValidRecordKey(key)) return false
  try {
    sessionRecordsDir()
    // The port writes through a temp file and a rename: records are
    // rewritten on every rename, so a kill mid-write must never be able to
    // leave a truncated file behind — that would lose the whole session, not
    // just its name.
    lazyTerminalPorts.storage.write(
      recordDocument(key),
      JSON.stringify(migrateSessionAdapterRecord(meta))
    )
    return true
  } catch {
    return false
  }
}

function readSessionRecord(key: string): SessionRecord | null {
  if (!isValidRecordKey(key)) return null
  sessionRecordsDir()
  const raw = readJson(lazyTerminalPorts.storage, recordDocument(key))
  return raw && typeof raw === 'object'
    ? withValidReport(
        withValidProjects(
          withValidWork(withValidView(migrateSessionAdapterRecord(raw as SessionRecord)))
        )
      )
    : null
}

/**
 * The workspace a record belongs to. Legacy inference, implemented once:
 * records written before the workspace model (or spawned with none active)
 * are placed by cwd, under a registered root → that workspace; else none,
 * for the renderer to assign to the active workspace. The adoptable listing
 * and the nesting and handover rules' readings read it here, so a rule never
 * calls two tabs the window shows in one workspace different (PRDCT-5678).
 */
export function recordWorkspaceOf(workspaceId: unknown, cwd: unknown): string | undefined {
  if (typeof workspaceId === 'string' && workspaceId) return workspaceId
  if (typeof cwd !== 'string' || !cwd) return undefined
  return workspaceManager.resolveWorkspaceForCwd(cwd) ?? undefined
}

/** A record as it is read back keeps its work assignment only when it is a
 *  whole valid one (PRDCT-4123, `sanitizeWork`); a malformed one is dropped
 *  alone and the record loads whole. Both readers of whole records go
 *  through this, the read by key and the adoptable listing: the wire schema
 *  refuses the WHOLE listing for one record it cannot decode, and the
 *  restore would bring nothing back. */
function withValidWork(meta: SessionRecord): SessionRecord {
  if (!('work' in meta)) return meta
  const work = sanitizeWork(meta.work)
  if (work) meta.work = work
  else delete meta.work
  return meta
}

/** The same rule for a page's extra ports (PRDCT-4500, `sanitizePagePorts`):
 *  a malformed list is dropped alone, the page and the record load whole. */
function withValidView(meta: SessionRecord): SessionRecord {
  const view = meta.view as (SessionRecord['view'] & { ports?: unknown }) | undefined
  if (!view || typeof view !== 'object' || !('ports' in view)) return meta
  const ports = sanitizePagePorts(view.ports)
  const page = { ...view }
  delete page.ports
  meta.view = ports ? { ...page, ports } : page
  return meta
}

/** The same rule for a tab's reading (PRDCT-5179, `sanitizeTabProjects`): a
 *  malformed one is dropped alone and the record loads whole. */
function withValidProjects(meta: SessionRecord): SessionRecord {
  if (!('projects' in meta)) return meta
  const projects = sanitizeTabProjects(meta.projects)
  if (projects) meta.projects = projects
  else delete meta.projects
  return meta
}

/** The same rule for the open limit report and the plan's path (PRDCT-5399,
 *  `sanitizeLimitReport`): a malformed one is dropped alone and the record
 *  loads whole. A path is an absolute one of a sane length, nothing else. */
function withValidReport(meta: SessionRecord): SessionRecord {
  if ('limitReported' in meta) {
    const report = sanitizeLimitReport(meta.limitReported)
    if (report) meta.limitReported = report
    else delete meta.limitReported
  }
  if ('planFilePath' in meta && !isPlanPath(meta.planFilePath)) delete meta.planFilePath
  return meta
}

/** A plan's path as a record keeps it: absolute, one line, of a sane length. */
export function isPlanPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.startsWith('/') &&
    value.length <= 4096 &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f]/.test(value)
  )
}

function deleteSessionRecord(key: string): void {
  if (!isValidRecordKey(key)) return
  try {
    lazyTerminalPorts.storage.remove(recordDocument(key))
  } catch {
    // already gone
  }
}

/** The tmux config (`-f`) is read only when the server *first* starts. Clave's
 *  sessions outlive the app, so a server from before a config change keeps the
 *  old key bindings. For bindings we've *removed* from the config, omission
 *  can't unset them on a live server — reconcile them explicitly here. No-op
 *  when no server is running: the fresh server loads the current config via -f.
 *  (Starting a server here would race that load, so we only touch a live one.) */
function reconcileTmuxBindings(tmuxPath: string): void {
  if (liveTmuxSessions(tmuxPath).size === 0) return
  try {
    execFileSync(
      tmuxPath,
      [
        '-L',
        TMUX_SOCKET,
        'set-option',
        '-g',
        'set-titles',
        'on',
        ';',
        'set-option',
        '-g',
        'set-titles-string',
        '#{pane_title}'
      ],
      { stdio: 'ignore' }
    )
  } catch {
    // Older tmux versions may not support title forwarding.
  }
  // Drop the legacy `MouseDown1Pane -> cancel` binding: the press fires before
  // the drag, so it snapped scrollback to the bottom on click and made
  // highlighting impossible. Without it, copy-mode's default drag-select works.
  for (const table of ['copy-mode', 'copy-mode-vi']) {
    try {
      execFileSync(tmuxPath, ['-L', TMUX_SOCKET, 'unbind', '-T', table, 'MouseDown1Pane'], {
        stdio: 'ignore'
      })
    } catch {
      // Best effort — the binding is already absent on a fresh-enough server.
    }
  }
}

/** A server started before the account variables were in the config keeps
 *  its old `update-environment`; add what is missing so the NEXT session on
 *  it carries its account. No-op with no live server (the config does it). */
function reconcileTmuxEnvironment(tmuxPath: string): void {
  if (liveTmuxSessions(tmuxPath).size === 0) return
  let current: string[] = []
  try {
    current = execFileSync(
      tmuxPath,
      ['-L', TMUX_SOCKET, 'show-options', '-gv', 'update-environment'],
      { encoding: 'utf-8' }
    )
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  } catch {
    // Unreadable: try the appends anyway, a duplicate entry is harmless.
  }
  for (const args of tmuxEnvironmentReconcileArgs(current)) {
    try {
      execFileSync(tmuxPath, ['-L', TMUX_SOCKET, ...args], { stdio: 'ignore' })
    } catch {
      // Best effort: the session still starts, on the server's environment.
    }
  }
}

/** List live tmux sessions on the clave socket (empty if tmux/socket absent). */
function liveTmuxSessions(tmuxPath: string): Set<string> {
  try {
    const out = execFileSync(
      tmuxPath,
      ['-L', TMUX_SOCKET, 'list-sessions', '-F', '#{session_name}'],
      { encoding: 'utf-8' }
    )
    return new Set(
      out
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
    )
  } catch {
    // No server running → no sessions.
    return new Set()
  }
}

export interface PtySpawnOptions {
  /** The view the tab is read in (`<pluginId>/<viewId>`), carried across a
   *  restart (an account switch, a Resume): the tab's own pick, which the
   *  kill takes with the old record (PRDCT-4495). Absent: the view a new tab
   *  opens in (`initialChatView`). */
  viewId?: string
  dangerousMode?: boolean
  /** Model the agent CLI starts on (alias like "opus" or a full model id).
   *  claude and antigravity → `--model`, codex → `-m`; ignored for a plain terminal.
   *  Undefined = the CLI's own default. */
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
  /** The id a new Vibe session starts under (`--session-id`), main's alone:
   *  the one a tab asked to resume when Vibe never wrote it. */
  vibeSessionId?: string
  launchProfileId?: string
  /** The Mac's definition, sanitized by the manager, wins over this server's
   * resolution. Server-resolved profiles are never put here. */
  launchProfile?: LaunchProfile
  piProvider?: string
  piThinking?: PiThinkingLevel
  initialCommand?: string
  autoExecute?: boolean
  /** Initial prompt handed to the agent CLI's interactive mode (claude/codex
   *  positional arg, agy -i). One-shot: not persisted to the tmux sidecar,
   *  so adoption re-spawns never re-submit it. */
  initialPrompt?: string
  /** A whole first message for a chat session, attachments prepared: the
   *  prompt an account's limit rejected, sent again on the account the tab
   *  moved to (ADR 0002). Main's own — `pty:spawn` drops it, only a restart
   *  built in main carries one. */
  initialInput?: UserMessageInput
  // ── ADR 0004: what a routine run declares beyond a tab's launch ──
  /** Claude's reasoning effort to start on (`--effort`). A chat with none
   *  starts on the effort last picked in a composer. */
  effort?: string
  /** The mode a Claude session without `dangerousMode` asks under
   *  (`--permission-mode`); the skip flag wins when both are set. */
  permissionMode?: 'default' | 'acceptEdits' | 'plan' | 'auto' | 'dontAsk'
  /** The mode an Antigravity spawn resolved to (`shared/antigravity-mode.ts`),
   *  main's alone and set at every spawn: `permissionMode` stays what was
   *  said, which is all the record keeps. */
  antigravityLaunchMode?: string
  /** The profile's settings file as a terminal in Ask is handed it, main's
   *  alone (`settingsFileThatAsks`). */
  antigravityAskSettings?: string
  /** The Antigravity setting of the app that asked for the spawn (Settings →
   *  Harnesses): a default below the profile, never a pick. */
  permissionDefault?: string
  /** `permissionMode` repeats that setting, for a server older than
   *  `permissionDefault`: read as the setting, never a pick. */
  permissionModeFromSetting?: boolean
  /** Bypass kept reachable to a Claude chat resumed in another mode when its
   *  launch had it (`--allow-dangerously-skip-permissions`, PRDCT-4191). */
  allowDangerous?: boolean
  /** A Claude Code plugin folder loaded for this session alone (`--plugin-dir`):
   *  the routine contract skill rides on it. */
  pluginDir?: string
  /** One paragraph appended to Claude's system prompt (`--append-system-prompt`). */
  appendSystemPrompt?: string
  /** The writing style the tab starts with (PRDCT-5166): what the launch
   *  names (a style's id or exact name, or `none`), or, for a tab launched
   *  again, the id its record keeps. Absent, the machine's default at a
   *  first launch. Resolved by the manager's spawn, never by an adapter. */
  writingStyle?: string
  /** The resolved style's instructions, main's alone: set by the manager's
   *  spawn at every spawn (over whatever a caller put here), with
   *  `writingStyle` then the applied style's id. Each harness is handed it
   *  its own way; never on the record. */
  writingStyleText?: string
  /** Opt-in: run this session inside a persistent tmux session. */
  tmuxMode?: boolean
  /** Reattach to this exact existing tmux session instead of deriving a new
   *  name. Set when adopting a session that survived a previous app run. */
  adoptTmuxName?: string
  /** Reuse this exact PTY session id (instead of a fresh UUID) when adopting,
   *  so the Claude lifecycle-hook state file keeps matching the live agent. */
  adoptSessionId?: string
  /** CLAUDE_CONFIG_DIR for this session — selects the Claude account/profile.
   *  Empty/undefined leaves the env untouched (default passthrough). */
  configDir?: string
  /** Profile metadata persisted for restore + the session-header badge. */
  claudeProfileId?: string
  claudeProfileLabel?: string
  /** The account's token, decrypted by the caller that spawns (the secret
   *  store answers asynchronously; the spawn itself is planned synchronously)
   *  and held only until the process starts — never on the record. */
  oauthToken?: string
  /** Codex account (ADR 0002): sets `CODEX_HOME` for a Codex session, and
   *  only for one; every other kind ignores it. */
  codexAccountId?: string
  codexAccountLabel?: string
  /** The stored connection a Pi or OpenCode tab runs on (PRDCT-4496):
   *  persisted on the record with its label, never its value. */
  connectionId?: string
  connectionLabel?: string
  /** The connection's variables (its key, OpenCode's inline config, Pi's
   *  agent directory), opened by the caller for the process, held until it
   *  starts and never on the record. */
  providerEnv?: Record<string, string>
  /** OpenCode only: run the TUI standalone, so it reads the tab's environment. */
  opencodeStandalone?: boolean
  /** Workspace to stamp on the session record. The pty:spawn handler defaults
   *  it to the active workspace; explicit values win (pin launches, MCP). */
  workspaceId?: string
  /** The persisted key of the window asking (stamped by pty-handlers from the
   *  sender; adoption and re-homing re-stamp through the same path). */
  windowKey?: string
  /** What this session is the hidden half of, when it is one — persisted on
   *  the record so the next launch can put it back there. Omitted = a tab.
   *  Carried forward across adoption like the display name. */
  link?: SessionLink
  /** The session id of the tab whose agent opened this one — persisted on
   *  the record (SessionRecord.spawnedBy). Omitted = opened by the user. */
  spawnedBy?: string
  /** The same tab, nested or not (SessionRecord.openedBy, PRDCT-4192). */
  openedBy?: string
  /** The assignment a restart carries: read from the record before the kill
   *  (pty-manager `restartSpawn`), never from a client; a spawn without it
   *  keeps the previous record's. */
  work?: WorkAssignment
  /** The reading a restart carries (PRDCT-5179), the same way as `work`. */
  projects?: TabProjects
  /** The open limit report a restart decides (PRDCT-5399): the one a
   *  restart on the same account carries, read from the record before the
   *  kill as `work` is; null when the restart moves the tab
   *  (`restartMovesTab`), which closes it; absent, the previous record's is
   *  kept (a restore). Never from a client. */
  limitReported?: LimitReport | null
  /** The restart that changes the tab's provider says where the conversation
   *  came from (PRDCT-4300); written to the record, read by the first card. */
  continuedFrom?: ContinuedFrom
}

/** Validate a link crossing the IPC boundary. It is only ever compared to
 *  renderer ids and echoed back, but it lands in a JSON file we re-read at
 *  boot, so the shape is pinned here rather than trusted. Unknown kinds and
 *  over-long ids are dropped, never coerced. */
function sanitizeSessionLink(link: unknown): SessionLink | undefined {
  if (!link || typeof link !== 'object') return undefined
  const l = link as Record<string, unknown>
  const str = (v: unknown): string | null =>
    typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : null
  if (l.kind === 'group-terminal') {
    const groupId = str(l.groupId)
    const terminalId = str(l.terminalId)
    return groupId && terminalId ? { kind: 'group-terminal', groupId, terminalId } : undefined
  }
  if (l.kind === 'session-view') {
    const ownerId = str(l.ownerId)
    return ownerId ? { kind: 'session-view', ownerId } : undefined
  }
  if (l.kind === 'toolbar') {
    const key = str(l.key)
    return key ? { kind: 'toolbar', key } : undefined
  }
  if (l.kind === 'routine') {
    const routineKey =
      typeof l.routineKey === 'string' && l.routineKey.length > 0 && l.routineKey.length <= 1000
        ? l.routineKey
        : null
    const runId = str(l.runId)
    return routineKey && runId ? { kind: 'routine', routineKey, runId } : undefined
  }
  return undefined
}

interface PendingSpawn {
  file: string
  args: string[]
  cwd: string
  initialCommand?: string
  autoExecute?: boolean
  /** CLAUDE_CONFIG_DIR to set on the spawn env (account/profile selection). */
  configDir?: string
  /** CLAUDE_CODE_OAUTH_TOKEN for a token account: read from the encrypted
   *  store at spawn, held here until the PTY starts, never on the record. */
  oauthToken?: string
  /** CODEX_HOME for a Codex account other than the Default. */
  codexHome?: string
  /** A Pi or OpenCode connection's variables, held like the token. */
  providerEnv?: Record<string, string>
}

/**
 * The token a session starts with: the account's, and ONLY for a Claude
 * session. A plain terminal, Codex, Antigravity or Pi handed an account id
 * (a duplicate of a Claude tab switched to another agent, a caller's
 * mistake) must never inherit a subscription token into its environment.
 * Pure over the account store, so the boundary has a test of its own.
 */
export function accountTokenRequired(
  kind: AgentKind | null,
  accountId: string | undefined,
  token: string | undefined
): string | undefined {
  if (kind !== 'claude' && kind !== 'claude-agents') return undefined
  if (accountId && accountId !== DEFAULT_CLAUDE_ACCOUNT_ID && !token)
    throw new Error('The selected Claude account is no longer available.')
  return token
}

/** The same boundary with the read: the token is decrypted for a Claude
 *  session only, so another kind never even opens the store. */
export async function accountTokenForSpawn(
  kind: AgentKind | null,
  accountId: string | undefined,
  getToken: (id: string | undefined) => Promise<string | undefined> | string | undefined = (id) =>
    claudeAccountsManager.getToken(id)
): Promise<string | undefined> {
  if (kind !== 'claude' && kind !== 'claude-agents') return undefined
  return accountTokenRequired(kind, accountId, await getToken(accountId))
}

/**
 * The home a session starts on: the Codex account's, and ONLY for a Codex
 * session. The same boundary as the token above: a Claude tab handed a Codex
 * account id must not have its environment pointed at another home. The sync
 * runs here, at spawn, so the home carries every entry the default one has
 * today (ADR 0002). An explicitly selected non-default account must still
 * have a home: a removal racing renderer preflight must never use Default.
 */
export function codexHomeForSpawn(
  kind: AgentKind | null,
  accountId: string | undefined,
  syncHome: (id: string | undefined) => string | undefined = (id) =>
    codexAccountsManager.syncHome(id, getLoginShellEnv())
): string | undefined {
  if (kind !== 'codex') return undefined
  const home = syncHome(accountId)
  if (accountId && accountId !== DEFAULT_CODEX_ACCOUNT_ID && !home)
    throw new Error('The selected Codex account is no longer available.')
  return home
}

/**
 * The environment a session's process starts with. Pure, so a test can prove
 * an account actually reaches the process: nothing here fails loudly, and a
 * dropped field spawns a session that looks right and runs on the wrong
 * account.
 *
 * `CLAUDECODE` is stripped so a session started from inside another Claude
 * session does not think it is nested. The account fields are only set when
 * the account carries them: the Default account keeps whatever the user's own
 * shell exports. A Pi or OpenCode tab's connection (`providerEnv`, PRDCT-4496)
 * is merged last, so the key it names wins over one the shell exports.
 */
export function buildSpawnEnv(
  base: Record<string, string>,
  account: {
    configDir?: string
    oauthToken?: string
    codexHome?: string
    providerEnv?: Record<string, string>
  }
): Record<string, string> {
  const env: Record<string, string> = {
    ...base,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor'
  }
  delete env.CLAUDECODE
  if (account.configDir) env.CLAUDE_CONFIG_DIR = account.configDir
  if (account.oauthToken) env.CLAUDE_CODE_OAUTH_TOKEN = account.oauthToken
  if (account.codexHome) env.CODEX_HOME = account.codexHome
  if (account.providerEnv) Object.assign(env, account.providerEnv)
  return env
}

export interface PtySession {
  id: string
  cwd: string
  folderName: string
  ptyProcess: TerminalProcess | null
  alive: boolean
  claudeSessionId?: string
  piSessionId?: string
  launchProfileId?: string
  model?: string
  piProvider?: string
  piThinking?: PiThinkingLevel
  /** The id of the writing style the agent was given at this launch
   *  (PRDCT-5166), the one its record names; absent for a tab on none. */
  writingStyle?: string
  /** Set when this session is backed by a tmux session (the tmux session name). */
  tmuxName?: string
  /** When the conversation started (see SessionRecord.startedAt). */
  startedAt?: number
  pending?: PendingSpawn
  onData?: (data: string) => void
  onExit?: (exitCode: number) => void
}

export class PtyBackend {
  private sessions = new Map<string, PtySession>()

  /**
   * Plan a PTY spawn but defer the actual `pty.spawn()` until the renderer
   * has fit its xterm and reported real cols/rows. This avoids the TUI
   * (claude/agy) being born at the default 80×24 and then being mangled
   * by xterm's reflow when the renderer resizes to the real width.
   *
   * `start(id, cols, rows)` finalises the spawn at the correct size.
   */
  spawn(cwd: string, options?: PtySpawnOptions): PtySession {
    // Reuse the original id when adopting/relaunching a survivor, so the
    // Claude hook state file (baked with this id at first spawn) still routes
    // to this tab. Plain records relaunch with adoptSessionId alone.
    const id =
      options?.adoptSessionId && UUID_RE.test(options.adoptSessionId)
        ? options.adoptSessionId
        : randomUUID()
    const folderName = (isWindows ? cwd.split('\\') : cwd.split('/')).pop() || cwd
    const useAgentsMode = options?.claudeAgentsMode === true
    const useAntigravityMode = options?.antigravityMode === true
    const useCodexMode = options?.codexMode === true
    const usePiMode = options?.piMode === true
    const useOpencodeMode = options?.opencodeMode === true && !usePiMode
    const useVibeMode = options?.vibeMode === true && !usePiMode && !useOpencodeMode
    const useClaudeMode =
      options?.claudeMode !== false &&
      !useAntigravityMode &&
      !useCodexMode &&
      !useAgentsMode &&
      !usePiMode &&
      !useOpencodeMode &&
      !useVibeMode

    let claudeSessionId: string | undefined
    let piSessionId: string | undefined
    let opencodeSessionId: string | undefined
    let vibeSessionId: string | undefined
    const kind: AgentKind | null = usePiMode
      ? 'pi'
      : useOpencodeMode
        ? 'opencode'
        : useVibeMode
          ? 'vibe'
          : useAntigravityMode
            ? 'antigravity'
            : useCodexMode
              ? 'codex'
              : useAgentsMode
                ? 'claude-agents'
                : useClaudeMode
                  ? 'claude'
                  : null
    const launchProfile: LaunchProfile | undefined = kind
      ? (options?.launchProfile ??
        launchProfileManager.resolve(
          kind === 'claude-agents' ? 'claude' : kind,
          options?.workspaceId,
          options?.launchProfileId
        ))
      : undefined
    // The Codex account's home, synced now so the process starts on a home
    // that carries every entry of the machine's own (ADR 0002).
    const codexHome = codexHomeForSpawn(kind, options?.codexAccountId)
    // Refuse a missing explicit token before writing any restore metadata.
    // The renderer never receives the token; only a Claude process uses it.
    // The caller decrypted it (PtyManager.spawn, asynchronously); here the
    // plan is synchronous, so the check is all that is left.
    const oauthToken = accountTokenRequired(kind, options?.claudeProfileId, options?.oauthToken)
    const model = options?.model ?? (usePiMode ? launchProfile?.pi?.model : undefined)
    const piProvider = usePiMode ? (options?.piProvider ?? launchProfile?.pi?.provider) : undefined
    const piThinking = usePiMode ? (options?.piThinking ?? launchProfile?.pi?.thinking) : undefined

    // These values cross IPC and round-trip through the restore record. Shell
    // quoting is the injection boundary; shape checks also prevent accidental
    // flag-looking or malformed provider/model references from reaching a CLI.
    if (
      model !== undefined &&
      !(usePiMode ? isValidPiOptionValue(model) : isValidModelName(model))
    ) {
      throw new Error('Invalid model name')
    }
    if (piProvider !== undefined && !isValidPiOptionValue(piProvider))
      throw new Error('Invalid Pi provider')
    if (
      piThinking !== undefined &&
      !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(piThinking)
    ) {
      throw new Error('Invalid Pi thinking level')
    }

    // Windows spawns the user shell with these args. POSIX renders the agent
    // wrapper instead and lets resolvePosixShellLaunch pick file and args.
    let shellArgs: string[] = []
    let posixAgentCommand: string | undefined
    /** A connection's values under Clave's private names (`connectionHandover`). */
    let handoverEnv: Record<string, string> | undefined
    // The writing style's text (PRDCT-5166), and whether this launch gave it
    // to the agent: only then does the record name the style. A Windows
    // terminal (cmd.exe cannot carry the text safely) and an Antigravity one
    // (no way in at launch) are given none.
    const styleText = kind && kind !== 'claude-agents' ? options?.writingStyleText : undefined
    let styleApplied = false
    if (isWindows) {
      // No connection handover here (`connection-handover.ts` is POSIX only):
      // nothing stops a Windows login profile from replacing a stored key,
      // and nothing of Pi or OpenCode on a connection has run on Windows
      // (PRDCT-4540, decision 6: not built; both throw below).
      // Windows: cmd.exe with /c to exec the command directly (no echoed prompt).
      if (usePiMode) {
        throw new Error('Pi sessions are supported on macOS only')
      } else if (useOpencodeMode) {
        throw new Error('OpenCode sessions are supported on macOS only')
      } else if (useVibeMode) {
        throw new Error('Mistral Vibe sessions are not supported on Windows yet')
      } else if (useAntigravityMode) {
        // The conversation a chat moved here carries, as on macOS, checked
        // against the safe alphabet before it reaches cmd.exe.
        if (options?.resumeSessionId && !isValidClaudeSessionId(options.resumeSessionId))
          throw new Error('Invalid resume session id')
        shellArgs = antigravityWindowsArgs({
          mode: options?.antigravityLaunchMode ?? options?.permissionMode,
          model,
          effort: options?.effort,
          resumeSessionId: options?.resumeSessionId
        })
      } else if (useCodexMode) {
        const parts = ['codex']
        if (options?.resumeSessionId) {
          if (!isValidClaudeSessionId(options.resumeSessionId)) {
            throw new Error('Invalid resume session id')
          }
          parts.push('resume')
        }
        if (options?.dangerousMode) {
          parts.push(
            options?.resumeSessionId ? '--dangerously-bypass-approvals-and-sandbox' : '--yolo'
          )
        }
        if (model) parts.push('-m', model)
        parts.push('-c', CODEX_TITLE_CONFIG)
        if (options?.resumeSessionId) parts.push(options.resumeSessionId)
        shellArgs = ['/c', ...parts]
      } else if (useAgentsMode) {
        // `claude agents` is an interactive subcommand and does not accept
        // --session-id / --resume / --dangerously-skip-permissions, so spawn it bare.
        shellArgs = ['/c', 'claude', 'agents']
      } else if (!useClaudeMode) {
        shellArgs = []
      } else {
        const parts = ['claude']
        if (options?.resumeSessionId) {
          if (!isValidClaudeSessionId(options.resumeSessionId)) {
            throw new Error('Invalid resume session id')
          }
          parts.push('--resume', options.resumeSessionId)
          claudeSessionId = options.resumeSessionId
        } else {
          const requested = options?.claudeSessionId
          claudeSessionId =
            requested && isValidClaudeSessionId(requested) ? requested : randomUUID()
          parts.push('--session-id', claudeSessionId)
        }
        if (options?.dangerousMode) parts.push('--dangerously-skip-permissions')
        if (model) parts.push('--model', model)
        shellArgs = ['/c', ...parts]
      }
    } else {
      // POSIX agent commands run non-interactively (no echo, no prompt, no
      // rc-file chatter). Plain terminals open the user's login shell.
      if (kind) {
        const profile = launchProfile!
        if (
          (kind === 'claude' ||
            kind === 'pi' ||
            kind === 'codex' ||
            kind === 'antigravity' ||
            kind === 'vibe') &&
          options?.resumeSessionId &&
          !isValidClaudeSessionId(options.resumeSessionId)
        ) {
          throw new Error('Invalid resume session id')
        }
        // OpenCode names its sessions itself (`ses_…`), never a UUID.
        if (
          kind === 'opencode' &&
          options?.resumeSessionId &&
          !OPENCODE_SESSION_ID_RE.test(options.resumeSessionId)
        ) {
          throw new Error('Invalid resume session id')
        }
        if (kind === 'claude') {
          claudeSessionId =
            options?.resumeSessionId ??
            (options?.claudeSessionId && isValidClaudeSessionId(options.claudeSessionId)
              ? options.claudeSessionId
              : randomUUID())
        }
        if (kind === 'pi') {
          piSessionId =
            options?.resumeSessionId ??
            (options?.piSessionId && isValidClaudeSessionId(options.piSessionId)
              ? options.piSessionId
              : randomUUID())
        }
        // A Vibe terminal's session is named by Clave too (`--session-id`), so
        // its Resume finds the one it ran.
        if (kind === 'vibe') {
          vibeSessionId =
            options?.resumeSessionId ??
            (options?.vibeSessionId && UUID_RE.test(options.vibeSessionId)
              ? options.vibeSessionId
              : randomUUID())
        }
        // PRDCT-4551: an OpenCode terminal's session is named by Clave at its
        // start (`--session` creates the one it does not find, 2.3.0), and
        // every Pi or OpenCode start goes on the ledger the usage is read by.
        if (kind === 'opencode')
          opencodeSessionId = options?.resumeSessionId ?? newOpencodeSessionId()
        if (kind === 'pi' || kind === 'opencode')
          recordHarnessStart({
            harness: kind,
            sessionId: kind === 'pi' ? piSessionId : opencodeSessionId,
            connectionId: options?.connectionId,
            label: options?.connectionLabel
          })
        const mcpConfigPath = kind === 'claude' ? lazyTerminalPorts.mcpConfig.write(id) : null
        // ── PRDCT-4507: Clave's own tools in a Pi or an OpenCode terminal ──
        // The tab's credential is the same port's file: Pi's extension reads
        // it by path; OpenCode gets the address in its inline configuration
        // and the token under a variable of its own, on the key's road (the
        // handover below, the tmux list). Every OpenCode terminal then runs
        // standalone, the TUI that reads the tab's environment. No file (no
        // tool server up) starts the tab without tools, never refuses it.
        const claveToolsPath =
          kind === 'pi' || kind === 'opencode' ? lazyTerminalPorts.mcpConfig.write(id) : null
        if (kind === 'opencode') {
          const providerEnv = withOpencodeClaveTools(
            options?.providerEnv,
            readClaveMcpEndpoint(claveToolsPath)
          )
          options = { ...options, providerEnv, opencodeStandalone: true }
        }
        // ── end PRDCT-4507 ──
        // A writing style (PRDCT-5166) reaches OpenCode as an instruction file
        // named in the same inline configuration, on the same road as a
        // connection's (the handover below, the tmux list), read by the
        // standalone TUI every OpenCode terminal runs.
        if (kind === 'opencode' && styleText)
          options = {
            ...options,
            providerEnv: withOpencodeInstructions(options?.providerEnv, appliedStyleFile(styleText))
          }
        const piExtensionPath = kind === 'pi' ? piStateExtensionPath() : undefined
        const argv = buildAgentArgv({
          kind,
          profile,
          sessionId:
            kind === 'pi'
              ? piSessionId
              : kind === 'opencode'
                ? opencodeSessionId
                : kind === 'vibe'
                  ? vibeSessionId
                  : claudeSessionId,
          resumeSessionId: options?.resumeSessionId,
          dangerousMode: options?.dangerousMode,
          model,
          provider: piProvider,
          thinking: piThinking,
          initialPrompt: options?.initialPrompt,
          claudeSettings:
            kind === 'claude'
              ? (buildClaudeHookSettingsArg(id, { resetOutputStyle: !!styleText }) ?? undefined)
              : undefined,
          mcpConfigPath: mcpConfigPath ?? undefined,
          piStateExtensionPath: piExtensionPath,
          // ── ADR 0004: a routine run's own flags (Claude only) ──
          effort: options?.effort,
          permissionMode:
            kind === 'antigravity'
              ? (options?.antigravityLaunchMode ?? options?.permissionMode)
              : options?.permissionMode,
          antigravityAskSettings: options?.antigravityAskSettings,
          pluginDir: options?.pluginDir,
          // The launch's own line, then the writing style (PRDCT-5166): Claude
          // and Pi take both through `--append-system-prompt`, Codex the
          // style as its developer instructions.
          appendSystemPrompt: withStyleText(
            options?.appendSystemPrompt,
            kind === 'claude' || kind === 'pi' ? styleText : undefined
          ),
          developerInstructions: kind === 'codex' ? styleText : undefined,
          opencodeStandalone: options?.opencodeStandalone
        })
        styleApplied = !!styleText && kind !== 'antigravity' && kind !== 'vibe'
        const assignments = [`CLAVE_SESSION_ID=${shellSingleQuote(id)}`]
        if (kind === 'pi')
          assignments.push(`CLAVE_AGENT_STATE_FILE=${shellSingleQuote(stateFilePath(id))}`)
        // PRDCT-4507: the PATH of the tab's MCP config file, never its token.
        if (kind === 'pi' && claveToolsPath)
          assignments.push(`${CLAVE_MCP_CONFIG_FILE_ENV}=${shellSingleQuote(claveToolsPath)}`)
        // PRDCT-4540: a Pi tab on a connection tells Clave's extension two
        // NAMES (the provider, the variable its key rides in) and where to
        // report: names and a path on the command line, never a value.
        if (kind === 'pi' && options?.connectionId && options.providerEnv) {
          const watch = connectionWatchNames(piProvider, options.providerEnv)
          if (watch)
            for (const [name, value] of Object.entries({
              ...watch,
              [CLAVE_CONNECTION_REPORT_FILE_ENV]: connectionReportPath(id)
            }))
              assignments.push(`${name}=${shellSingleQuote(value)}`)
        }
        // The account's home rides in the command, after the login profile
        // has run: a `CODEX_HOME` the user's own profile exports would
        // otherwise override the one in the environment.
        if (codexHome) assignments.push(`CODEX_HOME=${shellSingleQuote(codexHome)}`)
        // A login profile exporting PI_CODING_AGENT_DIR would otherwise point Pi at the
        // person's own directory instead of the connection's; a directory path, never a key, rides here.
        if (options?.providerEnv?.PI_CODING_AGENT_DIR)
          assignments.push(
            `PI_CODING_AGENT_DIR=${shellSingleQuote(options.providerEnv.PI_CODING_AGENT_DIR)}`
          )
        // A Pi or OpenCode tab's connection: its values cross the login
        // profile under Clave's private names and get their real names back
        // after it, so a profile exporting the same variable never replaces
        // the stored key (PRDCT-4496). Names only on the command line.
        let handover = ''
        if (options?.providerEnv) {
          const carried = connectionHandover(
            connectionVariableNames(options.providerEnv),
            options.providerEnv
          )
          handover = carried.command
          handoverEnv = carried.env
        }
        const rendered = `${handover}${assignments.join(' ')} ${argv.map(shellSingleQuote).join(' ')}`
        const failure = `__clave_status=$?; if [ $__clave_status -ne 0 ]; then printf '\\r\\n[Clave] Agent command exited with status %d\\r\\nCommand: %s\\r\\n' $__clave_status ${shellSingleQuote(argv.map(shellSingleQuote).join(' '))}; fi; exit $__clave_status`
        posixAgentCommand = `${rendered}; ${failure}`
      }
    }

    // Plain terminals belong to the user's shell, and so do agent commands
    // while that shell speaks POSIX. Selecting Nushell or Fish diverts the
    // wrapper to a shell that can parse it instead of making it a syntax
    // error. tmux receives the same resolved file and arguments.
    const userShell = getUserShell()
    const directLaunch = isWindows
      ? { file: userShell, args: shellArgs }
      : resolvePosixShellLaunch(userShell, posixAgentCommand)
    const shellName = directLaunch.file
    let spawnFile = shellName
    let spawnArgs = directLaunch.args
    let tmuxName: string | undefined

    // Adoption/relaunch rewrites the record from scratch, so carry the tab's
    // name and workspace forward — otherwise bringing a session back would
    // erase the very metadata we persisted for it.
    const previousKey =
      options?.adoptTmuxName && isValidTmuxName(options.adoptTmuxName)
        ? options.adoptTmuxName
        : options?.adoptSessionId && UUID_RE.test(options.adoptSessionId)
          ? options.adoptSessionId
          : null
    const previous = previousKey ? readSessionRecord(previousKey) : null

    const recordBase: SessionRecord = {
      adapterId: 'pty',
      transport: 'pty',
      id,
      claudeSessionId,
      piSessionId,
      cwd,
      folderName,
      displayName: previous?.displayName,
      userRenamed: previous?.userRenamed,
      claudeMode: useClaudeMode,
      antigravityMode: useAntigravityMode,
      codexMode: useCodexMode,
      piMode: usePiMode,
      opencodeMode: useOpencodeMode,
      vibeMode: useVibeMode,
      // Lane D (PRDCT-4427): the OpenCode session the terminal resumed, kept for its next Resume.
      // A fresh terminal's Clave-named session (PRDCT-4551) is on its command
      // line and the ledger alone: until it ran a turn it is no conversation
      // a move into a chat or a Resume could take up.
      // A live tmux session taken back resumes nothing: it keeps the session
      // its record held.
      opencodeSessionId: options?.opencodeMode
        ? (options.resumeSessionId ??
          (options.adoptTmuxName ? previous?.opencodeSessionId : undefined))
        : undefined,
      // The Antigravity conversation the terminal resumed (a chat moved here),
      // kept the same way across a live reattach.
      antigravitySessionId: options?.antigravityMode
        ? (options.resumeSessionId ??
          (options.adoptTmuxName ? previous?.antigravitySessionId : undefined))
        : undefined,
      // The Vibe session this start ran on; a live tmux session taken back
      // keeps the one its record held.
      vibeSessionId: useVibeMode
        ? options?.adoptTmuxName
          ? (previous?.vibeSessionId ?? vibeSessionId)
          : vibeSessionId
        : undefined,
      claudeAgentsMode: useAgentsMode,
      dangerousMode: options?.dangerousMode === true,
      model,
      // An Antigravity terminal comes back in the mode that was said, and at
      // its level; a live one taken back keeps what its record held.
      ...(useAntigravityMode
        ? {
            permissionMode: options?.permissionMode ?? previous?.permissionMode,
            permissionDefault: options?.permissionDefault ?? previous?.permissionDefault,
            effort: options?.effort ?? previous?.effort
          }
        : {}),
      // A Vibe terminal too: a tab brought back on a session Vibe never wrote
      // starts a new one, in the mode that was said, never in Vibe's default.
      ...(useVibeMode
        ? {
            permissionMode: options?.permissionMode ?? previous?.permissionMode,
            effort: options?.effort ?? previous?.effort
          }
        : {}),
      launchProfileId: launchProfile?.id,
      launchProfile: options?.launchProfile,
      piProvider,
      piThinking,
      configDir: options?.configDir,
      claudeProfileId: options?.claudeProfileId,
      claudeProfileLabel: options?.claudeProfileLabel,
      codexAccountId: options?.codexAccountId,
      codexAccountLabel: options?.codexAccountLabel,
      // The connection's name only: providerEnv is never written.
      connectionId: options?.connectionId,
      connectionLabel: options?.connectionLabel,
      // A restart on another account resumes the conversation: it keeps the
      // start the conversation had. Everything else is a new start.
      startedAt:
        options?.resumeSessionId || options?.adoptTmuxName
          ? (previous?.startedAt ?? Date.now())
          : Date.now(),
      workspaceId: previous?.workspaceId ?? options?.workspaceId,
      // The plan the agent last wrote (PRDCT-5399), kept across an adoption
      // until the transcript is read again; nothing for a tab with none.
      ...(isPlanPath(previous?.planFilePath) ? { planFilePath: previous.planFilePath } : {}),
      // The asking window is the home from now on — an adoption or a move
      // re-stamps; only a windowless spawn keeps what the record had.
      windowKey: options?.windowKey ?? previous?.windowKey,
      // What the session is the hidden half of. The caller wins (a re-spawn
      // may hang the same terminal off a different group), else what the
      // record already said, so an adoption never erases the ownership that
      // keeps the session out of the sidebar.
      link: sanitizeSessionLink(options?.link) ?? previous?.link,
      // Who opened it: the opening agent's tab, else what the record already
      // said, so a reattach, a respawn or an account switch keeps the child.
      spawnedBy: lineageOf(id, options?.spawnedBy, previous?.spawnedBy),
      // The opener, nested or not (PRDCT-4192), the same way.
      openedBy: lineageOf(id, options?.openedBy, previous?.openedBy),
      // Which work it does (PRDCT-4123), the same way: a restart's, read off
      // the record before its kill, else what the record already said.
      work: sanitizeWork(options?.work) ?? sanitizeWork(previous?.work),
      // Which projects it works on (PRDCT-5179), the same way.
      projects: sanitizeTabProjects(options?.projects) ?? sanitizeTabProjects(previous?.projects),
      // The writing style the agent was given (PRDCT-5166), by its id, so the
      // tab keeps it at every later launch. Nothing for a tab given none.
      ...(styleApplied && options?.writingStyle ? { writingStyle: options.writingStyle } : {})
    }
    let recordKey: string | null = null

    const tmuxPath = options?.tmuxMode ? detectTmux() : null
    if (tmuxPath) {
      // When adopting a survivor, reattach to its exact (validated) name;
      // otherwise derive a fresh name that doesn't clash with any live session.
      const adopt = options?.adoptTmuxName
      const candidateName =
        adopt && isValidTmuxName(adopt) ? adopt : this.uniqueTmuxName(cwd, agentModeTag(options))

      // Persist restore metadata first. If we can't track the session, fall back
      // to a plain shell spawn rather than create an untrackable tmux session.
      const sidecarOk = writeSessionRecord({ ...recordBase, tmuxName: candidateName })

      if (sidecarOk) {
        recordKey = candidateName
        tmuxName = candidateName
        const confPath = getTmuxConfigPath()
        // A server predating this fix still carries the old click-to-cancel
        // binding; strip it from the live server so the fix applies without a
        // server restart (the -f config below only takes effect on a new one).
        reconcileTmuxBindings(tmuxPath)
        reconcileTmuxEnvironment(tmuxPath)
        // `-u` forces UTF-8 client output. Electron apps are launched without a
        // UTF-8 locale (no LANG/LC_* in the GUI environment), so tmux would
        // otherwise run the client in non-UTF-8 mode and downsample every
        // multibyte glyph — box-drawing, the agent's logo, em-dashes — to `_`.
        // (Direct, non-tmux PTYs are unaffected: the agent + xterm.js are always
        // UTF-8; only tmux gates UTF-8 on the locale env.)
        const tmuxArgs: string[] = ['-u', '-L', TMUX_SOCKET]
        if (confPath) tmuxArgs.push('-f', confPath)
        // `new-session -A`: attach if the session already exists (reattach a live
        // agent after an app restart / from elsewhere), otherwise create it and
        // run the shell command. Attaching never re-runs the command. Fresh names
        // are guaranteed not to collide with a survivor, so `-A` only reattaches
        // on the explicit adoption path.
        tmuxArgs.push('new-session', '-A', '-s', tmuxName, shellName, ...directLaunch.args)
        spawnFile = tmuxPath
        spawnArgs = tmuxArgs
      }
    }

    // Plain session (tmux off or unavailable) — record it anyway, keyed by the
    // session id. The process can't outlive the app, but the record lets the
    // next launch offer to RELAUNCH the whole setup (fresh shell in the same
    // cwd; Claude resumes via claudeSessionId).
    if (!recordKey && writeSessionRecord(recordBase)) {
      recordKey = id
    }
    // A record can change keys across an adoption (plain→tmux when the global
    // toggle flipped, or tmux→plain after it was turned off) — drop the stale
    // file or the next launch would offer the same session twice.
    if (previousKey && previousKey !== recordKey) {
      deleteSessionRecord(previousKey)
    }

    const session: PtySession = {
      id,
      cwd,
      folderName,
      ptyProcess: null,
      alive: true,
      pending: {
        file: spawnFile,
        args: spawnArgs,
        cwd,
        initialCommand: options?.initialCommand,
        autoExecute: options?.autoExecute,
        configDir: options?.configDir,
        oauthToken,
        codexHome,
        providerEnv:
          options?.providerEnv && handoverEnv
            ? { ...options.providerEnv, ...handoverEnv }
            : options?.providerEnv
      }
    }
    session.startedAt = recordBase.startedAt
    if (claudeSessionId) session.claudeSessionId = claudeSessionId
    if (piSessionId) session.piSessionId = piSessionId
    if (launchProfile) session.launchProfileId = launchProfile.id
    if (model) session.model = model
    if (piProvider) session.piProvider = piProvider
    if (piThinking) session.piThinking = piThinking
    // The style the record names (PRDCT-5166), and on the same condition, so
    // the spawn's answer and the record never disagree.
    if (styleApplied && options?.writingStyle) session.writingStyle = options.writingStyle
    if (tmuxName) session.tmuxName = tmuxName
    this.sessions.set(id, session)
    return session
  }

  /** Pick a fresh tmux session name that clashes with neither an in-process
   *  session nor a live session on the tmux server. Checking the server too is
   *  essential: it stops a brand-new session from silently `-A`-attaching to a
   *  not-yet-adopted survivor of the same cwd+mode (which would hijack it). */
  private uniqueTmuxName(cwd: string, modeTag: string): string {
    const base = baseTmuxName(cwd, modeTag)
    const taken = new Set(
      Array.from(this.sessions.values())
        .map((s) => s.tmuxName)
        .filter((n): n is string => !!n)
    )
    const tmuxPath = detectTmux()
    if (tmuxPath) for (const n of liveTmuxSessions(tmuxPath)) taken.add(n)
    if (!taken.has(base)) return base
    let n = 2
    while (taken.has(`${base}-${n}`)) n++
    return `${base}-${n}`
  }

  /**
   * Register the data/exit listeners that should be wired up as soon as the
   * underlying pty.spawn() runs. Must be called BEFORE start().
   */
  attachListeners(
    id: string,
    onData: (data: string) => void,
    onExit: (exitCode: number) => void
  ): void {
    const session = this.sessions.get(id)
    if (!session) return
    session.onData = onData
    session.onExit = onExit
  }

  /**
   * Actually spawn the PTY at the renderer-measured cols/rows. Safe to call
   * once per session id; subsequent calls just resize.
   */
  start(id: string, cols: number, rows: number): void {
    const session = this.sessions.get(id)
    if (!session) return
    if (session.ptyProcess) {
      // Already started — treat as resize.
      if (session.alive) session.ptyProcess.resize(cols, rows)
      return
    }
    if (!session.pending) return
    const {
      file,
      args,
      cwd,
      initialCommand,
      autoExecute,
      configDir,
      oauthToken,
      codexHome,
      providerEnv
    } = session.pending
    session.pending = undefined

    const ptyName = isWindows ? undefined : 'xterm-256color'

    // Per-session Claude account: a config dir and/or a pasted token, set only
    // when the account carries them (see buildSpawnEnv). A tmux-backed session
    // gets the same environment: tmux seeds a new session from the creating
    // client's, which is this one. The process comes from the terminal port
    // (node-pty in this process today, a process of its own in wave 3).
    const ptyProcess = lazyTerminalPorts.terminals.spawn({
      file,
      args,
      name: ptyName,
      cols: Math.max(1, cols),
      rows: Math.max(1, rows),
      cwd,
      env: buildSpawnEnv(getLoginShellEnv(), { configDir, oauthToken, codexHome, providerEnv })
    })

    session.ptyProcess = ptyProcess

    if (session.onData) {
      ptyProcess.onData(session.onData)
    }
    ptyProcess.onExit(({ exitCode }) => {
      session.alive = false
      session.onExit?.(exitCode)
    })

    // For plain-shell mode (no claude/agy), honour an explicit initialCommand.
    if (initialCommand) {
      setTimeout(() => {
        if (session.alive && session.ptyProcess) {
          session.ptyProcess.write(autoExecute === true ? initialCommand + '\r' : initialCommand)
        }
      }, INITIAL_COMMAND_DELAY_MS)
    }
  }

  write(id: string, data: string): void {
    this.sessions.get(id)?.ptyProcess?.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const session = this.sessions.get(id)
    if (!session) return
    if (!session.ptyProcess) {
      // Not yet started — promote first resize into start().
      this.start(id, cols, rows)
      return
    }
    if (session.alive) {
      session.ptyProcess.resize(Math.max(1, cols), Math.max(1, rows))
    }
  }

  /**
   * Terminate a session.
   *
   * @param killTmuxSession when true (a user explicitly closing the session)
   *   the backing tmux session is destroyed for real. When false (the app is
   *   quitting) we only kill the local tmux *client*, which detaches and leaves
   *   the agent running in the tmux server to be reattached next launch.
   */
  kill(id: string, killTmuxSession = true): void {
    const session = this.sessions.get(id)
    if (session) {
      if (killTmuxSession) {
        // Real close: destroy the backing tmux session (if any) and the
        // session record — the tab is gone for good. On app quit we keep both
        // so the next launch can reattach (tmux) or offer a relaunch (plain).
        if (session.tmuxName) {
          const tmuxPath = detectTmux()
          if (tmuxPath) {
            execFile(tmuxPath, tmuxKillSessionArgs(TMUX_SOCKET, session.tmuxName), () => {})
          }
        }
        deleteSessionRecord(session.tmuxName ?? id)
      }
      // On a real close the session is gone for good; on app quit (tmux
      // survivor) the config must stay valid for the reattached agent. (The
      // tab's copy offers are dropped by the manager's close, which every
      // close path goes through.)
      if (killTmuxSession) lazyTerminalPorts.mcpConfig.remove(id)
      if (session.alive && session.ptyProcess) {
        session.ptyProcess.kill()
      }
      this.sessions.delete(id)
    }
  }

  /**
   * Resolved once a tmux session is really gone (or after two seconds): a
   * restart that respawns straight after a kill must not race
   * `kill-session` against its own `new-session` (ADR 0002).
   */
  async waitForTmuxSessionGone(tmuxName: string): Promise<void> {
    const tmuxPath = detectTmux()
    if (!tmuxPath) return
    for (let attempt = 0; attempt < 20; attempt++) {
      if (!liveTmuxSessions(tmuxPath).has(tmuxName)) return
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }

  /**
   * Record the tab's display name in the session's tmux sidecar so it survives
   * an app restart, a crash, or a reboot. Renames live in the renderer store,
   * which dies with the window — the sidecar is the only per-session record
   * that outlives it. Called on every rename (manual, auto-title, or reset to
   * the folder name); a no-op for sessions with no tmux sidecar to update.
   */
  /** The persisted record key for an in-memory session (tmux name or id). */
  private recordKeyForSession(id: string): string | null {
    const session = this.sessions.get(id)
    if (session) return session.tmuxName ?? id
    // An events session (a chat tab) has no PTY here, only its record, keyed
    // by its id: the renames, moves and re-stamps below reach it through that.
    return UUID_RE.test(id) && readSessionRecord(id) ? id : null
  }

  /** The record of a session this process knows, as persisted now. */
  getSessionRecord(id: string): SessionRecord | null {
    const key = this.recordKeyForSession(id)
    return key ? readSessionRecord(key) : null
  }

  /** Persist an events session's record (a chat tab). It has no process this
   *  backend owns, so nothing else writes one, and without it the tab is gone
   *  at the next launch. The restore path relaunches it with --resume, like a
   *  plain terminal record. Returns false when it could not be written. */
  writeEventSessionRecord(meta: SessionRecord): boolean {
    if (meta.tmuxName || !UUID_RE.test(meta.id)) return false
    return writeSessionRecord(meta)
  }

  /** The backing tmux session's name, or null for plain (non-tmux) tabs —
   *  which is also the answer to "who owns this tab's scrollback". */
  tmuxNameOf(id: string): string | null {
    return this.sessions.get(id)?.tmuxName ?? null
  }

  /**
   * Persist a session's name on its record. A name a rename gave is never
   * replaced by an automatic one (PRDCT-5678): a write of a name with
   * `userRenamed: false` over a record a rename named is dropped, since a
   * window that had not heard of the rename yet writes its tab's automatic
   * title back after it, and a handover's names carry the chain. A reset (no
   * name, the folder's put back) and every rename still go through. Answers
   * what became of the write: `kept` when the record holds the name now
   * (written, or already so), `dropped` when it was refused, `none` when the
   * session keeps no record (PRDCT-5678: a handover lists only what it wrote).
   */
  setSessionDisplayName(
    id: string,
    displayName: string | null,
    userRenamed: boolean
  ): 'kept' | 'dropped' | 'none' {
    const key = this.recordKeyForSession(id)
    if (!key) return 'none'
    const meta = readSessionRecord(key)
    if (!meta) return 'none'
    const next = displayName?.trim() || undefined
    if (next !== undefined && !userRenamed && meta.userRenamed === true) return 'dropped'
    if (meta.displayName === next && !!meta.userRenamed === userRenamed) return 'kept'
    writeSessionRecord({ ...meta, displayName: next, userRenamed })
    return 'kept'
  }

  /** Persist (or clear, with null) a session's attached web view in its
   *  record. Mirrors setSessionDisplayName — see SessionRecord.view. Answers
   *  whether a record was written, as setSessionWork does: false for a
   *  session that keeps none, whose page cannot be kept (PRDCT-4513). */
  setSessionViewRecord(
    id: string,
    view: {
      url: string
      title?: string
      command?: string
      cwd?: string
      ports?: readonly number[]
    } | null
  ): boolean {
    const key = this.recordKeyForSession(id)
    if (!key) return false
    const meta = readSessionRecord(key)
    if (!meta) return false
    if (!view) return writeSessionRecord({ ...meta, view: undefined })
    // PRDCT-4500: the page's extra ports, kept only as the contract allows them.
    const { ports: given, ...page } = view
    const ports = sanitizePagePorts(given)
    return writeSessionRecord({ ...meta, view: ports ? { ...page, ports } : page })
  }

  /**
   * The page of every record this machine keeps, running tab or stopped
   * (PRDCT-4500): what a window attached to this server may have carried
   * from the server's own loopback. Read and nothing more, as
   * `recordedSessionIds` reads: no pruning, no tmux, no folder created. A
   * record of no known shape, or a page that does not read as one, is skipped.
   */
  recordedPages(): { url: string; ports?: number[] }[] {
    const storage = lazyTerminalPorts.storage
    const pages: { url: string; ports?: number[] }[] = []
    let files: string[]
    try {
      files = storage.list(SESSION_RECORDS_FOLDER)
    } catch {
      return pages
    }
    for (const file of files) {
      if (!file.endsWith('.json')) continue
      let raw: unknown
      try {
        raw = readJson(storage, `${SESSION_RECORDS_FOLDER}/${file}`)
      } catch {
        continue
      }
      const view = raw && typeof raw === 'object' ? (raw as { view?: unknown }).view : undefined
      if (!view || typeof view !== 'object') continue
      const url = (view as { url?: unknown }).url
      if (typeof url !== 'string' || url === '') continue
      const ports = sanitizePagePorts((view as { ports?: unknown }).ports)
      pages.push(ports ? { url, ports } : { url })
    }
    return pages
  }

  /** Every record's work assignment, by session id, read without touching
   *  anything (PRDCT-4123): no tmux call, no pruning, no record discarded.
   *  What the server's ChangeSessionWork reads to know a role's holder and
   *  both ends of a handover, whichever of them runs. A file that does not
   *  read as a record is skipped here; pruning it is the boot listing's job
   *  (`listAdoptableSessions`), never a work change's. */
  listWorkAssignments(): { id: string; work?: WorkAssignment }[] {
    sessionRecordsDir()
    const storage = lazyTerminalPorts.storage
    const out: { id: string; work?: WorkAssignment }[] = []
    for (const file of storage.list(SESSION_RECORDS_FOLDER).filter((f) => f.endsWith('.json'))) {
      const raw = readJson(storage, `${SESSION_RECORDS_FOLDER}/${file}`)
      if (!raw || typeof raw !== 'object') continue
      const id = (raw as { id?: unknown }).id
      if (typeof id !== 'string' || !id) continue
      const work = sanitizeWork((raw as { work?: unknown }).work)
      out.push(work ? { id, work } : { id })
    }
    return out
  }

  /** Persist (or clear, with null) which work the session does in its record
   *  (PRDCT-4123): the one write behind the server's ChangeSessionWork.
   *  Mirrors setSessionViewRecord, and answers whether a record was written:
   *  false for a session that keeps none, whose work cannot be kept. */
  setSessionWork(id: string, work: WorkAssignment | null): boolean {
    const key = this.recordKeyForSession(id)
    if (!key) return false
    const meta = readSessionRecord(key)
    if (!meta) return false
    return writeSessionRecord({ ...meta, work: work ?? undefined })
  }

  /** Persist (or clear, with null) which projects the tab works on, as Jev
   *  read it (PRDCT-5179): the one write behind the server's ReadTabProjects.
   *  Mirrors setSessionWork, and answers whether a record was written. */
  setSessionProjects(id: string, projects: TabProjects | null): boolean {
    const key = this.recordKeyForSession(id)
    if (!key) return false
    const meta = readSessionRecord(key)
    if (!meta) return false
    return writeSessionRecord({ ...meta, projects: projects ?? undefined })
  }

  /** Every record as the nesting rule reads it (PRDCT-4997), read without
   *  touching anything, as `listWorkAssignments` is: no tmux call, no
   *  pruning. The tab it is nested under is its `spawnedBy` when that is a
   *  session id; a record carrying a `link` is no tab of the sidebar; an
   *  assignment `sanitizeWork` keeps is the entry that shows the tab. */
  listNestRecords(): NestRecord[] {
    sessionRecordsDir()
    const storage = lazyTerminalPorts.storage
    const out: NestRecord[] = []
    for (const file of storage.list(SESSION_RECORDS_FOLDER).filter((f) => f.endsWith('.json'))) {
      const raw = readJson(storage, `${SESSION_RECORDS_FOLDER}/${file}`)
      if (!raw || typeof raw !== 'object') continue
      const meta = raw as Partial<Record<keyof SessionRecord, unknown>>
      const id = meta.id
      if (typeof id !== 'string' || !id) continue
      const work = sanitizeWork(meta.work)
      out.push({
        id,
        under: lineageOf(id, meta.spawnedBy, undefined) ?? null,
        workspaceId: recordWorkspaceOf(meta.workspaceId, meta.cwd) ?? null,
        windowKey: typeof meta.windowKey === 'string' && meta.windowKey ? meta.windowKey : null,
        ...(meta.link ? { hidden: true } : {}),
        ...(work ? { work: { label: work.label, kind: work.kind } } : {})
      })
    }
    return out
  }

  /** Persist (or clear, with null) the tab a session is nested under, its
   *  record's `spawnedBy` (PRDCT-4997): the one write behind the server's
   *  NestSession. Mirrors setSessionWork, and answers whether a record was
   *  written: false for a session that keeps none. */
  setSessionSpawnedBy(id: string, under: string | null): boolean {
    const key = this.recordKeyForSession(id)
    if (!key) return false
    const meta = readSessionRecord(key)
    if (!meta) return false
    return writeSessionRecord({ ...meta, spawnedBy: under ?? undefined })
  }

  /** Every record as the handover rule reads it (PRDCT-5678): the nesting
   *  rule's reading (`listNestRecords`), plus the name the tab shows (its
   *  display name, else its folder name; empty when it has neither, for the
   *  host to read the live title), its opener and its whole assignment. */
  listHandoverRecords(): HandoverRecord[] {
    sessionRecordsDir()
    const storage = lazyTerminalPorts.storage
    const out: HandoverRecord[] = []
    for (const file of storage.list(SESSION_RECORDS_FOLDER).filter((f) => f.endsWith('.json'))) {
      const raw = readJson(storage, `${SESSION_RECORDS_FOLDER}/${file}`)
      if (!raw || typeof raw !== 'object') continue
      const meta = raw as Partial<Record<keyof SessionRecord, unknown>>
      const id = meta.id
      if (typeof id !== 'string' || !id) continue
      const work = sanitizeWork(meta.work)
      const text = (v: unknown): string => (typeof v === 'string' ? v : '')
      out.push({
        id,
        name: text(meta.displayName) || text(meta.folderName),
        under: lineageOf(id, meta.spawnedBy, undefined) ?? null,
        openedBy: lineageOf(id, meta.openedBy, undefined) ?? null,
        workspaceId: recordWorkspaceOf(meta.workspaceId, meta.cwd) ?? null,
        windowKey: typeof meta.windowKey === 'string' && meta.windowKey ? meta.windowKey : null,
        ...(meta.link ? { hidden: true } : {}),
        ...(work ? { work } : {})
      })
    }
    return out
  }

  /** Persist (or clear, with null) the tab that opened a session, its
   *  record's `openedBy` (PRDCT-5678): the one write behind a handover's
   *  openers. Mirrors setSessionSpawnedBy, and answers whether a record was
   *  written: false for a session that keeps none, and for an opener that is
   *  no session id or the session itself (`lineageOf`'s rule), which the
   *  record never carries. */
  setSessionOpenedBy(id: string, openedBy: string | null): boolean {
    const next = openedBy === null ? undefined : lineageOf(id, openedBy, undefined)
    if (openedBy !== null && next === undefined) return false
    const key = this.recordKeyForSession(id)
    if (!key) return false
    const meta = readSessionRecord(key)
    if (!meta) return false
    return writeSessionRecord({ ...meta, openedBy: next })
  }

  /**
   * Re-stamp a session's workspace in its persisted record (workspace removal
   * reassigns sessions; a future "move to workspace" uses the same primitive).
   * Mirrors setSessionDisplayName: renderer state dies with the window, the
   * record is what survives.
   */
  setSessionWorkspace(id: string, workspaceId: string | null): void {
    const key = this.recordKeyForSession(id)
    if (!key) return
    const meta = readSessionRecord(key)
    if (!meta) return
    const next = workspaceId ?? undefined
    if (meta.workspaceId === next) return
    writeSessionRecord({ ...meta, workspaceId: next })
  }

  /** Follow a `/clear`: Claude Code rotated to a new transcript, so the
   *  session's id — in memory and in the record — moves with it. Mirrors
   *  setSessionDisplayName: what is not in the record does not survive a
   *  restart, and a stale id would resume the pre-/clear conversation. */
  setSessionClaudeSessionId(id: string, claudeSessionId: string): void {
    if (!isValidClaudeSessionId(claudeSessionId)) return
    const session = this.sessions.get(id)
    if (session) session.claudeSessionId = claudeSessionId
    const key = this.recordKeyForSession(id)
    if (!key) return
    const meta = readSessionRecord(key)
    if (!meta || meta.claudeSessionId === claudeSessionId) return
    writeSessionRecord({ ...meta, claudeSessionId })
  }

  /** A Codex chat tab's thread, once the app-server has opened it — what the
   *  next launch resumes. Mirrors setSessionClaudeSessionId: what is not in
   *  the record does not survive a restart. */
  setSessionCodexThreadId(id: string, threadId: string): void {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(threadId)) return
    const key = this.recordKeyForSession(id)
    if (!key) return
    const meta = readSessionRecord(key)
    if (!meta || meta.codexThreadId === threadId) return
    writeSessionRecord({ ...meta, codexThreadId: threadId })
  }

  /** Lane D (PRDCT-4427): the OpenCode session an OpenCode chat tab resumes,
   *  from its `session_meta`. Mirrors setSessionCodexThreadId. */
  setSessionOpencodeSessionId(id: string, sessionId: string): void {
    if (!OPENCODE_SESSION_ID_RE.test(sessionId)) return
    const key = this.recordKeyForSession(id)
    if (!key) return
    const meta = readSessionRecord(key)
    if (!meta || meta.opencodeSessionId === sessionId) return
    writeSessionRecord({ ...meta, opencodeSessionId: sessionId })
  }

  /** The conversation an Antigravity chat tab resumes, from its
   *  `session_meta`. Mirrors setSessionOpencodeSessionId. */
  setSessionAntigravitySessionId(id: string, sessionId: string): void {
    if (!isValidClaudeSessionId(sessionId)) return
    const key = this.recordKeyForSession(id)
    if (!key) return
    const meta = readSessionRecord(key)
    if (!meta || meta.antigravitySessionId === sessionId) return
    writeSessionRecord({ ...meta, antigravitySessionId: sessionId })
  }

  /** PRDCT-4540: what the tab's process reported of its connection, on its
   *  record (`clave_list` reads the record): the provider it went to off
   *  the connection, or null back on it. True when the record changed. */
  setSessionConnectionLeft(id: string, provider: string | null): boolean {
    const key = this.recordKeyForSession(id)
    if (!key) return false
    const meta = readSessionRecord(key)
    if (!meta || !meta.connectionId) return false
    if ((meta.connectionLeftFor ?? null) === provider) return false
    const next: SessionRecord = { ...meta }
    if (provider === null) delete next.connectionLeftFor
    else next.connectionLeftFor = provider
    writeSessionRecord(next)
    return true
  }

  /** PRDCT-5399: the limit report its CLI made, on the tab's record, or null
   *  once the account served a turn again. Written BEFORE the windows are
   *  told, so the next read of the record agrees with what they heard. True
   *  when the record changed. */
  setSessionLimitReported(id: string, report: LimitReport | null): boolean {
    const key = this.recordKeyForSession(id)
    if (!key) return false
    const meta = readSessionRecord(key)
    if (!meta) return false
    const kept = report ? (sanitizeLimitReport(report) ?? null) : null
    if (sameReport(meta.limitReported ?? null, kept)) return false
    const next: SessionRecord = { ...meta }
    if (kept === null) delete next.limitReported
    else next.limitReported = kept
    writeSessionRecord(next)
    return true
  }

  /** PRDCT-5399: the plan the tab's agent wrote, on its record, the same way:
   *  written before the windows are told. True when the record changed. */
  setSessionPlanFile(id: string, planPath: string): boolean {
    if (!isPlanPath(planPath)) return false
    const key = this.recordKeyForSession(id)
    if (!key) return false
    const meta = readSessionRecord(key)
    if (!meta || meta.planFilePath === planPath) return false
    writeSessionRecord({ ...meta, planFilePath: planPath })
    return true
  }

  /** The session a Vibe chat tab resumes, from its `session_meta`: the id a
   *  Vibe terminal resumes too. Mirrors setSessionAntigravitySessionId. */
  setSessionVibeSessionId(id: string, sessionId: string): void {
    if (!isValidClaudeSessionId(sessionId)) return
    const key = this.recordKeyForSession(id)
    if (!key) return
    const meta = readSessionRecord(key)
    if (!meta || meta.vibeSessionId === sessionId) return
    writeSessionRecord({ ...meta, vibeSessionId: sessionId })
  }

  /** What the chat is running on now, as the provider last acknowledged it
   *  (PRDCT-4191): the model of a `session_meta`, the mode of a
   *  `permission_mode`, the effort of an `effort` event. Mirrors
   *  setSessionCodexThreadId: the record is what a Resume reads, and until
   *  now it held the launch's values only, so a chat moved to another mode
   *  came back in the one it started in. A key set to null is dropped
   *  (the provider says the model runs at no effort). Nothing is written
   *  when nothing changes. */
  setSessionRuntime(
    id: string,
    patch: { model?: string; permissionMode?: string | null; effort?: string | null }
  ): void {
    const key = this.recordKeyForSession(id)
    if (!key) return
    const meta = readSessionRecord(key)
    if (!meta) return
    const next: SessionRecord = { ...meta }
    // The shape a launch accepts (`isValidModelName`): OpenCode and Pi report
    // `provider/model`, and a Resume relaunches on it (PRDCT-4427).
    if (patch.model !== undefined && isValidModelName(patch.model)) next.model = patch.model
    if (patch.permissionMode === null) delete next.permissionMode
    else if (patch.permissionMode !== undefined && isRecordedMode(patch.permissionMode))
      next.permissionMode = patch.permissionMode
    if (patch.effort === null) delete next.effort
    else if (patch.effort !== undefined && /^[a-z][a-z0-9_-]{0,31}$/.test(patch.effort))
      next.effort = patch.effort
    if (
      next.model === meta.model &&
      next.permissionMode === meta.permissionMode &&
      next.effort === meta.effort
    )
      return
    writeSessionRecord(next)
  }

  /** Re-home a record to another window WITHOUT touching the process — used
   *  when a closing window hands a non-tmux session (whose pty dies with the
   *  window) to the primary, so the next boot offers it there. */
  setSessionWindowKey(id: string, windowKey: string): void {
    const key = this.recordKeyForSession(id)
    if (!key) return
    const meta = readSessionRecord(key)
    if (!meta || meta.windowKey === windowKey) return
    writeSessionRecord({ ...meta, windowKey })
  }

  /**
   * Reconcile session records with the live tmux server and return the
   * sessions that survived a previous run. Each is flagged `live`:
   *   - `live: true`  → the tmux session is still running (app quit/reopen, no
   *     reboot). The caller reattaches to the live process silently — the
   *     session was never disrupted.
   *   - `live: false` → the process is gone: a plain record (its PTY died with
   *     the app), or a tmux record whose server a shutdown/reboot killed. The
   *     caller RELAUNCHES it — fresh spawn in the same cwd, Claude resuming
   *     via claudeSessionId — behind the launch restore prompt.
   *
   * We deliberately do NOT kill live sessions that lack a record: the `clave`
   * socket is user-attachable (the settings panel advertises `tmux -L clave
   * attach`), so a name prefix isn't proof of ownership. Because every
   * Clave-created session is written a record before it is spawned, our own
   * sessions are always tracked. Records are pruned only when malformed or
   * when their cwd no longer exists (un-restorable) — so they can't
   * accumulate across reboots.
   */
  listAdoptableSessions(): SessionRecord[] {
    const tmuxPath = detectTmux()
    const live = tmuxPath ? liveTmuxSessions(tmuxPath) : new Set<string>()
    const adoptedTmuxNames = new Set(
      Array.from(this.sessions.values())
        .map((s) => s.tmuxName)
        .filter((n): n is string => !!n)
    )
    const adoptedIds = new Set(this.sessions.keys())

    sessionRecordsDir()
    const storage = lazyTerminalPorts.storage
    const files = storage.list(SESSION_RECORDS_FOLDER).filter((f) => f.endsWith('.json'))

    const adoptable: SessionRecord[] = []
    for (const file of files) {
      const raw = readJson(storage, `${SESSION_RECORDS_FOLDER}/${file}`)
      const meta: SessionRecord | null =
        raw && typeof raw === 'object'
          ? withValidReport(
              withValidProjects(
                withValidWork(withValidView(migrateSessionAdapterRecord(raw as SessionRecord)))
              )
            )
          : null
      if (meta && meta.antigravityMode === undefined) {
        // Legacy records (written before the Antigravity switch) carry the old
        // `antigravityMode`'s predecessor key. Map it forward so a survivor of the
        // retired Gemini CLI re-spawns as Antigravity (`agy`) on adoption.
        meta.antigravityMode = (meta as { geminiMode?: boolean }).geminiMode ?? false
      }
      if (meta) {
        // A record older than one of the modes says nothing of it, which
        // means off. Spelled out here, where every listing passes, because a
        // listing that crosses the wire (the server's, attached or separate)
        // is refused whole by the contract for one record missing a mode:
        // the restore then brought back nothing at all (PRDCT-3527, a
        // pre-Pi record carried over by the migration).
        meta.claudeMode ??= true // absent always meant Claude (`claudeMode !== false`)
        meta.codexMode ??= false
        meta.piMode ??= false
        meta.opencodeMode ??= false
        meta.vibeMode ??= false
        meta.claudeAgentsMode ??= false
        meta.dangerousMode ??= false
      }
      // Malformed record → prune the file. Valid shapes: tmux-backed (valid
      // tmux name) or plain (no tmuxName, uuid session id).
      const validShape =
        meta &&
        (meta.tmuxName ? isValidTmuxName(meta.tmuxName) : !!meta.id && UUID_RE.test(meta.id))
      if (!meta || !validShape) {
        try {
          storage.remove(`${SESSION_RECORDS_FOLDER}/${file}`)
        } catch {
          /* ignore */
        }
        continue
      }
      const isLive = !!meta.tmuxName && live.has(meta.tmuxName)
      if (!isLive && !fs.existsSync(meta.cwd)) {
        // The working directory is gone — the session can't be relaunched, so
        // its record is dead weight. Prune it.
        deleteSessionRecord(recordKeyOf(meta))
        continue
      }
      const alreadyAdopted = meta.tmuxName
        ? adoptedTmuxNames.has(meta.tmuxName)
        : adoptedIds.has(meta.id)
      if (!alreadyAdopted) {
        adoptable.push({
          ...meta,
          // The legacy inference, implemented once (`recordWorkspaceOf`).
          workspaceId: recordWorkspaceOf(meta.workspaceId, meta.cwd),
          live: isLive
        })
      }
    }

    return adoptable
  }

  /**
   * The ids of the sessions this machine keeps a record of, read and nothing
   * more (PRDCT-4448): the write ledger's first activation seeds them, the
   * sessions that predate identified writes. Unlike `listAdoptableSessions`
   * it prunes nothing, asks tmux nothing, checks no working directory and
   * creates no folder: a malformed record, or one whose folder is gone, stays
   * for the adoption to judge. A record of no known shape is not named.
   */
  recordedSessionIds(): string[] {
    const storage = lazyTerminalPorts.storage
    const ids: string[] = []
    let files: string[]
    try {
      files = storage.list(SESSION_RECORDS_FOLDER)
    } catch {
      return ids
    }
    for (const file of files) {
      if (!file.endsWith('.json')) continue
      let raw: unknown
      try {
        raw = readJson(storage, `${SESSION_RECORDS_FOLDER}/${file}`)
      } catch {
        continue
      }
      if (!raw || typeof raw !== 'object') continue
      const meta = raw as { id?: unknown; tmuxName?: unknown }
      if (typeof meta.id !== 'string' || meta.id === '') continue
      // The adoption's own rule: tmux-backed with a valid name, or plain with a uuid id.
      const validShape = meta.tmuxName
        ? typeof meta.tmuxName === 'string' && isValidTmuxName(meta.tmuxName)
        : UUID_RE.test(meta.id)
      if (validShape) ids.push(meta.id)
    }
    return ids
  }

  /** Destroy a surviving session the user chose not to bring back: kill the
   *  backing tmux session when there is one, then drop the record. */
  discardSessionRecord(key: string): void {
    if (!isValidRecordKey(key)) return
    if (isValidTmuxName(key)) {
      const tmuxPath = detectTmux()
      if (tmuxPath) {
        execFile(tmuxPath, tmuxKillSessionArgs(TMUX_SOCKET, key), () => {})
      }
    }
    deleteSessionRecord(key)
  }

  getSession(id: string): PtySession | undefined {
    return this.sessions.get(id)
  }

  getAllSessions(): { id: string; cwd: string; folderName: string; alive: boolean }[] {
    return Array.from(this.sessions.values()).map((s) => ({
      id: s.id,
      cwd: s.cwd,
      folderName: s.folderName,
      alive: s.alive
    }))
  }

  /**
   * Kill every session. Used on app quit: tmux-backed sessions are only
   * detached (not destroyed) so the agents survive until the next launch.
   */
  killAll(): void {
    for (const [id] of this.sessions) {
      this.kill(id, false)
    }
  }
}

// Re-export the default constants so existing imports remain valid.
export { DEFAULT_TERMINAL_COLS, DEFAULT_TERMINAL_ROWS }

export const ptyBackend = new PtyBackend()
