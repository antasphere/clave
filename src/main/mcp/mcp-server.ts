import { linkedDocuments } from '../linked-documents/runtime'
import { claudeConnection, codexConnection, poolAccountOf } from '../../shared/connection'
import { linkedOpenSchema, linkedUpdateSchema } from '../../shared/linked-documents'
import * as http from 'http'
import * as path from 'path'
import * as fs from 'fs'
import { createHash, timingSafeEqual } from 'crypto'
import { app, Notification } from 'electron'
import { TEST_NO_ACTIVATE } from '../test-mode'
import { z } from 'zod'
import { serverConnectionRegistry } from '../ipc-handlers/server-handlers'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { callRenderer, callRendererAll, requestView } from './mcp-bridge'
import { windowRegistry } from '../window-registry'
import { focusedOrPrimaryWindow, bringForward } from '../window-routing'
import { workspaceManager } from '../workspace-manager'
import { windowWorkspaces, initialWindowWorkspace } from '../window-workspaces'
import { moveSessionsToWindow, awaitRehomed } from '../ipc-handlers/window-handlers'
import { sidebarLayouts, sidebarTransport } from '../sidebar-layouts'
import { ptyManager } from '../pty-manager'
import { captureMessage, captureTabClosed, captureTabSpawn } from '../exchange-capture/service'
import { launchProfileManager } from '../launch-profile-manager'
import {
  BUILT_IN_LAUNCH_PROFILES,
  type LaunchProfile,
  type LauncherFamily
} from '../../shared/agent-launch'
import {
  DANGEROUS_MODE_FAMILIES,
  STYLE_ARGUMENT_DESCRIPTION,
  STYLE_ARGUMENT_MAX,
  chatDefaultFor,
  withOpenChat
} from '../../shared/open-session-modes'
import { getLaunchSettings } from '../launch-settings'
import { getPreference } from '../ipc-handlers/clave-file-handlers'
import { childrenOf, forgetLineage, initLineage, parentOf, setParent } from '../sessions/lineage'
import { publishOrSend } from '../server/session-events'
import { sessionWindows } from '../sessions/windows'
import { shellSidebarClient } from './shell-sidebar'
import { usageSummaryOf, usageSummaryForModel } from '../../shared/usage-summary'
import type { PinnedBlueprint } from '../../shared/pinned-blueprint'
import { isExhausted, type AccountUsageSummary } from '../../shared/account-pool'
import { claudeAccountsManager } from '../claude-accounts'
import { codexAccountsManager } from '../codex-accounts'
import { usageManager, type UsageError, type UsageLimits } from '../usage-manager'
import { codexUsageManager } from '../codex-usage'
import { NOT_SERVED, type ServedShell, serveCommand } from './served-tools'
import { serverClient } from './server-client'
import {
  OPEN_ARTEFACT_DESCRIPTION_DESKTOP,
  OPEN_ARTEFACT_TOOL,
  openArtefactSchema,
  openedAnswer,
  sidePanelRefusal
} from './artefact-tool'
import { type RoutineMachine, registerRoutineTools } from './routine-tools'
import {
  historyWithServers,
  hostRecords,
  restampSessionLaunch
} from '../session-history/host-reads'
import type { SessionRecord as SessionRecordWire } from '@clave/contract/sessions'
import { listConversations, openResumed, type HistoryLookups } from './conversation-history'
import { EFFORT_PATTERN, SPAWN_PERMISSION_MODES } from '../../shared/runtime-choices'
import {
  BOOT_DECISION_WAIT_MS,
  getClaveServerEndpoint,
  whenClaveServerBootSettled
} from '../server/endpoint'
import type { AgentTokenOwner } from '@clave/contract/agent-tools'
import { shouldBindAttachedSession } from './attached-binding'
import {
  loadOrCreateServerState,
  saveServerState,
  setMcpRuntime,
  getMcpRuntime,
  resolveSessionByToken,
  rebuildSessionTokens,
  countStaleSessionConfigs
} from './mcp-runtime'
import {
  createRequest,
  getRequest,
  waitForOutcome,
  type SecretAction,
  type SecretRequest
} from '../secret-request-manager'
import { createOffer } from '../copy-offer-manager'
import { rememberedSpawnModel } from '../sessions/spawn-model'
import * as os from 'os'
import { agentUpdateManager } from '../agent-updates'
import { providerModels } from '../provider-models'
import { modelsCatalog } from '../models-catalog'
import { piOwnDefault, providerConnectionsForListing } from '../provider-injection-spawn'
import { providerConnectionsManager } from '../provider-connections'
import { servedAccountOf } from './provider-launch-listing'
import { CLAUDE_MODELS } from '../../shared/claude-models'
import { HARNESSES, type HarnessId } from '../../shared/harness'
import { accountPoolsOf, poolsOf, type LaunchModel } from '../../shared/launch-options'
import {
  INPUT_RESULT_DESCRIPTION,
  INPUT_SET_DESCRIPTION,
  REQUEST_INPUT_DESCRIPTION,
  inputResultPayload,
  inputResultSchema,
  inputSetSchema,
  pollResult,
  requestInputSchema,
  setRefusal,
  toHostedInput,
  type InputSetArgs,
  type RequestInputArgs
} from './request-input'
import { antigravityLaunchModels } from '../../shared/antigravity'
import { ANTIGRAVITY_LISTING_BUDGET_MS, withinBudget } from '../../shared/within-budget'
import {
  ATTACH_SESSION_ARGS,
  ATTACH_SESSION_DESCRIPTION,
  ATTACH_SESSION_TOOL
} from '../../shared/nest-tools'
import {
  HANDOVER_ARG_DESCRIPTION,
  HAND_OVER_DESCRIPTION,
  HAND_OVER_TO_DESCRIPTION,
  SET_WORK_DESCRIPTION,
  handoverOpenRefusal
} from '../../shared/handover-tools'

const MCP_PATH = '/mcp'

// MCP server instructions are TRUNCATED BY THE HOST at ~2048 characters: whatever
// sits past that is invisible to every agent, with no error and no symptom. Measured
// 2026-09-08, when this block ran to 4242 chars and half the tools were unreachable.
// KEEP THIS STRING UNDER 2000 CHARACTERS, and put the tool an agent must not miss
// near the top. Anything longer belongs in a tool description, not here.
const INSTRUCTIONS = `You run inside Clave, which runs agent sessions as tabs in sidebar groups; you are one of them. Tabs and groups belong to a WORKSPACE (a root folder) and to the WINDOW they were opened in; address a tab by id or name. What you open lands in your window unless you pass window or workspace. Pass "mine" as a sessionId or groupId to mean your own.

Reach for a clave_* tool when:
- the user will REVIEW or EDIT something you drafted (a document, a plan, an email) -> clave_open_side_panel opens it beside your tab ("the panel"); clave_side_panel reads it back; you send an email yourself, never from the panel.
- to SHOW an HTML page or deck -> clave_open_artefact: a folder with index.html, opened ONCE; it reloads itself and keeps a version per turn.
- they only need to READ a file -> clave_open_file (a tab).
- a live page belongs to a group or a tab -> clave_set_group_view / clave_set_session_view.
- work could run in parallel -> clave_open_session (an agent or terminal, any folder, prompt, model; handover: "mine" opens your successor) or clave_add_group_terminal (a saved command). clave_launch_group starts a pinned .clave template.
- a PAST conversation ("reopen it") -> clave_history lists them; clave_open_session with resume: <id> reopens one.
- a secret -> clave_request_secret; any question or value -> clave_request_input, a form in the chat that outlives your turn: ask, end the turn; answers go in via clave_input_set. Never ask in prose or with your own question tool.
- the user must copy something -> clave_offer_copy.
- long work done -> clave_notify.
- a job on a schedule -> clave_routine_create, never cron or launchd.
- tabs must talk -> clave_send_to_session ("parent" reports back to the tab that opened yours; your own id logs a checkpoint) and clave_read_session (recent output).

Also: clave_list, clave_create_group, clave_move_session, clave_rename, clave_focus, clave_close_session, clave_open_window, clave_switch_workspace. Pi tabs can be messaged and read only.`

let httpServer: http.Server | null = null
let serverToken: string | null = null

/**
 * Authenticate a request and, crucially, DERIVE the caller's tab identity from
 * the presented token — never from a client-supplied header. A per-session
 * token maps to exactly one tab (that tab can't forge another's identity); the
 * shared discovery token authenticates but stays anonymous (no tab identity,
 * so the identity-gated tools refuse it).
 */
async function authenticate(
  authHeader: string | undefined
): Promise<{ ok: boolean; callerSessionId?: string }> {
  if (!authHeader?.startsWith('Bearer ')) return { ok: false }
  const presented = authHeader.slice('Bearer '.length)
  const sessionId = resolveSessionByToken(presented)
  if (sessionId) return { ok: true, callerSessionId: sessionId }
  // Attached, the token may be one the standalone server minted for a session
  // it started: main minted nothing for it, so its own map misses. Ask the
  // server whose session it is and in which window, bind that session to the
  // window so the tools route to it, and let the request in as that tab
  // (wave 4, lane C). Asked every time, cached nowhere: the server stays the
  // authority on a session that ended.
  const owner = await resolveAttachedToken(presented)
  if (owner) {
    bindAttachedSession(owner)
    return { ok: true, callerSessionId: owner.sessionId }
  }
  if (serverToken) {
    // Hash both sides so timingSafeEqual gets equal-length buffers.
    const a = createHash('sha256').update(presented).digest()
    const b = createHash('sha256').update(serverToken).digest()
    if (timingSafeEqual(a, b)) return { ok: true }
  }
  return { ok: false }
}

/** The session a token belongs to, asked of an ATTACHED server only; null
 *  in-process (main resolves its own) and on any failure (an unknown token
 *  is `AgentTokenUnknown`, a server away is unreachable, both mean "not ours"). */
async function resolveAttachedToken(token: string): Promise<AgentTokenOwner | null> {
  if (getClaveServerEndpoint()?.mode !== 'attached') return null
  try {
    const api = await serverClient.api()
    return await api.agentTools.resolveToken(token)
  } catch {
    return null
  }
}

/** Reconcile main's binding of an attached server's session to the window the
 *  SERVER says it lives in, so the tool routing (`resolveCommandWindow`)
 *  finds it the way it finds an in-process session. Done on every
 *  authenticated tool call: a move re-homes the session to another window on
 *  the server, and main must follow or the tools keep routing to the window
 *  the tab left (round-1 verifier F1). `bindSession` overwrites, so a re-bind
 *  is cheap; a window main does not know is left as it is. */
function bindAttachedSession(owner: AgentTokenOwner): void {
  if (!owner.windowKey) return
  const win = windowRegistry.getWindowByKey(owner.windowKey)
  if (!win) return
  const current = windowRegistry.getWindowForSession(owner.sessionId)
  if (shouldBindAttachedSession(current ? current.id : null, win.id))
    windowRegistry.bindSession(owner.sessionId, win.id)
}

/**
 * Tell an ATTACHED server where Clave's agent tools answer: a Claude session
 * the server starts is then given this shell's MCP address in its
 * `--mcp-config` (wave 4, lane C, PRDCT-3376). A no-op in-process, where main
 * writes its own configs. It waits for the MCP server to be listening, since
 * the boot that names the attached endpoint and the MCP server's start run
 * side by side; a server that never answers leaves the sessions without the
 * flag rather than hanging the boot.
 */
export async function announceAgentToolsToServer(): Promise<void> {
  if (getClaveServerEndpoint()?.mode !== 'attached') return
  const deadline = Date.now() + 10_000
  let runtime = getMcpRuntime()
  while (!runtime && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200))
    runtime = getMcpRuntime()
  }
  if (!runtime) return
  try {
    const api = await serverClient.api()
    await api.agentTools.announce(runtime.url)
  } catch (err) {
    console.error('[mcp] could not announce the agent tools to the server', err)
  }
}

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')))
      } catch (err) {
        reject(err as Error)
      }
    })
    req.on('error', reject)
  })
}

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Commands whose SUBJECT is an existing session — they must run in the window
 *  hosting that session (its renderer holds the tab). §3.8 rule 1. */
const SUBJECT_SESSION_COMMANDS = new Set([
  'sendToSession',
  'readSession',
  'resumeSession',
  'closeSession',
  'focus',
  'rename',
  'moveSession',
  'setSessionView',
  'switchAccount',
  'setWork',
  'attachSession'
])

/** A workspace ref (id or name) → its id, main-side (the registry is global). */
function resolveWorkspaceIdMain(ref: string): string | null {
  const ws = workspaceManager.getWorkspaces()
  return (
    ws.find((w) => w.id === ref)?.id ??
    ws.find((w) => w.name === ref)?.id ??
    ws.find((w) => w.name.toLowerCase() === ref.toLowerCase())?.id ??
    null
  )
}

/** Find the one window whose renderer store holds a session named/ided `ref`.
 *  Names can collide across windows the same way they can within one, so the
 *  resolve verb returns qualified candidates and this rejects an ambiguous
 *  ref rather than guessing (the same contract the in-window resolver uses). */
async function windowForSessionRef(ref: string): Promise<BrowserWindowLike | null> {
  const replies = await callRendererAll<{ found: boolean; sessionId?: string; name?: string }>(
    'resolveSessionRef',
    { ref }
  )
  const hits = replies
    .filter((r) => r.ok && r.result?.found)
    .map((r) => ({ windowId: r.windowId, sessionId: r.result!.sessionId!, name: r.result!.name! }))
  if (hits.length === 0) return null
  if (hits.length > 1) {
    throw new Error(
      `Session "${ref}" is ambiguous across windows — use a session id. Candidates: ${hits
        .map((h) => `${h.name} (${h.sessionId})`)
        .join(', ')}`
    )
  }
  return windowRegistry.getWindow(hits[0].windowId)
}

type BrowserWindowLike = ReturnType<typeof windowRegistry.getWindow>

/** The `window` tool argument → a live window, or null when absent. An
 *  unknown id is an error, never a silent fallback to another window. */
function resolveWindowArg(arg: unknown, callerSessionId: string | undefined): BrowserWindowLike {
  if (arg === undefined || arg === null) return null
  if (arg === 'mine') {
    const own = callerSessionId ? windowRegistry.getWindowForSession(callerSessionId) : null
    if (!own)
      throw new Error('window "mine" needs a calling tab — this request has no tab identity')
    return own
  }
  const id = typeof arg === 'number' ? arg : Number(arg)
  const win = Number.isInteger(id) ? windowRegistry.getWindow(id) : null
  if (!win)
    throw new Error(`No open Clave window with id ${String(arg)} — clave_list shows the windows`)
  return win
}

/** Resolve which window's renderer executes a command, BEFORE dispatch. */
async function resolveCommandWindow(
  command: string,
  payload: Record<string, unknown> | null,
  callerSessionId: string | undefined
): Promise<BrowserWindowLike> {
  const p = payload ?? {}
  // Rule 1 — the command's subject is a session.
  if (SUBJECT_SESSION_COMMANDS.has(command) && typeof p.sessionId === 'string') {
    const ref = p.sessionId
    const subjectId = ref === 'mine' ? callerSessionId : ref
    if (subjectId && UUID_RE.test(subjectId)) {
      const bySession = windowRegistry.getWindowForSession(subjectId)
      if (bySession) return bySession
    }
    // A NAME (not a UUID, not mine/parent) may be hosted in another window —
    // resolve it across the partitioned stores rather than erroring in the
    // caller's window (a real cross-workspace workflow: tabs message by name).
    if (ref !== 'mine' && ref !== 'parent' && !(subjectId && UUID_RE.test(subjectId))) {
      const byRef = await windowForSessionRef(ref)
      if (byRef) return byRef
    }
    // 'parent' / 'mine' / an unresolved ref fall to the caller's window (rule 3).
  }
  // Rule 2 — an explicit `window` argument: a window id from clave_list, or
  // "mine" for the caller's own. Any window may open work in any workspace,
  // so the workspace argument never picks a window.
  const named = resolveWindowArg(p.window, callerSessionId)
  if (named) return named
  // Rule 3 — the caller's own hosting window.
  if (callerSessionId) {
    const callerWin = windowRegistry.getWindowForSession(callerSessionId)
    if (callerWin) return callerWin
  }
  // Rule 4 — windowless caller: focused, else primary.
  return focusedOrPrimaryWindow()
}

/** Deduplicate a list of objects by their `id`, keeping the first seen. */
function dedupeById<T extends { id?: unknown }>(items: T[]): T[] {
  const seen = new Set<unknown>()
  const out: T[] = []
  for (const item of items) {
    const id = item?.id
    if (typeof id === 'string') {
      if (seen.has(id)) continue
      seen.add(id)
    }
    out.push(item)
  }
  return out
}

/** `clave_list`: dispatch to every window and merge. Each window reports its
 *  own tabs and groups (a tab lives in exactly one window), so the arrays
 *  concatenate; a dedupe by id keeps "every live session exactly once" true
 *  even during the brief moment a move leaves a session in two stores. Every
 *  session and group is annotated with the window it lives in, and the
 *  listing carries the windows themselves. The per-window scalars
 *  (workspaces, active, focused, caller) come from the caller's own window
 *  — for a windowless caller, the focused or primary one. The scope
 *  "active" is the CALLER's window's workspace, resolved here so every
 *  window filters on the same id. */
async function aggregateList(
  payload: Record<string, unknown>,
  callerSessionId: string | undefined
): Promise<unknown> {
  const callerWin =
    (callerSessionId ? windowRegistry.getWindowForSession(callerSessionId) : null) ??
    focusedOrPrimaryWindow()
  const scope = typeof payload.workspace === 'string' ? payload.workspace : 'all'
  const scoped =
    scope === 'active'
      ? {
          ...payload,
          workspace: (callerWin && windowRegistry.getWorkspaceForWindow(callerWin.id)) ?? 'all'
        }
      : payload
  const replies = await callRendererAll<Record<string, unknown>>('list', scoped)
  const ok = replies
    .filter((r) => r.ok && r.result)
    .map((r) => ({ windowId: r.windowId, r: r.result! }))
  if (ok.length === 0) {
    const firstErr = replies.find((r) => !r.ok)?.error
    throw new Error(firstErr ?? 'Clave window not available')
  }
  const base = (callerWin ? ok.find((o) => o.windowId === callerWin.id)?.r : undefined) ?? ok[0].r
  const arr = (
    o: { windowId: number; r: Record<string, unknown> },
    k: string
  ): { id?: unknown }[] =>
    Array.isArray(o.r[k])
      ? (o.r[k] as { id?: unknown }[]).map((x) => ({ ...x, windowId: o.windowId }))
      : []
  return {
    ...base,
    windows: windowsListing(callerWin),
    callerWindowId: callerWin?.id ?? null,
    sessions: dedupeById(ok.flatMap((o) => arr(o, 'sessions'))),
    groups: dedupeById(ok.flatMap((o) => arr(o, 'groups'))),
    // Pins are per workspace and global: every window holds the same list.
    pinnedGroups: dedupeById(
      ok.flatMap((o) =>
        Array.isArray(o.r.pinnedGroups) ? (o.r.pinnedGroups as { id?: unknown }[]) : []
      )
    )
  }
}

/** What an agent reads when the boot has not decided within its ceiling. */
export const SERVER_STILL_STARTING_MESSAGE = `Clave's server has not finished starting after ${BOOT_DECISION_WAIT_MS / 1000} seconds: try again in a moment.`

/** The `windows` block of `clave_list`: every live window with its workspace,
 *  which is primary, which is focused and which is the caller's. */
function windowsListing(callerWin: BrowserWindowLike): unknown[] {
  return windowRegistry.listWindows().map((w) => {
    const identity = windowRegistry.identityOf(w.id)
    const ws = identity?.workspaceId ?? null
    return {
      id: w.id,
      workspaceId: ws,
      workspaceName: ws
        ? (workspaceManager.getWorkspaces().find((x) => x.id === ws)?.name ?? null)
        : null,
      isPrimary: identity?.isPrimary ?? false,
      focused:
        !!windowRegistry.resolveTargetWindow({}) &&
        windowRegistry.resolveTargetWindow({})?.id === w.id,
      mine: !!callerWin && callerWin.id === w.id
    }
  })
}

/** An account's last usage read as the pool reads it (`shared/usage-summary.ts`). */
const summaryOf = (read: UsageLimits | UsageError | undefined): AccountUsageSummary | undefined =>
  read && 'windows' in read ? usageSummaryOf(read) : undefined

/** Whether an account's last usage read says it is about to stop: the
 *  tightest window critical, or about five percent left (the pool's rule);
 *  an unknown read is not exhaustion. */
function exhaustedFrom(
  read: UsageLimits | UsageError | undefined,
  context?: { model?: string }
): boolean {
  const summary = summaryOf(read)
  return isExhausted(context ? usageSummaryForModel(summary, context.model) : summary)
}

// ── Wave 7, lane A: what a machine can launch, for clave_launch_options (PRDCT-4485) ──

/** The launch profiles of a family as rows: the built-ins, then the person's. */
function launchProfileRowsOf(family: LauncherFamily): LaunchProfile[] {
  return [
    ...BUILT_IN_LAUNCH_PROFILES,
    ...launchProfileManager.getPreferences().customProfiles
  ].filter((profile) => profile.family === family)
}

/** The models the launcher offers on a harness's row (`SessionLauncher.tsx`'s
 *  `modelsFor`), read on this Mac: Claude's from the table, Codex's from its
 *  adapter (unavailable when the list fails or is empty). Pi's and OpenCode's
 *  are the served road's own (`provider-launch-listing.ts`, over the shell's
 *  `catalog` and stored connections); any other harness, none. */
async function macModels(harness: HarnessId): Promise<readonly LaunchModel[] | 'unavailable'> {
  if (harness === 'claude')
    return CLAUDE_MODELS.map((model) => ({
      id: model.id,
      label: model.name,
      family: model.alias.charAt(0).toUpperCase() + model.alias.slice(1)
    }))
  if (harness === 'codex') {
    const models = await providerModels('codex-chat', os.homedir()).catch(() => [])
    return models.length > 0
      ? models.map((model) => ({ id: model.id, label: model.label, family: model.label }))
      : 'unavailable'
  }
  if (harness === 'antigravity') {
    const models = await withinBudget(
      providerModels('antigravity-chat', os.homedir()),
      ANTIGRAVITY_LISTING_BUDGET_MS,
      []
    )
    return models.length > 0 ? antigravityLaunchModels(models) : 'unavailable'
  }
  return []
}

/** The harness table's names, for the tools' descriptions (PRDCT-4485):
 *  every one, and the ones that have a chat view, take a model, start
 *  without approvals, run on a connection pool. With `ids`, each name carries
 *  the `mode` an agent passes: "Claude Code (claude)". */
function harnessNames(
  pick: (harness: (typeof HARNESSES)[number]) => boolean,
  conjunction: 'and' | 'or',
  ids = false
): string {
  const names = HARNESSES.filter(pick).map((h) => (ids ? `${h.name} (${h.id})` : h.name))
  return names.length > 1
    ? `${names.slice(0, -1).join(', ')} ${conjunction} ${names[names.length - 1]}`
    : (names[0] ?? 'none')
}
const ALL_HARNESS_NAMES = harnessNames(() => true, 'or')
const CHAT_VIEW_NAMES = harnessNames((h) => h.chatAdapterId !== null, 'and')
const CHAT_VIEW_MODES = harnessNames((h) => h.chatAdapterId !== null, 'and', true)
const MODEL_TAKING_MODES = harnessNames((h) => h.takesModel, 'and', true)
// The account pools: the harnesses whose running tab moves to another
// connection (a Pi or OpenCode tab's move is lane D's restart road).
const POOLED_HARNESS_NAMES = harnessNames((h) => accountPoolsOf(h).length > 0, 'and')
// Every harness with a pool takes an account on open and lists its
// connection: Pi's and OpenCode's stored connections included (PRDCT-4496).
const OPEN_POOLED_HARNESS_NAMES = harnessNames((h) => poolsOf(h).length > 0, 'and')
const DANGEROUS_MODES = harnessNames((h) => DANGEROUS_MODE_FAMILIES.has(h.id), 'and', true)
const NOT_DANGEROUS_MODES = harnessNames((h) => !DANGEROUS_MODE_FAMILIES.has(h.id), 'and', true)
/** The effort follows the launch fields rule (`launchModeFields`): Claude and Codex. */
const EFFORT_MODES = harnessNames((h) => h.id === 'claude' || h.id === 'codex', 'and', true)

const LAUNCH_OPTIONS_DESCRIPTION =
  "Before opening a tab, or when asked which harness, model or connection has room: lists, for this machine (or for a connected server with server), the installed harnesses with their version, their models (served, or the reason not), the connections of their pool (a subscription or a key) with the suggested one marked, whether each is exhausted for the default model (defaultModel, the model a tab opens on when none is passed; launcherModel is the one the launcher's row would pass), its headroom line and every cap window with what is left and when it resets, and their launch profiles (chat or terminal); a stored connection of Pi or OpenCode carries usedToday (what its own tabs used today: line, requests, tokens, and cost, null where it is not billed per use), and Pi and OpenCode carry signInUsedToday (the same for the tabs Clave started on no connection, never sessions started outside Clave); the harnesses not installed are named in notInstalled. It also lists this machine's writing styles (styles, the default marked), which say how an agent writes to the person: pass one to clave_open_session as style. Pass what you read to clave_open_session as mode, model, account and profile."

const switchModeOf = (raw: unknown): 'propose' | 'automatic' | null =>
  raw === 'propose' || raw === 'automatic' ? raw : null

/**
 * The shell's facts the served tools read (`served-tools.ts`): which windows
 * exist and what they show, the records main keeps for the sessions, the
 * accounts and their last usage read, the files on disk. The tools map the
 * agent's call onto the server's commands; this is what they need from the
 * app around the server.
 */
const servedShell: ServedShell<NonNullable<BrowserWindowLike>> = {
  keyOf: (win) => windowRegistry.getKeyForWindow(win.id),
  windowByKey: (key) => windowRegistry.getWindowByKey(key),
  liveWindows: () => windowRegistry.listWindows(),
  workspaceOfWindow: (winId) => windowRegistry.getWorkspaceForWindow(winId),
  workspaces: () => workspaceManager.getWorkspaces(),
  resolveWorkspaceId: (ref) => resolveWorkspaceIdMain(ref),
  record: (sessionId) => ptyManager.getSessionRecord(sessionId) ?? undefined,
  servingSessionsOf: (ownerId) =>
    ptyManager
      .getAllSessions()
      .map((s) => ptyManager.getSessionRecord(s.id))
      .filter(
        (r): r is NonNullable<typeof r> =>
          !!r && r.link?.kind === 'session-view' && r.link.ownerId === ownerId
      )
      .map((r) => r.id),
  // The rule is `servedAccountOf`'s (provider-launch-listing.ts): a Pi or
  // OpenCode tab on a stored connection (PRDCT-4496) is reported the way a
  // Claude tab's account is, the store's label first, never exhausted.
  accountOf: (record) =>
    servedAccountOf(record, {
      accountLabel: (pool, id) =>
        pool === 'codex'
          ? codexAccountsManager.get(id)?.label
          : claudeAccountsManager.get(id)?.label,
      exhausted: (pool, id, model) =>
        exhaustedFrom(
          pool === 'codex' ? codexUsageManager.snapshot()[id] : usageManager.snapshot()[id],
          { model }
        ),
      providerConnectionLabel: (id) => providerConnectionsManager.get(id)?.label
    }),
  statKind: async (absPath) => {
    try {
      const stat = await fs.promises.stat(absPath)
      return stat.isDirectory() ? 'directory' : 'file'
    } catch {
      return null
    }
  },
  startPty: (id, cols, rows) => ptyManager.start(id, cols, rows),
  awaitRehomed: (ids) => awaitRehomed(ids),
  captureTabClosed: (payload) => captureTabClosed(payload),
  historyRestamp: (sessionId) => restampSessionLaunch(sessionId),
  windowsListing: (callerWin) => windowsListing(callerWin),
  mintTerminalId: () => `term-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  // ── Wave 4, lane D: what the last seven tools read of the shell ──
  // Each row a Connection (lane P's shape) with the pool rule's view over it.
  accounts: (provider) =>
    provider === 'codex'
      ? codexAccountsManager.list().map((a) => {
          const connection = codexConnection(
            { id: a.id, label: a.label, kind: a.kind, hasCredential: a.hasCredential },
            summaryOf(codexUsageManager.snapshot()[a.id])
          )
          return { ...connection, ...poolAccountOf(connection) }
        })
      : claudeAccountsManager.list().map((a) => {
          const connection = claudeConnection(
            { id: a.id, label: a.label, hasToken: a.hasToken, tokenInvalid: a.tokenInvalid },
            summaryOf(usageManager.snapshot()[a.id])
          )
          return { ...connection, ...poolAccountOf(connection) }
        }),
  useRecommendedAccount: () => getPreference('useRecommendedAccount') === true,
  // The Claude account a workspace names for its sessions (PRDCT-6183).
  workspaceClaudeAccount: (workspaceId) => workspaceManager.claudeAccountOf(workspaceId),
  workspaceName: (workspaceId) => workspaceManager.nameOf(workspaceId),
  selectedAccountId: (provider) => {
    const raw = getPreference(
      provider === 'codex' ? 'selectedCodexAccountId' : 'selectedClaudeProfileId'
    )
    return typeof raw === 'string' && raw ? raw : undefined
  },
  switchMode: (workspaceId) => {
    const byWorkspace = getPreference('accountSwitchModeByWorkspace')
    const own =
      workspaceId && byWorkspace && typeof byWorkspace === 'object'
        ? switchModeOf((byWorkspace as Record<string, unknown>)[workspaceId])
        : null
    return own ?? switchModeOf(getPreference('accountSwitchMode')) ?? 'propose'
  },
  launchProfiles: (family) =>
    [...BUILT_IN_LAUNCH_PROFILES, ...launchProfileManager.getPreferences().customProfiles]
      .filter((profile) => profile.family === family)
      .map(({ id, name }) => ({ id, name })),
  chatDefault: (family, workspaceId) =>
    chatDefaultFor(launchProfileManager.getPreferences(), family, workspaceId),
  interactionMode: () => getLaunchSettings().interactionMode,
  launchModel: (family, launchProfileId, workspaceId) =>
    rememberedSpawnModel(family, launchProfileId, workspaceId),
  pins: () => workspaceManager.load().pins as PinnedBlueprint[],
  parentOf: (sessionId) => parentOf(sessionId),
  setParent: (childId, parentId) => setParent(childId, parentId),
  forgetParent: (childId) => forgetLineage(childId),
  childrenOf: (parentId) => childrenOf(parentId),
  captureMessage: (payload) => captureMessage(payload),
  captureTabSpawn: (payload) => captureTabSpawn(payload),
  publish: (event, windowKey) =>
    publishOrSend(event, () => sessionWindows().send(windowKey, 'pinned-group:launched', event)),
  notify: (title, body) => {
    if (Notification.isSupported()) new Notification({ title, body }).show()
  },
  // ── Wave 7, lane A: what a machine can launch, for clave_launch_options (PRDCT-4485) ──
  machine: () => ({ id: 'local', name: 'This Mac' }),
  presence: () => agentUpdateManager.getState().agents,
  models: (harness) => macModels(harness),
  harnessSettings: () => getLaunchSettings().harnesses,
  defaultProfileId: (family) => {
    try {
      return launchProfileManager.resolve(family).id
    } catch {
      return undefined
    }
  },
  launchProfileRows: (family) => launchProfileRowsOf(family),
  // Pi's and OpenCode's rows (PRDCT-4496), read as the daemon reads them.
  catalog: (providerIds) => modelsCatalog.view({ providerIds }),
  providerConnections: (harness) => providerConnectionsForListing(harness),
  providerConnectionViews: () => providerConnectionsManager.list(),
  piOwnDefault: () => piOwnDefault(),
  // PRDCT-4551: what this Mac's Pi and OpenCode tabs used today, where they
  // run (the settings source refuses when a server runs them elsewhere).
  harnessUsage: async () =>
    (await import('../settings/shell-source')).shellSettingsSource.harnessUsage.read({
      range: 'today'
    })
}

/** Main's "open a new window", injected by the entry (index.ts owns
 *  createWindow; importing it here would be a cycle). */
let windowOpener: ((workspaceId: string | null) => Promise<{ windowId: number }>) | null = null

export function registerMcpWindowOpener(
  fn: (workspaceId: string | null) => Promise<{ windowId: number }>
): void {
  windowOpener = fn
}

/** `clave_open_window`: a new window on the given workspace, else on the
 *  caller's own (the app once more, where you are). */
async function openWindowFromTool(
  p: Record<string, unknown>,
  callerSessionId: string | undefined
): Promise<{ windowId: number; workspaceId: string | null }> {
  if (!windowOpener) throw new Error('Clave cannot open windows yet')
  const state = await windowWorkspaces.load()
  let workspaceId: string | null
  if (typeof p.workspace === 'string' && p.workspace.length > 0) {
    const ref = p.workspace
    workspaceId =
      state.workspaces.find((w) => w.id === ref)?.id ??
      state.workspaces.find((w) => w.name === ref)?.id ??
      state.workspaces.find((w) => w.name.toLowerCase() === ref.toLowerCase())?.id ??
      null
    if (!workspaceId) throw new Error(`Unknown workspace "${p.workspace}"`)
  } else {
    const own =
      (callerSessionId ? windowRegistry.getWindowForSession(callerSessionId) : null) ??
      focusedOrPrimaryWindow()
    workspaceId =
      (own ? windowRegistry.getWorkspaceForWindow(own.id) : null) ?? initialWindowWorkspace(state)
  }
  const { windowId } = await windowOpener(workspaceId)
  return { windowId, workspaceId }
}

/** The History's facts for the conversation tools (`conversation-history.ts`):
 *  the dialog's rows, the server's records and sessions, the workspaces. The
 *  records are read once per lookups, so one tool call reads the server once. */
function historyLookups(api: Awaited<ReturnType<typeof serverClient.api>>): HistoryLookups {
  // The listing a window restores from leaves out a hosted session whose
  // process has ended (`hostedListing`); such a tab still holds its
  // conversation, stopped (round 1, F2), so the records of every session the
  // host lists and the listing lacks are read by id and added.
  let read: Promise<readonly SessionRecordWire[]> | null = null
  const records = (): Promise<readonly SessionRecordWire[]> => (read ??= hostRecords(api))
  return {
    // The ledger's memory with the live record of every held conversation
    // laid over it (round 5 F1): what the tab's own Resume reads.
    // PRDCT-4321: every connected server's conversations too, each tagged
    // with its server, so an agent reopens a server's conversation there.
    history: async () => (await historyWithServers(api)).entries,
    records,
    sessions: () => api.sessions.list(),
    workspaces: () => workspaceManager.getWorkspaces().map((w) => ({ id: w.id, name: w.name }))
  }
}

const isDirectory = (dir: string): boolean => {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

/** `clave_open_session` with `resume` (PRDCT-4236): the decision is the
 *  module's (`openResumed`), the host's facts come from here. */
async function prepareResume(
  p: Record<string, unknown>,
  callerSessionId: string | undefined
): Promise<{ result: unknown } | { payload: Record<string, unknown> }> {
  const api = await serverClient.api()
  return openResumed(historyLookups(api), p, callerSessionId, {
    isDirectory,
    isRegisteredWorkspace: (id) => workspaceManager.isRegistered(id),
    isKnownAccount: (provider, id) =>
      (provider === 'claude' ? claudeAccountsManager.get(id) : codexAccountsManager.get(id)) !==
      undefined,
    restart: async (id) => {
      const restarted = await api.sessions.restart(id, {}, false, undefined, true)
      return { resumed: restarted.resumed }
    },
    focus: async (id) => {
      await runCommand('focus', { sessionId: id }, callerSessionId)
    }
  })
}

/** Run a renderer command and wrap the outcome as an MCP tool result. The
 *  target window is resolved first (§3.8): with several windows the sidebar
 *  state is partitioned by hosting, so the command runs where its subject —
 *  or its caller — lives. `caller` is the token-derived identity of the
 *  calling tab and drives the routing for EVERY tool; the payload's own
 *  `callerSessionId` (forwarded only by the identity-gated tools) is what the
 *  renderer handlers read, and is the fallback for a call with no `caller`. */
async function runCommand(command: string, payload: unknown, caller?: string): Promise<ToolResult> {
  try {
    let p = (payload ?? {}) as Record<string, unknown>
    const callerSessionId =
      caller ?? (typeof p.callerSessionId === 'string' ? p.callerSessionId : undefined)
    let result: unknown
    if (command === 'openSession') {
      // A successor (PRDCT-5678) is refused its ruled-out arguments before
      // any road, a resume before the History is read; its folder and its
      // launch, the chat view among them, are the tab it takes over from's,
      // which the road reads once that tab is known.
      const handover = typeof p.handover === 'string'
      if (handover) {
        const refusal = handoverOpenRefusal({
          attachToParent: p.attachToParent === true,
          ...(typeof p.groupId === 'string' ? { groupId: p.groupId } : {}),
          ...(typeof p.resume === 'string' ? { resume: p.resume } : {})
        })
        if (refusal) throw new Error(refusal)
      }
      // A past conversation (PRDCT-4236): the History decides the directory,
      // the provider and whether a tab already holds it, before any road.
      if (typeof p.resume === 'string') {
        const prepared = await prepareResume(p, callerSessionId)
        if ('result' in prepared)
          return { content: [{ type: 'text', text: JSON.stringify(prepared.result) }] }
        p = prepared.payload
      } else if (!handover && (typeof p.cwd !== 'string' || !p.cwd)) {
        throw new Error('cwd is required unless resume names a conversation to reopen.')
      }
      // An omitted `chat` opens the way the person's launcher does, their
      // interaction mode (PRDCT-4175, PRDCT-4425): decided here, once, so
      // every road after this one (served, window, fleet) receives an
      // explicit flag. A named profile decides for itself; a Claude chat
      // is not offered on Windows, where its terminal stays the answer
      // (`withOpenChat`). A successor's is decided by its road, once its
      // launch is inherited (PRDCT-5678).
      if (!handover)
        p = withOpenChat(
          p as typeof p & { mode?: string; chat?: boolean; profile?: string },
          getLaunchSettings().interactionMode,
          process.platform
        )
    }
    if (command === 'openWindow') {
      result = await openWindowFromTool(p, callerSessionId)
    } else {
      const win = await resolveCommandWindow(command, p, callerSessionId)
      // The road is the boot's decision: a call that lands before it waits for
      // it, so a served tool never slips to the window for being early. A boot
      // still undecided past the ceiling is refused, never routed around: the
      // window road would silently run what the server should, then wait on
      // the client's own deadline for a server seconds away.
      if (sidebarTransport() === null && !(await whenClaveServerBootSettled()))
        throw new Error(SERVER_STILL_STARTING_MESSAGE)
      // Served by the server (wave 3): a tool whose work is a command the
      // server has is answered through the client, and the windows hear the
      // change over the push channel. Only while the sidebar's road is the
      // server's: attached to a server that hosts no windows, the shell keeps
      // the sidebar and the tools keep the window, through the view request.
      // Attached to a server running apart (wave 4): the sessions are that
      // server's and the sidebar the shell's, so the wave 4 tools are served
      // over the client with the sidebar answered by main's own layouts
      // (`shell-sidebar.ts`); `serveCommand` keeps the wave 3 tools on the
      // window there.
      const attached = getClaveServerEndpoint()?.mode === 'attached'
      // Fleet launches and listings need the window's merged owner inventory.
      // clave_launch_options goes there only for a server it names: this Mac
      // answers for itself without a window round-trip (PRDCT-4485).
      const fleetTool =
        ((command === 'openSession' || command === 'list') &&
          (p.server !== undefined || serverConnectionRegistry().list().length > 0)) ||
        (command === 'launchOptions' && typeof p.server === 'string' && p.server !== 'local')
      if (!fleetTool && (sidebarTransport() === 'server' || attached)) {
        const api = await serverClient.api()
        const served = await serveCommand(command, p, {
          api: attached ? { ...api, sidebar: shellSidebarClient(sidebarLayouts()) } : api,
          shell: servedShell,
          win,
          callerSessionId,
          targetWindow:
            command === 'moveSession' ? resolveWindowArg(p.window, callerSessionId) : undefined,
          requestView,
          attached
        })
        if (served !== NOT_SERVED)
          return { content: [{ type: 'text', text: JSON.stringify(served ?? { ok: true }) }] }
      }
      if (command === 'list') {
        result = await aggregateList(p, callerSessionId)
        return { content: [{ type: 'text', text: JSON.stringify(result ?? { ok: true }) }] }
      }
      // A move INTO another window: the session travels first (detach +
      // re-adopt there, id preserved), then the group placement runs where
      // it now lives.
      if (command === 'moveSession' && typeof p.sessionId === 'string' && p.window !== undefined) {
        const subjectId = p.sessionId === 'mine' ? callerSessionId : p.sessionId
        const target = resolveWindowArg(p.window, callerSessionId)
        if (subjectId && UUID_RE.test(subjectId) && target && target.id !== win?.id) {
          // The waiter is registered BEFORE the move: the ack can only ever
          // answer this wait, never a stale one (rehome-ack.ts).
          const adopted = awaitRehomed([subjectId])
          const outcome = await moveSessionsToWindow([subjectId], target.id)
          const refused = outcome.refused.find((r) => r.sessionId === subjectId)
          if (refused) {
            throw new Error(
              refused.reason === 'not-tmux'
                ? 'This session is not tmux-backed and cannot move between windows'
                : `Session ${subjectId} is not live`
            )
          }
          await adopted
          result = await callRenderer<unknown>(command, { ...p, sessionId: subjectId }, target)
          return { content: [{ type: 'text', text: JSON.stringify(result ?? { ok: true }) }] }
        }
      }
      result = await callRenderer<unknown>(command, p, win)
      // A window-owned fleet launch keeps a messaging link in the renderer.
      // Local read/send tools still run on the server, so retain the same
      // authenticated relationship there independently of sidebar nesting.
      // A successor's parent is the tab its predecessor answered, which the
      // handover writes (PRDCT-5678): the caller is never written over it.
      if (
        command === 'openSession' &&
        typeof p.handover !== 'string' &&
        callerSessionId &&
        result &&
        typeof result === 'object'
      ) {
        const childId = (result as { sessionId?: unknown }).sessionId
        if (typeof childId === 'string') setParent(childId, callerSessionId)
      }
      // Focusing a tab that lives in another window means the user should
      // SEE it: bring that window forward (inert under --test-no-activate).
      if (command === 'focus' && win) bringForward(win)
    }
    return { content: [{ type: 'text', text: JSON.stringify(result ?? { ok: true }) }] }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: [{ type: 'text', text: message }], isError: true }
  }
}

/**
 * Build a per-request McpServer. Stateless mode: a fresh server + transport
 * per POST keeps request ids isolated and needs no MCP-session bookkeeping.
 * `callerSessionId` is derived server-side from the caller's per-session token
 * (see authenticate) — it identifies which tab is calling and can't be forged.
 */
/** The machines the routine tools reach from this Mac (PRDCT-4243): this
 *  Mac's own server through the shell's client, and every saved connection
 *  that is enabled through a client of main's own, disposed once the tool
 *  is done. A connection that does not answer is listed as unreachable by
 *  the tools, never a thrown call. */
async function routineMachines(): Promise<{
  machines: RoutineMachine[]
  release: () => Promise<void>
}> {
  const api = await serverClient.api()
  const machines: RoutineMachine[] = [
    {
      id: 'local',
      label: 'This Mac',
      routines: api.routines,
      workspaces: async () => workspaceManager.getWorkspaces()
    }
  ]
  const disposers: Array<() => Promise<void>> = []
  const registry = serverConnectionRegistry()
  for (const connection of registry.list()) {
    if (!connection.enabled) continue
    let remote: Promise<import('../../../packages/client/src/api').ClaveApiClient> | null = null
    const client = (): Promise<import('../../../packages/client/src/api').ClaveApiClient> =>
      (remote ??= (async () => {
        const endpoint = await registry.endpoint(connection.id)
        const { createApiClient } = await import('../../../packages/client/src/api')
        const made = createApiClient(endpoint)
        disposers.push(() => made.dispose())
        return made
      })())
    machines.push({
      id: connection.id,
      label: connection.name,
      routines: {
        list: async () => (await client()).routines.list(),
        create: async (input) => (await client()).routines.create(input),
        update: async (key, patch) => (await client()).routines.update(key, patch),
        delete: async (key) => (await client()).routines.delete(key),
        pause: async (key, paused) => (await client()).routines.pause(key, paused),
        runNow: async (key) => (await client()).routines.runNow(key),
        moveToFile: async (key, input) => (await client()).routines.moveToFile(key, input)
      },
      workspaces: async () => (await (await client()).settings.workspaces.load()).workspaces
    })
  }
  return {
    machines,
    release: async () => {
      await Promise.all(disposers.map((dispose) => dispose().catch(() => undefined)))
    }
  }
}

function buildServer(callerSessionId: string | undefined): McpServer {
  const server = new McpServer(
    { name: 'clave', version: app.getVersion() },
    { instructions: INSTRUCTIONS }
  )
  // ── PRDCT-4243: the routine tools, over this Mac and every connected server ──
  {
    // One handle per call, keyed by the machines it answered: two tool calls
    // batched in one request never cross their disposal (verifier round 1, F11).
    const handles = new WeakMap<ReadonlyArray<RoutineMachine>, () => Promise<void>>()
    registerRoutineTools(server, {
      machines: async () => {
        const open = await routineMachines()
        handles.set(open.machines, open.release)
        return open.machines
      },
      release: async (machines) => {
        const release = handles.get(machines)
        handles.delete(machines)
        await release?.()
      },
      callerWorkspaceId: () =>
        callerSessionId
          ? (ptyManager.getSessionRecord(callerSessionId)?.workspaceId ?? undefined)
          : undefined
    })
  }
  // Every tool routes on the authenticated caller (rule 3 needs it even for
  // tools whose payload does not carry callerSessionId, e.g. focus/rename/
  // switchWorkspace — otherwise they silently fall to the primary window).
  const run = (command: string, args: unknown): Promise<ToolResult> =>
    runCommand(command, args, callerSessionId)
  const windowArg = z
    .union([z.number().int(), z.literal('mine')])
    .optional()
    .describe(
      'Window to land in: a window id from clave_list, or "mine" (the default — your own tab\'s window).'
    )

  server.registerTool(
    'clave_list',
    {
      description: `List the saved servers (id, name, connection state), their workspaces, the open Clave windows (id, workspace, which is yours), the registered workspaces (root folders; each window shows one and scopes what the user sees in it), all groups and sessions (tabs) currently open across every window, plus the pinned workspace groups (launchable templates from .clave files, with their state: idle / active-visible / active-hidden), the focused session, and — when called from inside a Clave tab — which session/group/window is yours. Sessions and groups are annotated with their workspaceId/workspaceName and the windowId they live in; each session carries its harness (mode), model and launchProfileId as its record keeps them; a session on a harness with a connection pool (${OPEN_POOLED_HARNESS_NAMES}) also carries its connection ({ id, label, exhausted }, the subscription or key it runs on and whether it is about to hit its limit). nestedUnder is the tab a session is shown under in the sidebar; parentId is the tab "parent" reaches from it: the tab that opened it, else the tab it is nested under. style is the writing style a session was opened with, absent for none. A tab with a reading carries projects ({ status, names: [{ name, share }] }), the projects Jev read it works on with their shares. limit is the limit its CLI reported and no turn has served since ({ scope, resetsAt }: shared, credits, unknown or { family }, and when the cap comes back), null when none is open.`,
      inputSchema: {
        workspace: z
          .string()
          .optional()
          .describe(
            'Scope the listing: "all" (default), "active" (your own window\'s workspace), or a workspace id/name. Hidden workspaces\' sessions keep running — "all" shows everything.'
          )
      }
    },
    (args) => run('list', { ...args, callerSessionId })
  )

  // ── Wave 7, lane A: what a machine can launch, for clave_launch_options (PRDCT-4485) ──
  server.registerTool(
    'clave_launch_options',
    {
      description: LAUNCH_OPTIONS_DESCRIPTION,
      inputSchema: {
        server: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            'A connected server id or name from clave_list, or local for this Mac; omit for the machine your tab runs on'
          )
      }
    },
    (args) => run('launchOptions', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_create_group',
    {
      description:
        "Create a new (empty) group in the Clave sidebar. Returns the new groupId. Follow up with clave_open_session to put a tab in it — some interactions prune empty groups. A group's routines (the scheduled agent sessions of ADR 0004) and its pages (the buttons on its row whose page a command builds or a folder holds) are declared in the .clave file alone, or added by an add-on (`clave addon add`); this tool takes neither.",
      inputSchema: {
        name: z.string().describe('Display name for the group'),
        prompt: z
          .string()
          .optional()
          .describe(
            "Default prompt for the group: sessions launched from the group's own + button start on it, so a whole lane shares one starting brief. Agent sessions only."
          ),
        workspace: z
          .string()
          .optional()
          .describe(
            "Workspace (id or name) the group belongs to. Default: your own tab's workspace, else the active one."
          ),
        window: windowArg
      }
    },
    (args) => run('createGroup', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_history',
    {
      description:
        'List the past conversations the History dialog shows ("what was I working on", "find the conversation about", "reopen the chat on"): every Claude, Codex and Pi conversation of this Mac, newest first, with its id, title, directory, provider, model, workspace, the groups it sat in, its last activity, whether its transcript is still on disk and whether a tab has it open (alive or stopped). Read-only. Reopen one with clave_open_session and resume: <id>; a conversation a tab already holds is answered by that tab. Filters: query (a substring of the title, the tab name or the directory), workspace (id or name), provider, open (only conversations a tab holds), limit (50 by default, 200 at most). The remembered launch (bypass, mode, effort, account) is kept for Claude conversations; a Codex conversation shows none.',
      inputSchema: {
        query: z.string().min(1).max(500).optional(),
        workspace: z.string().min(1).max(200).optional(),
        provider: z.enum(['claude', 'codex', 'pi', 'antigravity']).optional(),
        open: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).optional()
      }
    },
    async (args) => {
      try {
        const api = await serverClient.api()
        const { rows, total } = await listConversations(historyLookups(api), args)
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ conversations: rows, shown: rows.length, total })
            }
          ]
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return { content: [{ type: 'text', text: message }], isError: true }
      }
    }
  )

  server.registerTool(
    'clave_open_session',
    {
      description: `Open a new tab in Clave: a ${ALL_HARNESS_NAMES} session, or a plain terminal, in the given directory. ${CHAT_VIEW_NAMES} open in Clave's CHAT VIEW — the conversation interface with message bubbles and a composer — or in the terminal. Omit \`chat\` to open the way the person's launcher does (their interaction mode: a chat view or the terminal); \`chat: true\` forces a chat view, \`chat: false\` the terminal. Optionally place it in a group — pass a groupId, an exact group name, or "mine" for the calling tab's own group. Pass server to run on a connected server, using its own directory, profiles and accounts. clave_list shows server IDs and names. Returns { sessionId, groupId } plus serverId for a remote launch. clave_launch_options lists what each machine can launch: harnesses, models, connections with their headroom, profiles.`,
      inputSchema: {
        attachToParent: z
          .boolean()
          .default(false)
          .describe(
            'Nest the new tab under the calling session in the sidebar (default false). Use true for execution helpers and verifiers; false for lane leads and successors. The caller remains the messaging parent either way while the server is running. Without a caller, the tab stays separate.'
          ),
        server: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            'Destination server id or name from clave_list, or local for this Mac. Omit to follow the target group or workspace, then the calling tab. cwd is a path on the destination server. Conflicting group/workspace owners are refused.'
          ),
        cwd: z
          .string()
          .optional()
          .describe(
            'Absolute path of the working directory for the new session. Required unless resume names a conversation, whose own directory is then the default.'
          ),
        resume: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "Reopen a PAST conversation by its id (a Claude session id, a Codex thread id or a Pi session id, as clave_history lists them): the new tab continues that conversation. Combines with chat (the chat view), dangerous, profile, model, account, permissionMode, effort, groupId, workspace and name; mode, cwd, model and name default to the conversation's own, and dangerous, permissionMode, effort and account to what it was last launched on (clave_history's launch). If a tab already runs the conversation it is focused and answered (alreadyOpen: true) and nothing is started; a stopped tab that still holds it is resumed in place. Errors when the transcript is gone or names no working directory. The remembered launch applies to Claude conversations; a Codex or Pi one reopens on its model (and Pi's provider and thinking) with the flags you pass."
          ),
        mode: z
          // 'gemini' is kept as a deprecated alias (the Gemini CLI was retired
          // and folded into Antigravity); it maps to an antigravity session.
          .enum(['claude', 'antigravity', 'gemini', 'codex', 'pi', 'opencode', 'terminal'])
          .optional()
          .describe(
            `Which harness to start, by its id: ${harnessNames(() => true, 'or', true)}; terminal for a plain shell; claude when omitted. With resume, omit it: the conversation's own provider is used, and another is refused.`
          ),
        groupId: z
          .string()
          .optional()
          .describe('Target group: a group id, an exact group name, or "mine"'),
        // PRDCT-5678: one wording on every road (`handover-tools.ts`).
        handover: z.string().min(1).max(256).optional().describe(HANDOVER_ARG_DESCRIPTION),
        name: z.string().optional().describe('Display name for the new tab'),
        chat: z
          .boolean()
          .optional()
          .describe(
            `true forces Clave's chat view ("chat", "chat mode", "chat session", "the chat UI"), false the terminal; omit it to open the way the person's launcher does (their interaction mode). true is for ${CHAT_VIEW_MODES} only (Claude chat is macOS/Linux only); errors for any other mode. Opens the chat the launcher would in that workspace: the chat form of its default profile for the family (the person's own flags included), the built-in "claude-chat" / "codex-chat" otherwise; profile may name another chat profile by its id instead.`
          ),
        dangerous: z
          .boolean()
          .optional()
          .describe(
            `Start the agent without approval prompts: ${DANGEROUS_MODES} only (Claude Code with --dangerously-skip-permissions, Codex with --yolo, OpenCode with --auto). Ignored for ${NOT_DANGEROUS_MODES} and terminal.`
          ),
        model: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            `Model the new agent starts on: an alias ("opus", "sonnet", "haiku") or a full model id ("claude-fable-5"), as clave_launch_options lists them. ${MODEL_TAKING_MODES} only (OpenCode reads it as provider/model; on a stored connection a bare id is put under the connection's provider); omitted = the launch profile's default, else the CLI's (a Pi tab on a stored connection: the model clave_launch_options names as that connection's startModel). The user can still switch later with /model inside the tab.`
          ),
        profile: z
          .string()
          .min(1)
          .max(128)
          .optional()
          .describe(
            'Named local launch profile id or name. Omit to use the workspace default. For the chat view, use chat: true.'
          ),
        account: z
          .string()
          .min(1)
          .max(128)
          .optional()
          .describe(
            `The connection (a subscription or a key) the new tab runs on: its id or exact name as Settings → Connections lists it ("default" is the machine login), or "any" for whichever connection of the pool has headroom, judged on the model the tab will run. In a workspace that names a Claude account, "any" gets that account: it is not a pick. An account named explicitly (a label or an id) still wins, whoever names it. Harnesses with a connection pool only (${OPEN_POOLED_HARNESS_NAMES}). Omit to follow Settings → Connections: the selected connection, or the recommended one when enabled, moved along the pool when exhausted. On Pi and OpenCode, a stored provider connection by its label or its id, or "any" for the first one with a key; omitted, they run on the login inside the harness. Unknown names error with the list; clave_launch_options lists them with their headroom.`
          ),
        permissionMode: z
          .enum([...SPAWN_PERMISSION_MODES, 'accept-edits'])
          .optional()
          .describe(
            'The mode a Claude or Antigravity agent asks permission under, short of bypass (bypass is dangerous). claude and antigravity modes only (Antigravity: plan, default, accept-edits or auto; any other asks); ignored by claude with dangerous: true. With resume, defaults to the mode the conversation last ran in.'
          ),
        effort: z
          .string()
          .regex(EFFORT_PATTERN)
          .optional()
          .describe(
            `The reasoning effort the agent starts at ("low", "medium", "high", "xhigh", "max"). ${EFFORT_MODES} only. With resume, defaults to the effort the conversation last ran at.`
          ),
        provider: z.string().min(1).max(200).optional().describe('Pi provider id. Pi mode only.'),
        thinking: z
          .enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
          .optional()
          .describe('Pi thinking level. Pi mode only.'),
        command: z
          .string()
          .optional()
          .describe('Terminal mode only: a shell command to run in the new terminal'),
        autoRun: z
          .boolean()
          .optional()
          .describe(
            'Terminal mode only: execute the command immediately (default true); false just prefills it'
          ),
        prompt: z
          .string()
          .optional()
          .describe('Agent modes only: an initial prompt the agent starts working on immediately'),
        style: z
          .string()
          .min(1)
          .max(STYLE_ARGUMENT_MAX)
          .optional()
          .describe(STYLE_ARGUMENT_DESCRIPTION),
        workspace: z
          .string()
          .optional()
          .describe(
            "Workspace (id or name) the new tab belongs to — lets you open work in another workspace WITHOUT switching the user's view. Default: the target group's workspace, else your own tab's, else the active one."
          ),
        window: windowArg
      }
    },
    (args) => run('openSession', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_launch_group',
    {
      description:
        "Launch a pinned workspace group (a template from a .clave file): spawns all its sessions and attaches its quick-launch terminals as one group. A group's routines (the scheduled agent sessions of ADR 0004) are the server's to run from the file itself and are not launched here. If the group is already running but hidden, it is shown instead. Use clave_list to see the available pinned groups and their state. A name existing in several workspaces resolves to your own workspace first, then the active one; still-ambiguous names error with qualified candidates.",
      inputSchema: {
        group: z.string().describe('Pinned group id or name (case-insensitive)'),
        workspace: z
          .string()
          .optional()
          .describe('Restrict the lookup to one workspace (id or name)'),
        window: windowArg
      }
    },
    (args) => run('launchGroup', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_switch_workspace',
    {
      description:
        "Switch YOUR WINDOW's active workspace — that window's whole visible world (sidebar sessions, groups, templates, toolbar) flips to that workspace; hidden workspaces' sessions keep running, other windows are untouched. Prefer opening background work with clave_open_session's workspace parameter, or another window with clave_open_window; switch only when the user should actually look at the other workspace here.",
      inputSchema: {
        workspace: z.string().describe('Workspace id or name to activate')
      }
    },
    (args) => run('switchWorkspace', args)
  )

  server.registerTool(
    'clave_move_session',
    {
      description:
        'Move an existing Clave tab, with the tabs nested under it, into a group, or out of its group with "root" — and, with window, into another WINDOW (tmux-backed tabs only: the tab keeps its id and scrollback; the tabs nested under it stay in their window). Use this instead of closing and recreating a session. Note: moving the last tab out of a group deletes that group (including its quick-launch terminal configs).',
      inputSchema: {
        sessionId: z.string().describe('Id of the session to move, or "mine" for the calling tab'),
        groupId: z
          .string()
          .describe(
            'Target: a group id, an exact group name, "mine" for the calling tab\'s group, or "root" to ungroup'
          ),
        window: z
          .union([z.number().int(), z.literal('mine')])
          .optional()
          .describe(
            'Window to move the tab INTO (a window id from clave_list, or "mine"); the group is then resolved in that window. Omit to stay in its window.'
          )
      }
    },
    (args) => run('moveSession', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_add_group_terminal',
    {
      description:
        "Attach a quick-launch terminal to a Clave group: a saved shell command (e.g. a dev server) shown as a colored icon on the group, re-runnable on click. By default it also launches right away. Returns { terminalId, groupId, sessionId }. A group's routines (the scheduled agent sessions of ADR 0004) are declared in the .clave file alone: this tool adds terminals, never routines.",
      inputSchema: {
        groupId: z.string().describe('Target group: a group id, an exact group name, or "mine"'),
        command: z.string().describe('Shell command this terminal runs, e.g. "npm run dev"'),
        commandMode: z
          .enum(['prefill', 'auto'])
          .default('auto')
          .describe('auto = run the command on launch; prefill = type it but wait for Enter'),
        color: z
          .enum(['black', 'green', 'teal', 'blue', 'purple', 'yellow', 'pink', 'red'])
          .default('green')
          .describe('Icon color'),
        icon: z
          .enum([
            'terminal',
            'fire',
            'bolt',
            'rocket',
            'eye',
            'globe',
            'cube',
            'heart',
            'star',
            'user',
            'shield',
            'wrench',
            'beaker',
            'cpu',
            'signal',
            'bug',
            'sparkles',
            'cloud'
          ])
          .default('terminal')
          .describe('Icon shown on the group'),
        cwd: z.string().optional().describe("Working directory; defaults to the group's directory"),
        serverUrl: z
          .string()
          .optional()
          .describe(
            'Declared dev-server URL (e.g. "http://localhost:3000") for commands that serve one. On toolbar server buttons this enables probe-first "ensure running, then open"; with groupView it becomes the page shown when the user clicks the group.'
          ),
        groupView: z
          .boolean()
          .optional()
          .describe(
            "Requires serverUrl: also attach that URL as the group's web view — clicking the group then shows the served page in the main pane instead of the tiled sessions, with a start-server action bound to this terminal. Same binding as clave_set_group_view with a terminalId."
          ),
        launch: z
          .boolean()
          .optional()
          .describe('Launch the terminal immediately (default true); false just saves the config'),
        window: windowArg
      }
    },
    (args) => run('addGroupTerminal', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_set_group_view',
    {
      description:
        'Attach a web view to a Clave group: the page the user sees in the main pane when they click the group, instead of the tiled session mosaic. Point it at a local dev server (a live dashboard, a docs site, a design preview — e.g. a workstream viewer or a Slideless dev server) or at an absolute .html file path rendered in-app. Optionally link the group terminal that serves the URL (terminalId from clave_add_group_terminal) so a down server shows a one-click start action. Attaching never switches what the user is currently looking at — they see the view on their next group click. Pass url: null to detach. Returns { groupId, view }.',
      inputSchema: {
        groupId: z.string().describe('Target group: a group id, an exact group name, or "mine"'),
        url: z
          .string()
          .nullable()
          .describe(
            'What the view shows: an http(s) URL (typically a localhost dev server) or an absolute path to an .html file. null detaches the view.'
          ),
        title: z
          .string()
          .optional()
          .describe("Short label shown in the view's header (defaults to the group name)"),
        terminalId: z
          .string()
          .optional()
          .describe(
            'Id of the group terminal whose command serves this URL — powers the "start server" action when the URL is down'
          )
      }
    },
    (args) => run('setGroupView', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_set_session_view',
    {
      description:
        'Attach a web view to a single Clave session (tab): a dashboard icon appears on the session\'s row in the sidebar, and clicking it shows the page in the main pane — clicking the row itself still shows the terminal. The groupless counterpart of clave_set_group_view, for a page belonging to ONE tab (e.g. a fast-lane workstream dashboard). Point it at an http(s) URL or an absolute .html file path. Pass `command` (http(s) URLs only) to have Clave spawn a hidden serving terminal immediately — it launches at attach, and its command doubles as the view\'s one-click start action when the server is down (after an app restart, say). The serving terminal is invisible in the sidebar and dies with its session. Attaching never switches what the user is looking at. Pass url: null to detach (the serving terminal is killed). Pass sessionId "mine" to attach to your own tab. Returns { sessionId, view }.',
      inputSchema: {
        sessionId: z.string().describe('Target session id, or "mine" for the calling tab'),
        url: z
          .string()
          .nullable()
          .describe(
            'What the view shows: an http(s) URL (typically a localhost dev server) or an absolute path to an .html file. null detaches the view and kills the serving terminal.'
          ),
        title: z
          .string()
          .optional()
          .describe("Short label shown in the view's header (defaults to the session name)"),
        command: z
          .string()
          .optional()
          .describe(
            'Shell command that serves the URL (e.g. "exos workstream open acme 2026-08-23-x --port 4740"). Spawned hidden at attach; also the start action when the URL probes down. http(s) URLs only.'
          ),
        cwd: z
          .string()
          .optional()
          .describe("Working directory for command (defaults to the session's cwd)")
      }
    },
    (args) => run('setSessionView', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_close_session',
    {
      description:
        'Close a Clave tab and terminate its underlying process. "mine" closes your own tab: use it last, when the user asked you to close yourself once your work is done.',
      inputSchema: {
        sessionId: z.string().describe('Id of the session to close, or "mine" for the calling tab')
      }
    },
    // callerSessionId rides along so the close is recorded with its closer.
    (args) => run('closeSession', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_rename',
    {
      description:
        'Rename a Clave group or session (tab). "mine" renames your own tab (target "session").',
      inputSchema: {
        target: z.enum(['group', 'session']),
        id: z.string().describe('Group id, or session id ("mine" for the calling tab)'),
        name: z.string().describe('New display name')
      }
    },
    (args) => run('rename', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_set_work',
    {
      // One wording on every road (PRDCT-5678): a Clave server's own tools
      // show the same.
      description: SET_WORK_DESCRIPTION,
      inputSchema: {
        sessionId: z
          .string()
          .optional()
          .describe('The tab to assign: "mine" (the default) or any tab\'s session id'),
        action: z
          .enum(['assign', 'complete', 'leave'])
          .optional()
          .describe('assign (the default), complete, or leave'),
        unit: z
          .string()
          .max(200)
          .optional()
          .describe("The unit's stable key; defaults to your own unit when you assign a tab to it"),
        kind: z.enum(['wave', 'lane']).optional().describe('Required for a new unit'),
        label: z
          .string()
          .max(80)
          .optional()
          .describe('The short label the sidebar entry shows; required for a new unit'),
        wave: z.string().max(200).optional().describe("A lane's wave, by its unit key"),
        waveLabel: z.string().max(80).optional().describe("The wave's label, for the breadcrumb"),
        role: z
          .enum(['coordinator', 'lead', 'verifier', 'worker'])
          .optional()
          .describe('Required to assign'),
        task: z.string().max(80).optional().describe("A worker's bounded task"),
        replace: z
          .boolean()
          .optional()
          .describe('Take the role over from the tab that holds it now (explicit reconciliation)')
      }
    },
    (args) => run('setWork', { ...args, callerSessionId })
  )

  // PRDCT-4997: nest a tab that exists under another, or take it out. The
  // words and the argument rule are shared with every road (`nest-tools.ts`).
  server.registerTool(
    ATTACH_SESSION_TOOL,
    {
      description: ATTACH_SESSION_DESCRIPTION,
      inputSchema: {
        sessionId: z.string().optional().describe(ATTACH_SESSION_ARGS.sessionId),
        to: z.string().optional().describe(ATTACH_SESSION_ARGS.to),
        detach: z.boolean().optional().describe(ATTACH_SESSION_ARGS.detach)
      }
    },
    (args) => run('attachSession', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_hand_over',
    {
      // One wording on every road (PRDCT-5678), the plain tab's handover in it.
      description: HAND_OVER_DESCRIPTION,
      inputSchema: {
        sessionId: z
          .string()
          .optional()
          .describe(
            'The tab that hands over, accepts or cancels: "mine" (the default) or any tab\'s session id'
          ),
        to: z.string().optional().describe(HAND_OVER_TO_DESCRIPTION),
        accept: z.boolean().optional().describe('Take over the role handed to you'),
        cancel: z.boolean().optional().describe('Withdraw your offer'),
        replace: z
          .boolean()
          .optional()
          .describe('With accept: take the role even if another tab holds it now')
      }
    },
    (args) => run('handOver', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_focus',
    {
      description: 'Focus a Clave tab (bring it to the foreground in the app).',
      inputSchema: {
        sessionId: z.string().describe('Id of the session to focus, or "mine" for the calling tab')
      }
    },
    (args) => run('focus', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_switch_account',
    {
      description: `Switch a tab to another connection (a subscription or a key) when the one it runs on is about to hit its limit, or when the user asks to move it: the same tab, its agent restarted on the other connection with the conversation resumed. Tabs on a harness with a connection pool only (${POOLED_HARNESS_NAMES}). "mine" moves your own tab (your process restarts; finish what you are writing first). The connection is an id, an exact name from Settings → Connections, or "any" for whichever connection of the pool has headroom. In a workspace that names a Claude account, "any" gets that account: it is not a pick. An account named explicitly (a label or an id) still wins, whoever names it. Per the mode set in Settings the switch is made at once or proposed to the user first; the answer says which.`,
      inputSchema: {
        sessionId: z.string().describe('Id of the session to move, or "mine" for the calling tab'),
        account: z
          .string()
          .min(1)
          .max(128)
          .describe(
            'Connection id, exact name, or "any" for the pool\'s next connection with headroom (in a workspace that names a Claude account, "any" gets that account: it is not a pick)'
          )
      }
    },
    (args) => run('switchAccount', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_resume_session',
    {
      description:
        'Resume a stopped tab ("resume the tab", "bring the lane back", "restart the stopped session"): the same tab, its agent started again under the same id with its conversation resumed where the provider can resume it, on the model and in the permission mode it was last running. Works for a tab of this Mac and for a tab on a connected Clave server (the key clave_list shows), after a server restart for instance. Any tab of this Mac, and of a connected Clave server, can be resumed; read it first with clave_read_session to learn what it was doing. A running tab is refused: there is nothing to resume. To resume and deliver a message in one call, pass resume: true to clave_send_to_session instead.',
      inputSchema: {
        sessionId: z
          .string()
          .describe('Target: a session id or key, an exact tab name, "parent", or "mine"')
      }
    },
    (args) => run('resumeSession', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_send_to_session',
    {
      description:
        'Send a message to another agent tab (claude, antigravity, or codex): the text is typed into that tab\'s input under a provenance header naming your tab, then submitted. If the target agent is mid-task, the message queues as its next turn. Use it to report results back to the tab that opened yours (target "parent"), or to coordinate with a sibling. Any tab of this Mac, and of a connected Clave server, can be reached. Read a tab first with clave_read_session to learn what it is doing; message it only when you need it to act, never to report progress to a tab that did not ask: an unasked message becomes that agent\'s next instruction. Addressed to your OWN tab ("mine", your own id, or your own name), it becomes a CHECKPOINT instead: nothing is delivered or typed anywhere — the message is only logged into the transport record as an internal note (exos workstream capture lands it), so a solo lane leaves a narrative. Write checkpoints headline-first with the exos lane vocabulary (ASSIGNMENT, EXPLORATION DONE, GATES GREEN, VERDICT, MERGED, LANE DONE…) so exos workstream stats derives the lane phases. Refused for plain terminals (typed text would run as a shell command). A tab that has ended is refused unless resume is true, which resumes it first (clave_resume_session) and then delivers.',
      inputSchema: {
        sessionId: z
          .string()
          .describe(
            'Target: a session id, an exact tab name, "parent" (the tab whose agent opened yours via clave_open_session), or "mine" / your own id to log a checkpoint instead of delivering. "mine" always means the caller: a tab literally named "mine" is reachable by id only.'
          ),
        message: z
          .string()
          .min(1)
          .max(8000)
          .describe('The message, delivered verbatim under the provenance header'),
        resume: z
          .boolean()
          .optional()
          .describe(
            'When the target has ended, resume it first and then deliver (default false: a stopped tab is refused, with the way back)'
          )
      }
    },
    (args) => run('sendToSession', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_read_session',
    {
      description:
        "Read the last N rendered lines of a tab's terminal without interrupting it — check what a delegated agent is doing, read a dev server's logs, or inspect a sibling's state. Works for any tab of this Mac and of a connected Clave server, plain terminals included: read a tab first to learn what it is doing, and message it only when you need it to act, never to report progress to a tab that did not ask: an unasked message becomes that agent's next instruction. Returns scrollback for normal-buffer output (most CLIs, including claude/codex inline); for a full-screen/alternate-screen program (e.g. a pager or a TUI that took over the screen) it returns only the currently visible screen, so a large `lines` value may come back shorter. Target by session id, exact tab name, or \"parent\". For a chat tab the answer also carries status, the status its agent ended its last turn on (what it is doing, where it stands, what is to decide, what the person must do next; needsYou, and answered once the person has written since), or null when it wrote none.",
      inputSchema: {
        sessionId: z
          .string()
          .describe('Target: a session id, an exact tab name, "parent", or "mine"'),
        lines: z
          .number()
          .int()
          .min(1)
          .max(500)
          .default(100)
          .describe('How many trailing lines to return (default 100)')
      }
    },
    (args) => run('readSession', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_open_side_panel',
    {
      description:
        'THE tool for "open the panel", "open it beside this session", "let me review/edit/modify that draft": opens a Markdown file or a structured email in a SIDE PANEL beside YOUR calling session, two panes, focused immediately, and the user edits it there. Prefer it over clave_open_file whenever the user will change what you wrote — clave_open_file is a read-only-ish tab elsewhere in the window, not the panel. Pass exactly one of path or email; email takes to/cc/subject/bodyHtml/threadId and makes this a full composer. Files and attachments must use absolute paths. Signatures support text, links, tables and inline styling; local/data/HTTPS images are staged when signaturePath imports an HTML file. The panel is for the USER to review and edit, and it has no send: once they are done, clave_side_panel read gives you the reviewed email (fields, reply headers, signature, each attachment\'s file path) and you send it through your own channel (your mail tool or script), never from the panel.',
      inputSchema: linkedOpenSchema
    },
    async (args) => {
      // PRDCT-4472: an HTML page or a folder is an artefact of the server
      // now, never a panel document; said before anything else is read.
      const refusal = sidePanelRefusal(args.path)
      if (refusal) return { content: [{ type: 'text' as const, text: refusal }], isError: true }
      if (!callerSessionId)
        return {
          content: [{ type: 'text' as const, text: 'Requires an authenticated Clave session' }],
          isError: true
        }
      return run('openLinkedDocument', { callerSessionId, input: args })
    }
  )
  // ── PRDCT-4472: a session's HTML artefact, opened on the server the session runs on ──
  server.registerTool(
    OPEN_ARTEFACT_TOOL,
    { description: OPEN_ARTEFACT_DESCRIPTION_DESKTOP, inputSchema: openArtefactSchema },
    async ({ path: target, present }) => {
      try {
        if (!callerSessionId) throw new Error('Requires an authenticated Clave session')
        // Through the typed client, as the served tools reach the server;
        // nothing is focused, the windows hear `artefact.changed` (and
        // `artefact.present_requested` when it is presented, PRDCT-4980).
        const api = await serverClient.api()
        const artefact = await api.artefacts.open(callerSessionId, target, present === true)
        return {
          content: [
            { type: 'text' as const, text: JSON.stringify(openedAnswer(artefact, present)) }
          ]
        }
      } catch (error) {
        return {
          content: [
            { type: 'text' as const, text: error instanceof Error ? error.message : String(error) }
          ],
          isError: true
        }
      }
    }
  )
  server.registerTool(
    'clave_side_panel',
    {
      description:
        'Companion to clave_open_side_panel: read or update the document or email now open in YOUR side panel. Read returns the exact current content with its revision, and for an email the recipients, subject, body HTML, signature HTML and text, the reply headers (replyTo, inReplyTo, references, threadId) and each attachment with its absolute file path: everything your own send needs. Update takes the expected revision; a conflict means the user edited since, so read again and never overwrite their edits. There is no send here, by design: the user reviews in the panel, and you send what read returns through your own channel (your mail tool or script) once they say so.',
      inputSchema: {
        action: z.enum(['read', 'update']),
        revision: z.number().int().positive().optional(),
        update: linkedUpdateSchema.optional()
      }
    },
    async (args) => {
      try {
        if (!callerSessionId) throw new Error('Requires an authenticated Clave session')
        const owner = windowRegistry.getWindowForSession(callerSessionId)
        if (!owner) throw new Error('Calling session window unavailable')
        await callRenderer('flushLinkedDocument', { sessionId: callerSessionId }, owner)
        const store = linkedDocuments(),
          doc = store.current(callerSessionId)
        // Both actions answer with the agent's read shape (attachment paths
        // included): the panel is review-only, the agent sends through its
        // own channel from what it reads here (PRDCT-3438).
        let result: unknown
        if (args.action === 'read') result = store.forAgent(doc)
        else {
          if (args.revision === undefined || !args.update)
            throw new Error('revision and update required')
          result = store.forAgent(
            await store.update(doc.id, args.revision, args.update, callerSessionId)
          )
        }
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
      } catch (error) {
        return {
          content: [
            { type: 'text' as const, text: error instanceof Error ? error.message : String(error) }
          ],
          isError: true
        }
      }
    }
  )

  server.registerTool(
    'clave_open_file',
    {
      description:
        'Open a file as a tab in Clave for the user to READ — e.g. to present a document, plan, report, or HTML page you produced. If the user is going to edit or revise it (a draft, an email, anything they asked to "review", "modify", or see "in the panel"), use clave_open_side_panel instead: this tool opens a separate tab, not the editor beside your session. Idempotent: opening an already-open file focuses its existing tab. Text files render with editing; markdown renders formatted; .html files render as a live page by default (a Rendered ⇄ Source toggle sits in the tab header).',
      inputSchema: {
        path: z
          .string()
          .describe("File path — absolute, or relative to the calling tab's working directory"),
        name: z
          .string()
          .optional()
          .describe('Display name for the tab (defaults to the file name)'),
        view: z
          .enum(['rendered', 'source'])
          .optional()
          .describe(
            'How an .html/.htm file opens: "rendered" shows the live page (the default for HTML), "source" the code editor. Ignored for other file types.'
          ),
        window: windowArg
      }
    },
    (args) => run('openFile', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_open_window',
    {
      description:
        "Open a NEW Clave window — the whole app once more, on a workspace. Defaults to your own window's workspace (a second view of the same workspace, its own sidebar); pass workspace to open another one without switching the user's view here. Returns { windowId, workspaceId }; use the windowId as the window parameter of clave_open_session / clave_create_group / clave_launch_group / clave_move_session to put work in it.",
      inputSchema: {
        workspace: z
          .string()
          .optional()
          .describe("Workspace (id or name) the new window opens on. Default: your own window's.")
      }
    },
    (args) => run('openWindow', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_notify',
    {
      description:
        'Show a native macOS notification to the user — use when finishing long-running work in a tab the user may not be watching. Clicking the notification focuses the given tab. Suppressed while the Clave window is focused (the returned status says whether it was shown).',
      inputSchema: {
        title: z.string().describe('Notification title'),
        body: z.string().describe('Notification body text'),
        sessionId: z
          .string()
          .optional()
          .describe('Tab to focus when the notification is clicked (defaults to the calling tab)')
      }
    },
    (args) => run('notify', { ...args, callerSessionId })
  )

  server.registerTool(
    'clave_request_secret',
    {
      description:
        'Ask the user for a sensitive value (API key, token) WITHOUT it ever entering the conversation. Clave shows the user your description and the exact action for review, with a private masked input. For "run" actions the command MUST reference the secret only via the env var (e.g. gh secret set MY_KEY --body "$SECRET") and MUST NOT contain the value itself. For "env-file" actions Clave natively upserts KEY=value in the file (no shell). The secret value is never returned to you; command output comes back with the secret redacted. If the result is {status:"pending"}, the user has not acted yet — poll clave_secret_result with the requestId.',
      inputSchema: {
        description: z
          .string()
          .describe(
            'Human-readable explanation of what secret is needed and why — shown verbatim to the user'
          ),
        action: z
          .discriminatedUnion('type', [
            z.object({
              type: z.literal('run'),
              command: z
                .string()
                .describe(
                  'Shell command to run with the secret injected as an env var. Reference it as "$SECRET" (or your envVar). Never inline the value.'
                ),
              cwd: z.string().describe('Absolute working directory for the command'),
              envVar: z
                .string()
                .regex(/^[A-Z_][A-Z0-9_]*$/)
                .default('SECRET')
                .describe('Env var name the secret is injected as (default SECRET)')
            }),
            z.object({
              type: z.literal('env-file'),
              file: z.string().describe('Absolute path of the .env file to create or update'),
              key: z
                .string()
                .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
                .describe('Variable name to upsert; the user-supplied value becomes KEY=value')
            })
          ])
          .describe('What to do with the secret once the user provides it'),
        timeoutSeconds: z
          .number()
          .int()
          .min(5)
          .max(300)
          .default(30)
          .describe(
            'How long to block waiting for the user before returning status "pending". Keep this well under your MCP client\'s tool timeout (commonly ~60s): if the client aborts the call first, you never receive the requestId to poll with. Default 30 leaves margin; the user can still take as long as they like — you just poll clave_secret_result.'
          )
      }
    },
    async (args) => {
      const action = args.action as SecretAction
      if (action.type === 'run') {
        if (!path.isAbsolute(action.cwd)) {
          return errorResult('cwd must be an absolute path')
        }
        const ref = `$${action.envVar}`
        if (!action.command.includes(ref) && !action.command.includes(`\${${action.envVar}}`)) {
          return errorResult(
            `The command must reference the secret via ${ref} — never inline the value`
          )
        }
      } else if (!path.isAbsolute(action.file)) {
        return errorResult('file must be an absolute path')
      }
      const request = createRequest({
        description: args.description,
        action,
        callerSessionId
      })
      const result = await waitForOutcome(request.id, args.timeoutSeconds * 1000)
      return secretRequestResult(result)
    }
  )

  server.registerTool(
    'clave_request_input',
    { description: REQUEST_INPUT_DESCRIPTION, inputSchema: requestInputSchema },
    async (args) => {
      if (!callerSessionId)
        return errorResult('clave_request_input needs a tab identity: call it from an agent tab.')
      let input
      try {
        input = toHostedInput(args as RequestInputArgs, callerSessionId)
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err))
      }
      // Created on whichever server hosts the session (in-process, the app's
      // own child, or an attached one): the request rides the native question
      // road into the chat, and the poll reads the same record.
      const api = await serverClient.api()
      const request = await api.requests.create(input)
      const view = await pollResult(
        (waitMs) =>
          api.requests.result({ requestId: request.id, sessionId: callerSessionId, waitMs }),
        (args as RequestInputArgs).timeoutSeconds * 1000
      )
      return { content: [{ type: 'text', text: JSON.stringify(inputResultPayload(view)) }] }
    }
  )

  server.registerTool(
    'clave_input_set',
    { description: INPUT_SET_DESCRIPTION, inputSchema: inputSetSchema },
    async (args) => {
      if (!callerSessionId) return errorResult(`No input request "${args.requestId}"`)
      const { requestId, answers, submit, notes } = args as InputSetArgs
      const api = await serverClient.api()
      try {
        const view = await api.requests.set({
          requestId,
          sessionId: callerSessionId,
          answers,
          ...(submit && { submit: true }),
          ...(notes && { notes })
        })
        return { content: [{ type: 'text', text: JSON.stringify(inputResultPayload(view)) }] }
      } catch (error) {
        return errorResult(setRefusal(error))
      }
    }
  )

  server.registerTool(
    'clave_input_result',
    { description: INPUT_RESULT_DESCRIPTION, inputSchema: inputResultSchema },
    async (args) => {
      if (!callerSessionId) return errorResult(`No input request "${args.requestId}"`)
      const api = await serverClient.api()
      try {
        const view = await pollResult(
          (waitMs) =>
            api.requests.result({ requestId: args.requestId, sessionId: callerSessionId, waitMs }),
          args.waitSeconds * 1000
        )
        return { content: [{ type: 'text', text: JSON.stringify(inputResultPayload(view)) }] }
      } catch {
        // Scoped to the creating session: another tab's id answers as unknown.
        return errorResult(`No input request "${args.requestId}"`)
      }
    }
  )

  server.registerTool(
    'clave_offer_copy',
    {
      description:
        "Hand the user a value to copy with ONE CLICK — the outbound mirror of clave_request_secret. Use it whenever the user will paste something you produced somewhere else (a command for another machine, a config snippet, a URL, a message for Slack/email): selecting text in a terminal mangles lines, this preserves the exact bytes. A copy button appears in your tab's header listing every value you have offered; one call per value, with a short label so the user knows what they are copying. Returns immediately — you are not told if or when the user copies. Set sensitive:true for values that should not be previewed on screen (the user can still copy them). For long-running work, pair with clave_notify so the user knows a value is waiting.",
      inputSchema: {
        label: z
          .string()
          .min(1)
          .max(120)
          .describe(
            'Short human-readable name for the value, e.g. "Webhook URL for the Stripe dashboard"'
          ),
        value: z
          .string()
          .min(1)
          .max(262144)
          .describe(
            'The exact text to place on the clipboard — newlines and formatting are preserved byte-for-byte'
          ),
        sensitive: z
          .boolean()
          .default(false)
          .describe(
            'Mask the on-screen preview (for values like tokens that should not be shoulder-surfable)'
          )
      }
    },
    async (args) => {
      // Identity-gated like the cross-tab tools: the button is rendered in the
      // calling tab's header, so an anonymous caller has nowhere to surface it.
      if (!callerSessionId) {
        return errorResult(
          'clave_offer_copy requires a per-session token (it surfaces the value in the calling tab). The shared discovery token is anonymous.'
        )
      }
      const offer = createOffer({
        callerSessionId,
        label: args.label,
        value: args.value,
        sensitive: args.sensitive
      })
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ ok: true, offerId: offer.id, label: offer.label })
          }
        ]
      }
    }
  )

  server.registerTool(
    'clave_routine_report',
    {
      description:
        'You are a Clave routine run: report your result. Call this ONCE when the job is done, with status (ok | attention | failed), a one-line headline, a markdown summary and data matching the routine schema named in your first message. Invalid data is refused with the errors: correct it and call again. A run that ends without a valid report counts as failed. Refused from any session that is not a routine run.',
      inputSchema: {
        status: z
          .enum(['ok', 'attention', 'failed'])
          .describe('ok, attention (the person must look), or failed'),
        headline: z
          .string()
          .min(1)
          .max(120)
          .describe('One line, what the person needs to know at a glance'),
        summary: z
          .string()
          .min(1)
          .max(4000)
          .describe('Markdown: what you did, what you found, what you propose'),
        data: z
          .unknown()
          .describe('The object the routine schema describes; validated before it is taken')
      }
    },
    async (args) => {
      if (!callerSessionId) {
        return errorResult(
          'clave_routine_report requires a per-session token: it reports the run its caller is.'
        )
      }
      try {
        const api = await serverClient.api()
        const result = await api.routines.report({
          sessionId: callerSessionId,
          status: args.status,
          headline: args.headline,
          summary: args.summary,
          data: args.data
        })
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, ...result }) }] }
      } catch (error) {
        const detail = error as { message?: string; errors?: unknown; cause?: { errors?: unknown } }
        const errors = Array.isArray(detail.errors)
          ? detail.errors
          : Array.isArray(detail.cause?.errors)
            ? detail.cause.errors
            : []
        return errorResult(
          [detail.message ?? String(error), ...errors.map((e) => `- ${String(e)}`)].join('\n')
        )
      }
    }
  )

  server.registerTool(
    'clave_secret_result',
    {
      description:
        'Fetch the outcome of a clave_request_secret call that returned {status:"pending"}. Optionally wait up to waitSeconds for the user to act. Outcomes are kept ~10 minutes.',
      inputSchema: {
        requestId: z.string(),
        waitSeconds: z.number().int().min(0).max(300).default(0)
      }
    },
    async (args) => {
      const request = getRequest(args.requestId)
      // Scope to the creating session so other tabs can't snoop outcomes.
      if (!request || (request.callerSessionId && request.callerSessionId !== callerSessionId)) {
        return errorResult(`No secret request "${args.requestId}"`)
      }
      const result =
        args.waitSeconds > 0
          ? await waitForOutcome(args.requestId, args.waitSeconds * 1000)
          : request
      return secretRequestResult(result)
    }
  )

  return server
}

function errorResult(message: string): ToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

/** Serialize a request for the agent: status + redacted outcome, no internals. */
function secretRequestResult(request: SecretRequest): ToolResult {
  const payload = {
    requestId: request.id,
    status: request.status,
    description: request.description,
    ...(request.outcome ? { outcome: request.outcome } : {})
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    ...(request.status === 'failed' ? { isError: true } : {})
  }
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  // Unauthenticated liveness endpoint (127.0.0.1 only). Lets anything — a
  // health script, a booting second instance probing a taken port — tell a
  // live Clave MCP server apart from a foreign process or a dead socket.
  if (url.pathname === '/health' && req.method === 'GET') {
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ app: 'clave', version: app.getVersion(), pid: process.pid }))
    return
  }
  if (url.pathname !== MCP_PATH) {
    res.writeHead(404).end()
    return
  }
  const auth = await authenticate(req.headers.authorization)
  if (!auth.ok) {
    res.writeHead(401, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Unauthorized' },
        id: null
      })
    )
    return
  }
  if (req.method !== 'POST') {
    // Stateless mode: no SSE notification stream, no sessions to delete.
    res.writeHead(405, { Allow: 'POST' }).end()
    return
  }

  // Identity comes from the token (see authenticate), NOT from any request
  // header — a tab cannot present another tab's id.
  const callerSessionId = auth.callerSessionId

  let body: unknown
  try {
    body = await readBody(req)
  } catch {
    res.writeHead(400).end()
    return
  }

  const server = buildServer(callerSessionId)
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
  res.on('close', () => {
    void transport.close()
    void server.close()
  })
  await server.connect(transport)
  await transport.handleRequest(req, res, body)
}

/**
 * Start the in-app MCP server on 127.0.0.1. Failure is non-fatal: the app
 * works without it, spawned sessions simply don't get the --mcp-config flag.
 */
export async function startMcpServer(): Promise<void> {
  const { port, token } = loadOrCreateServerState()
  serverToken = token
  // Which tab opened which, kept across this app's restarts (PRDCT-4193):
  // a tab this Mac opened on a Clave server is known here alone.
  initLineage(path.join(app.getPath('userData'), 'lineage.json'))

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      console.error('[mcp] request failed', err)
      if (!res.headersSent) res.writeHead(500).end()
    })
  })

  const listen = (p: number): Promise<number> =>
    new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(p, '127.0.0.1', () => {
        server.removeListener('error', reject)
        const address = server.address()
        if (address && typeof address === 'object') resolve(address.port)
        else reject(new Error('Could not determine MCP server port'))
      })
    })

  let boundPort: number | null = null
  try {
    boundPort = await listen(port)
  } catch {
    // The persisted port is taken. Surviving tmux tabs hold this exact
    // endpoint in memory — an agent's MCP connection is read once at spawn and
    // can never be re-pointed — so giving the port up cuts every one of them
    // off permanently. Fight for it first. A live Clave answering /health is
    // ANOTHER instance (dev run beside the installed app): it won't release,
    // skip straight to an ephemeral port. No answer means our own previous
    // instance is still draining (quit, or an update's relaunch) — retry while
    // it exits.
    if (port > 0 && !(await probeClaveHealth(port))) {
      for (let attempt = 0; attempt < 10 && boundPort === null; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 500))
        try {
          boundPort = await listen(port)
        } catch {
          /* still taken */
        }
      }
    }
    if (boundPort === null) boundPort = await listen(0)
  }

  httpServer = server
  const mcpUrl = `http://127.0.0.1:${boundPort}${MCP_PATH}`
  setMcpRuntime({ url: mcpUrl, token })
  // Re-map per-session tokens from surviving tabs' config files (post-restart),
  // now that runtime.token is set so the anonymous shared token is skipped.
  rebuildSessionTokens()
  if (port > 0 && boundPort !== port) {
    // The endpoint moved. Every surviving session whose config still carries
    // the old URL holds it in memory too — those tabs are cut off until they
    // restart, and nothing else in the app will ever say so. Say it here.
    const stale = countStaleSessionConfigs(mcpUrl)
    console.error(
      `[mcp] persisted port ${port} was unavailable — now on ${boundPort}; ` +
        `${stale} surviving session(s) hold the old endpoint and need a tab restart`
    )
    if (stale > 0 && !TEST_NO_ACTIVATE && Notification.isSupported()) {
      new Notification({
        title: 'Agent tabs lost Clave tools',
        body:
          `Clave's agent endpoint changed port on restart. ${stale} running tab` +
          `${stale === 1 ? '' : 's'} can no longer reach Clave — restart ` +
          `${stale === 1 ? 'that tab' : 'those tabs'} to reconnect.`,
        silent: false
      }).show()
    }
  }
  saveServerState(mcpUrl, token)
  console.log(`[mcp] listening on ${mcpUrl}`)
}

/** True when a live Clave MCP server answers /health on the port. */
function probeClaveHealth(port: number, timeoutMs = 750): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/health', timeout: timeoutMs },
      (res) => {
        let data = ''
        res.on('data', (chunk: Buffer) => (data += chunk))
        res.on('end', () => {
          try {
            resolve(
              res.statusCode === 200 && (JSON.parse(data) as { app?: string }).app === 'clave'
            )
          } catch {
            resolve(false)
          }
        })
      }
    )
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve(false))
  })
}

export function stopMcpServer(): void {
  // close() alone waits for open keep-alive connections — agent tabs hold
  // theirs for the life of the session — so the port could stay occupied while
  // a replacement instance boots (the app-update relaunch). Drop them so quit
  // actually releases the port.
  httpServer?.close()
  httpServer?.closeAllConnections()
  httpServer = null
  setMcpRuntime(null)
}
