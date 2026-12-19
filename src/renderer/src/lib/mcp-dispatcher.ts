import { workspaceAccountStays, workspaceForPath } from '../../../shared/workspace-types'
import { sessionConnectionLeft } from './session-connection'
import { launchModeFields } from '../../../shared/runtime-choices'
import { LOCAL_SERVER_ID } from '@clave/contract/fleet'
import { fleetSidebarSaved, useFleetStore } from '../store/fleet-store'
import { allWorkspaces } from '../store/workspace-store'
import { resolveSessionTarget } from './mcp-session-target'
import {
  assertServerConnected,
  machineProviderConnection,
  openFleetSession,
  readProviderConnections
} from './mcp-fleet-session'
import { ownerOf } from './fleet-identity'
import { useProviderConnectionsStore } from '../store/provider-connections-store'
import { flushLinkedDocument } from '../store/linked-document-store'
import type { LinkedOpen } from '../../../shared/linked-documents'
import { ownSessionRef } from '../../../shared/own-session-ref'
import { afterSpawn, withWarnings } from '../../../shared/open-after-spawn'
import {
  captureEndpoint as captureEndpointOf,
  groupOfSession,
  isCaptured,
  sessionMode,
  type SessionMode
} from './exchange-capture'
import { exchangeCaptureRefusal } from '../../../shared/agent-launch'
import { closeTab } from './close-tab'
import {
  useSessionStore,
  fileTabDedupKey,
  getDisplayOrder,
  localSidebarSaved,
  inActiveWorkspace
} from '../store/session-store'
import { layoutRowIds } from '@clave/contract/sidebar/ops'
import type {
  GroupTerminalConfig,
  GroupViewConfig,
  Session,
  SessionGroup
} from '../store/session-store'
import { usePinnedStore, getPinnedState, togglePinnedGroup } from '../store/pinned-store'
import { useArtefactStore } from '../store/artefact-store'
import type { PinnedGroupSession } from '../store/session-types'
import { useWorkspaceStore, type Workspace } from '../store/workspace-store'
import { profilesFor, selectedChatProfile } from '../store/launch-profile-store'
import { localOpenProfileId, rememberedLaunchModel } from './launch-model'
import { claudeProfileSpawnFields, type ClaudeProfile } from '../store/claude-profile-store'
import { codexAccountSpawnFields } from '../store/codex-account-store'
import {
  accountProviderOf,
  resolveAccountRef,
  resolveSessionAccountRef,
  restartSessionProcess,
  sessionAccountExhausted,
  sessionAccountId,
  switchSessionAccount
} from './switch-account'
import { sessionOwnAccount } from './session-accounts'
import { pairedServerWorkspaces } from '../store/pairing-store'
import { readChatHistory } from '../../../shared/history-read'
import { readWritingStyles } from './writing-styles-read'
import type { CodexAccount } from '../../../preload/index.d'
import { effectiveSwitchMode } from '../store/account-policy-store'
import type { PiThinkingLevel } from '../../../shared/agent-launch'
import { setActiveWorkspace } from './workspace-actions'
import { getRegisteredTerminal } from './terminal-registry'
import { getDraftShadow, type DraftStash } from './draft-shadow'
import { sanitizeForPaste } from '../../../shared/paste-sanitize'
import { shareAGroup } from '../../../shared/group-reach'
import {
  handOverChange,
  handOverRequest,
  setWorkChange,
  workToolAnswer
} from '../../../shared/work-tools'
import { ATTACH_SESSION_NEEDS_TAB, attachAnswer, attachRequest } from '../../../shared/nest-tools'
import { nestedUnder, withNested } from '@clave/contract/nest-rules'
import type { HandoverPlan } from '@clave/contract/handover-rules'
import {
  HANDOVER_DIFFERENT_MACHINES,
  HANDOVER_LAUNCH_UNREAD,
  handoverAnswer,
  handoverNotMade,
  handoverOpenRefusal,
  handoverSource,
  inheritedOpenArgs,
  successorRows,
  type InheritableOpenArgs
} from '../../../shared/handover-tools'
import { handoverApi } from './handover-api'
import { withOpenChat } from '../../../shared/open-session-modes'
import { BUILT_IN_LAUNCH_PROFILES, type LauncherFamily } from '../../../shared/agent-launch'
import { nestErrorOf } from './nest-api'
import {
  listedStyle,
  openStyleField,
  resolveSpawnModes,
  resolveProfileRef
} from './open-session-modes'
import { startRefusalText } from './start-refusal'
import { accountArgumentRefusal, launchOptions } from '../../../shared/launch-options'
import type { CodexModels } from './launch-options-input'
import { useLaunchSettingsStore } from '../store/launch-settings-store'
import { useAgentUpdatesStore } from '../store/agent-updates-store'
import { useAccountPolicyStore } from '../store/account-policy-store'
import { getWorkspaceById, workspaceServer } from '../store/workspace-store'
import {
  buildCheckpointProvenance,
  buildProvenanceHeader
} from '../../../shared/exchange-provenance'
import {
  ANTIGRAVITY_LISTING_BUDGET_MS,
  VIBE_LISTING_BUDGET_MS,
  withinBudget
} from '../../../shared/within-budget'
import { antigravitySettingField } from './antigravity-setting-field'

/**
 * Renderer-side executor for the in-app MCP server. The sidebar state (groups,
 * tabs) lives in this process's Zustand store, so the main process forwards
 * each MCP tool call here over `mcp:command` and we reply on `mcp:response`.
 */

interface McpCommandMessage {
  requestId: string
  command: string
  payload: unknown
}

/** Resolve a workspace reference: id, exact name, or case-insensitive name. */
function resolveWorkspace(ref: string): Workspace {
  const workspaces = allWorkspaces(useWorkspaceStore.getState())
  if (workspaces.length === 0) {
    throw new Error('No workspaces configured — the workspace parameter cannot be used')
  }
  const ws =
    workspaces.find((w) => w.id === ref) ??
    workspaces.find((w) => w.name === ref) ??
    workspaces.find((w) => w.name.toLowerCase() === ref.toLowerCase())
  if (!ws) {
    throw new Error(`No workspace "${ref}". Available: ${workspaces.map((w) => w.name).join(', ')}`)
  }
  return ws
}

/** A workspace's name, of this Mac or of a Clave server: a server tab is
 *  stamped with its server's workspace, which the local list never holds
 *  (Valentin's report #423, PRDCT-5504: every server tab listed none). */
function workspaceNameOf(id: string | null | undefined): string | null {
  return getWorkspaceById(id)?.name ?? null
}

/** Workspace to stamp on something an agent creates: an explicit `workspace`
 *  param wins, else the CALLER tab's workspace (agents stay in their own
 *  workspace by default), else the active one. Undefined in no-workspace mode. */
function workspaceForSpawn(
  explicit: string | undefined,
  callerSessionId: string | undefined
): string | undefined {
  if (explicit) return resolveWorkspace(explicit).id
  const caller = callerSessionId
    ? useSessionStore.getState().sessions.find((s) => s.id === callerSessionId)
    : undefined
  return (
    caller?.workspaceId ??
    workspaceForPath(
      allWorkspaces(useWorkspaceStore.getState()).filter(
        (w) => ownerOf(w.id) === ownerOf(caller?.id)
      ),
      caller?.cwd
    ) ??
    useWorkspaceStore.getState().activeWorkspaceId ??
    undefined
  )
}

/** Resolve a tool's group reference: a group id, a group name, or "mine".
 *  Name resolution is workspace-scoped — caller's workspace first, then the
 *  active one, then a unique global match; a name that matches in several
 *  workspaces errors with qualified candidates instead of picking one. */
function resolveGroup(
  groups: SessionGroup[],
  ref: string,
  callerSessionId: string | undefined
): SessionGroup {
  if (ref === 'mine') {
    if (!callerSessionId) {
      throw new Error('groupId "mine" requires the call to come from inside a Clave session')
    }
    const group = groupOfSession(groups, callerSessionId)
    if (!group) throw new Error('The calling session is not in any group')
    return group
  }
  const byId = groups.find((g) => g.id === ref)
  if (byId) return byId

  const named = groups.filter((g) => g.name === ref)
  if (named.length === 0) throw new Error(`No group with id or name "${ref}"`)
  if (named.length === 1) return named[0]

  const callerWs = workspaceForSpawn(undefined, callerSessionId)
  const inCallerWs = callerWs ? named.filter((g) => g.workspaceId === callerWs) : []
  if (inCallerWs.length === 1) return inCallerWs[0]
  const activeWs = useWorkspaceStore.getState().activeWorkspaceId
  const inActiveWs = activeWs ? named.filter((g) => g.workspaceId === activeWs) : []
  if (inActiveWs.length === 1) return inActiveWs[0]

  const qualified = named
    .map((g) => `${workspaceNameOf(g.workspaceId) ?? '?'}/${g.name} (${g.id})`)
    .join(', ')
  throw new Error(
    `Group name "${ref}" is ambiguous across workspaces — use an id. Candidates: ${qualified}`
  )
}

/** The scope a listing is asked with: 'all' (default — agents may
 *  orchestrate across workspaces), 'active', or a workspace id/name. */
function listScope(workspace: string | undefined): (x: { workspaceId?: string | null }) => boolean {
  const scope = workspace ?? 'all'
  const scopeId: string | null | 'all' =
    scope === 'all'
      ? 'all'
      : scope === 'active'
        ? useWorkspaceStore.getState().activeWorkspaceId
        : resolveWorkspace(scope).id
  return (x) => scopeId === 'all' || inActiveWorkspace(x, scopeId)
}

/** The pinned groups in scope: launchable templates from .clave files
 *  (auto-discovered or imported), which clave_launch_group spawns by id or
 *  name. */
function pinnedGroupsInScope(inScope: (x: { workspaceId?: string | null }) => boolean): unknown[] {
  const pinnedSessionMode = (s: PinnedGroupSession): SessionMode => {
    if (s.antigravityMode) return 'antigravity'
    if (s.codexMode) return 'codex'
    if (s.piMode) return 'pi'
    if (s.opencodeMode) return 'opencode'
    if (s.vibeMode) return 'vibe'
    if (s.claudeAgentsMode) return 'claude-agents'
    if (s.claudeMode) return 'claude'
    return 'terminal'
  }
  return usePinnedStore
    .getState()
    .pinnedGroups.filter(inScope)
    .map((pg) => ({
      id: pg.id,
      name: pg.name,
      cwd: pg.cwd,
      category: pg.category ?? null,
      sourceFile: pg.filePath ?? pg.discoveredBy ?? null,
      state: getPinnedState(pg),
      activeGroupId: pg.activeGroupId,
      workspaceId: pg.workspaceId ?? null,
      workspaceName: workspaceNameOf(pg.workspaceId),
      sessions: pg.sessions.map((s) => ({ name: s.name, cwd: s.cwd, mode: pinnedSessionMode(s) })),
      terminals: pg.terminals.map((t) => ({ command: t.command, commandMode: t.commandMode }))
    }))
}

/** What only this window knows of a listing, for the agent tools the server
 *  answers (wave 3): the pinned groups, whose store is the window's until the
 *  workspace files move to the server, and the focused tab. */
function handleWindowState(payload: { workspace?: string }): unknown {
  return {
    pinnedGroups: pinnedGroupsInScope(listScope(payload.workspace)),
    focusedSessionId: useSessionStore.getState().focusedSessionId
  }
}

/** A tab's account as `clave_list` reports it. */
function listedAccount(
  s: Session
): { id: string; label: string; removed: boolean; exhausted: boolean } | null {
  const provider = s.claudeMode || s.claudeAgentsMode ? 'claude' : s.codexMode ? 'codex' : null
  // A Pi or OpenCode tab on a stored connection (PRDCT-4496): its id and
  // label, never exhausted (a provider key reports no usage).
  // A tab whose process left it names it no more (PRDCT-4540, one rule).
  if (!provider)
    return (s.piMode || s.opencodeMode) && s.connectionId && !sessionConnectionLeft(s)
      ? {
          id: s.connectionId,
          label: s.connectionLabel ?? s.connectionId,
          removed: false,
          exhausted: false
        }
      : null
  const { id, label, removed } = sessionOwnAccount(s, provider)
  return { id, label, removed, exhausted: sessionAccountExhausted(s) }
}

function handleList(payload: { callerSessionId?: string; workspace?: string }): unknown {
  const state = useSessionStore.getState()
  const wsState = useWorkspaceStore.getState()
  const inScope = listScope(payload.workspace)

  const sessions = state.sessions
    .filter((s) => s.sessionType === 'local' && inScope(s))
    .map((s) => ({
      id: s.id,
      // The tab that opened it, as the served and the daemon's roads say
      // (PRDCT-4507): the open's memory, main's lineage, the record's opener.
      ...parentOf(s),
      name: s.name,
      cwd: s.cwd,
      mode: sessionMode(s),
      // What the tab runs on, as its record keeps it (the store follows each
      // model the agent reports), under the daemon's names (PRDCT-4496).
      model: s.model ?? null,
      launchProfileId: s.launchProfileId ?? null,
      alive: s.alive,
      agentState: s.agentState ?? null,
      // Which wave or lane the tab works on, as its record keeps it (PRDCT-4123).
      work: s.work ?? null,
      // Which projects the tab works on, as Jev last read it (PRDCT-5179), in
      // the served road's words: an app attached to a server of its own
      // answers clave_list here, so without it no listing said them there.
      ...(s.projects && {
        projects: {
          status: s.projects.status,
          names: s.projects.picks.map((pick) => ({ name: pick.name, share: pick.p }))
        }
      }),
      // The tab it is shown under in the sidebar (PRDCT-4997); parentId
      // above is who opened it.
      nestedUnder: s.spawnedBy ?? null,
      // The writing style it was opened with (PRDCT-5166); no key for none.
      ...listedStyle(s.writingStyle),
      // The account the tab runs on (Claude or Codex), in its OWNER's list: a
      // server tab names the server's account (PRDCT-4328); the Default when
      // the tab predates accounts or was launched without naming one.
      // Whether that account is about to hit its limit, for an agent to act on.
      account: listedAccount(s),
      // PRDCT-4540: a tab whose process left its connection says so.
      connectionLeft: sessionConnectionLeft(s),
      // PRDCT-5399: the limit its CLI reported, open until a turn is served:
      // a server tab's as its record keeps it, read at every snapshot.
      limit: s.limitReported ?? null,
      groupId: groupOfSession(state.groups, s.id)?.id ?? null,
      view: s.view ? { url: s.view.url, title: s.view.title ?? null } : null,
      workspaceId: s.workspaceId ?? null,
      workspaceName: workspaceNameOf(s.workspaceId)
    }))
  const groups = state.groups.filter(inScope).map((g) => ({
    id: g.id,
    name: g.name,
    cwd: g.cwd,
    color: g.color ?? null,
    view: g.view ?? null,
    sessionIds: g.sessionIds,
    workspaceId: g.workspaceId ?? null,
    workspaceName: workspaceNameOf(g.workspaceId),
    terminals: g.terminals.map((t) => ({
      id: t.id,
      command: t.command,
      commandMode: t.commandMode,
      color: t.color,
      icon: t.icon ?? null,
      serverUrl: t.serverUrl ?? null,
      sessionId: t.sessionId
    }))
  }))
  const pinnedGroups = pinnedGroupsInScope(inScope)
  const callerSessionId = payload.callerSessionId ?? null
  return {
    servers: [
      { id: LOCAL_SERVER_ID, name: 'This Mac', enabled: true, state: 'connected' },
      ...useFleetStore.getState().connections.map((c) => ({
        ...c,
        state: useFleetStore.getState().statuses[c.id]?.state ?? 'disconnected'
      }))
    ],
    workspaces: allWorkspaces(wsState).map((w) => ({
      id: w.id,
      name: w.name,
      rootDir: w.rootDir,
      serverId: ownerOf(w.id),
      active: w.id === wsState.activeWorkspaceId
    })),
    activeWorkspaceId: wsState.activeWorkspaceId,
    groups,
    sessions,
    pinnedGroups,
    focusedSessionId: state.focusedSessionId,
    callerSessionId,
    callerGroupId: callerSessionId
      ? (groupOfSession(state.groups, callerSessionId)?.id ?? null)
      : null
  }
}

async function handleLaunchGroup(payload: {
  group: string
  workspace?: string
  callerSessionId?: string
}): Promise<unknown> {
  const pinnedGroups = usePinnedStore.getState().pinnedGroups
  // Optional explicit workspace narrows the search; otherwise name resolution
  // prefers the caller's workspace, then the active one, then a unique global
  // match — "Syndicable" existing in two workspaces must not silently pick one.
  const pool = payload.workspace
    ? (() => {
        const ws = resolveWorkspace(payload.workspace)
        return pinnedGroups.filter((p) => p.workspaceId === ws.id)
      })()
    : pinnedGroups
  const byId = pool.find((p) => p.id === payload.group)
  const named = byId
    ? [byId]
    : (() => {
        const exact = pool.filter((p) => p.name === payload.group)
        if (exact.length > 0) return exact
        return pool.filter((p) => p.name.toLowerCase() === payload.group.toLowerCase())
      })()
  let pg = named.length === 1 ? named[0] : undefined
  if (!pg && named.length > 1) {
    const callerWs = workspaceForSpawn(undefined, payload.callerSessionId)
    const inCallerWs = callerWs ? named.filter((p) => p.workspaceId === callerWs) : []
    if (inCallerWs.length === 1) pg = inCallerWs[0]
    if (!pg) {
      const activeWs = useWorkspaceStore.getState().activeWorkspaceId
      const inActiveWs = activeWs ? named.filter((p) => p.workspaceId === activeWs) : []
      if (inActiveWs.length === 1) pg = inActiveWs[0]
    }
    if (!pg) {
      const qualified = named
        .map((p) => `${workspaceNameOf(p.workspaceId) ?? '?'}/${p.name} (${p.id})`)
        .join(', ')
      throw new Error(
        `Pinned group "${payload.group}" is ambiguous across workspaces — pass the workspace parameter or an id. Candidates: ${qualified}`
      )
    }
  }
  if (!pg) {
    const available = pool.map((p) => p.name).join(', ') || '(none)'
    throw new Error(`No pinned group "${payload.group}". Available: ${available}`)
  }

  // A pin can point at a group that was since deleted — e.g. an agent moved
  // the pin's last tab out, which prunes the now-empty group. The pin still
  // reads as active-visible (activeGroupId set, visible true), which would
  // make both the early-return below AND togglePinnedGroup's hide-path treat
  // it as live and never respawn. Reset the stale link so the toggle takes the
  // fresh-spawn path.
  const linkedGroupAlive = (g: string | null): boolean =>
    !!g && useSessionStore.getState().groups.some((grp) => grp.id === g)
  if (pg.activeGroupId && !linkedGroupAlive(pg.activeGroupId)) {
    usePinnedStore.getState().setActiveGroupId(pg.id, null)
    usePinnedStore.getState().setVisible(pg.id, false)
  }

  const current = usePinnedStore.getState().pinnedGroups.find((p) => p.id === pg.id) ?? pg
  const stateBefore = getPinnedState(current)
  if (stateBefore === 'active-visible') {
    return { pinnedId: pg.id, groupId: current.activeGroupId, status: 'already-running' }
  }
  // idle → spawn all sessions + terminals; active-hidden → show the live group.
  await togglePinnedGroup(pg.id)
  const after = usePinnedStore.getState().pinnedGroups.find((p) => p.id === pg.id)
  if (!after?.activeGroupId) {
    throw new Error(`Launching "${pg.name}" spawned no sessions — check that its directories exist`)
  }
  return {
    pinnedId: pg.id,
    groupId: after.activeGroupId,
    status: stateBefore === 'idle' ? 'launched' : 'shown'
  }
}

function handleCreateGroup(payload: {
  name: string
  prompt?: string
  workspace?: string
  callerSessionId?: string
}): unknown {
  const store = useSessionStore.getState()
  store.createGroup([], payload.name, workspaceForSpawn(payload.workspace, payload.callerSessionId))
  const created = useSessionStore.getState().groups.at(-1)
  if (!created) throw new Error('Group creation failed')
  if (payload.prompt) useSessionStore.getState().setGroupPrompt(created.id, payload.prompt)
  return {
    groupId: created.id,
    name: created.name,
    workspaceId: created.workspaceId ?? null,
    prompt: useSessionStore.getState().groups.find((g) => g.id === created.id)?.prompt ?? null
  }
}

/** A session moved into a group joins that group's workspace — a group must
 *  never hold members it can't show. No-op when they already agree. */
function alignSessionToGroupWorkspace(sessionId: string, group: SessionGroup): void {
  const state = useSessionStore.getState()
  const session = state.sessions.find((s) => s.id === sessionId)
  if (!session || (session.workspaceId ?? null) === (group.workspaceId ?? null)) return
  useSessionStore.setState({
    sessions: state.sessions.map((s) =>
      s.id === sessionId ? { ...s, workspaceId: group.workspaceId } : s
    )
  })
  if (session.sessionType === 'local') {
    // Non-fatal, like the name: the stamp applies for this run either way.
    void window.electronAPI
      ?.setSessionWorkspace(sessionId, group.workspaceId ?? null)
      .catch(() => {})
  }
}

/** The Claude account an agent's spawn runs on: the one it named (an id or a
 *  label), else the account its workspace names (PRDCT-6183, strict), else
 *  the pool's pick from the one selected in settings. An unknown name errors
 *  with the names that exist, and a workspace label that no longer resolves
 *  with its refusal: never a silent fall-through to the wrong subscription. */
export function resolveAccountForSpawn(
  ref: string | undefined,
  model?: string,
  workspaceId?: string | null
): ClaudeProfile {
  return resolveAccountRef('claude', ref, model, workspaceId) as ClaudeProfile
}

// Legacy window-owned opens keep the live messaging link independently of
// persisted sidebar attachment. Served opens keep their link in main.
const messagingParents = new Map<string, string>()
// Main's own memory of the opens (`sessions/lineage.ts`), read once at
// init (PRDCT-4193): a tab this Mac opened on a Clave server is known
// there alone, and a window reload emptied the map above, so a coordinator
// was "not related" to every server lane it had opened. Read for those tabs
// alone (`seededParentOf`, PRDCT-5678).
const persistedParents = new Map<string, string>()
/** The server said a tab's opener changed (`session.opener_changed`,
 *  PRDCT-5678): the window's own memory of the opens follows, whoever made
 *  the handover. Its entry goes from both maps, and comes back in the live
 *  one when it answers a tab now; cleared, the record's word is read. */
export function followOpener(id: string, openedBy: string | null): void {
  messagingParents.delete(id)
  persistedParents.delete(id)
  if (openedBy && openedBy !== id) messagingParents.set(id, openedBy)
}
/** Main's seeded memory of a tab, read only for a tab of another machine
 *  (PRDCT-5678): a tab of this Mac has its record, which every handover
 *  re-points in every server mode, while the seed is a copy main keeps of its
 *  own memory, which a handover made by another caller leaves behind. */
const seededParentOf = (id: string): string | undefined =>
  ownerOf(id) !== LOCAL_SERVER_ID ? persistedParents.get(id) : undefined
/** The tab "parent" reaches from a tab: this window's live memory of the
 *  opens first (fresher than the store's copy of the record), then, for a tab
 *  of another machine, main's seeded memory, then the record's opener, then
 *  the tab it is nested under (PRDCT-5678). */
const messagingParentOf = (session: Session): string | undefined =>
  messagingParents.get(session.id) ??
  seededParentOf(session.id) ??
  session.openedBy ??
  session.spawnedBy
/** `{ parentId }` for a tab some tab opened, nothing otherwise. */
const parentOf = (session: Session): { parentId?: string } => {
  const parentId = messagingParentOf(session)
  return parentId ? { parentId } : {}
}

export type OpenSessionPayload = {
  cwd: string
  server?: string
  mode?: 'claude' | 'antigravity' | 'gemini' | 'codex' | 'pi' | 'opencode' | 'vibe' | 'terminal'
  groupId?: string
  name?: string
  dangerous?: boolean
  model?: string
  profile?: string
  /** Open claude / codex in Clave's chat view instead of the terminal. */
  chat?: boolean
  /** The connection (id or label, or "any") the tab runs on: a Claude or
   *  Codex account, or a stored connection of Pi's or OpenCode's. */
  account?: string
  provider?: string
  thinking?: PiThinkingLevel
  command?: string
  autoRun?: boolean
  prompt?: string
  /** The writing style the tab starts with (PRDCT-5166), passed untouched. */
  style?: string
  workspace?: string
  callerSessionId?: string
  attachToParent?: boolean
  /** A past conversation reopened (PRDCT-4236): the History's id, resolved
   *  by main before the call, for the spawn's resume. */
  resumeSessionId?: string
  /** The mode a Claude agent asks under short of bypass, and the effort to
   *  start at: the caller's, or what a resumed conversation last ran on. */
  permissionMode?: string
  effort?: string
  /** Bypass kept reachable to a conversation resumed in another mode. */
  allowDangerous?: boolean
  /** Open the tab as the successor of a tab (PRDCT-5678): "mine" or an id. */
  handover?: string
}

/** Where a successor starts and what its record links (PRDCT-5678): the
 *  machine and the workspace of the tab it takes over from, nested where
 *  that tab sat and answering its opener, never the caller of the open. */
interface SuccessorSpawn {
  serverId: string
  workspaceId: string | undefined
  under: string | undefined
  openedBy: string | undefined
}

export async function openSessionProgrammatically(
  payload: OpenSessionPayload,
  successor?: SuccessorSpawn
): Promise<unknown> {
  if (!successor && typeof payload.handover === 'string') return openSuccessor(payload)
  const state = useSessionStore.getState()
  // A successor is nested where the tab it takes over from sat; any other
  // tab only when it asked to be nested under its caller.
  const spawnedBy = successor
    ? successor.under
    : payload.attachToParent === true
      ? payload.callerSessionId
      : undefined
  const connections = useFleetStore.getState().connections
  const explicitOwner =
    payload.server === undefined
      ? undefined
      : resolveSessionTarget({
          server: payload.server,
          connections,
          workspaces: []
        }).serverId
  // A server selector also scopes a group's name. An explicit ID and "mine"
  // retain their identity and are checked for conflicting ownership below.
  const candidateGroups =
    explicitOwner !== undefined &&
    payload.groupId !== 'mine' &&
    !state.groups.some((g) => g.id === payload.groupId)
      ? state.groups.filter((g) => ownerOf(g.id) === explicitOwner)
      : state.groups
  const targetGroup = payload.groupId
    ? resolveGroup(candidateGroups, payload.groupId, payload.callerSessionId)
    : null

  const callerWorkspaceId = workspaceForSpawn(undefined, payload.callerSessionId)
  const { serverId, workspaceId } =
    successor ??
    resolveSessionTarget({
      server: payload.server,
      workspace: payload.workspace,
      group: targetGroup,
      defaultWorkspaceId: callerWorkspaceId,
      callerServerId: payload.callerSessionId ? ownerOf(payload.callerSessionId) : undefined,
      workspaces: allWorkspaces(useWorkspaceStore.getState()),
      connections,
      // Where a server tab lands when nothing names a workspace there
      // (PRDCT-4193): beside the caller, in the server workspace paired with
      // the caller's, else in the one holding the directory.
      cwd: payload.cwd,
      pairedWorkspaceIds: callerWorkspaceId
        ? pairedServerWorkspaces(callerWorkspaceId).map((p) => p.workspaceId)
        : []
    })
  if (serverId !== LOCAL_SERVER_ID) {
    const result = await openFleetSession(
      serverId,
      workspaceId,
      targetGroup?.id,
      payload,
      successor
    )
    if (payload.callerSessionId && !successor)
      messagingParents.set(result.sessionId, payload.callerSessionId)
    return { ...result, workspaceId: workspaceId ?? null }
  }

  const mode = payload.mode ?? 'claude'
  // The writing style, passed untouched: the spawn resolves it (PRDCT-5166).
  const styleField = openStyleField(mode, payload.style)
  // Which CLI starts and which flags it takes, decided in `open-session-modes`
  // where a unit test reaches it. The skip-approvals flag used to stop here
  // for every agent but Claude, while the spawn already turned it into Codex's
  // --yolo for the launcher's own Cmd+Y (PRDCT-2528).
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
  } = resolveSpawnModes(payload)
  // The chat the launcher would open in that workspace: the person's own
  // chat profile when they set one, as the account below is the pool's pick.
  const profileRef = resolveProfileRef(
    payload,
    family ? selectedChatProfile(family, workspaceId) : undefined
  )
  const launchProfileId =
    family && profileRef
      ? profilesFor(family).find(
          (profile) =>
            profile.id === profileRef || profile.name.toLowerCase() === profileRef.toLowerCase()
        )?.id
      : undefined
  if (profileRef && family && !launchProfileId)
    throw new Error(`Unknown ${family} launch profile "${profileRef}"`)
  // The account: the one named, else the pool's pick from the one selected
  // in settings — the same rule the launcher applies, so an agent-opened tab
  // lands on the account the user would have got from the button. Claude and
  // Codex have pools; nothing else does.
  // Judged for the model the tab will run (PRDCT-4253): one named, else the
  // chat model main will start it on (`rememberedLaunchModel`), the way the
  // launcher judges; a resumed conversation keeps its own, unknown here.
  const pooled = claudeMode ? 'claude' : codexMode ? 'codex' : null
  const judgedModel =
    model ??
    (pooled && !payload.resumeSessionId
      ? await rememberedLaunchModel(pooled, launchProfileId, workspaceId ?? null)
      : undefined)
  const claudeProfile = claudeMode
    ? resolveAccountForSpawn(payload.account, judgedModel, workspaceId)
    : null
  const codexAccount = codexMode
    ? (resolveAccountRef('codex', payload.account, judgedModel) as CodexAccount)
    : null
  const providerHarness = piMode ? 'pi' : opencodeMode ? 'opencode' : null
  if (payload.account && !claudeMode && !codexMode && !providerHarness) {
    throw new Error(accountArgumentRefusal(mode))
  }
  // Pi and OpenCode run on one of this Mac's stored connections when the
  // account names one (PRDCT-4496); with none, on the login inside the harness.
  const connection =
    payload.account && providerHarness
      ? await machineProviderConnection(LOCAL_SERVER_ID, providerHarness, payload.account)
      : null
  const accountFields = {
    ...(claudeProfile ? claudeProfileSpawnFields(claudeProfile) : {}),
    ...(codexAccount ? codexAccountSpawnFields(codexAccount) : {}),
    ...(connection ?? {})
  }
  // A start the spawn refuses (an unknown style, a folder that is not there)
  // is the tool's error in the spawn's own sentence.
  const starting = window.electronAPI.spawnSession(payload.cwd, {
    claudeMode,
    antigravityMode,
    codexMode,
    piMode,
    opencodeMode,
    vibeMode,
    dangerousMode,
    model,
    launchProfileId,
    ...accountFields,
    ...(payload.resumeSessionId ? { resumeSessionId: payload.resumeSessionId } : {}),
    // The mode and the effort to start at (PRDCT-4236). Bypass is the flag.
    ...antigravitySettingField(antigravityMode),
    ...launchModeFields({
      claudeMode,
      codexMode,
      antigravityMode,
      vibeMode,
      dangerousMode,
      permissionMode: payload.permissionMode,
      effort: payload.effort,
      allowDangerous: payload.allowDangerous
    }),
    piProvider: piMode ? payload.provider : undefined,
    piThinking: piMode ? payload.thinking : undefined,
    initialCommand: mode === 'terminal' ? payload.command || undefined : undefined,
    autoExecute: mode === 'terminal' && !!payload.command && payload.autoRun !== false,
    initialPrompt: mode !== 'terminal' ? payload.prompt || undefined : undefined,
    ...styleField,
    workspaceId,
    // Only attached tabs persist the parent for sidebar nesting and restart.
    spawnedBy,
    // The opener, nested or not, on the record (PRDCT-4192).
    openedBy: successor ? successor.openedBy : payload.callerSessionId
  })
  const info = await starting.catch((err: unknown) => {
    throw new Error(startRefusalText(err))
  })

  if (payload.callerSessionId && !successor) messagingParents.set(info.id, payload.callerSessionId)
  // The tab exists from here on: every step after it is best effort, said in
  // the answer beside the tab's id, never thrown (PRDCT-4507).
  const warnings: string[] = []
  await afterSpawn(warnings, 'place', () =>
    state.addSession({
      id: info.id,
      cwd: info.cwd,
      folderName: info.folderName,
      name: info.folderName,
      alive: info.alive,
      activityStatus: 'idle',
      promptWaiting: null,
      claudeMode,
      antigravityMode,
      codexMode,
      piMode,
      opencodeMode,
      vibeMode,
      claudeAgentsMode: false,
      dangerousMode,
      model: info.model,
      spawnedBy,
      // A successor answers the opener of the tab it takes over from (PRDCT-5678).
      ...(successor?.openedBy ? { openedBy: successor.openedBy } : {}),
      claudeSessionId: info.claudeSessionId ?? null,
      piSessionId: info.piSessionId ?? null,
      launchProfileId: info.launchProfileId,
      piProvider: info.piProvider,
      piThinking: info.piThinking,
      // The writing style the spawn applied (PRDCT-5166), for clave_list.
      writingStyle: info.writingStyle,
      claudeProfileId: claudeProfile?.id,
      claudeProfileLabel: claudeProfile?.label,
      codexAccountId: codexAccount?.id,
      codexAccountLabel: codexAccount?.label,
      ...(connection ?? {}),
      // Persist so Duplicate re-primes the clone with the same prompt.
      initialPrompt: mode !== 'terminal' ? payload.prompt || undefined : undefined,
      sessionType: 'local',
      detectedUrl: null,
      serverStatus: null,
      serverCommand: null,
      hasUnseenActivity: false,
      userRenamed: false,
      planFilePath: null,
      workspaceId
    })
  )
  // renameSession sets userRenamed, protecting the name from auto-title overwrite.
  if (payload.name)
    await afterSpawn(warnings, 'name', () =>
      useSessionStore.getState().renameSession(info.id, payload.name!)
    )
  // An agent that asked for a group gets one; a tab opened nested goes beside
  // its caller (below); any other is left where addSession put it — the
  // sidebar's first row, top level. (There used to be a pull-back here:
  // addSession nested a new tab into whatever group held the user's
  // selection, which an agent spawn must never inherit. addSession does not
  // nest at all now, so there is nothing to undo.)
  if (targetGroup) {
    await afterSpawn(warnings, 'group', () =>
      useSessionStore.getState().moveItems([info.id], targetGroup.id, 'inside')
    )
  } else if (spawnedBy && !successor) {
    // Opened nested, the tab lands right after its caller, inside the
    // caller's group when it has one, as a nesting by drag places it
    // (PRDCT-4997): at the top of the sidebar it would come out of that
    // group as a row of its own each time the group folds (PRDCT-5484). A
    // caller this window does not show leaves the tab where addSession put
    // it, and no undo step is left: the person did not make this move.
    await afterSpawn(warnings, 'nest', () => {
      const now = useSessionStore.getState()
      const rows = layoutRowIds({ groups: now.groups, displayOrder: getDisplayOrder(now) })
      if (rows.includes(spawnedBy)) now.moveItems([info.id], spawnedBy, 'after', { undo: false })
    })
  }

  // Agent-delegation spawns are transport events (PRDCT-1568): record them
  // with their launch prompt. UI-originated opens have no caller identity and
  // are the human's own act, not transport — never captured. Terminals are
  // not agents; not captured either.
  // Whether each end is captured comes from the harness table (PRDCT-4507),
  // and a capture is observability: it never fails an open whose tab exists.
  if (payload.callerSessionId) {
    try {
      const current = useSessionStore.getState().sessions
      const spawner = current.find((s) => s.id === payload.callerSessionId)
      const spawned = current.find((s) => s.id === info.id)
      if (spawner && spawned && isCaptured(spawner) && isCaptured(spawned)) {
        window.electronAPI.captureTabSpawn({
          ts: new Date().toISOString(),
          spawner: captureEndpointOf(spawner, useSessionStore.getState().groups),
          session: captureEndpointOf(spawned, useSessionStore.getState().groups),
          prompt: payload.prompt || null,
          model: model ?? null
        })
      }
    } catch {
      // observability only
    }
  }

  const groups = useSessionStore.getState().groups
  return withWarnings(
    { sessionId: info.id, groupId: groupOfSession(groups, info.id)?.id ?? null },
    warnings
  )
}

/**
 * `clave_open_session` with `handover` on the window's road (PRDCT-5678): on a
 * Mac with any Clave server connection every open comes here, so this serves
 * a predecessor of this Mac as well as one of a connected server, as roads A
 * and B do. The refusals first, then the tab handed over resolved as every
 * tool resolves a tab, on its own machine only; the rule asked on its side
 * before anything starts; its launch where the call says nothing, from what
 * this window holds of it, and the view decided once that launch is
 * inherited; the successor started nested where it sat and answering its
 * opener, never linked to the caller nor named by the open; then the
 * handover, which names it, and the rows placed. A handover that fails once
 * the tab is open is the answer's warning, in the other roads' words.
 */
async function openSuccessor(payload: OpenSessionPayload): Promise<unknown> {
  const caller = payload.callerSessionId
  const refused = handoverOpenRefusal({
    attachToParent: payload.attachToParent === true,
    groupId: payload.groupId,
    resume: payload.resumeSessionId,
    workspace: payload.workspace
  })
  if (refused) throw new Error(refused)
  const from = resolveTargetSession(ownSessionRef(payload.handover!, caller, 'handover'), caller)
  const machine = ownerOf(from.id)
  if (
    payload.server !== undefined &&
    resolveSessionTarget({
      server: payload.server,
      connections: useFleetStore.getState().connections,
      workspaces: []
    }).serverId !== machine
  )
    throw new Error(HANDOVER_DIFFERENT_MACHINES)
  const preview = await handoverApi.preview(from.id)
  const families = await launchFamiliesOf(machine)
  // Its launch as its machine read it off the record: what it was RUNNING
  // on, never this window's copy of what it was launched with. A server
  // released before the preview carried it sends none: then this window's
  // copy, said in the answer, since the permission mode and the effort are
  // not in it.
  const source =
    preview.launch ??
    handoverSource(
      {
        cwd: from.cwd,
        model: from.model,
        dangerousMode: from.dangerousMode,
        launchProfileId: from.launchProfileId,
        writingStyle: from.writingStyle
      },
      sessionMode(from)
    )
  const args = withOpenChat(
    inheritedOpenArgs(payload as OpenSessionPayload & InheritableOpenArgs, source, families),
    useLaunchSettingsStore.getState().interactionMode,
    window.electronAPI.platform
  )
  // The open does not name the successor: the handover gives it its name.
  const { name, ...open } = args
  const opened = (await openSessionProgrammatically(open as OpenSessionPayload, {
    serverId: machine,
    workspaceId: preview.workspaceId ?? undefined,
    under: preview.under ?? undefined,
    openedBy: preview.openedBy ?? undefined
  })) as { sessionId: string; groupId: string | null; warnings?: string[] }
  const { warnings: openWarnings, ...answer } = opened
  const warnings = [
    ...(preview.launch === undefined ? [HANDOVER_LAUNCH_UNREAD] : []),
    ...(openWarnings ?? [])
  ]
  let plan: HandoverPlan
  try {
    plan = await handoverApi.handOver(from.id, opened.sessionId, name)
  } catch (err) {
    warnings.push(handoverNotMade(err))
    return withWarnings(answer, warnings)
  }
  followPlan(from.id, opened.sessionId, plan)
  const groupId = (await placeHandover(from.id, opened.sessionId, plan)) ?? answer.groupId
  const parent = parentAfter(opened.sessionId, plan, {
    openedBy: preview.openedBy ?? undefined,
    spawnedBy: preview.under ?? undefined
  })
  return withWarnings({ ...answer, groupId, handover: handoverAnswer(plan, parent) }, warnings)
}

/** Which launcher family a profile id is, among the profiles of the machine
 *  the tab runs on: this Mac's store, or the server's own settings. */
async function launchFamiliesOf(
  machine: string
): Promise<(id: string) => LauncherFamily | undefined> {
  if (machine === LOCAL_SERVER_ID)
    return (id) => LAUNCHER_FAMILIES.find((f) => profilesFor(f).some((p) => p.id === id))
  const settings = await window.electronAPI.fleetLaunchSettings(machine).catch(() => null)
  const profiles = settings
    ? [...BUILT_IN_LAUNCH_PROFILES, ...settings.profiles.customProfiles]
    : []
  return (id) => profiles.find((p) => p.id === id)?.family
}
const LAUNCHER_FAMILIES: readonly LauncherFamily[] = [
  'claude',
  'antigravity',
  'codex',
  'pi',
  'opencode',
  'vibe'
]

/** This window's memory of the opens brought in line with a handover it made
 *  (PRDCT-5678), as main's is on the other roads: each opener the plan
 *  re-pointed (the server's event says the same a moment later), `to` taking
 *  what `from` answers when only this memory linked them, and every tab it
 *  remembers `from` opening answering `to`. */
function followPlan(from: string, to: string, plan: HandoverPlan): void {
  if (!plan.changed) return
  for (const o of plan.openers) followOpener(o.id, o.openedBy)
  const remembered = (id: string): string | undefined =>
    messagingParents.get(id) ?? seededParentOf(id)
  if (remembered(to) === from) followOpener(to, remembered(from) ?? null)
  for (const map of [messagingParents, persistedParents])
    for (const [child, parent] of map) if (parent === from && child !== to) map.set(child, to)
}

/** The tab "parent" reaches from `id` once the plan is written: this window's
 *  memory, else the record's links as the plan leaves them (`base` for a tab
 *  this window does not hold yet). */
function parentAfter(
  id: string,
  plan: HandoverPlan,
  base?: { openedBy?: string; spawnedBy?: string }
): string | null {
  const held = useSessionStore.getState().sessions.find((s) => s.id === id)
  const opener = plan.openers.find((o) => o.id === id)
  const nest = plan.nested.find((n) => n.id === id)
  return (
    messagingParents.get(id) ??
    seededParentOf(id) ??
    (opener ? opener.openedBy : (held?.openedBy ?? base?.openedBy)) ??
    (nest ? nest.under : (held?.spawnedBy ?? base?.spawnedBy)) ??
    null
  )
}

/**
 * The rows of a handover placed in this window, in road B's order, with no
 * undo step (the person did not make this move): `to` with the tabs nested
 * under it against `from` (`plan.placeSuccessor`), then, for a fold, the
 * folded rows with the tabs nested under them right after `to`, the links as
 * the plan leaves them. Best effort: a placement that fails leaves the rows
 * where they were. Answers the group `to` sits in, once the rows are stored
 * (`placedAndStored`).
 */
async function placeHandover(from: string, to: string, plan: HandoverPlan): Promise<string | null> {
  const groupId = placeHandoverRows(from, to, plan)
  if (plan.changed) await placedAndStored(ownerOf(to))
  return groupId
}

/** How long a handover's answer waits for its rows to be stored. */
const PLACEMENT_SAVE_WAIT_MS = 5_000

/**
 * The window saves its sidebar one save at a time, and an edit made while
 * one is out waits for the answer (`sidebar-save-pipeline.ts`): the two moves
 * of a handover leave the first one's layout on the server until the second
 * save lands, so a read of the server's layout as the tool answered found
 * the successor, then `(2/3)` before `(1/3)` (PRDCT-5678). The answer waits
 * for the saves of the machine the rows belong to, bounded: a save that never
 * answers leaves the rows where the window put them, as before.
 */
async function placedAndStored(owner: string): Promise<void> {
  const saved = owner === LOCAL_SERVER_ID ? localSidebarSaved() : fleetSidebarSaved(owner)
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    saved,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, PLACEMENT_SAVE_WAIT_MS)
    })
  ]).finally(() => clearTimeout(timer))
}

function placeHandoverRows(from: string, to: string, plan: HandoverPlan): string | null {
  // A handover already made moves no row: the rows are where it put them.
  if (!plan.changed) return groupOfSession(useSessionStore.getState().groups, to)?.id ?? null
  try {
    const state = useSessionStore.getState()
    const nested = new Map(plan.nested.map((n) => [n.id, n.under]))
    const rows = new Set(
      layoutRowIds({ groups: state.groups, displayOrder: getDisplayOrder(state) })
    )
    const links = state.sessions
      .filter((s) => rows.has(s.id))
      .map((s) => ({
        id: s.id,
        under: nested.has(s.id) ? (nested.get(s.id) ?? null) : (s.spawnedBy ?? null)
      }))
    state.moveItems(successorRows(links, to, from, plan.fold), from, plan.placeSuccessor, {
      undo: false
    })
    const fold = plan.fold.filter((id) => rows.has(id))
    if (fold.length > 0)
      useSessionStore.getState().moveItems(withNested(links, fold), to, 'after', { undo: false })
  } catch {
    // The handover is written; where the rows sit is left as it was.
  }
  return groupOfSession(useSessionStore.getState().groups, to)?.id ?? null
}

function handleMoveSession(payload: {
  sessionId: string
  groupId: string
  callerSessionId?: string
}): unknown {
  const state = useSessionStore.getState()
  const id = ownSessionRef(payload.sessionId, payload.callerSessionId)
  if (!state.sessions.some((s) => s.id === id)) {
    throw new Error(`No session with id "${payload.sessionId}"`)
  }
  if (payload.groupId === 'root') {
    // The explicit ungroup: a null target is the top level, at the end.
    state.moveItems([id], null, 'after')
  } else {
    const group = resolveGroup(state.groups, payload.groupId, payload.callerSessionId)
    state.moveItems([id], group.id, 'inside')
    alignSessionToGroupWorkspace(id, group)
  }
  const groups = useSessionStore.getState().groups
  return {
    sessionId: id,
    groupId: groupOfSession(groups, id)?.id ?? null
  }
}

async function handleAddGroupTerminal(payload: {
  groupId: string
  command: string
  commandMode?: 'prefill' | 'auto'
  color?: string
  icon?: string
  cwd?: string
  serverUrl?: string
  groupView?: boolean
  launch?: boolean
  ports?: number[]
  callerSessionId?: string
}): Promise<unknown> {
  const state = useSessionStore.getState()
  const group = resolveGroup(state.groups, payload.groupId, payload.callerSessionId)
  const commandMode = payload.commandMode ?? 'auto'
  if (payload.groupView && !payload.serverUrl) {
    throw new Error('groupView requires a serverUrl — the group view shows that URL')
  }

  const groupCwd =
    group.cwd ?? state.sessions.find((s) => group.sessionIds.includes(s.id))?.cwd ?? null
  const cwd = payload.cwd ?? groupCwd
  if (!cwd) {
    throw new Error('Group has no working directory — pass an explicit cwd')
  }

  const terminalId = `term-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  state.addGroupTerminal(group.id, {
    id: terminalId,
    command: payload.command,
    commandMode,
    color: (payload.color as GroupTerminalConfig['color']) ?? 'green',
    icon: (payload.icon as GroupTerminalConfig['icon']) ?? 'terminal',
    // Per-terminal cwd is stored only when it differs from the group default.
    cwd: payload.cwd && payload.cwd !== groupCwd ? payload.cwd : null,
    serverUrl: payload.serverUrl,
    // Carried on the config, not just applied once: a pin resync or an export
    // writes it back as the `.clave` file's `groupView`, so the view survives
    // the next launch of the group.
    groupView: payload.groupView === true ? true : undefined
  })

  // groupView binds the served URL as the group's web view (what the user sees
  // when clicking the group). Attach only — never steal the user's screen.
  if (payload.groupView && payload.serverUrl) {
    useSessionStore.getState().setGroupView(group.id, {
      url: payload.serverUrl,
      title: payload.command || undefined,
      terminalId,
      // PRDCT-4500: the other loopback ports the group's page calls.
      ...(payload.ports?.length ? { ports: payload.ports } : {})
    })
  }

  if (payload.launch === false) return { terminalId, groupId: group.id, sessionId: null }

  // Same flow as the sidebar's spawnGroupTerminal: the session is linked to the
  // terminal config (icon click focuses it), not added to the group's tab list.
  const info = await window.electronAPI.spawnSession(cwd, {
    claudeMode: false,
    initialCommand: payload.command || undefined,
    autoExecute: !!payload.command && commandMode === 'auto',
    // Group terminals live in their group's workspace, not the active one.
    workspaceId: group.workspaceId ?? undefined,
    // Owner on the record: what brings it back inside the group next launch.
    link: { kind: 'group-terminal', groupId: group.id, terminalId }
  })
  // PTYs spawn lazily on the first sized start() — normally the visible pane's
  // measure. A terminal spawned into a hidden workspace (or behind an active
  // group view) has no measured pane, so kick it or the command never runs.
  window.electronAPI.startSession(info.id, 120, 30)
  const current = useSessionStore.getState()
  useSessionStore.setState({
    sessions: [
      ...current.sessions,
      {
        id: info.id,
        cwd: info.cwd,
        folderName: info.folderName,
        name: info.folderName,
        alive: info.alive,
        activityStatus: 'idle' as const,
        promptWaiting: null,
        claudeMode: false,
        antigravityMode: false,
        codexMode: false,
        dangerousMode: false,
        claudeSessionId: info.claudeSessionId ?? null,
        sessionType: 'local' as const,
        detectedUrl: null,
        serverStatus: null,
        serverCommand: null,
        hasUnseenActivity: false,
        userRenamed: false,
        planFilePath: null,
        workspaceId: group.workspaceId
      }
    ],
    // Focus only when the group's workspace is the visible one — a terminal
    // added to a hidden workspace's group must not steal the user's view.
    ...(inActiveWorkspace(group, useWorkspaceStore.getState().activeWorkspaceId)
      ? { selectedSessionIds: [info.id], focusedSessionId: info.id }
      : {})
  })
  current.setGroupTerminalSessionId(group.id, terminalId, info.id)
  return { terminalId, groupId: group.id, sessionId: info.id }
}

async function handleSetGroupView(payload: {
  groupId: string
  url: string | null
  title?: string
  terminalId?: string
  ports?: number[]
  callerSessionId?: string
}): Promise<unknown> {
  const state = useSessionStore.getState()
  const group = resolveGroup(state.groups, payload.groupId, payload.callerSessionId)

  if (payload.url === null) {
    state.setGroupView(group.id, null)
    return { groupId: group.id, view: null }
  }

  const url = payload.url.trim()
  const isFile = url.startsWith('/')
  if (isFile) {
    if (!/\.html?$/i.test(url)) {
      throw new Error('A file view must be an .html/.htm file (or pass an http(s) URL)')
    }
    const slash = url.lastIndexOf('/')
    try {
      const stat = await window.electronAPI.statFile(
        url.substring(0, slash) || '/',
        url.substring(slash + 1)
      )
      if (stat.type === 'directory') throw new Error('directory')
    } catch {
      throw new Error(`No file at "${url}"`)
    }
  } else if (!/^https?:\/\//i.test(url)) {
    throw new Error('url must be an http(s) URL or an absolute .html file path')
  }

  if (payload.terminalId && !group.terminals.some((t) => t.id === payload.terminalId)) {
    throw new Error(`Group has no terminal "${payload.terminalId}"`)
  }

  const view: GroupViewConfig = {
    url,
    title: payload.title,
    terminalId: payload.terminalId ?? null,
    // PRDCT-4500: the other loopback ports the page calls.
    ...(payload.ports?.length ? { ports: payload.ports } : {})
  }
  state.setGroupView(group.id, view)
  // Mark the serving terminal so the binding survives where the group does
  // (sidebar-layout serializes groups whole; a pin resync writes it into the
  // .clave file). Only when the linked terminal genuinely serves this page:
  // marking one whose serverUrl points elsewhere would rebind the view later.
  const linked = payload.terminalId
    ? group.terminals.find((t) => t.id === payload.terminalId)
    : undefined
  if (linked && linked.serverUrl === url && !linked.groupView) {
    useSessionStore.getState().updateGroupTerminal(group.id, linked.id, { groupView: true })
  }
  return { groupId: group.id, view }
}

async function handleSetSessionView(payload: {
  sessionId: string
  url: string | null
  title?: string
  command?: string
  cwd?: string
  ports?: number[]
  callerSessionId?: string
}): Promise<unknown> {
  const state = useSessionStore.getState()
  const id = ownSessionRef(payload.sessionId, payload.callerSessionId)
  const session = state.sessions.find((s) => s.id === id)
  if (!session) throw new Error(`No session with id "${payload.sessionId}"`)

  if (payload.url === null) {
    // Detach: the hidden serving session goes with the view — nothing else
    // owns it. removeSession also cascades, but a detach must not wait for
    // the owner to close.
    const servingId = session.view?.serverSessionId
    if (servingId) {
      window.electronAPI.killSession(servingId).catch(() => {})
      useSessionStore.setState((current) => ({
        sessions: current.sessions.filter((s) => s.id !== servingId)
      }))
    }
    useSessionStore.getState().setSessionView(id, null)
    useArtefactStore.getState().forgetPage(id)
    return { sessionId: id, view: null }
  }

  const url = payload.url.trim()
  const isFile = url.startsWith('/')
  if (isFile) {
    if (!/\.html?$/i.test(url)) {
      throw new Error('A file view must be an .html/.htm file (or pass an http(s) URL)')
    }
    const slash = url.lastIndexOf('/')
    try {
      const stat = await window.electronAPI.statFile(
        url.substring(0, slash) || '/',
        url.substring(slash + 1)
      )
      if (stat.type === 'directory') throw new Error('directory')
    } catch {
      throw new Error(`No file at "${url}"`)
    }
    if (payload.command)
      throw new Error('A file view has no server — command only applies to http(s) URLs')
  } else if (!/^https?:\/\//i.test(url)) {
    throw new Error('url must be an http(s) URL or an absolute .html file path')
  }

  // A previous serving session is replaced, not leaked.
  const previousServing = session.view?.serverSessionId
  if (previousServing) {
    window.electronAPI.killSession(previousServing).catch(() => {})
    useSessionStore.setState((current) => ({
      sessions: current.sessions.filter((s) => s.id !== previousServing)
    }))
  }

  let serverSessionId: string | null = null
  if (payload.command) {
    // The serving session launches itself at attach — same contract as
    // clave_add_group_terminal's default. Hidden: appended to sessions only,
    // never to displayOrder or a group, so no row appears (and addSession is
    // bypassed for the same reason the group-terminal spawn bypasses it —
    // it would steal focus and auto-nest into the selected group).
    const spawnOptions = {
      claudeMode: false,
      initialCommand: payload.command,
      autoExecute: true,
      workspaceId: session.workspaceId ?? undefined,
      // Owner on the record: what brings it back as this view's server rather
      // than as a tab of its own next launch.
      link: { kind: 'session-view' as const, ownerId: id }
    }
    // A tab on a Clave server gets its serving terminal on that server
    // (PRDCT-4193): the page it serves is read there, and a Mac-local
    // process would serve nothing a reader of the tab can reach.
    const owner = ownerOf(id)
    const info =
      owner === LOCAL_SERVER_ID
        ? await window.electronAPI.spawnSession(payload.cwd ?? session.cwd, spawnOptions)
        : await window.electronAPI.fleetStart(owner, payload.cwd ?? session.cwd, spawnOptions)
    // Hidden pane, zero size: kick the PTY or the command never runs.
    window.electronAPI.startSession(info.id, 120, 30)
    useSessionStore.setState((current) => ({
      sessions: [
        ...current.sessions,
        {
          id: info.id,
          cwd: info.cwd,
          folderName: info.folderName,
          name: info.folderName,
          alive: info.alive,
          activityStatus: 'idle' as const,
          promptWaiting: null,
          claudeMode: false,
          antigravityMode: false,
          codexMode: false,
          dangerousMode: false,
          claudeSessionId: info.claudeSessionId ?? null,
          sessionType: 'local' as const,
          detectedUrl: null,
          serverStatus: null,
          serverCommand: null,
          hasUnseenActivity: false,
          userRenamed: false,
          planFilePath: null,
          workspaceId: session.workspaceId
        }
      ]
    }))
    serverSessionId = info.id
  }

  const view = {
    url,
    title: payload.title,
    command: payload.command,
    cwd: payload.cwd,
    // PRDCT-4500: the other loopback ports the page calls.
    ...(payload.ports?.length ? { ports: payload.ports } : {}),
    serverSessionId
  }
  // The page shows beside the tab's chat (PRDCT-6508): at once when the tab is
  // on screen, else when it is selected. The selection never moves: what the
  // person is looking at stays theirs.
  useSessionStore.getState().setSessionView(id, view)
  useArtefactStore.getState().showPage(id)
  return { sessionId: id, view: { url, title: payload.title } }
}

async function handleCloseSession(payload: {
  sessionId: string
  callerSessionId?: string
}): Promise<unknown> {
  const state = useSessionStore.getState()
  // "mine" is the calling tab, as for every other session tool: it is how an
  // agent closes its own tab when its work is done (the archive-and-kill action
  // asks exactly that of it).
  const id = ownSessionRef(payload.sessionId, payload.callerSessionId)
  const session = state.sessions.find((s) => s.id === id)
  if (!session) throw new Error(`No session with id "${payload.sessionId}"`)
  // An agent-initiated close is a transport event: recorded with the closing
  // tab as `closer` BEFORE the kill, while the identity is still in the store.
  const closer = payload.callerSessionId
    ? (state.sessions.find((s) => s.id === payload.callerSessionId) ?? null)
    : null
  // The row leaves at once (PRDCT-5315); the agent's answer waits for the
  // stop, so a server that refuses it reaches the agent as an error.
  const outcome = await closeTab(id, { by: 'agent', closer })
  if (!outcome.closed) throw new Error(outcome.reason)
  messagingParents.delete(id)
  return { closed: id }
}

function handleRename(payload: {
  target: 'group' | 'session'
  id: string
  name: string
  callerSessionId?: string
}): unknown {
  const state = useSessionStore.getState()
  if (payload.target === 'group') {
    if (!state.groups.some((g) => g.id === payload.id)) {
      throw new Error(`No group with id "${payload.id}"`)
    }
    state.renameGroup(payload.id, payload.name)
    return { renamed: payload.id, name: payload.name }
  }
  const id = ownSessionRef(payload.id, payload.callerSessionId, 'id')
  if (!state.sessions.some((s) => s.id === id)) {
    throw new Error(`No session with id "${payload.id}"`)
  }
  state.renameSession(id, payload.name)
  return { renamed: id, name: payload.name }
}

/** Collapse '.' and '..' segments of an absolute path (no node:path in the renderer). */
function normalizePath(absPath: string): string {
  const segments: string[] = []
  for (const segment of absPath.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') segments.pop()
    else segments.push(segment)
  }
  return '/' + segments.join('/')
}

async function handleOpenFile(payload: {
  path: string
  name?: string
  view?: 'rendered' | 'source'
  callerSessionId?: string
}): Promise<unknown> {
  const state = useSessionStore.getState()
  const workspaceId = workspaceForSpawn(undefined, payload.callerSessionId)
  let abs = payload.path
  if (!abs.startsWith('/')) {
    const caller = state.sessions.find((s) => s.id === payload.callerSessionId)
    if (!caller) {
      throw new Error(
        'A relative path requires the call to come from inside a Clave tab — pass an absolute path'
      )
    }
    abs = `${caller.cwd}/${abs}`
  }
  abs = normalizePath(abs)
  const slash = abs.lastIndexOf('/')
  const parentDir = abs.substring(0, slash) || '/'
  const fileName = abs.substring(slash + 1)

  let stat: { type: 'file' | 'directory' }
  try {
    stat = await window.electronAPI.statFile(parentDir, fileName)
  } catch {
    throw new Error(`No file at "${abs}"`)
  }
  if (stat.type === 'directory') {
    throw new Error(`"${abs}" is a directory — clave_open_file opens files only`)
  }

  // The view pin only means something for HTML files (rendered is their
  // default anyway; source pins the code editor). Other kinds ignore it.
  const isHtml = /\.(html?|htm)$/i.test(fileName)

  // addFileTab dedups by path: an already-open file just gets focused (and
  // retargeted when an explicit view is requested).
  state.addFileTab({
    id: `file-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    filePath: abs,
    workspaceId,
    name: payload.name ?? fileName,
    ...(isHtml && payload.view ? { view: payload.view } : {})
  })
  const tab = useSessionStore
    .getState()
    .fileTabs.find((f) => f.workspaceId === workspaceId && fileTabDedupKey(f) === `file:${abs}`)
  return { fileTabId: tab?.id ?? null, filePath: abs }
}

async function handleNotify(payload: {
  title: string
  body: string
  sessionId?: string
  callerSessionId?: string
}): Promise<unknown> {
  const state = useSessionStore.getState()
  if (payload.sessionId && !state.sessions.some((s) => s.id === payload.sessionId)) {
    throw new Error(`No session with id "${payload.sessionId}"`)
  }
  const sessionId = payload.sessionId ?? payload.callerSessionId
  if (!sessionId) {
    throw new Error('Pass sessionId — this call did not come from inside a Clave tab')
  }
  const status = await window.electronAPI.showNotification({
    title: payload.title,
    body: payload.body,
    sessionId
  })
  return { status, sessionId }
}

/** Cross-window session resolution (main calls this in EVERY window when an
 *  MCP subject is a NAME, not an id): does THIS window's store hold a local
 *  session with that id or exact name? Main collects the hits and routes the
 *  command to the one window that owns the ref (ambiguity across windows is
 *  rejected there, as within a window). Never resolves "mine"/"parent" —
 *  those stay in the caller's window. */
function handleResolveSessionRef(payload: { ref: string }): unknown {
  const windowId = useWorkspaceStore.getState().windowId
  if (payload.ref === 'mine' || payload.ref === 'parent') {
    return { found: false, windowId }
  }
  const sessions = useSessionStore.getState().sessions.filter((s) => s.sessionType === 'local')
  const found =
    sessions.find((s) => s.id === payload.ref) ?? sessions.find((s) => s.name === payload.ref)
  return found
    ? { found: true, sessionId: found.id, name: found.name, windowId }
    : { found: false, windowId }
}

/** Resolve a messaging/readback target: a session id, an exact tab name, or
 *  "parent" (the tab whose agent opened the caller via clave_open_session). */
function resolveTargetSession(ref: string, callerSessionId: string | undefined): Session {
  const sessions = useSessionStore.getState().sessions.filter((s) => s.sessionType === 'local')
  if (ref === 'parent') {
    if (!callerSessionId) {
      throw new Error('Target "parent" requires the call to come from inside a Clave session')
    }
    const caller = sessions.find((s) => s.id === callerSessionId)
    const parentId = caller ? messagingParentOf(caller) : undefined
    const parent = parentId ? sessions.find((s) => s.id === parentId) : undefined
    if (!parent) {
      throw new Error(
        'This session has no live parent — only tabs opened via clave_open_session know their opener, and that tab is no longer open. Use clave_list and target a session id or name instead.'
      )
    }
    return parent
  }
  const byId = sessions.find((s) => s.id === ref)
  if (byId) return byId
  const named = sessions.filter((s) => s.name === ref)
  if (named.length === 0) throw new Error(`No session with id or name "${ref}"`)
  // Several tabs share the name (one on this Mac, one on a server): the one
  // related to the caller wins, else the first (round 3, C4).
  return (
    (callerSessionId && named.length > 1
      ? named.find((s) => isRelatedTo(callerSessionId, s))
      : undefined) ?? named[0]
  )
}

/** Whether the caller is related to the target: itself, the tab that opened
 *  it, a tab it opened, a groupmate. Only the tie-break between tabs sharing a
 *  name reads it; any tab may be reached (PRDCT-4236). */
function isRelatedTo(callerSessionId: string, target: Session): boolean {
  if (callerSessionId === target.id) return true
  const state = useSessionStore.getState()
  const caller = state.sessions.find((s) => s.id === callerSessionId)
  return (
    messagingParentOf(target) === callerSessionId ||
    (!!caller &&
      (target.id === messagingParentOf(caller) || shareAGroup(state.groups, caller.id, target.id)))
  )
}

/**
 * The one condition on reaching another tab: the call carries a tab identity.
 * Any tab of this Mac, and of a connected Clave server, may be read, messaged,
 * resumed, assigned or handed over to (PRDCT-4236, decided 9 November 2026):
 * the former relation rule (parent, a tab opened, a groupmate) protected
 * nothing, since an agent moved itself into the target's group to pass it.
 * Identity is the token-derived callerSessionId (unforgeable), NOT the
 * caller's presence in THIS window's store: with several windows the caller
 * may live in another window's store while its target is hosted here (§3.8).
 */
function requireCaller(
  callerSessionId: string | undefined,
  verb: 'message' | 'read' | 'resume'
): asserts callerSessionId is string {
  if (!callerSessionId) {
    throw new Error(
      `${verb === 'message' ? 'clave_send_to_session' : verb === 'read' ? 'clave_read_session' : 'clave_resume_session'} must be called from inside a Clave agent tab — this request has no tab identity.`
    )
  }
}

/**
 * The work tools on the window's road (PRDCT-4123), for a call the server
 * does not serve: the same arguments read the same way (`shared/work-tools`),
 * the caller's identity, and the server's command through the preload, so
 * the change is the server's and every window hears it.
 */
async function handleSetWork(payload: Record<string, unknown>): Promise<unknown> {
  const caller = typeof payload.callerSessionId === 'string' ? payload.callerSessionId : undefined
  if (!caller)
    throw new Error(
      'clave_set_work must be called from inside a Clave agent tab — this request has no tab identity.'
    )
  const ref = typeof payload.sessionId === 'string' ? payload.sessionId : 'mine'
  const target = resolveTargetSession(ownSessionRef(ref, caller), caller)
  const callerUnit = useSessionStore.getState().sessions.find((s) => s.id === caller)?.work?.unit
  const change = setWorkChange(payload, callerUnit)
  return workToolAnswer(target.id, await window.electronAPI.sessionsChangeWork(target.id, change))
}

async function handleHandOver(payload: Record<string, unknown>): Promise<unknown> {
  const caller = typeof payload.callerSessionId === 'string' ? payload.callerSessionId : undefined
  if (!caller)
    throw new Error(
      'clave_hand_over must be called from inside a Clave agent tab — this request has no tab identity.'
    )
  // The tab `sessionId` names hands over, accepts or cancels, the caller by
  // default; « mine » as `to` is the caller too (PRDCT-5678), as on road B.
  const ref = typeof payload.sessionId === 'string' ? payload.sessionId : 'mine'
  const subject = resolveTargetSession(ownSessionRef(ref, caller), caller)
  const request = handOverRequest(payload)
  if (request.type !== 'offer')
    return workToolAnswer(
      subject.id,
      await window.electronAPI.sessionsChangeWork(subject.id, handOverChange(request))
    )
  const successor = resolveTargetSession(ownSessionRef(request.to, caller, 'to'), caller)
  // A tab that works on no wave or lane hands over at once, on the fact road
  // B reads: its work, as this window holds it from its record.
  if (!subject.work) {
    if (ownerOf(successor.id) !== ownerOf(subject.id)) throw new Error(HANDOVER_DIFFERENT_MACHINES)
    const plan = await handoverApi.handOver(subject.id, successor.id)
    followPlan(subject.id, successor.id, plan)
    const groupId = await placeHandover(subject.id, successor.id, plan)
    return {
      sessionId: subject.id,
      to: successor.id,
      groupId,
      handover: handoverAnswer(plan, parentAfter(successor.id, plan))
    }
  }
  return workToolAnswer(
    subject.id,
    await window.electronAPI.sessionsChangeWork(subject.id, handOverChange(request, successor.id))
  )
}

/**
 * `clave_attach_session` on the window's road (PRDCT-4997), for a call the
 * server does not serve (a tab of another Clave server): the same arguments
 * read the same way (`shared/nest-tools`), both tabs of one machine, and the
 * server's NestSession through the preload, which routes the pair to the
 * machine that owns it. The store learns the link from `session.nested`, as
 * every window does; this only places the tab, with the tabs nested under
 * it, right after its parent. A placement that fails leaves the answer as
 * it is.
 */
async function handleAttachSession(payload: Record<string, unknown>): Promise<unknown> {
  const caller = typeof payload.callerSessionId === 'string' ? payload.callerSessionId : undefined
  if (!caller) throw new Error(ATTACH_SESSION_NEEDS_TAB)
  const request = attachRequest(payload)
  const subject = resolveTargetSession(ownSessionRef(request.subject, caller), caller)
  const parent =
    request.type === 'nest' ? resolveTargetSession(ownSessionRef(request.to, caller), caller) : null
  if (parent && ownerOf(parent.id) !== ownerOf(subject.id))
    throw new Error(
      'The two tabs are on different machines: a tab is nested under a tab of its own machine'
    )
  // A refusal crosses the bridge marked (`nest-api.ts`): the agent reads the
  // server's sentence, as on the other roads.
  const result = await window.electronAPI
    .sessionsNest(subject.id, parent ? parent.id : null)
    .catch((err: unknown) => {
      throw nestErrorOf(err)
    })
  if (parent) {
    try {
      const state = useSessionStore.getState()
      const nested = nestedUnder(
        state.sessions.map((s) => ({ id: s.id, under: s.spawnedBy ?? null })),
        subject.id
      )
      // No undo step: the person did not make this move, and their Undo
      // must reach their own last step, not an agent's placement.
      state.moveItems([subject.id, ...nested], parent.id, 'after', { undo: false })
    } catch {
      // The link is written; where the row sits is left as it was.
    }
  }
  return attachAnswer(result)
}

/**
 * Strip control bytes that would break the bracketed-paste envelope or be
 * interpreted as keystrokes/escape sequences by the receiving TUI. Newlines
 * and tabs are safe *inside* a paste and kept; everything else below 0x20
 * (plus DEL) is removed. This is the load-bearing guard against paste
 * breakout: without removing ESC (0x1b), a literal `\x1b[201~` in the message
 * would close the paste early and turn the remainder into live keystrokes —
 * enough to clear the input and enter Claude's `!` bash mode (RCE across
 * tabs). With ESC/CR/etc. gone, the whole message stays pasted text under the
 * provenance header and our single trailing submit sends it as one turn.
 */
export { sanitizeForPaste }

// Serialize writes per target so two concurrent sends can't interleave their
// paste envelopes (envelope-A, envelope-B, submit-A, submit-B → one garbled
// turn). Keyed by target session id; each send appends to the target's chain.
const sendChains = new Map<string, Promise<unknown>>()

/**
 * A self-addressed send is a CHECKPOINT: the session's internal note, logged
 * into the transport record, never delivered. The entire delivery machinery
 * is deliberately unreachable from here — no paste envelope, no submit, no
 * draft stash, no send chain, no sidebar markers — so nothing can ever be
 * typed into any tab; the only effect is one ordinary message event with
 * sender = target in the store, which the exos watcher captures like any
 * other message (a solo lane's narrative, the phases deriving from
 * headline-first checkpoints). `delivered` stays false — nothing was
 * delivered, and the self-pair is what tells a checkpoint from a failed
 * delivery. The text is sanitized exactly like a real delivery so the store
 * holds one consistent form.
 */
function handleSelfCheckpoint(sessionId: string, message: string): unknown {
  const state = useSessionStore.getState()
  // Same notion of "a session" as resolveTargetSession: local tabs only, so
  // the two paths cannot quietly diverge on what may enter the record.
  const self = state.sessions.find((s) => s.sessionType === 'local' && s.id === sessionId)
  if (!self) throw new Error('Calling session not found')
  if (!isCaptured(self)) throw new Error(exchangeCaptureRefusal(sessionMode(self)))
  const text = sanitizeForPaste(message)
  const endpoint = captureEndpointOf(self, state.groups)
  window.electronAPI.captureExchangeMessage({
    ts: new Date().toISOString(),
    sender: endpoint,
    target: endpoint,
    text,
    provenance: buildCheckpointProvenance({ id: self.id, name: self.name }),
    delivered: false
  })
  return {
    checkpoint: true,
    logged: true,
    delivered: false,
    sessionId: self.id,
    name: self.name,
    note: 'Checkpoint logged to the transport record; nothing was typed into any tab.'
  }
}

/**
 * Type `text` into an agent tab's terminal input as ONE turn and submit it,
 * setting aside and then restoring whatever the user had half-typed there
 * (PRDCT-1569). Serialized per target on `sendChains`. `onSubmitted` fires the
 * moment the submit lands, before the draft restore, so a caller can tell a
 * delivered message from one whose restore failed afterwards. The text must
 * already be sanitized: this writes it verbatim inside a bracketed paste.
 */
export function typeIntoAgentTab(
  targetId: string,
  text: string,
  onSubmitted?: () => void
): Promise<DraftStash> {
  const runInjection = async (): Promise<DraftStash> => {
    const shadow = getDraftShadow(targetId)
    const stash = shadow.beginInjection()
    try {
      if (stash.clear) {
        window.electronAPI.writeSession(targetId, stash.clear)
        await new Promise((r) => setTimeout(r, 150))
      }
      // Deliver as one bracketed paste so embedded newlines don't submit early,
      // then submit. The TUI queues input that arrives mid-turn, so a busy agent
      // sees the message as its next user turn.
      window.electronAPI.writeSession(targetId, `\x1b[200~${text}\x1b[201~`)
      await new Promise((r) => setTimeout(r, 150))
      window.electronAPI.writeSession(targetId, '\r')
      onSubmitted?.()
      if (stash.text) {
        // Give the TUI a beat to consume the submit, then re-paste the draft
        // with NO trailing submit — same sanitize + bracketed-paste discipline
        // as the message itself (the draft is user text, not keystrokes).
        await new Promise((r) => setTimeout(r, 150))
        window.electronAPI.writeSession(
          targetId,
          `\x1b[200~${sanitizeForPaste(stash.text)}\x1b[201~`
        )
      }
    } finally {
      shadow.endInjection(stash.text)
    }
    return stash
  }

  const prior = sendChains.get(targetId) ?? Promise.resolve()
  const run = prior.catch(() => {}).then(runInjection)
  sendChains.set(targetId, run)
  void run.finally(() => {
    // Drop the chain once it drains so the map doesn't grow unboundedly.
    if (sendChains.get(targetId) === run) sendChains.delete(targetId)
  })
  return run
}

/** Bring a stopped tab back under its id, the Resume the tab's own button
 *  makes (PRDCT-4193): a tab of this Mac through its restart, a tab on a
 *  Clave server through that server's, the snapshot read again so the store
 *  knows it alive before anything is typed into it. */
async function resumeStoppedSession(target: Session): Promise<{ resumed: boolean }> {
  // A server that is away is said in the Servers page's words, not as a
  // transport error (round 3, improvement 9).
  if (ownerOf(target.id) !== LOCAL_SERVER_ID) assertServerConnected(ownerOf(target.id))
  const result = await restartSessionProcess(target.id, { onlyIfStopped: true })
  if (!result.ok) throw new Error(result.error ?? `Session "${target.name}" could not be resumed`)
  if (ownerOf(target.id) !== LOCAL_SERVER_ID)
    await window.electronAPI.fleetSnapshot(ownerOf(target.id)).catch(() => undefined)
  return { resumed: result.resumed }
}

/** `clave_resume_session` on the window's road: any stopped tab, of this
 *  Mac or of a connected server, started again under
 *  its id. A running tab is refused: there is nothing to resume. */
async function handleResumeSession(payload: {
  sessionId: string
  callerSessionId?: string
}): Promise<unknown> {
  const target = resolveTargetSession(
    ownSessionRef(payload.sessionId, payload.callerSessionId),
    payload.callerSessionId
  )
  requireCaller(payload.callerSessionId, 'resume')
  if (target.alive)
    throw new Error(`Session "${target.name}" is running; there is nothing to resume.`)
  const { resumed } = await resumeStoppedSession(target)
  const after = useSessionStore.getState().sessions.find((s) => s.id === target.id)
  return {
    resumed: true,
    sessionId: target.id,
    name: target.name,
    mode: sessionMode(target),
    alive: after?.alive === true,
    conversation: resumed
  }
}

async function handleSendToSession(payload: {
  sessionId: string
  message: string
  resume?: boolean
  callerSessionId?: string
}): Promise<unknown> {
  // "mine", the caller's own id, or the caller's own tab name all mean the
  // checkpoint path — resolved BEFORE the identity gate, which has nothing to
  // gate on a message that never leaves the session.
  const ref = ownSessionRef(payload.sessionId, payload.callerSessionId)
  if (payload.callerSessionId && ref === payload.callerSessionId) {
    return handleSelfCheckpoint(payload.callerSessionId, payload.message)
  }
  let target = resolveTargetSession(ref, payload.callerSessionId)
  if (payload.callerSessionId && target.id === payload.callerSessionId) {
    return handleSelfCheckpoint(payload.callerSessionId, payload.message)
  }
  requireCaller(payload.callerSessionId, 'message')
  // The tabs a message can never be typed into are refused BEFORE any
  // resume: a stopped terminal asked to resume and deliver would otherwise
  // come back as a bare shell while the call fails (round 1, C1).
  const mode = sessionMode(target)
  if (mode === 'terminal') {
    throw new Error(
      'Refusing to send to a plain terminal — text typed there would run as a shell command. Target an agent tab (claude/antigravity/codex).'
    )
  }
  if (mode === 'claude-agents') {
    throw new Error('Refusing to send to a `claude agents` tab — it is a menu UI, not a chat input')
  }
  if (!target.alive) {
    // Never a silent restart: a message meant for a live tab must not bring
    // back a process the person stopped on purpose (PRDCT-4193).
    if (payload.resume !== true)
      throw new Error(
        `Session "${target.name}" has ended; resume it with clave_resume_session, or pass resume: true to resume it and deliver.`
      )
    await resumeStoppedSession(target)
    target = useSessionStore.getState().sessions.find((s) => s.id === target.id) ?? target
  }
  const sender = payload.callerSessionId
    ? useSessionStore.getState().sessions.find((s) => s.id === payload.callerSessionId)
    : undefined
  // Provenance header: the receiving agent must be able to tell this text came
  // from a sibling tab, not from the user — and know how to answer it. Built
  // from the shared module so the capture's transcript parser matches the same
  // string it stamps here (a drifted copy would silently relabel a sibling's
  // message as the human's).
  const header = buildProvenanceHeader(sender)
  // Sanitize BOTH parts (header + message): a tab renamed to carry control
  // bytes must not be able to smuggle them in via the header either. Parts
  // are sanitized separately (the per-character filter distributes over
  // concatenation, so this equals sanitizing the joined text) so the capture
  // below can record exactly what was delivered under which provenance.
  const cleanHeader = sanitizeForPaste(header)
  const cleanMessage = sanitizeForPaste(payload.message)
  const text = `${cleanHeader}\n${cleanMessage}`

  const targetId = target.id

  // Set once the SUBMIT below has landed — the moment the message exists in
  // the target. The capture (see the chain wiring) keys off this and NOT off
  // the draft restore that follows, so a failed or best-effort restore can
  // neither suppress the record nor change `delivered`.
  let submitted = false

  // PRDCT-1569: the target CLI's input buffer may hold the user's half-typed
  // draft, which would otherwise be co-submitted with (and swallowed by) the
  // injected turn. Stash the tracked draft, clear the input line, deliver
  // header+message and submit ALONE, then restore the draft unsubmitted.
  // The whole sequence lives inside one per-target chain link so a concurrent
  // send cannot interleave with the restore.
  //
  // Degraded-case stance: when the shadow's tracking confidence is lost
  // (word ops, history recall, completions, dialog input…) we still deliver —
  // never hold the message on screen-scraping the TUI — clearing with a
  // cushioned overshoot built only from keys verified inert both at the input
  // boundary and inside the CLI's dialogs (see draft-shadow.ts; undershoot
  // would leave residue to co-submit). The degradation is reported ONLY in
  // this tool's result (draftHandling) — nothing in the app UI shows it.
  // A chat tab has no terminal to type into: `pty:write` reaches only PTY
  // sessions, so a paste addressed to one was dropped in main while this
  // reported it delivered. It takes the message as a user message instead,
  // as `requestArchiveAndKill` does; its draft is the host's own
  // (`draft-store.ts`), never in the provider's input, so nothing is stashed.
  const record = (await window.electronAPI.sessionsList()).find((s) => s.id === targetId)
  const run: Promise<DraftStash> =
    record?.transport === 'events'
      ? window.electronAPI.sessionsWrite(targetId, { type: 'user_message', text }).then(() => {
          submitted = true
          return { text: '', confident: true, clear: '' }
        })
      : typeIntoAgentTab(targetId, text, () => {
          submitted = true
        })
  // Transport-layer capture (PRDCT-1568), on a chain of its own so the delivery
  // never waits on it: it records the message once the submit has landed, and
  // fires on BOTH settle paths — a restore that failed still delivered a
  // message, and the record must show that. Fire-and-forget IPC, off the
  // stash->restore critical path. `sender` is unset when the caller lives in
  // another window's store (requireCaller only refused identity-less calls).
  if (sender) {
    const recordDelivery = (): void => {
      if (!submitted) return
      if (!isCaptured(sender) || !isCaptured(target)) return
      window.electronAPI.captureExchangeMessage({
        ts: new Date().toISOString(),
        sender: captureEndpointOf(sender, useSessionStore.getState().groups),
        target: captureEndpointOf(target, useSessionStore.getState().groups),
        text: cleanMessage,
        provenance: cleanHeader,
        delivered:
          useSessionStore.getState().sessions.find((s) => s.id === targetId)?.alive === true
      })
    }
    void run.then(recordDelivery, recordDelivery)
  }
  const stash = await run

  // The target can exit during the 150ms envelope→submit gap; the PTY write is
  // then a silent no-op, so report what actually happened rather than a blanket
  // delivered:true.
  const stillAlive =
    useSessionStore.getState().sessions.find((s) => s.id === targetId)?.alive === true
  if (stillAlive) {
    // Visible, non-spoofable signal that a sibling wrote here — the sidebar
    // marks the tab and names the sender, so a cross-tab message is never
    // silent even if the user isn't looking at the target tab.
    const store = useSessionStore.getState()
    store.setSessionInjectedFrom(targetId, sender?.name ?? 'another tab')
    if (!store.selectedSessionIds.includes(targetId)) store.setSessionUnseenActivity(targetId, true)
  }
  // How the user's pending input draft was handled: 'none' (input believed
  // empty, nothing touched), 'stashed-restored' (draft cleared before the
  // injected turn and re-pasted unsubmitted after it), or the best-effort
  // variant when keystroke tracking had lost confidence.
  const draftHandling = stash.confident
    ? stash.text
      ? 'stashed-restored'
      : 'none'
    : 'stashed-restored-best-effort'
  return {
    delivered: stillAlive,
    sessionId: targetId,
    name: target.name,
    mode,
    agentState: target.agentState ?? null,
    draftHandling
  }
}

/** A tab's recent output. A tab of this Mac is read from its pane's buffer; a
 *  tab running on a server (PRDCT-4166) is read from the owning server over
 *  the fleet bridge, which answers whether or not its pane is mounted here:
 *  the server keeps the screen, this window only draws it. */
async function handleReadSession(payload: {
  sessionId: string
  lines?: number
  callerSessionId?: string
}): Promise<unknown> {
  const target = resolveTargetSession(
    ownSessionRef(payload.sessionId, payload.callerSessionId),
    payload.callerSessionId
  )
  requireCaller(payload.callerSessionId, 'read')
  const requested = Math.min(Math.max(payload.lines ?? 100, 1), 500)
  const lines: string[] = []
  // A chat has no terminal screen: its recent history is read instead, one
  // line per thing said or done, on this Mac and on a server alike
  // (PRDCT-4199; until then a server chat answered "no terminal buffer").
  const record = (await window.electronAPI.sessionsList()).find((s) => s.id === target.id)
  if (record?.transport === 'events') {
    // Counted in lines, not events, and without the raw events (PRDCT-4666).
    // The status its agent ended on comes from the same pages (PRDCT-5166).
    const read = await readChatHistory(
      (before, limit) => window.electronAPI.sessionsHistory(target.id, before, limit),
      requested
    )
    return {
      sessionId: target.id,
      name: target.name,
      mode: sessionMode(target),
      alive: target.alive,
      agentState: target.agentState ?? null,
      lines: read.lines.length,
      text: read.lines.join('\n'),
      status: read.status
    }
  }
  if (ownerOf(target.id) !== LOCAL_SERVER_ID) {
    let screen: { lines: readonly string[] }
    try {
      screen = await window.electronAPI.fleetScreen(target.id, requested)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw new Error(
        message.includes('no terminal screen')
          ? `Session "${target.name}" has no terminal buffer (tab not mounted yet)`
          : `Session "${target.name}" could not be read from its server: ${message}`
      )
    }
    lines.push(...screen.lines)
  } else {
    const terminal = getRegisteredTerminal(target.id)
    if (!terminal) {
      throw new Error(`Session "${target.name}" has no terminal buffer (tab not mounted yet)`)
    }
    const buffer = terminal.buffer.active
    for (let i = Math.max(0, buffer.length - requested); i < buffer.length; i++) {
      lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
    }
  }
  // The TUI viewport is mostly blank padding — drop trailing empty rows.
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop()
  return {
    sessionId: target.id,
    name: target.name,
    mode: sessionMode(target),
    alive: target.alive,
    agentState: target.agentState ?? null,
    lines: lines.length,
    text: lines.join('\n')
  }
}

function handleFocus(payload: { sessionId: string; callerSessionId?: string }): unknown {
  const state = useSessionStore.getState()
  const id = ownSessionRef(payload.sessionId, payload.callerSessionId)
  const target = state.sessions.find((s) => s.id === id)
  if (!target) {
    throw new Error(`No session with id "${payload.sessionId}"`)
  }
  // An explicit focus request must be honored VISIBLY: focusing a session in a
  // hidden workspace switches the whole view to that workspace first.
  const activeId = useWorkspaceStore.getState().activeWorkspaceId
  if (target.workspaceId && activeId && target.workspaceId !== activeId) {
    void setActiveWorkspace(target.workspaceId)
  }
  useSessionStore.getState().selectSession(id, false)
  return { focused: id, workspaceId: target.workspaceId ?? null }
}

function handleSwitchWorkspace(payload: { workspace: string }): unknown {
  const ws = resolveWorkspace(payload.workspace)
  void setActiveWorkspace(ws.id)
  return { activeWorkspaceId: ws.id, name: ws.name }
}

/** An agent moves a tab to another account (ADR 0002): the pool's pick for
 *  "any", a named account otherwise, through the same switch the menu
 *  makes. `mine` is the calling tab: its own process restarts. */
async function handleSwitchAccount(payload: {
  sessionId: string
  account: string
  callerSessionId?: string
}): Promise<{
  sessionId: string
  account: { id: string; label: string }
  resumed: boolean
  switched: boolean
  proposed: boolean
  reason?: string
}> {
  const state = useSessionStore.getState()
  const id = ownSessionRef(payload.sessionId, payload.callerSessionId)
  const session = state.sessions.find((s) => s.id === id)
  if (!session) throw new Error(`Unknown session "${payload.sessionId}"`)
  const provider = accountProviderOf(session)
  if (!provider) throw new Error('Only Claude and Codex tabs run on an account')
  // "any" or a name, in the tab's OWNER's list: a server tab moves among
  // that server's accounts, never to an id of this Mac's (PRDCT-4328).
  const target = resolveSessionAccountRef(session, provider, payload.account)
  // `any` on a tab of a workspace naming a Claude account answers that
  // account (PRDCT-6183): already on it, the tab stays, and the agent is told
  // why. An account named explicitly still moves it, below.
  const workspace = session.workspaceId ? getWorkspaceById(session.workspaceId) : undefined
  if (
    payload.account === 'any' &&
    provider === 'claude' &&
    workspace?.claudeAccount === target.label &&
    target.id === sessionAccountId(session, provider)
  ) {
    return {
      sessionId: session.id,
      account: { id: target.id, label: target.label },
      resumed: false,
      switched: false,
      proposed: false,
      reason: workspaceAccountStays(workspace.name, target.label)
    }
  }
  // An agent's ask goes through the tab's mode (ADR 0002): in propose mode
  // the user sees the move and decides; a pinned tab is never moved. A tab on
  // a server gets the same consent as one on this Mac: its pin and its mode
  // live in this window's store, and the proposal is drawn in its header.
  if (session.accountPinned) {
    throw new Error('This tab is pinned to its account; the user can unpin it from the tab menu')
  }
  if (effectiveSwitchMode(session) === 'propose') {
    state.setAccountProposal(session.id, {
      reason: 'reported',
      rungs: [{ kind: 'account', accountId: target.id, label: target.label }]
    })
    return {
      sessionId: session.id,
      account: { id: target.id, label: target.label },
      resumed: false,
      switched: false,
      proposed: true
    }
  }
  const result = await switchSessionAccount(session.id, target.id)
  if (!result.ok) throw new Error(result.error ?? 'The switch failed')
  return {
    sessionId: session.id,
    account: { id: target.id, label: target.label },
    resumed: result.resumed,
    switched: true,
    proposed: false
  }
}

/** What a served clave_switch_account asks of the window holding the tab
 *  (wave 4): the tab's own switching mode and its pin, which the person sets
 *  in the tab's menu and which live in this store alone. */
function handleSessionSwitchState(payload: { sessionId: string }): unknown {
  const session = useSessionStore.getState().sessions.find((s) => s.id === payload.sessionId)
  if (!session) throw new Error(`No session with id "${payload.sessionId}"`)
  return { pinned: session.accountPinned === true, mode: session.accountSwitchMode ?? null }
}

/** What a served clave_launch_group asks of the routed window (wave 4):
 *  whether the pin is idle, running and shown, or running and hidden, with
 *  the live group when there is one. A pin linked to a group that is gone
 *  reads idle, as the window's own launch would reset it. */
function handlePinnedState(payload: { pinnedId: string }): unknown {
  const pin = usePinnedStore.getState().pinnedGroups.find((p) => p.id === payload.pinnedId)
  if (!pin) throw new Error(`No pinned group "${payload.pinnedId}"`)
  const alive =
    !!pin.activeGroupId && useSessionStore.getState().groups.some((g) => g.id === pin.activeGroupId)
  if (!alive) return { state: 'idle', groupId: null }
  return { state: getPinnedState(pin), groupId: pin.activeGroupId }
}

// ── Wave 7, lane A: what a machine can launch, for clave_launch_options (PRDCT-4485) ──

/** `clave_launch_options` in the window: for a connected server, from the
 *  settings this Mac keeps of it (read first when it has none); without one,
 *  this Mac from its own stores. The server reference resolves as
 *  `clave_open_session`'s does. Codex's models are this Mac's list, as the
 *  launcher offers them under every machine. */
async function handleLaunchOptions(payload: {
  server?: string
  callerSessionId?: string
}): Promise<unknown> {
  // Loaded on the call: the launch sources and the server settings pull in
  // the usage store, which starts its polling on import.
  const [{ localLaunchOptionsInput, serverLaunchOptionsInput }, serverSettings] = await Promise.all(
    [import('./launch-options-input'), import('../store/server-settings-store')]
  )
  const { loadServerSettings, serverSettingsFor } = serverSettings
  const serverId =
    payload.server === undefined
      ? LOCAL_SERVER_ID
      : resolveSessionTarget({
          server: payload.server,
          connections: useFleetStore.getState().connections,
          workspaces: []
        }).serverId
  // The launcher's own read (SessionLauncher.tsx): the active workspace's root, else '/'.
  const cwd = getWorkspaceById(useWorkspaceStore.getState().activeWorkspaceId)?.rootDir ?? '/'
  const read = window.electronAPI?.adaptersModels?.('codex-chat', cwd)
  // Antigravity's and Vibe's beside Codex's, never after it, each on a
  // budget: this tool has ten seconds.
  const antigravityRead = window.electronAPI?.adaptersModels?.('antigravity-chat', cwd)
  const antigravityListing: Promise<CodexModels> = antigravityRead
    ? withinBudget(
        antigravityRead.then((models) => models as CodexModels),
        ANTIGRAVITY_LISTING_BUDGET_MS,
        'unavailable' as const
      )
    : Promise.resolve('unavailable' as const)
  const vibeRead = window.electronAPI?.adaptersModels?.('vibe-chat', cwd)
  const vibeListing: Promise<CodexModels> = vibeRead
    ? withinBudget(
        vibeRead.then((models) => models as CodexModels),
        VIBE_LISTING_BUDGET_MS,
        'unavailable' as const
      )
    : Promise.resolve('unavailable' as const)
  const codexModels: CodexModels = read
    ? await read.then((models) => models as CodexModels).catch(() => 'unavailable' as const)
    : 'unavailable'
  const antigravityModels = await antigravityListing
  const vibeModels = await vibeListing
  const { harnesses, interactionMode } = useLaunchSettingsStore.getState()
  // What each connection's Pi and OpenCode tabs used today (PRDCT-4551), on
  // the machine that runs them, as the launcher's rows say it.
  const api = window.electronAPI
  const harnessUsage = await (
    serverId === LOCAL_SERVER_ID
      ? api?.harnessUsageRead?.({ range: 'today' })
      : api?.fleetHarnessUsage?.(serverId, { range: 'today' })
  )?.catch(() => null)
  // The machine's writing styles (PRDCT-5166), from the machine that keeps them.
  const writingStyles = await readWritingStyles(serverId)
  const facts = {
    harnessSettings: harnesses,
    interactionMode,
    codexModels,
    antigravityModels,
    vibeModels,
    harnessUsage: harnessUsage ?? null,
    writingStyles,
    now: Date.now()
  }
  // The machine's stored connections, read first when the window holds none
  // (PRDCT-4496), as its open reads them: the provider pools' rows and the
  // one `account: "any"` lands on come from the same list.
  await readProviderConnections(serverId).catch(() => undefined)
  if (serverId === LOCAL_SERVER_ID) {
    // Each pool's remembered model on the profile an open naming none
    // resolves (the chat default in a chat interaction mode), as the listing's
    // `openProfileId` says: never on the terminal default (verifier, round 2).
    const launchModels = Object.fromEntries(
      await Promise.all(
        (['claude', 'codex'] as const).map(
          async (pool) =>
            [
              pool,
              await rememberedLaunchModel(
                pool,
                localOpenProfileId(pool, interactionMode, null),
                null
              ).catch(() => undefined)
            ] as const
        )
      )
    )
    // What each Pi connection starts on with no model named (PRDCT-4496):
    // main's answer, by the spawn's own rule, over the very connections this
    // listing shows (with the server as a separate process they are that
    // server's, and main's own store holds none of them); unsaid when it
    // cannot be read.
    const listed = useProviderConnectionsStore.getState().byMachine[LOCAL_SERVER_ID]?.connections
    const piStarts = listed
      ? await window.electronAPI?.providerPiStartModels?.([...listed]).catch(() => undefined)
      : undefined
    return launchOptions(
      localLaunchOptionsInput({
        ...facts,
        agents: useAgentUpdatesStore.getState().agents,
        preferRecommended: useAccountPolicyStore.getState().useRecommendedAccount,
        launchModels,
        ...(piStarts ? { piStarts } : {})
      })
    )
  }
  if (serverSettingsFor(serverId).status !== 'ready')
    await loadServerSettings(serverId).catch(() => undefined)
  const name = useFleetStore.getState().connections.find((c) => c.id === serverId)?.name ?? serverId
  // The caller's workspace (PRDCT-6183): the calling tab's, else the window's
  // active one when it is that server's. One of that server naming a Claude
  // account is what an open naming none lands on there.
  const caller = payload.callerSessionId
    ? useSessionStore.getState().sessions.find((s) => s.id === payload.callerSessionId)
    : undefined
  const active = useWorkspaceStore.getState().activeWorkspaceId
  const workspaceId = caller
    ? caller.workspaceId
    : workspaceServer(active) === serverId
      ? active
      : undefined
  return launchOptions(
    serverLaunchOptionsInput(serverId, name, serverSettingsFor(serverId), facts, workspaceId)
  )
}

async function execute(command: string, payload: unknown): Promise<unknown> {
  switch (command) {
    case 'list':
      return handleList(payload as Parameters<typeof handleList>[0])
    case 'windowState':
      return handleWindowState(payload as Parameters<typeof handleWindowState>[0])
    case 'sessionSwitchState':
      return handleSessionSwitchState(payload as { sessionId: string })
    case 'pinnedState':
      return handlePinnedState(payload as { pinnedId: string })
    case 'resolveSessionRef':
      return handleResolveSessionRef(payload as { ref: string })
    case 'createGroup':
      return handleCreateGroup(payload as Parameters<typeof handleCreateGroup>[0])
    case 'openSession':
      return openSessionProgrammatically(
        payload as Parameters<typeof openSessionProgrammatically>[0]
      )
    case 'launchOptions':
      return handleLaunchOptions(payload as { server?: string; callerSessionId?: string })
    case 'moveSession':
      return handleMoveSession(payload as Parameters<typeof handleMoveSession>[0])
    case 'launchGroup':
      return handleLaunchGroup(payload as Parameters<typeof handleLaunchGroup>[0])
    case 'addGroupTerminal':
      return handleAddGroupTerminal(payload as Parameters<typeof handleAddGroupTerminal>[0])
    case 'setGroupView':
      return handleSetGroupView(payload as Parameters<typeof handleSetGroupView>[0])
    case 'setSessionView':
      return handleSetSessionView(payload as Parameters<typeof handleSetSessionView>[0])
    case 'closeSession':
      return handleCloseSession(payload as Parameters<typeof handleCloseSession>[0])
    case 'rename':
      return handleRename(payload as Parameters<typeof handleRename>[0])
    case 'focus':
      return handleFocus(payload as Parameters<typeof handleFocus>[0])
    case 'switchAccount':
      return handleSwitchAccount(
        payload as { sessionId: string; account: string; callerSessionId?: string }
      )
    case 'switchWorkspace':
      return handleSwitchWorkspace(payload as Parameters<typeof handleSwitchWorkspace>[0])
    case 'sendToSession':
      return handleSendToSession(payload as Parameters<typeof handleSendToSession>[0])
    case 'readSession':
      return handleReadSession(payload as Parameters<typeof handleReadSession>[0])
    case 'resumeSession':
      return handleResumeSession(payload as Parameters<typeof handleResumeSession>[0])
    case 'setWork':
      return handleSetWork(payload as Record<string, unknown>)
    case 'handOver':
      return handleHandOver(payload as Record<string, unknown>)
    case 'attachSession':
      return handleAttachSession(payload as Record<string, unknown>)
    case 'flushLinkedDocument': {
      const p = payload as { sessionId: string; allowConflict?: boolean }
      await flushLinkedDocument(p.sessionId, p.allowConflict)
      return { flushed: true }
    }
    case 'openLinkedDocument': {
      const p = payload as { callerSessionId?: string; input: LinkedOpen }
      const caller = useSessionStore.getState().sessions.find((s) => s.id === p.callerSessionId)
      if (!caller) throw new Error('Open linked documents from their originating Clave session')
      await flushLinkedDocument(caller.id)
      const result = await window.electronAPI.linkedDocuments.open(caller.id, p.input)
      handleFocus({ sessionId: caller.id })
      return result
    }
    case 'openFile':
      return handleOpenFile(payload as Parameters<typeof handleOpenFile>[0])
    case 'notify':
      return handleNotify(payload as Parameters<typeof handleNotify>[0])
    default:
      throw new Error(`Unknown MCP command "${command}"`)
  }
}

/** Subscribe to MCP commands from the main process. Returns an unsubscribe fn. */
export function initMcpDispatcher(): () => void {
  // Main's memory of the opens, for "parent" and the name tie-break after a reload (PRDCT-4193).
  void window.electronAPI.lineageParents?.().then(
    (parents) => {
      for (const [child, parent] of Object.entries(parents)) persistedParents.set(child, parent)
    },
    () => undefined
  )
  return window.electronAPI.onMcpCommand((msg: McpCommandMessage) => {
    void (async () => {
      try {
        const result = await execute(msg.command, msg.payload)
        window.electronAPI.mcpRespond({ requestId: msg.requestId, ok: true, result })
      } catch (err) {
        window.electronAPI.mcpRespond({
          requestId: msg.requestId,
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })()
  })
}
