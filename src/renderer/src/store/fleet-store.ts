import { create } from 'zustand'
import {
  LOCAL_SERVER_ID,
  resourceKey,
  type SavedServerConnection,
  type ServerConnectionStatus,
  type ServerVersionStatus
} from '@clave/contract/fleet'
import type { LayoutSnapshot } from '@clave/contract/sidebar/layout'
import type { FleetPendingRequest as PendingRequest } from '../../../preload/fleet-types'
import type { FleetSnapshot } from '../../../preload/fleet-types'
import { forgetLiveWords, liveWordAt, useSessionStore, type LiveWord } from './session-store'
import { useArtefactStore } from './artefact-store'
import type { Session, SessionGroup } from './session-types'
import type { WorkAssignment } from '@clave/contract/work-rules'
import { reportFromWire } from '../../../shared/limit-report'
import { isRemoteKey, ownerOf, partitionLayout } from '../lib/fleet-identity'
import { finishesTurn } from '../lib/tab-status'
import { createSavePipeline, type SavePipeline } from '../lib/sidebar-save-pipeline'
import { mergeLayouts } from '@clave/contract/sidebar/ops'

interface FleetState {
  connections: SavedServerConnection[]
  statuses: Record<string, ServerConnectionStatus>
  requests: Record<string, readonly PendingRequest[]>
  /** Each enabled server's version against this app's, as main decided it (issue #266). */
  versions: Record<string, ServerVersionStatus>
  error: string | null
}
export const useFleetStore = create<FleetState>(() => ({
  connections: [],
  statuses: {},
  requests: {},
  versions: {},
  error: null
}))
/** Main publishes every enabled server at once: a server it left out is
 *  disconnected or removed, and loses its line. */
export function applyServerVersions(statuses: readonly ServerVersionStatus[]): void {
  useFleetStore.setState({
    versions: Object.fromEntries(statuses.map((status) => [status.serverId, status]))
  })
}
export function reportFleetError(error: unknown): void {
  // Server errors can contain source details. The surface only needs a safe actionable notice.
  void error
  useFleetStore.setState({
    error: 'The server operation failed. Check its connection and try again.'
  })
}
/**
 * A tab a server's record names (who opened it, which tab it is nested under),
 * as this window names that server's tabs: its owner's key. The preload scopes
 * `spawnedBy` to a key before a snapshot gets here and leaves `openedBy` raw
 * (`scopeRecord`, fleet-desktop.ts), so a name is wrapped only when it is not
 * a key yet. Wrapping a key a second time names no tab at all: from 8
 * November 2026 until PRDCT-4997 a server's nested tabs were never folded on
 * a desktop, each side keying the same id and each side's test passing alone.
 */
export function ownedSessionRef(serverId: string, id: string | undefined): string | undefined {
  if (!id) return undefined
  return isRemoteKey(id) ? id : resourceKey('session', serverId, id)
}
/** A server's work assignment as this window names that server's tabs
 *  (PRDCT-5399): the tab a handover came from is a tab of the same server,
 *  keyed as `openedBy` is, or a successor's history names no tab here. */
export function ownedWork(
  serverId: string,
  work: WorkAssignment | null | undefined
): WorkAssignment | undefined {
  if (!work) return undefined
  return work.from ? { ...work, from: ownedSessionRef(serverId, work.from) } : work
}
type DesktopLayout = { groups: SessionGroup[]; displayOrder: string[] }
const bases = new Map<string, DesktopLayout>()
const pipelines = new Map<string, SavePipeline<LayoutSnapshot>>()
const connected = (id: string): boolean =>
  useFleetStore.getState().statuses[id]?.state === 'connected'
const layoutFor = (serverId: string): DesktopLayout => {
  const state = partitionLayout(useSessionStore.getState(), serverId)
  const files = new Set(state.fileTabs.map((f) => f.id))
  return {
    groups: state.groups.map((g) => ({
      ...g,
      collapsed: false,
      sessionIds: g.sessionIds.filter((id) => !files.has(id))
    })),
    displayOrder: state.displayOrder.filter((id) => !files.has(id))
  }
}
function applyLayout(serverId: string, snapshot: LayoutSnapshot): void {
  const base = bases.get(serverId)
  const current = layoutFor(serverId)
  const server = JSON.parse(
    JSON.stringify({ groups: snapshot.groups, displayOrder: snapshot.displayOrder })
  ) as DesktopLayout
  const merged = base ? mergeLayouts(base, current, server) : { ...server, dropped: [] }
  bases.set(serverId, server)
  useSessionStore.setState((state) => {
    const collapsed = new Map(state.groups.map((g) => [g.id, g.collapsed]))
    const files = new Set(state.fileTabs.map((f) => f.id))
    const groups = merged.groups.map((g) => ({
      ...g,
      sessionIds: [
        ...g.sessionIds,
        ...(state.groups.find((old) => old.id === g.id)?.sessionIds.filter((id) => files.has(id)) ??
          [])
      ],
      collapsed: collapsed.get(g.id) ?? false
    })) as SessionGroup[]
    const remainingOrder = state.displayOrder.filter(
      (id) => ownerOf(id) !== serverId || state.fileTabs.some((f) => f.id === id)
    )
    return {
      groups: [...state.groups.filter((g) => ownerOf(g.id) !== serverId), ...groups],
      displayOrder: [...remainingOrder, ...merged.displayOrder]
    }
  })
}
function pipeline(serverId: string): SavePipeline<LayoutSnapshot> {
  let p = pipelines.get(serverId)
  if (p) return p
  p = createSavePipeline<DesktopLayout, LayoutSnapshot>({
    current: () => {
      if (!connected(serverId) || !bases.has(serverId)) return null
      const layout = layoutFor(serverId)
      return JSON.stringify(layout) === JSON.stringify(bases.get(serverId)) ? null : layout
    },
    send: async (layout, revision) => {
      try {
        const result = await window.electronAPI.fleetSaveLayout(serverId, layout, revision)
        return { ok: true, revision: result.revision }
      } catch (error) {
        // Bridge errors lose tagged properties across contextBridge. Fetch the actual current revision.
        const current = await window.electronAPI.fleetSnapshot(serverId)
        if (current.layout.revision !== revision)
          return { ok: false, reason: 'conflict', current: current.layout }
        throw error
      }
    },
    apply: (snapshot) => applyLayout(serverId, snapshot),
    accepted: (layout) => {
      bases.set(serverId, layout)
    }
  })
  pipelines.set(serverId, p)
  return p
}
/** Resolves once every edit of a server's sidebar made so far is saved (or
 *  refused) on that server (PRDCT-5678); at once for a server this window
 *  saves nothing to. */
export function fleetSidebarSaved(serverId: string): Promise<void> {
  return pipelines.get(serverId)?.settled() ?? Promise.resolve()
}
/**
 * A server's sessions as a snapshot lists them. A snapshot is read at every
 * connection (the catch-up after a socket died) and at every `session.*`
 * event, so it may be the first this desktop hears of a turn that ended while
 * it was away: a tab it knew as working, now at rest and not in view, is
 * marked unread here as `setAgentState` would have (PRDCT-4668).
 * `cached` is the boot path that applies the snapshot kept in localStorage:
 * its sessions are listed, but what ran then is not what runs now, so they
 * carry no agent state until the first live snapshot says.
 */
/**
 * What the cached snapshot said each session was doing when the app last ran,
 * kept out of sight: the first live snapshot of that server compares with it
 * when the tab carries no state, so a turn that ended while the app was quit
 * is still marked unread. Read once, then forgotten for that server.
 */
const cachedStates = new Map<string, Session['agentState']>()

/**
 * When each server tab's last turn came to rest, as the last snapshot of its
 * server said it (`turnEndedAt`, PRDCT-5397). The stamp moving across a gap
 * is a turn that ended in it, which the states alone cannot show when the
 * whole turn ran while this window was away: it never saw the tab at work.
 * Compared only with the same server's earlier stamp, never with this Mac's
 * clock, and only by the first snapshot after the connection opened
 * (`catchingUp`): while connected, the live state says when a turn ends, and
 * a snapshot that lands after the turn was watched to its end in view must
 * not call it news once the tab is left. A cached snapshot sets the stamp
 * too, when it holds one, so a turn that ended while the app was quit counts
 * at the first live snapshot; a tab seen for the first time has no stamp to
 * compare, and its last turn is not news.
 */
const turnEnds = new Map<string, number | undefined>()
/** The servers whose connection opened since their last live snapshot: the
 *  next one catches up on what happened while the window was away. */
const catchingUp = new Set<string>()
/** A server's connection changed (`startDesktopFleet`): one that opens, after
 *  boot or after a drop, makes its next snapshot the catch-up. Read before
 *  the store takes the new status. */
export function noteFleetConnection(status: ServerConnectionStatus): void {
  const was = useFleetStore.getState().statuses[status.serverId]?.state
  if (status.state === 'connected' && was !== 'connected') catchingUp.add(status.serverId)
}

/**
 * The tabs of a server whose close is under way (PRDCT-5315): their rows left
 * the sidebar the moment the person confirmed, and the server still lists
 * them until its stop returns. A snapshot landing in between leaves them out,
 * or the row would come back for the length of the stop. Released when the
 * stop returns, either way: a failed stop puts the tab back itself.
 */
const closingTabs = new Set<string>()
export function holdClosingTab(id: string): void {
  closingTabs.add(id)
}
export function releaseClosingTab(id: string): void {
  closingTabs.delete(id)
}

export function applyFleetSnapshot(
  snapshot: FleetSnapshot,
  options?: { readonly cached?: boolean }
): void {
  const cached = options?.cached === true
  const owner = snapshot.serverId
  if (cached)
    for (const s of snapshot.sessions)
      cachedStates.set(s.id, s.state === 'ended' ? undefined : s.state)
  // The live apply takes this server's cached states, once.
  const remembered = new Map<string, Session['agentState']>()
  if (!cached)
    for (const [id, value] of cachedStates)
      if (ownerOf(id) === owner) {
        remembered.set(id, value)
        cachedStates.delete(id)
      }
  if (!cached)
    try {
      const saved = JSON.parse(localStorage.getItem('clave-fleet-snapshots') ?? '{}')
      saved[snapshot.serverId] = snapshot
      localStorage.setItem('clave-fleet-snapshots', JSON.stringify(saved))
    } catch {
      /* unavailable browser storage does not block live discovery */
    }
  const serverId = snapshot.serverId
  const catchUp = !cached && catchingUp.delete(serverId)
  // A record's word on a tab's limit, work or projects counts unless the
  // window said or heard its own after this read began (PRDCT-5399): the
  // read that change queued, begun after it, brings the server's word.
  const readAt = snapshot.readAt
  const current = (id: string, word: LiveWord): boolean => {
    const heard = liveWordAt(id, word)
    return readAt === undefined || heard === undefined || readAt > heard
  }
  const stateById = new Map(snapshot.sessions.map((s) => [s.id, s]))
  const records = new Map(snapshot.records.map((r) => [r.id, r]))
  // A toolbar button's terminal is its button's, never a tab of this window
  // (PRDCT-5370): the popover attaches it by id, as it does one of this Mac.
  const toolbar = new Set(
    snapshot.records.filter((r) => r.link?.kind === 'toolbar').map((r) => r.id)
  )
  const ids = new Set(
    [...stateById.keys(), ...records.keys()].filter(
      (id) => !closingTabs.has(id) && !toolbar.has(id)
    )
  )
  // The page each known tab had (PRDCT-6508): an agent attaching one shows it
  // beside the chat, as the local road does; a tab seen for the first time
  // (a start, a reconnect) brings its page back without un-hiding it. The
  // server's `session.page_changed` event shows it too (served-events.ts),
  // the same address attached again included, which no snapshot can tell;
  // this covers a change the window was not connected to hear.
  const pagesBefore = new Map<string, string | null>(
    useSessionStore.getState().sessions.map((s) => [s.id, s.view?.url ?? null])
  )
  useSessionStore.setState((state) => {
    const previous = new Map<string, Session>(state.sessions.map((s) => [s.id, s] as const))
    const sessions: Session[] = [...ids].map((id) => {
      const wire = stateById.get(id)
      const record = records.get(id)
      const old = previous.get(id)
      const cwd = record?.cwd ?? wire?.cwd ?? old?.cwd ?? '/'
      const agentState = cached || wire?.state === 'ended' ? undefined : wire?.state
      const before = old?.agentState ?? remembered.get(id)
      const ended = wire?.turnEndedAt
      const turnRan =
        catchUp && turnEnds.has(id) && ended !== undefined && ended !== turnEnds.get(id)
      // A cached snapshot from before the stamp existed knows none: it sets
      // no base, or every turn its server ever ended would read as news.
      if (!cached || ended !== undefined) turnEnds.set(id, ended)
      const unread =
        !cached &&
        old !== undefined &&
        (finishesTurn(before, agentState) || turnRan) &&
        !state.selectedSessionIds.includes(id)
      return {
        ...old,
        id,
        cwd,
        folderName: record?.folderName ?? cwd.split('/').pop() ?? cwd,
        name: record?.displayName ?? wire?.title ?? record?.folderName ?? old?.name ?? 'Session',
        alive: wire ? wire.state !== 'ended' : record?.running === true,
        // No dormant flag: mounting a recovered remote chat must never resume it.
        dormant: false,
        restoring: false,
        restartEpoch:
          old && !old.alive && wire && wire.state !== 'ended'
            ? (old.restartEpoch ?? 0) + 1
            : old?.restartEpoch,
        activityStatus: old?.activityStatus ?? 'idle',
        // Derived from the stream on this desktop, never from a snapshot: one
        // runs at every `session.*` event and must not wipe a prompt shown.
        promptWaiting: old?.promptWaiting ?? null,
        hasUnseenActivity: unread || (old?.hasUnseenActivity ?? false),
        agentState,
        claudeMode: record?.claudeMode ?? wire?.provider === 'claude',
        antigravityMode: record?.antigravityMode ?? wire?.provider === 'antigravity',
        codexMode: record?.codexMode ?? wire?.provider === 'codex',
        piMode: record?.piMode ?? wire?.provider === 'pi',
        opencodeMode: record?.opencodeMode ?? wire?.provider === 'opencode',
        vibeMode: record?.vibeMode ?? wire?.provider === 'vibe',
        claudeAgentsMode: record?.claudeAgentsMode ?? false,
        dangerousMode: record?.dangerousMode ?? false,
        sessionType: 'local',
        model: record?.model,
        claudeSessionId: record?.claudeSessionId ?? null,
        piSessionId: record?.piSessionId ?? null,
        launchProfileId: record?.launchProfileId,
        claudeProfileId: record?.claudeProfileId,
        claudeProfileLabel: record?.claudeProfileLabel,
        claudeConfigDir: record?.configDir,
        codexAccountId: record?.codexAccountId,
        codexAccountLabel: record?.codexAccountLabel,
        piProvider: record?.piProvider,
        piThinking: record?.piThinking,
        workspaceId: record?.workspaceId,
        // Who opened it on its server and which tab it is nested under, as
        // this window names that server's tabs (PRDCT-4193): the sidebar's
        // fold and the name tie-break compare keys. Keyed once, whichever
        // side already did (`ownedSessionRef`).
        spawnedBy: ownedSessionRef(serverId, record?.spawnedBy),
        openedBy: ownedSessionRef(serverId, record?.openedBy),
        // The writing style its agent was given, as its server's record keeps
        // it (PRDCT-5166), so this window's clave_list says it.
        writingStyle: record?.writingStyle,
        // The stored connection a Pi or OpenCode tab runs on (PRDCT-4427), and
        // whether its process last went off it (PRDCT-4540), as its server's
        // record keeps them: read from every snapshot, so the tab names its
        // connection here as on its server, and a window that was away when
        // the process went off it, or came back on it, says so from its next
        // connection on (PRDCT-5397). The label is the server's store's.
        connectionId: record?.connectionId,
        connectionLabel: record?.connectionLabel,
        connectionLeftFor: record?.connectionLeftFor,
        // The limit report still open on it (PRDCT-5399), as its server's
        // record keeps it from the report to the first turn served again: a
        // window away when it was reported, or when the account served
        // again, says so from its next read. A record that does not say it
        // (a server older than the field, a tab with no record) leaves the
        // window's, which the live events keep.
        limitReported:
          record?.limitReported !== undefined && current(id, 'limit')
            ? record.limitReported && reportFromWire(record.limitReported)
            : old?.limitReported,
        // The plan its agent last wrote, the same way, as this window names
        // that server's files: a plan is only ever replaced, so a record
        // naming none (a restart rewrote it before the transcript was read
        // again) leaves the window's.
        planFilePath: record?.planFilePath
          ? resourceKey('file', serverId, record.planFilePath)
          : (old?.planFilePath ?? null),
        // Which wave or lane it works on (PRDCT-4123) and which projects Jev
        // read it works on (PRDCT-5179), as its record keeps them: the
        // sidebar's lane entries and a group's name come from them. Before
        // PRDCT-5399 a server's tabs carried neither here.
        work: record && current(id, 'work') ? ownedWork(serverId, record.work) : old?.work,
        projects: record && current(id, 'projects') ? record.projects : old?.projects,
        userRenamed: record?.userRenamed ?? false,
        // A remote localhost page cannot be interpreted as a Mac-local preview.
        view: record?.view
          ? {
              ...record.view,
              serverSessionId:
                snapshot.records.find(
                  (r) => r.link?.kind === 'session-view' && r.link.ownerId === id
                )?.id ?? null
            }
          : undefined,
        detectedUrl: null,
        serverStatus: null,
        serverCommand: null
      }
    })
    const all = [...state.sessions.filter((s) => ownerOf(s.id) !== serverId), ...sessions]
    const removed = new Set<string>(
      state.sessions.filter((s) => ownerOf(s.id) === serverId && !ids.has(s.id)).map((s) => s.id)
    )
    // A tab gone from its server's list is a first sight if it comes back
    // (`old` is undefined then); its stamp goes with it, for memory's sake.
    for (const id of removed) {
      turnEnds.delete(id)
      forgetLiveWords(id)
    }
    return {
      sessions: all,
      selectedSessionIds: state.selectedSessionIds.filter((id) => !removed.has(id)),
      focusedSessionId:
        state.focusedSessionId && removed.has(state.focusedSessionId)
          ? null
          : state.focusedSessionId
    }
  })
  if (!cached) {
    for (const id of ids) {
      if (!pagesBefore.has(id)) continue
      const was = pagesBefore.get(id)
      const now = records.get(id)?.view?.url ?? null
      if (now && now !== was) useArtefactStore.getState().showPage(id)
      else if (!now && was) useArtefactStore.getState().forgetPage(id)
    }
    // A tab of this server the window knew and the server no longer lists
    // (closed from another window) takes its page's records with it.
    for (const id of pagesBefore.keys())
      if (ownerOf(id) === serverId && !ids.has(id) && !closingTabs.has(id))
        useArtefactStore.getState().forgetPage(id)
  }
  const p = pipeline(serverId)
  if (!bases.has(serverId)) {
    p.setRevision(snapshot.layout.revision)
    applyLayout(serverId, snapshot.layout)
  } else if (snapshot.layout.revision < p.revision()) {
    // A server restart can reset an in-memory revision. Re-establish its authoritative base.
    p.setRevision(snapshot.layout.revision)
    bases.delete(serverId)
    applyLayout(serverId, snapshot.layout)
  } else p.incoming(snapshot.layout)
}
let started = false
export function startDesktopFleet(): void {
  if (started || !window.electronAPI?.fleetList) return
  started = true
  const api = window.electronAPI
  api.onFleetSnapshot(applyFleetSnapshot)
  api.onFleetRequests(({ serverId, pending }) =>
    useFleetStore.setState((s) => ({ requests: { ...s.requests, [serverId]: pending } }))
  )
  api.onFleetStatus((status) => {
    noteFleetConnection(status)
    useFleetStore.setState((s) => ({
      statuses: { ...s.statuses, [status.serverId]: status },
      ...(status.state !== 'connected'
        ? { requests: { ...s.requests, [status.serverId]: [] } }
        : {})
    }))
  })
  api.onFleetConnectionsChanged((connections) => {
    useFleetStore.setState({ connections })
    const retained = new Set(connections.map((c) => c.id))
    try {
      const saved = JSON.parse(localStorage.getItem('clave-fleet-snapshots') ?? '{}') as Record<
        string,
        FleetSnapshot
      >
      for (const id of Object.keys(saved)) if (!retained.has(id)) delete saved[id]
      localStorage.setItem('clave-fleet-snapshots', JSON.stringify(saved))
      for (const id of retained)
        if (!bases.has(id) && saved[id]) applyFleetSnapshot(saved[id], { cached: true })
    } catch {
      /* live reads remain authoritative */
    }
    useSessionStore.setState((s) => ({
      sessions: s.sessions.filter(
        (v) => ownerOf(v.id) === LOCAL_SERVER_ID || retained.has(ownerOf(v.id))
      ),
      fileTabs: s.fileTabs.filter(
        (f) => ownerOf(f.id) === LOCAL_SERVER_ID || retained.has(ownerOf(f.id))
      ),
      selectedSessionIds: s.selectedSessionIds.filter(
        (id) => ownerOf(id) === LOCAL_SERVER_ID || retained.has(ownerOf(id))
      ),
      focusedSessionId:
        s.focusedSessionId &&
        (ownerOf(s.focusedSessionId) === LOCAL_SERVER_ID ||
          retained.has(ownerOf(s.focusedSessionId)))
          ? s.focusedSessionId
          : null,
      groups: s.groups.filter(
        (g) => ownerOf(g.id) === LOCAL_SERVER_ID || retained.has(ownerOf(g.id))
      ),
      displayOrder: s.displayOrder.filter(
        (id) => ownerOf(id) === LOCAL_SERVER_ID || retained.has(ownerOf(id))
      )
    }))
  })
  useSessionStore.subscribe((state, previous) => {
    if (state.groups === previous.groups && state.displayOrder === previous.displayOrder) return
    for (const p of pipelines.values()) p.save()
  })
  void api
    .fleetList()
    .then((connections) => useFleetStore.setState({ connections }), reportFleetError)
  // ── Issue #266: the servers' versions, read by main ──
  api.onFleetServerVersions?.(applyServerVersions)
  void api.fleetServerVersions?.().then(applyServerVersions, () => undefined)
}
