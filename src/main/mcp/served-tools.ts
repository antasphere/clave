/**
 * The agent tools the server serves: the wave 3 seven (`clave_list`,
 * `createGroup`, `rename` of a group, `setGroupView`, `moveSession`,
 * `addGroupTerminal`, `closeSession`) in this file, and the wave 4 seven
 * (`rename` of a tab, `setSessionView`, `readSession`, `sendToSession`,
 * `switchAccount`, `openSession`, `launchGroup`) in
 * `served-session-tools.ts`, all mapped onto the server's commands and
 * queries through the typed client instead of a window's store. Each
 * answers the SAME result shape and the SAME error texts as the renderer's
 * handler it replaces (`src/renderer/src/lib/mcp-dispatcher.ts`), so an
 * agent or a spec sees no difference but the road (`noteRoad`).
 *
 * No Electron here: the shell's facts come in through `ServedShell`
 * (`served-core.ts`), so the module is tested on fakes. A command this
 * module cannot finish on the server answers `NOT_SERVED`, and the caller
 * sends it to the window as before.
 */
import { noteRoad } from './roads'
import { PORTS_WITHOUT_GROUP_VIEW_REFUSAL, pagePorts, portsOf } from './view-tools'
import { ownSessionRef } from '../../shared/own-session-ref'
import {
  AGENT_MODES,
  type Ctx,
  NOT_SERVED,
  type NotServed,
  type Payload,
  type ServedContext,
  type ToolWindow,
  allLayouts,
  endpointOf,
  getSession,
  groupOfSession,
  groupOptions,
  layoutNestRecords,
  modeOf,
  resolveGroupRef,
  resolveWorkspace,
  str,
  tagOf,
  workspaceForSpawn,
  workspaceNameOf
} from './served-core'
import { parentOfSession, sessionTools } from './served-session-tools'
import { workTools } from './served-work-tools'
import { nestTools } from './served-nest-tools'
import { withNested } from '@clave/contract/nest-rules'
import { isServerTabRef } from './session-targets'
import { ATTACHED_COMMANDS, attachedShell } from './served-attached'
import {
  DEFAULT_INTERACTION_MODE,
  HARNESSES,
  HARNESS_BY_ID,
  type HarnessId
} from '../../shared/harness'
import {
  harnessProviderConnections,
  providerConnectionLeft
} from '../../shared/provider-connection-pick'
import type { PiStartModel } from '../../shared/pi-start-model'
import {
  launchOptions as launchOptionsOf,
  type LaunchModel,
  type LaunchOptions
} from '../../shared/launch-options'
import type { LaunchProfile } from '../../shared/agent-launch'
import { isAccountPoolId, type ConnectionPoolId } from '../../shared/connection'
import { resolveProfileRef } from '../../shared/open-session-modes'
import {
  pinnedPiModels,
  piStartModels,
  providerHarnessModels,
  providerPoolConnections,
  type ProviderListingDeps
} from './provider-launch-listing'

export {
  NOT_SERVED,
  type NotServed,
  type ToolWindow,
  type ServedWorkspace,
  type ServedAccount,
  type ServedShell,
  type ServedContext,
  type GroupRefOptions,
  type ResolvedGroup,
  modeOf,
  resolveGroupRef
} from './served-core'
import { listedStyle } from '../../shared/open-session-modes'
import { connectionOfWorkspace } from './served-accounts'

// ── The tools ──

async function createGroup(ctx: Ctx, key: string, p: Payload): Promise<unknown> {
  const workspaceId = workspaceForSpawn(ctx, str(p.workspace))
  const prompt = str(p.prompt)
  const { group } = await ctx.api.sidebar.createGroup({
    windowKey: key,
    group: {
      name: str(p.name) ?? '',
      ...(prompt ? { prompt } : {}),
      ...(workspaceId !== undefined ? { workspaceId } : {})
    }
  })
  return {
    groupId: group.id,
    name: group.name,
    workspaceId: group.workspaceId ?? null,
    prompt: group.prompt ?? null
  }
}

async function renameGroup(ctx: Ctx, key: string, p: Payload): Promise<unknown> {
  const id = str(p.id) ?? ''
  const name = str(p.name) ?? ''
  const holder = (await allLayouts(ctx, key)).find((l) => l.groups.some((g) => g.id === id))
  if (!holder) throw new Error(`No group with id "${id}"`)
  try {
    await ctx.api.sidebar.renameGroup({ windowKey: holder.windowKey, groupId: id, name })
  } catch (err) {
    if (tagOf(err) === 'GroupNotFound') throw new Error(`No group with id "${id}"`)
    throw err
  }
  return { renamed: id, name }
}

async function setGroupView(ctx: Ctx, key: string, p: Payload): Promise<unknown> {
  const layouts = await allLayouts(ctx, key)
  const { group, windowKey } = resolveGroupRef(
    layouts,
    key,
    str(p.groupId) ?? '',
    groupOptions(ctx)
  )
  if (p.url === null) {
    await ctx.api.sidebar.setGroupView({ windowKey, groupId: group.id, view: null })
    return { groupId: group.id, view: null }
  }
  const url = (str(p.url) ?? '').trim()
  if (url.startsWith('/')) {
    if (!/\.html?$/i.test(url)) {
      throw new Error('A file view must be an .html/.htm file (or pass an http(s) URL)')
    }
    const kind = await ctx.shell.statKind(url).catch(() => null)
    if (kind !== 'file') throw new Error(`No file at "${url}"`)
  } else if (!/^https?:\/\//i.test(url)) {
    throw new Error('url must be an http(s) URL or an absolute .html file path')
  }
  const terminalId = str(p.terminalId)
  if (terminalId && !group.terminals.some((t) => t.id === terminalId)) {
    throw new Error(`Group has no terminal "${terminalId}"`)
  }
  const title = str(p.title)
  // PRDCT-4500: the other loopback ports the page calls, a localhost page's alone.
  const ports = pagePorts(url, portsOf(p.ports))
  const view = { url, title, terminalId: terminalId ?? null, ...(ports ? { ports } : {}) }
  await ctx.api.sidebar.setGroupView({
    windowKey,
    groupId: group.id,
    view: {
      url,
      ...(title !== undefined ? { title } : {}),
      terminalId: terminalId ?? null,
      ...(ports ? { ports } : {})
    }
  })
  const linked = terminalId ? group.terminals.find((t) => t.id === terminalId) : undefined
  if (linked && linked.serverUrl === url && !linked.groupView) {
    await ctx.api.sidebar.updateTerminal({
      windowKey,
      groupId: group.id,
      terminalId: linked.id,
      patch: { groupView: true }
    })
  }
  return { groupId: group.id, view }
}

async function moveSession(ctx: Ctx, key: string, p: Payload): Promise<unknown> {
  const ref = str(p.sessionId) ?? ''
  const id = ownSessionRef(ref, ctx.callerSessionId)
  if (!id) throw new Error(`No session with id "${ref}"`)
  await getSession(ctx, id, ref)

  let placeKey = key
  let moved = false
  const target = ctx.targetWindow
  if (target && target.id !== ctx.win?.id) {
    const targetKey = ctx.shell.keyOf(target)
    if (!targetKey) throw new Error('Clave window not available')
    // The waiter is registered BEFORE the move: the ack can only ever answer
    // this wait, never a stale one.
    const adopted = ctx.shell.awaitRehomed([id])
    const outcome = await ctx.api.sidebar.moveSessions({
      sessionIds: [id],
      targetWindowKey: targetKey,
      focus: true
    })
    const refused = outcome.refused.find((r) => r.sessionId === id)
    if (refused) {
      adopted.catch(() => undefined)
      throw new Error(
        refused.reason === 'not-tmux'
          ? 'This session is not tmux-backed and cannot move between windows'
          : `Session ${id} is not live`
      )
    }
    await adopted
    placeKey = targetKey
    moved = true
  }

  const groupRef = str(p.groupId) ?? ''
  // The renderer resolved the group in the window the session lives in.
  const layout = await ctx.api.sidebar.getLayout(placeKey)
  // The tab moves with the tabs nested under it, as the sidebar's own move
  // takes them (PRDCT-4997): left behind, they would come out of the group
  // as rows of their own each time it folds (PRDCT-5484). Only those this
  // window's layout holds: a tab moved here from another window comes alone.
  const itemIds = withNested(layoutNestRecords(ctx, layout), [id])
  if (groupRef === 'root') {
    await ctx.api.sidebar.moveItems({
      windowKey: placeKey,
      itemIds,
      targetId: null,
      position: 'after'
    })
    return { sessionId: id, groupId: null }
  }
  const { group } = resolveGroupRef([layout], placeKey, groupRef, groupOptions(ctx))
  const recordWs = ctx.shell.record(id)?.workspaceId ?? null
  // Aligning a tab's workspace to its group's is the window's work still.
  if (!moved && (group.workspaceId ?? null) !== recordWs) return NOT_SERVED
  await ctx.api.sidebar.moveItems({
    windowKey: placeKey,
    itemIds,
    targetId: group.id,
    position: 'inside'
  })
  return { sessionId: id, groupId: group.id }
}

async function addGroupTerminal(ctx: Ctx, key: string, p: Payload): Promise<unknown> {
  const layouts = await allLayouts(ctx, key)
  const { group, windowKey } = resolveGroupRef(
    layouts,
    key,
    str(p.groupId) ?? '',
    groupOptions(ctx)
  )
  const command = str(p.command) ?? ''
  const commandMode = p.commandMode === 'prefill' ? 'prefill' : 'auto'
  const serverUrl = str(p.serverUrl)
  if (p.groupView && !serverUrl) {
    throw new Error('groupView requires a serverUrl — the group view shows that URL')
  }
  // PRDCT-4500: the ports go with the group's page, so only with groupView.
  const askedPorts = portsOf(p.ports)
  if (askedPorts && askedPorts.length > 0 && !p.groupView)
    throw new Error(PORTS_WITHOUT_GROUP_VIEW_REFUSAL)
  const ports = p.groupView && serverUrl ? pagePorts(serverUrl, askedPorts) : undefined
  const memberCwd = group.sessionIds
    .map((sid) => ctx.shell.record(sid))
    .find((r) => r !== undefined)?.cwd
  const groupCwd = group.cwd ?? memberCwd ?? null
  const explicitCwd = str(p.cwd)
  const cwd = explicitCwd ?? groupCwd
  if (!cwd) throw new Error('Group has no working directory — pass an explicit cwd')

  const terminalId = ctx.shell.mintTerminalId()
  await ctx.api.sidebar.addTerminal({
    windowKey,
    groupId: group.id,
    terminal: {
      id: terminalId,
      command,
      commandMode,
      color: str(p.color) ?? 'green',
      icon: str(p.icon) ?? 'terminal',
      cwd: explicitCwd && explicitCwd !== groupCwd ? explicitCwd : null,
      ...(serverUrl !== undefined ? { serverUrl } : {}),
      ...(p.groupView === true ? { groupView: true } : {}),
      sessionId: null
    }
  })
  if (p.groupView && serverUrl) {
    await ctx.api.sidebar.setGroupView({
      windowKey,
      groupId: group.id,
      view: {
        url: serverUrl,
        ...(command ? { title: command } : {}),
        terminalId,
        ...(ports ? { ports } : {})
      }
    })
  }
  if (p.launch === false) return { terminalId, groupId: group.id, sessionId: null }

  const info = await ctx.api.sessions.start({
    cwd,
    windowKey,
    options: {
      claudeMode: false,
      ...(command ? { initialCommand: command } : {}),
      autoExecute: !!command && commandMode === 'auto',
      ...(group.workspaceId !== undefined ? { workspaceId: group.workspaceId } : {}),
      link: { kind: 'group-terminal', groupId: group.id, terminalId }
    }
  })
  // A terminal with no pane never gets its sized start otherwise.
  ctx.shell.startPty(info.id, 120, 30)
  await ctx.api.sidebar.updateTerminal({
    windowKey,
    groupId: group.id,
    terminalId,
    patch: { sessionId: info.id }
  })
  return { terminalId, groupId: group.id, sessionId: info.id }
}

async function closeSession(ctx: Ctx, key: string, p: Payload): Promise<unknown> {
  const ref = str(p.sessionId) ?? ''
  const id = ownSessionRef(ref, ctx.callerSessionId)
  const session = await getSession(ctx, id, ref)

  // An agent-initiated close is recorded with the closing tab as `closer`
  // BEFORE the stop, while its identity is still known. Capture is
  // observability: it never fails the close.
  if (AGENT_MODES.has(modeOf(ctx.shell.record(id), session.provider))) {
    try {
      const layouts = await allLayouts(ctx, key)
      const closerSession = ctx.callerSessionId
        ? await ctx.api.sessions.get(ctx.callerSessionId).catch(() => null)
        : null
      const subject = endpointOf(ctx, session, layouts)
      const closer = closerSession ? endpointOf(ctx, closerSession, layouts) : null
      // The renderer's capture threw (and dropped the event) on a Pi closer.
      if (subject && (closerSession === null || closer !== null)) {
        ctx.shell.captureTabClosed({
          ts: new Date().toISOString(),
          session: subject,
          by: 'agent',
          closer
        })
      }
    } catch {
      // observability only
    }
  }

  // The History remembers what the tab ran on, read from its record before
  // the stop deletes it (PRDCT-4236, round 6).
  await ctx.shell.historyRestamp?.(id)
  await ctx.api.sessions.stop(id)
  for (let i = 0; i < 40; i++) {
    const current = await ctx.api.sessions.get(id).catch(() => null)
    if (!current || current.state === 'ended') break
    await ctx.shell.sleep(50)
  }
  for (const serving of ctx.shell.servingSessionsOf(id)) {
    await ctx.api.sessions.stop(serving).catch(() => undefined)
  }
  await ctx.api.sidebar.removeSession({ windowKey: session.windowKey || key, sessionId: id })
  return { closed: id }
}

const dedupeById = <T extends { id: string }>(items: T[]): T[] => {
  const seen = new Set<string>()
  return items.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true)))
}

const parentIdOf = (parentId: string | null | undefined): { parentId?: string } =>
  parentId ? { parentId } : {}

async function list(ctx: Ctx, key: string, p: Payload): Promise<unknown> {
  const activeWorkspaceId = ctx.win ? ctx.shell.workspaceOfWindow(ctx.win.id) : null
  const scope = str(p.workspace) ?? 'all'
  // 'active' with no workspace on the window keeps everything, as the
  // aggregate over the windows did.
  const scopeId: string | 'all' =
    scope === 'all'
      ? 'all'
      : scope === 'active'
        ? (activeWorkspaceId ?? 'all')
        : resolveWorkspace(ctx, scope)
  const inScope = (workspaceId: string | null | undefined): boolean =>
    scopeId === 'all' || workspaceId === scopeId || workspaceId == null

  const [allSessions, layouts] = await Promise.all([
    ctx.api.sessions.list(),
    ctx.api.sidebar.listLayouts()
  ])
  const windowIdOf = (windowKey: string): number | null =>
    ctx.shell.windowByKey(windowKey)?.id ?? null

  const sessions = allSessions
    .map((s) => ({ s, record: ctx.shell.record(s.id) }))
    .filter(({ record }) => inScope(record?.workspaceId))
    .map(({ s, record }) => ({
      id: s.id,
      // The tab "parent" reaches from it, as the daemon's road and the
      // window's say (PRDCT-4507), by the messaging tools' own rule
      // (`parentOfSession`, PRDCT-5678): the record's opener, else the tab it
      // is nested under, main's lineage only for a tab with no record here.
      // One rule, so the same tab never has a parent in one listing and
      // another in a message (PRDCT-4997).
      ...parentIdOf(parentOfSession(ctx, s.id)),
      name: s.title,
      cwd: s.cwd,
      mode: modeOf(record, s.provider),
      // What the tab runs on, from its record, under the daemon's names
      // (PRDCT-4496): on a connection the model's plain id, else what the
      // agent reported.
      model: record?.model ?? null,
      launchProfileId: record?.launchProfileId ?? null,
      alive: s.state !== 'ended',
      // The window's listing never said 'ended' (its run state has no such
      // word; an ended tab kept its last state or none): the same vocabulary.
      agentState: s.state === 'ended' ? null : s.state,
      account: record ? ctx.shell.accountOf(record) : null,
      // PRDCT-4540: a tab whose process left its connection says so.
      connectionLeft: record ? providerConnectionLeft(record) : null,
      // PRDCT-5399: the limit its CLI reported, open until a turn is served.
      limit: record?.limitReported ?? null,
      groupId: groupOfSession(layouts, s.id)?.id ?? null,
      view: record?.view ? { url: record.view.url, title: record.view.title ?? null } : null,
      workspaceId: record?.workspaceId ?? null,
      workspaceName: workspaceNameOf(ctx, record?.workspaceId),
      windowId: windowIdOf(s.windowKey),
      // Which wave or lane the tab works on, as its record keeps it (PRDCT-4123).
      work: record?.work ?? null,
      // Which projects the tab works on, as Jev last read it (PRDCT-5179):
      // the status and each named project's share; absent when never read.
      ...(record?.projects && {
        projects: {
          status: record.projects.status,
          names: record.projects.picks.map((pick) => ({ name: pick.name, share: pick.p }))
        }
      }),
      // The tab it is shown under in the sidebar, as its record keeps it
      // (PRDCT-4997); parentId above is who opened it.
      nestedUnder: record?.spawnedBy ?? null,
      // The writing style it was opened with (PRDCT-5166); no key for none.
      ...listedStyle(record?.writingStyle)
    }))
  // The layouts of live windows only: a key the server keeps for a window
  // that is gone is an orphan the primary takes at its next read, and the
  // window-by-window aggregate never listed it.
  const groups = layouts
    .filter((l) => windowIdOf(l.windowKey) !== null)
    .flatMap((l) =>
      l.groups
        .filter((g) => inScope(g.workspaceId))
        .map((g) => ({
          id: g.id,
          name: g.name,
          cwd: g.cwd,
          color: g.color ?? null,
          view: g.view ?? null,
          sessionIds: g.sessionIds,
          workspaceId: g.workspaceId ?? null,
          workspaceName: workspaceNameOf(ctx, g.workspaceId),
          terminals: g.terminals.map((t) => ({
            id: t.id,
            command: t.command,
            commandMode: t.commandMode,
            color: t.color,
            icon: t.icon ?? null,
            serverUrl: t.serverUrl ?? null,
            sessionId: t.sessionId
          })),
          windowId: windowIdOf(l.windowKey)
        }))
    )
  const windowState = await ctx.requestView<{
    pinnedGroups?: unknown[]
    focusedSessionId?: string | null
  }>(key, 'windowState', { workspace: scopeId, callerSessionId: ctx.callerSessionId })
  const callerSessionId = ctx.callerSessionId ?? null
  return {
    workspaces: ctx.shell.workspaces().map((w) => ({
      id: w.id,
      name: w.name,
      rootDir: w.rootDir,
      active: w.id === activeWorkspaceId
    })),
    activeWorkspaceId,
    groups: dedupeById(groups),
    sessions: dedupeById(sessions),
    pinnedGroups: windowState?.pinnedGroups ?? [],
    focusedSessionId: windowState?.focusedSessionId ?? null,
    callerSessionId,
    callerGroupId: callerSessionId ? (groupOfSession(layouts, callerSessionId)?.id ?? null) : null,
    windows: ctx.shell.windowsListing(ctx.win),
    callerWindowId: ctx.win?.id ?? null
  }
}

// ── Wave 7, lane A: what a machine can launch, for clave_launch_options (PRDCT-4485) ──

/** `clave_launch_options` on the machine the shell describes: the shell's
 *  facts assembled into the shared function's input, the rules all
 *  `launchOptions`' (`src/shared/launch-options.ts`). A shell missing a fact
 *  still answers: no presence lists every harness as unchecked, no model
 *  list offers the harness's Default. */
async function launchOptions(ctx: Ctx): Promise<LaunchOptions> {
  const { shell } = ctx
  const presence = shell.presence?.()
  const profiles = (family: HarnessId): readonly LaunchProfile[] =>
    shell.launchProfileRows?.(family) ??
    shell
      .launchProfiles(family)
      .map(({ id, name }) => ({ id, name, family, command: [], additionalArgs: [] }))
  // Pi's and OpenCode's lists are the daemon's (PRDCT-4496): the default,
  // the catalogue models of each stored connection's company, Pi's pinned.
  const listing: ProviderListingDeps = {
    ...(shell.catalog ? { catalog: (ids) => shell.catalog!(ids) } : {}),
    ...(shell.providerConnections
      ? { providerConnections: (harness) => shell.providerConnections!(harness) }
      : {})
  }
  const models = new Map<HarnessId, readonly LaunchModel[] | 'unavailable'>()
  await Promise.all(
    HARNESSES.filter((h) => h.takesModel).map(async (h) => {
      const listed =
        h.id === 'pi' || h.id === 'opencode'
          ? await providerHarnessModels(
              h.id,
              h.id === 'pi' ? pinnedPiModels(profiles('pi')) : [],
              listing
            ).catch(() => 'unavailable' as const)
          : shell.models
            ? await shell.models(h.id).catch(() => 'unavailable' as const)
            : 'unavailable'
      models.set(h.id, listed)
    })
  )
  const workspaceId = (ctx.win ? shell.workspaceOfWindow(ctx.win.id) : null) ?? undefined
  // What each Pi connection starts on with no model named, by the spawn's
  // own rule (PRDCT-4496): the person's Pi default, else the first listed.
  const piStarts = await piStartModels(
    harnessProviderConnections(HARNESS_BY_ID.pi, shell.providerConnectionViews?.() ?? []),
    {
      ...listing,
      ...(shell.piOwnDefault ? { piOwnDefault: () => shell.piOwnDefault!() } : {})
    }
  ).catch(() => new Map<string, PiStartModel>())
  // What each connection's tabs used today (PRDCT-4551), as a person reads it.
  const harnessUsage = shell.harnessUsage ? await shell.harnessUsage().catch(() => null) : null
  // The machine's writing styles (PRDCT-5166), asked of the server that
  // launches the tab: in a packaged app it is a process apart and main holds
  // no store of its own. A failure, or an older server that has no such
  // call, lists no style rather than failing the whole listing.
  const writingStyles = await Promise.resolve()
    .then(() => ctx.api.settings.writingStyles.list())
    .then((view) => ({ styles: [...view.styles], defaultStyleId: view.defaultStyleId }))
    .catch(() => null)
  return launchOptionsOf({
    harnessUsage,
    machine: shell.machine?.() ?? { id: 'local', name: 'This Mac' },
    harnesses: HARNESSES,
    presence: (id) => {
      const status = presence?.find((p) => p.id === id)
      return status
        ? {
            installed: status.installed,
            version: status.currentVersion,
            checkedAt: status.lastCheckedAt
          }
        : undefined
    },
    profiles,
    defaultProfileId: (id) => shell.defaultProfileId?.(id),
    // The served open's own resolution (`openSession`, served-session-tools.ts)
    // with no chat and no profile: the chat default under a chat interaction
    // mode, else nothing named, and main runs the family's default profile.
    openProfileId: (id) =>
      resolveProfileRef(
        { mode: id },
        shell.chatDefault(id, workspaceId),
        shell.interactionMode?.() ?? 'terminal'
      ) ?? shell.defaultProfileId?.(id),
    models: (id) => models.get(id) ?? 'unavailable',
    harnessSettings: shell.harnessSettings?.() ?? {},
    interactionMode: shell.interactionMode?.() ?? DEFAULT_INTERACTION_MODE,
    // A provider pool lists this Mac's stored connections of that company
    // (PRDCT-4496), as the window's and the daemon's roads do; an account
    // pool its accounts.
    connections: (pool, harness) =>
      isAccountPoolId(pool)
        ? shell.accounts(pool)
        : providerPoolConnections(pool, shell.providerConnectionViews?.() ?? [], harness),
    selectedConnectionId: (pool) =>
      isAccountPoolId(pool) ? shell.selectedAccountId(pool) : undefined,
    preferRecommended: shell.useRecommendedAccount?.() ?? false,
    // The window's workspace naming a Claude account (PRDCT-6183) suggests
    // that one and no other, as an open naming none lands on it, or says
    // the sentence such an open is refused with.
    workspaceConnection: (pool) => connectionOfWorkspace(shell, pool, workspaceId),
    launchModel: (pool, profileId) =>
      isAccountPoolId(pool as ConnectionPoolId)
        ? shell.launchModel?.(pool as 'claude' | 'codex', profileId, workspaceId)
        : undefined,
    providerStartModel: (id, connectionId) =>
      id === 'pi' ? piStarts.get(connectionId) : undefined,
    writingStyles,
    now: Date.now()
  })
}

/** Wave 3's tools here, wave 4's in `served-session-tools.ts`. */
const TOOLS: Record<string, (ctx: Ctx, key: string, p: Payload) => Promise<unknown>> = {
  list,
  createGroup,
  rename: async (ctx, key, p) =>
    p.target === 'group' ? renameGroup(ctx, key, p) : sessionTools.rename(ctx, key, p),
  setGroupView,
  moveSession,
  addGroupTerminal,
  closeSession,
  ...sessionTools.others,
  ...workTools,
  ...nestTools,
  launchOptions: (ctx) => launchOptions(ctx)
}
const SERVED = new Set(Object.keys(TOOLS))

/** The reference a command's subject tab travels under: `sessionId` for most,
 *  `id` for a tab's rename, `to` for a handover's successor and for the tab
 *  a nesting puts it under (PRDCT-4997). A subject that
 *  is a tab of another Clave server (its `clave-owner:session:…` key) is
 *  the window's to reach: this process holds no connection to that server
 *  (PRDCT-4193; reading already deferred so since PRDCT-4166). */
function subjectRefs(command: string, payload: Record<string, unknown>): unknown[] {
  if (command === 'rename') return payload.target === 'group' ? [] : [payload.id]
  if (command === 'handOver' || command === 'attachSession') return [payload.sessionId, payload.to]
  return [payload.sessionId]
}

/** Serve an agent-tool command on the server, or answer `NOT_SERVED` for one
 *  the window must still run. */
export async function serveCommand<W extends ToolWindow>(
  command: string,
  payload: Record<string, unknown>,
  ctx: ServedContext<W>
): Promise<unknown | NotServed> {
  if (!SERVED.has(command)) return NOT_SERVED
  if (subjectRefs(command, payload).some(isServerTabRef)) return NOT_SERVED
  // Attached, the wave 4 tools alone take the server road (the wave 3 tools
  // keep the window there), over the server's own facts for this call.
  if (ctx.attached && !(ATTACHED_COMMANDS.has(command) && payload.target !== 'group'))
    return NOT_SERVED
  const base = ctx as unknown as Ctx
  const c: Ctx = ctx.attached
    ? { ...base, shell: await attachedShell(base.shell, base.api, command) }
    : base
  const key = c.win ? c.shell.keyOf(c.win) : null
  if (!key) throw new Error('Clave window not available')
  const result = await TOOLS[command](c, key, payload)
  if (result !== NOT_SERVED) noteRoad(command, 'server')
  return result
}
