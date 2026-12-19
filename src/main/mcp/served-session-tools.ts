/**
 * The last seven agent tools served by the server (wave 4, PRDCT-3377):
 * `clave_rename` of a tab, `clave_set_session_view`, `clave_read_session`,
 * `clave_send_to_session`, `clave_switch_account`, `clave_open_session` and
 * `clave_launch_group`, each mapped onto the server's commands through the
 * typed client, with the same result shapes and the same error texts as the
 * renderer's handlers they replace (`src/renderer/src/lib/mcp-dispatcher.ts`).
 *
 * What stays the window's, by nature, is asked of it through one small view
 * request when the window is live and decided from the preferences when it
 * is not: a tab's own switching mode and its pin (the person sets them in
 * the tab's menu), and whether a pinned group is already running or hidden
 * (the pin's link to its live group is the window's memory). A proposal to
 * switch, and the showing of a hidden group, are the window's work still:
 * the tool answers `NOT_SERVED` and the caller sends it to the window.
 */
import type { AccountOverride, Session } from '@clave/contract/sessions'
import type { HandoverPreview } from '@clave/contract/handover-rules'
import { pagePorts, portsOf } from './view-tools'
import {
  type InheritableOpenArgs,
  answeredBy,
  handoverAnswer,
  handoverNotMade,
  handoverOpenRefusal,
  inheritedOpenArgs
} from '../../shared/handover-tools'
import { handoverLaunch } from '../sessions/handover-launch'
import { handOver, placeHandover, previewHandOver } from './served-handover'
import { pickAccount } from '../../shared/account-pool'
import { launchModeFields } from '../../shared/runtime-choices'
import { readChatHistory } from '../../shared/history-read'
import { ownSessionRef } from '../../shared/own-session-ref'
import { afterSpawn, withWarnings } from '../../shared/open-after-spawn'
import { layoutRowIds } from '@clave/contract/sidebar/ops'
import {
  type TargetHost,
  checkpointCapture,
  findTarget,
  isServerTabRef,
  readAnswer,
  requireCaller,
  resolveTarget as resolveOn,
  sendToTarget
} from './session-targets'
import {
  poolOf,
  resolveAccountRef as resolveAccountRefFrom,
  spawnFieldsOf,
  usageOf,
  workspaceAccountOf
} from './served-accounts'
import { workspaceAccountStays } from '../../shared/workspace-types'
import {
  openStyleField,
  resolveProfileRef,
  resolveSpawnModes,
  withOpenChat
} from '../../shared/open-session-modes'
import { HARNESSES, HARNESS_BY_ID } from '../../shared/harness'
import {
  type LauncherFamily,
  capturesExchange,
  exchangeCaptureRefusal
} from '../../shared/agent-launch'
import { accountArgumentRefusal, accountPoolsOf } from '../../shared/launch-options'
import {
  providerConnectionSpawnFields,
  resolveProviderConnection
} from '../../shared/provider-connection-pick'
import { substituteTokens } from '../../shared/prompt-tokens'
import { resolveDeclaredGroupView } from '../../shared/group-view'
import type { PinnedBlueprint, PinnedBlueprintSession } from '../../shared/pinned-blueprint'
import {
  type AccountProvider,
  type AccountSwitchMode,
  type Ctx,
  NOT_SERVED,
  type NotServed,
  type Payload,
  type ServedPoolAccount,
  allLayouts,
  endpointOf,
  getSession,
  groupOptions,
  modeOf,
  resolveGroupRef,
  resolveWorkspace,
  str,
  tagOf,
  workspaceForSpawn,
  workspaceNameOf
} from './served-core'

/** How long a tool waits for a window's own answer (a tab's pin, a pin's
 *  state) before it keeps the window road for the whole call. */
export const WINDOW_FACT_TIMEOUT_MS = 2_000

// ── Wave 7, lane A: the pooled harnesses, named from the table (PRDCT-4485) ──

/** The harnesses whose running tab moves to another connection, by name:
 *  "Claude Code, Codex" (a Pi or OpenCode tab's move is lane D's restart road). */
const POOLED_NAMES = HARNESSES.filter((h) => accountPoolsOf(h).length > 0)
  .map((h) => h.name)
  .join(', ')

/** The size a session with no pane starts at, as the hidden spawns do. */
const HIDDEN_COLS = 120
const HIDDEN_ROWS = 30

const nameOf = (ctx: Ctx, session: Session): string => {
  const record = ctx.shell.record(session.id)
  return record?.displayName || record?.folderName || session.title
}
const modeOfSession = (ctx: Ctx, session: Session): string =>
  modeOf(ctx.shell.record(session.id), session.provider)

// ── Who may reach whom: the shared rule (`session-targets.ts`), over this host's facts ──

/** The tab "parent" reaches from this one (`answeredBy`, PRDCT-5678): for a
 *  tab whose record this host keeps, the record alone, read fresh at each
 *  call: the opener nested or not (`openedBy`, PRDCT-4192), else the nesting
 *  parent (`spawnedBy`, #259), else nobody. Main's memory of the opens
 *  (`lineage.ts`) speaks only for a tab with no record here: a tab this Mac
 *  opened on a Clave server, or one whose record is not written yet. A
 *  handover made by any other caller re-points the record, so it is right in
 *  every server mode. */
export function parentOfSession(ctx: Ctx, sessionId: string): string | null {
  return answeredBy(ctx.shell.record(sessionId), ctx.shell.parentOf(sessionId))
}

/** This host, as the shared resolver reads it: the server's sessions through
 *  the typed client, the records and the lineage through the shell, the
 *  groups of every window's layout. */
function targetHost(ctx: Ctx, key: string): TargetHost {
  return {
    caller: ctx.callerSessionId,
    routedKey: key,
    get: (id) =>
      ctx.api.sessions.get(id).catch((err) => {
        if (tagOf(err) === 'SessionNotFound') return null
        throw err
      }),
    list: () => ctx.api.sessions.list(),
    nameOf: (session) => nameOf(ctx, session),
    modeOf: (session) => modeOfSession(ctx, session),
    parentOf: (id) => parentOfSession(ctx, id),
    groups: async () => (await allLayouts(ctx, key)).flatMap((l) => l.groups)
  }
}

// ── The tools ──

async function rename(ctx: Ctx, _key: string, p: Payload): Promise<unknown> {
  const ref = str(p.id) ?? ''
  const id = ownSessionRef(ref, ctx.callerSessionId, 'id')
  const name = str(p.name) ?? ''
  try {
    await ctx.api.sessions.rename(id, name)
  } catch (err) {
    if (tagOf(err) === 'SessionNotFound') throw new Error(`No session with id "${ref}"`)
    throw err
  }
  return { renamed: id, name }
}

async function stopServing(ctx: Ctx, ownerId: string): Promise<void> {
  for (const serving of ctx.shell.servingSessionsOf(ownerId)) {
    await ctx.api.sessions.stop(serving).catch(() => undefined)
  }
}

async function setSessionView(ctx: Ctx, _key: string, p: Payload): Promise<unknown> {
  const ref = str(p.sessionId) ?? ''
  const id = ownSessionRef(ref, ctx.callerSessionId)
  const session = await getSession(ctx, id, ref)

  if (p.url === null) {
    // Detach: the hidden serving session goes with the view, nothing else owns it.
    await stopServing(ctx, id)
    await ctx.api.sessions.setPage(id, null, null)
    return { sessionId: id, view: null }
  }
  const url = (str(p.url) ?? '').trim()
  const command = str(p.command)
  if (url.startsWith('/')) {
    if (!/\.html?$/i.test(url)) {
      throw new Error('A file view must be an .html/.htm file (or pass an http(s) URL)')
    }
    const kind = await ctx.shell.statKind(url).catch(() => null)
    if (kind !== 'file') throw new Error(`No file at "${url}"`)
    if (command) throw new Error('A file view has no server — command only applies to http(s) URLs')
  } else if (!/^https?:\/\//i.test(url)) {
    throw new Error('url must be an http(s) URL or an absolute .html file path')
  }
  // PRDCT-4500: the other loopback ports the page calls, a localhost page's
  // alone; refused before anything stops or starts.
  const ports = pagePorts(url, portsOf(p.ports))
  // A previous serving session is replaced, not leaked.
  await stopServing(ctx, id)
  const record = ctx.shell.record(id)
  const cwd = str(p.cwd)
  let servingSessionId: string | null = null
  if (command) {
    // The serving session launches itself at attach, hidden: no row, no
    // pane, so its sized start is made here as a group terminal's is.
    const info = await ctx.api.sessions.start({
      cwd: cwd ?? record?.cwd ?? session.cwd,
      windowKey: session.windowKey,
      options: {
        claudeMode: false,
        initialCommand: command,
        autoExecute: true,
        ...(record?.workspaceId !== undefined ? { workspaceId: record.workspaceId } : {}),
        link: { kind: 'session-view', ownerId: id }
      }
    })
    await ctx.api.sessions.resize(info.id, HIDDEN_COLS, HIDDEN_ROWS)
    servingSessionId = info.id
  }
  const title = str(p.title)
  await ctx.api.sessions.setPage(
    id,
    {
      url,
      ...(title !== undefined ? { title } : {}),
      ...(command !== undefined ? { command } : {}),
      ...(cwd !== undefined ? { cwd } : {}),
      ...(ports ? { ports } : {})
    },
    servingSessionId
  )
  return { sessionId: id, view: { url, title } }
}

async function readSession(ctx: Ctx, key: string, p: Payload): Promise<unknown | NotServed> {
  const ref = str(p.sessionId) ?? ''
  // A tab running on another server, by its key or by a name no tab of this
  // host carries, is read by the window that shows it, from the owning
  // server over the fleet bridge (PRDCT-4166). Until then main answered
  // "no session" for every server tab an agent had just opened.
  if (isServerTabRef(ref)) return NOT_SERVED
  const host = targetHost(ctx, key)
  const target =
    ref === 'parent'
      ? await resolveOn(host, ref)
      : await findTarget(host, ownSessionRef(ref, ctx.callerSessionId))
  if (!target) return NOT_SERVED
  requireCaller(host, 'read')
  const requested = Math.min(Math.max(typeof p.lines === 'number' ? p.lines : 100, 1), 500)
  // A chat has no screen: its recent history, one line per thing said or
  // done, under the same envelope (PRDCT-4199).
  if (target.transport === 'events') {
    // Counted in lines, not events; the raw events stay out of an agent's
    // context (PRDCT-4666).
    // The status its agent ended on comes from the same pages (PRDCT-5166).
    const read = await readChatHistory(
      (before, limit) => ctx.api.sessions.history(target.id, before, limit),
      requested
    )
    return readAnswer(host, target, read.lines, read.status)
  }
  let screen: { lines: readonly string[] }
  try {
    screen = await ctx.api.sessions.screen(target.id, requested)
  } catch (err) {
    if (tagOf(err) === 'SessionScreenUnavailable') {
      // The window's text for a tab with nothing to read; any other reason
      // the host gives is said as it is, never hidden behind it.
      const message = (err as { message?: string }).message ?? ''
      throw new Error(
        message.includes('no terminal screen')
          ? `Session "${nameOf(ctx, target)}" has no terminal buffer (tab not mounted yet)`
          : `Session "${nameOf(ctx, target)}" could not be read: ${message}`
      )
    }
    throw err
  }
  return readAnswer(host, target, screen.lines)
}

async function sendToSession(ctx: Ctx, key: string, p: Payload): Promise<unknown | NotServed> {
  const ref = str(p.sessionId) ?? ''
  // A tab of another server is the window's (PRDCT-4193); so is a name no
  // tab of this host carries, which the window may know as a server tab's.
  if (isServerTabRef(ref)) return NOT_SERVED
  const host = targetHost(ctx, key)
  if (ref !== 'mine' && ref !== 'parent' && !(await findTarget(host, ref))) return NOT_SERVED
  const layouts = await allLayouts(ctx, key)
  return sendToTarget(
    host,
    { ref, message: str(p.message) ?? '', resume: p.resume === true },
    {
      // A self-addressed send: logged into the transport record, delivered
      // nowhere, typed nowhere (the solo lane's checkpoint).
      checkpoint: (self, name, message) => {
        const selfMode = modeOfSession(ctx, self)
        if (selfMode !== 'terminal' && !capturesExchange(selfMode))
          throw new Error(exchangeCaptureRefusal(selfMode))
        const endpoint = endpointOf(ctx, self, layouts)
        if (!endpoint) throw new Error('Exchange capture is not supported yet for this harness')
        const { text, provenance } = checkpointCapture(self, name, message)
        ctx.shell.captureMessage({
          ts: new Date().toISOString(),
          sender: endpoint,
          target: endpoint,
          text,
          provenance,
          delivered: false
        })
        return true
      },
      type: async (target, text, senderName) => {
        try {
          return await ctx.api.sessions.type(target.id, text, senderName)
        } catch (err) {
          const tag = tagOf(err)
          if (tag === 'SessionNotFound') throw new Error(`No session with id or name "${ref}"`)
          if (tag === 'SessionWriteRefused')
            throw new Error((err as { message?: string }).message ?? 'The write was refused')
          throw err
        }
      },
      // The Resume the person's button makes, under the same id, the
      // conversation resumed where the provider can (PRDCT-4193).
      resume: async (target) => {
        await ctx.api.sessions.restart(target.id, {}, false, undefined, true)
      },
      capture: ({ sender, target, text, provenance, delivered }) => {
        const from = endpointOf(ctx, sender, layouts)
        const to = endpointOf(ctx, target, layouts)
        if (from && to)
          ctx.shell.captureMessage({
            ts: new Date().toISOString(),
            sender: from,
            target: to,
            text,
            provenance,
            delivered
          })
      }
    }
  )
}

// ── Accounts: the pool's rule, shared with the routines (`served-accounts.ts`) ──

const resolveAccountRef = (
  ctx: Ctx,
  provider: AccountProvider,
  ref: string | undefined,
  model?: string,
  workspaceId?: string | null
): ServedPoolAccount => resolveAccountRefFrom(ctx.shell, provider, ref, model, workspaceId)

const providerOf = (ctx: Ctx, session: Session): AccountProvider | null => {
  const mode = modeOfSession(ctx, session)
  if (mode === 'claude' || mode === 'claude-agents') return 'claude'
  if (mode === 'codex') return 'codex'
  return null
}

async function switchAccount(ctx: Ctx, _key: string, p: Payload): Promise<unknown> {
  const ref = str(p.sessionId) ?? ''
  const id = ownSessionRef(ref, ctx.callerSessionId)
  const session = await ctx.api.sessions.get(id).catch(() => null)
  if (!session) throw new Error(`Unknown session "${ref}"`)
  const provider = providerOf(ctx, session)
  if (!provider)
    throw new Error(
      `Only a tab on a harness with a connection pool (${POOLED_NAMES}) runs on a connection`
    )
  const record = ctx.shell.record(session.id)
  const current =
    (provider === 'codex' ? record?.codexAccountId : record?.claudeProfileId) ?? 'default'
  const accountRef = str(p.account) ?? ''
  const workspaceId =
    record?.workspaceId ?? (ctx.win ? ctx.shell.workspaceOfWindow(ctx.win.id) : null)
  // `any` on a Claude tab of a workspace naming a Claude account is that
  // account (PRDCT-6183): `any` is not a pick. Already on it, the tab stays
  // and the agent is told why; an account named explicitly still moves it.
  const named =
    accountRef === 'any' ? workspaceAccountOf(ctx.shell, provider, workspaceId) : undefined
  if (named && 'refusal' in named) throw new Error(named.refusal)
  let target: { id: string; label: string }
  if (named) {
    target = named.account
    if (target.id === current) {
      return {
        sessionId: session.id,
        account: { id: target.id, label: target.label },
        resumed: false,
        switched: false,
        proposed: false,
        reason: workspaceAccountStays(
          (workspaceId && ctx.shell.workspaceName?.(workspaceId)) || workspaceId || '',
          target.label
        )
      }
    }
  } else if (accountRef === 'any') {
    const accounts = ctx.shell.accounts(provider)
    const next = pickAccount({
      accounts: poolOf(accounts),
      usage: usageOf(accounts, { model: record?.model }),
      preferredId: current,
      leavingId: current,
      preferWeeklyHeadroom: true
    })
    if (next === current) throw new Error('No other account of this provider has headroom')
    target = accounts.find((a) => a.id === next) ?? { id: next, label: next }
  } else {
    target = resolveAccountRef(ctx, provider, accountRef)
  }
  // The tab's own mode and its pin are the window's (the person sets them in
  // the tab's menu): asked of the window holding the tab when it is live,
  // decided from the preferences when it is not. A window that does not
  // answer in time keeps the whole call, as before.
  let own: { pinned: boolean; mode: AccountSwitchMode | null } = { pinned: false, mode: null }
  if (session.windowKey && ctx.shell.windowByKey(session.windowKey)) {
    const asked = await ctx
      .requestView<{
        pinned?: boolean
        mode?: AccountSwitchMode | null
      }>(session.windowKey, 'sessionSwitchState', { sessionId: session.id }, WINDOW_FACT_TIMEOUT_MS)
      .catch(() => null)
    if (!asked) return NOT_SERVED
    own = { pinned: asked.pinned === true, mode: asked.mode ?? null }
  }
  if (own.pinned) {
    throw new Error('This tab is pinned to its account; the user can unpin it from the tab menu')
  }
  const mode = own.mode ?? ctx.shell.switchMode(workspaceId)
  // A proposal is something the person sees: the window's.
  if (mode === 'propose') return NOT_SERVED
  if (target.id === current) {
    return {
      sessionId: session.id,
      account: { id: target.id, label: target.label },
      resumed: true,
      switched: true,
      proposed: false
    }
  }
  let resumed: boolean
  try {
    const restarted = await ctx.api.sessions.restart(
      session.id,
      spawnFieldsOf(provider, target) as AccountOverride
    )
    resumed = restarted.resumed
  } catch (err) {
    const message = (err as { message?: string }).message
    throw new Error(message || 'The switch failed')
  }
  return {
    sessionId: session.id,
    account: { id: target.id, label: target.label },
    resumed,
    switched: true,
    proposed: false
  }
}

// ── Opening a session ──

type OpenMode =
  | 'claude'
  | 'antigravity'
  | 'gemini'
  | 'codex'
  | 'pi'
  | 'opencode'
  | 'vibe'
  | 'terminal'

/** The profile ids of this Mac's launcher, read as their family. */
const LAUNCHER_FAMILIES: readonly LauncherFamily[] = [
  'claude',
  'antigravity',
  'codex',
  'pi',
  'opencode',
  'vibe'
]
const profileFamilyOf =
  (ctx: Ctx) =>
  (id: string): LauncherFamily | undefined =>
    LAUNCHER_FAMILIES.find((f) => ctx.shell.launchProfiles(f).some((x) => x.id === id))

/**
 * The successor of a tab (PRDCT-5678), before anything starts: the tab it
 * takes over from, the arguments that rule a successor out, the rule on that
 * tab's side; then that tab's launch where the call says nothing (never its
 * connection), its window and its workspace. Undefined for a plain open.
 */
async function successorOf(
  ctx: Ctx,
  key: string,
  p: Payload
): Promise<
  | { from: string; preview: HandoverPreview; p: Payload; windowKey: string; workspaceId?: string }
  | undefined
> {
  const ref = str(p.handover)
  if (ref === undefined) return undefined
  const fromSession = await getSession(ctx, ownSessionRef(ref, ctx.callerSessionId), ref)
  const refused = handoverOpenRefusal({
    attachToParent: p.attachToParent === true,
    ...(str(p.groupId) !== undefined ? { groupId: str(p.groupId) } : {}),
    ...(str(p.resumeSessionId) !== undefined ? { resume: str(p.resumeSessionId) } : {}),
    ...(str(p.workspace) !== undefined ? { workspace: str(p.workspace) } : {})
  })
  if (refused) throw new Error(refused)
  const preview = await previewHandOver(ctx, fromSession.id)
  // Its launch as the preview read it off the record, the one every road
  // starts a successor on. A server of this Mac released before it sends
  // none: main reads the same record with the host's own function.
  const source = preview.launch ?? handoverLaunch(ctx.shell.record(fromSession.id), fromSession)
  // Its workspace as the rule reads it: a record with none reads as its
  // folder's, and none stays none (never the caller's side).
  const workspaceId = preview.workspaceId ?? undefined
  return {
    from: fromSession.id,
    preview,
    // Its view decided once its launch is inherited: a profile it inherited
    // decides, none opens as a plain open would (`withOpenChat`).
    p: withOpenChat(
      inheritedOpenArgs(p as Payload & InheritableOpenArgs, source, profileFamilyOf(ctx)),
      ctx.shell.interactionMode?.() ?? 'terminal',
      process.platform
    ),
    windowKey: fromSession.windowKey || key,
    ...(workspaceId !== undefined ? { workspaceId } : {})
  }
}

async function openSession(ctx: Ctx, key: string, payload: Payload): Promise<unknown> {
  const successor = await successorOf(ctx, key, payload)
  const p = successor?.p ?? payload
  // The target group first, so a bad reference fails cleanly; its window is
  // where the tab opens when the group lives in another window. A successor
  // opens in the window and the workspace of the tab it takes over from.
  const groupRef = str(p.groupId)
  const target = groupRef
    ? resolveGroupRef(await allLayouts(ctx, key), key, groupRef, groupOptions(ctx))
    : null
  const spawnKey = successor?.windowKey ?? target?.windowKey ?? key
  const explicitWorkspace = str(p.workspace)
  const workspaceId = successor
    ? successor.workspaceId
    : explicitWorkspace
      ? resolveWorkspace(ctx, explicitWorkspace)
      : (target?.group.workspaceId ?? workspaceForSpawn(ctx, undefined))

  if (explicitWorkspace && target?.group.workspaceId && workspaceId !== target.group.workspaceId)
    throw new Error('The group and workspace arguments name different workspaces')

  const mode = (str(p.mode) as OpenMode | undefined) ?? 'claude'
  const {
    claudeMode,
    antigravityMode,
    codexMode,
    piMode,
    opencodeMode,
    vibeMode,
    dangerousMode,
    model,
    family
  } = resolveSpawnModes({
    mode,
    ...(p.dangerous !== undefined ? { dangerous: p.dangerous === true } : {}),
    ...(str(p.model) !== undefined ? { model: str(p.model) } : {})
  })
  const profileRef = resolveProfileRef(
    {
      mode,
      ...(p.chat !== undefined ? { chat: p.chat === true } : {}),
      ...(str(p.profile) !== undefined ? { profile: str(p.profile) } : {})
    },
    // The chat the launcher would open in that workspace: the person's own
    // chat profile when they set one. Until 3 November 2026 the built-in
    // replaced it, and a wave's Codex chats asked before every command.
    family ? ctx.shell.chatDefault(family, workspaceId) : undefined,
    // An omitted `chat` follows the person's launcher (PRDCT-4425); a host
    // with no setting keeps the terminal, as before 11 November 2026.
    ctx.shell.interactionMode?.() ?? 'terminal'
  )
  const launchProfileId =
    family && profileRef
      ? ctx.shell
          .launchProfiles(family)
          .find((x) => x.id === profileRef || x.name.toLowerCase() === profileRef.toLowerCase())?.id
      : undefined
  if (profileRef && family && !launchProfileId)
    throw new Error(`Unknown ${family} launch profile "${profileRef}"`)
  const accountRef = str(p.account)
  // Pi and OpenCode take one of this Mac's stored connections (PRDCT-4496).
  const providerHarness = piMode ? HARNESS_BY_ID.pi : opencodeMode ? HARNESS_BY_ID.opencode : null
  if (accountRef && !claudeMode && !codexMode && !providerHarness) {
    throw new Error(accountArgumentRefusal(mode))
  }
  let connectionFields: { connectionId?: string; connectionLabel?: string } = {}
  if (accountRef && providerHarness) {
    const picked = resolveProviderConnection(
      providerHarness,
      ctx.shell.providerConnectionViews?.() ?? [],
      accountRef
    )
    if (!picked.ok) throw new Error(picked.reason)
    connectionFields = providerConnectionSpawnFields(picked.connection)
  }
  // The account is judged for the model the tab will run: a Fable week
  // spent never costs a launch on Opus its account (PRDCT-4253). A launch
  // naming no model runs the one main remembers for its chat, a resumed
  // conversation its own, which nothing here knows (the shared caps judge).
  const resumeSessionId = str(p.resumeSessionId)
  const pooled: AccountProvider | null = claudeMode ? 'claude' : codexMode ? 'codex' : null
  const judgedModel =
    model ??
    (pooled && resumeSessionId === undefined
      ? ctx.shell.launchModel?.(pooled, launchProfileId, workspaceId)
      : undefined)
  const accountFields = pooled
    ? spawnFieldsOf(pooled, resolveAccountRef(ctx, pooled, accountRef, judgedModel, workspaceId))
    : {}
  // The writing style, passed untouched: the spawn resolves it (PRDCT-5166).
  const styleField = openStyleField(mode, str(p.style))
  const cwd = str(p.cwd) ?? ''
  const command = str(p.command)
  const prompt = str(p.prompt)
  const provider = str(p.provider)
  const thinking = str(p.thinking)
  let info: { id: string; folderName: string }
  try {
    info = await ctx.api.sessions.start({
      cwd,
      windowKey: spawnKey,
      options: {
        claudeMode,
        antigravityMode,
        codexMode,
        piMode,
        opencodeMode,
        vibeMode,
        dangerousMode,
        ...(model !== undefined ? { model } : {}),
        ...(launchProfileId !== undefined ? { launchProfileId } : {}),
        ...accountFields,
        ...connectionFields,
        // A past conversation reopened (PRDCT-4236): the History's id, for
        // the spawn's --resume (Claude), resume (Codex) or --session (Pi).
        ...(resumeSessionId !== undefined ? { resumeSessionId } : {}),
        // The mode and the effort to start at (PRDCT-4236): the caller's, or
        // the ones a resumed conversation last ran at. Bypass is the flag.
        ...launchModeFields({
          claudeMode,
          codexMode,
          antigravityMode,
          vibeMode,
          dangerousMode,
          permissionMode: p.permissionMode,
          effort: p.effort,
          allowDangerous: p.allowDangerous
        }),
        ...(piMode && provider !== undefined ? { piProvider: provider } : {}),
        ...(piMode && thinking !== undefined ? { piThinking: thinking } : {}),
        ...(mode === 'terminal' && command ? { initialCommand: command } : {}),
        autoExecute: mode === 'terminal' && !!command && p.autoRun !== false,
        ...(mode !== 'terminal' && prompt ? { initialPrompt: prompt } : {}),
        ...styleField,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        // Persisted lineage folds the tab under its caller. Separate tabs
        // keep the in-memory messaging link below without sidebar nesting.
        ...(p.attachToParent === true && ctx.callerSessionId
          ? { spawnedBy: ctx.callerSessionId }
          : {}),
        // The opener, nested or not, on the record (PRDCT-4192): what the
        // name tie-break read once this process's memory of the open is gone.
        // A successor (PRDCT-5678) starts where the tab it takes over from
        // sits, answering that tab's opener, never the caller: no opener at
        // all when that tab had none.
        ...(successor
          ? {
              ...(successor.preview.under ? { spawnedBy: successor.preview.under } : {}),
              ...(successor.preview.openedBy ? { openedBy: successor.preview.openedBy } : {})
            }
          : ctx.callerSessionId
            ? { openedBy: ctx.callerSessionId }
            : {})
      }
    })
  } catch (err) {
    const tag = tagOf(err)
    if (tag === 'SessionStartFailed' || tag === 'CapabilityUnavailable')
      throw new Error((err as { message?: string }).message ?? 'The session could not start')
    throw err
  }
  // The tab exists from here on: every step after it is best effort, said in
  // the answer beside the tab's id, never thrown (PRDCT-4507).
  const warnings: string[] = []
  // Attached, the new record is the server's: read again before it is named.
  await afterSpawn(warnings, 'records', () => ctx.shell.syncRecords?.())
  // The parent link for "parent": only when the open came from inside
  // another tab (an agent's delegation), never from the app's own UI.
  // A successor's is the opener of the tab it takes over from.
  const opener = successor ? successor.preview.openedBy : ctx.callerSessionId
  if (opener) ctx.shell.setParent(info.id, opener)
  const name = str(p.name)
  // A successor's name is the handover's to give.
  if (name && !successor)
    await afterSpawn(warnings, 'name', () => ctx.api.sessions.rename(info.id, name))
  // The tab enters the window's sidebar: the first row of its group, or the
  // first row of the sidebar; the window takes it in from its record.
  const placed = await afterSpawn(warnings, target ? 'group' : 'place', () =>
    ctx.api.sidebar.placeSession({
      windowKey: spawnKey,
      sessionId: info.id,
      groupId: target?.group.id ?? null
    })
  )
  let landed = placed ? (target?.group.id ?? null) : null
  // Opened nested, the tab lands right after its caller, inside the caller's
  // group when it has one, as a nesting by drag places it (PRDCT-4997): at the
  // top of the sidebar it would come out of that group as a row of its own
  // each time the group folds (PRDCT-5484). A group the call names wins; a
  // caller this window's layout does not show leaves the tab where it is.
  const caller = ctx.callerSessionId
  if (placed && !target && p.attachToParent === true && caller) {
    await afterSpawn(warnings, 'nest', async () => {
      const layout = await ctx.api.sidebar.getLayout(spawnKey)
      if (!layoutRowIds(layout).includes(caller)) return
      const moved = await ctx.api.sidebar.moveItems({
        windowKey: spawnKey,
        itemIds: [info.id],
        targetId: caller,
        position: 'after'
      })
      landed = moved.groups.find((g) => g.sessionIds.includes(info.id))?.id ?? null
    })
  }
  // The handover itself, once the tab is in the sidebar: written and told on
  // the server, main's memory of the openers brought in line, the rows placed
  // in the window that holds the tab taken over from. A failure leaves the
  // tab open and says how to finish (PRDCT-5678).
  let handover: ReturnType<typeof handoverAnswer> | undefined
  if (successor) {
    try {
      const plan = await handOver(ctx, successor.from, info.id, name ? { name } : {})
      await ctx.shell.syncRecords?.()
      landed = (await placeHandover(ctx, spawnKey, successor.from, info.id, plan)) ?? landed
      handover = handoverAnswer(plan, parentOfSession(ctx, info.id))
    } catch (err) {
      warnings.push(handoverNotMade(err))
    }
  }
  // With no window to mount a pane, nothing would ever start the process.
  if (!ctx.shell.windowByKey(spawnKey)) {
    await afterSpawn(warnings, 'size', () =>
      ctx.api.sessions.resize(info.id, HIDDEN_COLS, HIDDEN_ROWS)
    )
  }
  // An agent's delegation is a transport event (PRDCT-1568), recorded with
  // its launch prompt, when the harness table says it is captured; a capture
  // never fails an open whose tab exists (PRDCT-4507).
  if (ctx.callerSessionId && mode !== 'terminal' && capturesExchange(mode)) {
    try {
      const layouts = await allLayouts(ctx, key)
      const [spawner, spawned] = await Promise.all([
        ctx.api.sessions.get(ctx.callerSessionId).catch(() => null),
        ctx.api.sessions.get(info.id).catch(() => null)
      ])
      const from = spawner ? endpointOf(ctx, spawner, layouts) : null
      const to = spawned ? endpointOf(ctx, spawned, layouts) : null
      if (from && to) {
        ctx.shell.captureTabSpawn({
          ts: new Date().toISOString(),
          spawner: from,
          session: to,
          prompt: prompt || null,
          model: model ?? null
        })
      }
    } catch {
      // observability only
    }
  }
  return withWarnings(
    { sessionId: info.id, groupId: landed, ...(handover ? { handover } : {}) },
    warnings
  )
}

// ── Launching a pinned group ──

/** The pin's live group, by served launch, for a window that is not there
 *  to be asked; a window's own launches are its own memory. */
const launched = new Map<string, string>()

/** The renderer's `handleLaunchGroup` resolution: an optional workspace
 *  narrows the pool; an id, an exact name, a case-insensitive name; a name
 *  in several workspaces resolves to the caller's, then the window's. */
function resolvePin(ctx: Ctx, p: Payload): PinnedBlueprint {
  const ref = str(p.group) ?? ''
  const pins = ctx.shell.pins()
  const explicit = str(p.workspace)
  const pool = explicit
    ? (() => {
        const ws = resolveWorkspace(ctx, explicit)
        return pins.filter((pin) => pin.workspaceId === ws)
      })()
    : pins
  const byId = pool.find((pin) => pin.id === ref)
  const named = byId
    ? [byId]
    : (() => {
        const exact = pool.filter((pin) => pin.name === ref)
        if (exact.length > 0) return exact
        return pool.filter((pin) => pin.name.toLowerCase() === ref.toLowerCase())
      })()
  let pin = named.length === 1 ? named[0] : undefined
  if (!pin && named.length > 1) {
    const callerWs = workspaceForSpawn(ctx, undefined)
    const inCallerWs = callerWs ? named.filter((x) => x.workspaceId === callerWs) : []
    if (inCallerWs.length === 1) pin = inCallerWs[0]
    if (!pin) {
      const activeWs = ctx.win ? ctx.shell.workspaceOfWindow(ctx.win.id) : null
      const inActiveWs = activeWs ? named.filter((x) => x.workspaceId === activeWs) : []
      if (inActiveWs.length === 1) pin = inActiveWs[0]
    }
    if (!pin) {
      const qualified = named
        .map((x) => `${workspaceNameOf(ctx, x.workspaceId) ?? '?'}/${x.name} (${x.id})`)
        .join(', ')
      throw new Error(
        `Pinned group "${ref}" is ambiguous across workspaces — pass the workspace parameter or an id. Candidates: ${qualified}`
      )
    }
  }
  if (!pin) {
    const available = pool.map((x) => x.name).join(', ') || '(none)'
    throw new Error(`No pinned group "${ref}". Available: ${available}`)
  }
  return pin
}

/** The spawn fields for a pinned session's account (ADR 0002): what the
 *  file names by label, `any` or nothing for the pool's pick. A name this
 *  Mac does not know falls back to the Default, and says so. Nothing named
 *  in a workspace naming a Claude account takes that one (PRDCT-6183),
 *  strictly: a label that no longer resolves refuses this session, said in
 *  the notice, and never falls back to the Default. */
function pinnedAccountFields(
  ctx: Ctx,
  session: PinnedBlueprintSession,
  groupName: string,
  pinOtherProvider: boolean,
  workspaceId: string | undefined
): AccountOverride {
  const provider: AccountProvider | null = session.codexMode
    ? 'codex'
    : session.claudeAgentsMode || (session.claudeMode && !pinOtherProvider)
      ? 'claude'
      : null
  if (!provider) return {}
  // A pinned session names no model: it starts on the one its family's
  // selected profile remembers, and its account is judged for that one, as
  // the window's pinned groups do (`pinned-store.ts`). `claude agents` runs
  // no chat, so the shared caps judge it.
  const model = session.claudeAgentsMode
    ? undefined
    : ctx.shell.launchModel?.(provider, undefined, workspaceId)
  let account: { id: string; label: string }
  // In a workspace naming a Claude account (PRDCT-6183), with "Use the
  // recommended account" on, a saved label is not read, as the window's
  // pinned groups do (`pinned-store.ts`): the session runs on the
  // workspace's account. Elsewhere the saved label is read as before.
  const unread =
    session.account !== undefined &&
    ctx.shell.useRecommendedAccount?.() === true &&
    workspaceAccountOf(ctx.shell, provider, workspaceId) !== undefined
  if (!session.account || unread) {
    try {
      account = resolveAccountRef(ctx, provider, undefined, model, workspaceId)
    } catch (error) {
      ctx.shell.notify(groupName, error instanceof Error ? error.message : String(error))
      throw error
    }
    return spawnFieldsOf(provider, account)
  }
  try {
    account = resolveAccountRef(ctx, provider, session.account, model, workspaceId)
  } catch {
    // In a workspace naming a Claude account (PRDCT-6183), a saved label that
    // is no account any more counts as nothing named: the workspace's
    // account, or its refusal, never the Default.
    if (workspaceAccountOf(ctx.shell, provider, workspaceId) !== undefined) {
      try {
        account = resolveAccountRef(ctx, provider, undefined, model, workspaceId)
      } catch (error) {
        ctx.shell.notify(groupName, error instanceof Error ? error.message : String(error))
        throw error
      }
      return spawnFieldsOf(provider, account)
    }
    const fallback = ctx.shell.accounts(provider).find((a) => a.id === 'default')
    account = fallback ?? { id: 'default', label: 'Default' }
    ctx.shell.notify(
      groupName,
      `Account "${session.account}" is not set up on this Mac: "${session.name}" starts on the Default account.`
    )
  }
  return spawnFieldsOf(provider, account)
}

/** The renderer's `resolveGroupDefaults`: the brief a later `+` starts on
 *  and where it opens, from the root session carrying a brief, then the
 *  first carrying one, then the first declared. */
function groupDefaults(pin: PinnedBlueprint): { prompt: string | null; rootSession: boolean } {
  const entry =
    pin.sessions.find((s) => s.rootSession && s.prompt) ??
    pin.sessions.find((s) => s.prompt) ??
    pin.sessions[0] ??
    null
  return { prompt: pin.prompt ?? entry?.prompt ?? null, rootSession: entry?.rootSession === true }
}

async function launchGroup(ctx: Ctx, key: string, p: Payload): Promise<unknown> {
  const pin = resolvePin(ctx, p)
  // Whether the pin is running or hidden is the window's memory: asked of
  // the routed window when it is live. A running group is answered as such;
  // a hidden one is shown by the window (NOT_SERVED); a window that does not
  // answer in time keeps the call. With no window, this process remembers
  // the launches it served.
  if (ctx.shell.windowByKey(key)) {
    const state = await ctx
      .requestView<{
        state: 'idle' | 'active-visible' | 'active-hidden'
        groupId: string | null
      }>(key, 'pinnedState', { pinnedId: pin.id }, WINDOW_FACT_TIMEOUT_MS)
      .catch(() => null)
    if (!state) return NOT_SERVED
    if (state.state === 'active-visible')
      return { pinnedId: pin.id, groupId: state.groupId, status: 'already-running' }
    if (state.state === 'active-hidden') return NOT_SERVED
  } else {
    const groupId = launched.get(pin.id)
    const layouts = groupId ? await allLayouts(ctx, key) : []
    if (groupId && layouts.some((l) => l.groups.some((g) => g.id === groupId)))
      return { pinnedId: pin.id, groupId, status: 'already-running' }
  }

  const spawned: { id: string; cwd: string }[] = []
  for (const session of pin.sessions) {
    try {
      const vibeMode = session.vibeMode
      const pinOtherProvider = !!(
        session.antigravityMode ||
        session.codexMode ||
        session.piMode ||
        session.opencodeMode ||
        vibeMode ||
        session.claudeAgentsMode
      )
      const atRoot = session.rootSession === true && !!pin.workspaceRoot
      const spawnCwd = atRoot ? (pin.workspaceRoot as string) : session.cwd
      // `claude agents` is spawned bare and rejects a positional prompt; the
      // path tokens expand against the workspace root and the project dir.
      const initialPrompt = session.claudeAgentsMode
        ? undefined
        : session.prompt
          ? substituteTokens(session.prompt, pin.workspaceRoot ?? pin.rootDir ?? null, session.cwd)
          : undefined
      const info = await ctx.api.sessions.start({
        cwd: spawnCwd,
        windowKey: key,
        options: {
          claudeMode: pinOtherProvider ? false : session.claudeMode,
          antigravityMode: session.antigravityMode,
          codexMode: session.codexMode,
          ...(session.piMode !== undefined ? { piMode: session.piMode } : {}),
          ...(session.opencodeMode !== undefined ? { opencodeMode: session.opencodeMode } : {}),
          ...(vibeMode !== undefined ? { vibeMode } : {}),
          ...(session.claudeAgentsMode !== undefined
            ? { claudeAgentsMode: session.claudeAgentsMode }
            : {}),
          dangerousMode: session.dangerousMode,
          ...(initialPrompt !== undefined ? { initialPrompt } : {}),
          ...pinnedAccountFields(
            ctx,
            session,
            pin.name,
            pinOtherProvider,
            pin.workspaceId ?? undefined
          ),
          // The pin's workspace wins over the window's: a launch of a hidden
          // workspace's pin must not leak its sessions into the view.
          ...(pin.workspaceId ? { workspaceId: pin.workspaceId } : {})
        }
      })
      if (session.name !== info.folderName) {
        await ctx.api.sessions.rename(info.id, session.name).catch(() => undefined)
      }
      spawned.push({ id: info.id, cwd: info.cwd })
    } catch (err) {
      console.error(`[pinned] Failed to spawn session "${session.name}":`, err)
    }
  }
  if (spawned.length === 0) {
    throw new Error(
      `Launching "${pin.name}" spawned no sessions — check that its directories exist`
    )
  }
  const terminals = pin.terminals.map((t) => ({
    id: crypto.randomUUID(),
    command: t.command,
    commandMode: t.commandMode,
    color: t.color,
    ...(t.icon !== undefined ? { icon: t.icon } : {}),
    ...(t.cwd !== undefined ? { cwd: t.cwd } : {}),
    ...(t.autoLaunchLocalhost !== undefined ? { autoLaunchLocalhost: t.autoLaunchLocalhost } : {}),
    ...(t.serverUrl !== undefined ? { serverUrl: t.serverUrl } : {}),
    ...(t.groupView !== undefined ? { groupView: t.groupView } : {}),
    sessionId: null
  }))
  // What the person sees on clicking the group: a terminal's served page or
  // the group's own page; the shared rule owns the precedence.
  const declaredView = resolveDeclaredGroupView(terminals, pin.view ?? null, pin.name)
  const defaults = groupDefaults(pin)
  const { group } = await ctx.api.sidebar.createGroup({
    windowKey: key,
    group: {
      name: pin.name,
      sessionIds: spawned.map((s) => s.id),
      cwd: pin.cwd ?? spawned[0].cwd,
      color: pin.color ?? null,
      prompt: defaults.prompt,
      rootSession: defaults.rootSession,
      // The pin the group came from, as the renderer's own launch stamps it.
      templateId: pin.id,
      terminals,
      ...(declaredView
        ? {
            view: {
              url: declaredView.url,
              ...(declaredView.title !== undefined ? { title: declaredView.title } : {}),
              terminalId: declaredView.terminalId
            }
          }
        : {}),
      ...(pin.workspaceId ? { workspaceId: pin.workspaceId } : {})
    }
  })
  // The sessions have no pane until the window takes them in; with no
  // window, nothing else would start them.
  if (!ctx.shell.windowByKey(key)) {
    for (const s of spawned)
      await ctx.api.sessions.resize(s.id, HIDDEN_COLS, HIDDEN_ROWS).catch(() => undefined)
  }
  launched.set(pin.id, group.id)
  // The windows learn which pin this group belongs to.
  ctx.shell.publish(
    { _tag: 'pinned_group.launched', pinnedId: pin.id, groupId: group.id, windowKey: key },
    key
  )
  return { pinnedId: pin.id, groupId: group.id, status: 'launched' }
}

/** Tests only: forget the launches this process served. */
export function resetServedLaunchesForTests(): void {
  launched.clear()
}

export const sessionTools = {
  rename,
  others: { setSessionView, readSession, sendToSession, switchAccount, openSession, launchGroup }
} as const
