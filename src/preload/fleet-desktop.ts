import { createReviewRelay, type ReviewAnswer } from './workspace-files-relay'
import {
  REGISTRY_REFUSED,
  addWorkspaceOnOlderServer,
  isWorkspaceAddMissing,
  normalFolder
} from './workspace-add'
import { createFleetClient } from '@clave/client/fleet'
import type { Backing, Endpoint } from '@clave/client/router'
import {
  FLEET_IPC,
  LOCAL_SERVER_ID,
  parseResourceKey,
  parseSessionKey,
  resourceKey,
  sessionKey,
  type SavedServerConnection,
  type ServerConnectionStatus,
  type ServerVersionStatus
} from '@clave/contract/fleet'
import type { LayoutSnapshot, WindowLayout } from '@clave/contract/sidebar'
import type { SessionWrite } from '@clave/contract/sessions'
import type { AttachmentSource as FileAttachmentSource } from '@clave/contract/files'
import type { GitStatusResult as WireGitStatus, GitWatchSubscription } from '@clave/contract/git'
import type { ServerEvent } from '@clave/contract/events'
import type { RoutinesListing } from '@clave/contract/routines/model'
import type { Artefact } from '@clave/contract/artefacts/model'
import type { WorkAssignment, WorkChange } from '@clave/contract/work-rules'
import type { TabProjects } from '@clave/contract/tab-projects-rules'
import type { SessionEvent, SessionStream, SessionInput } from '../shared/session-model'
import {
  isFileAttachment,
  isGroupAttachment,
  type AttachmentSource,
  type FileAttachment
} from '../shared/attachments'
import { BUILT_IN_LAUNCH_PROFILES } from '../shared/agent-launch'
import { reportFromWire } from '../shared/limit-report'
import type { Workspace } from '../shared/workspace-types'
import { orderByIds } from '../shared/workspace-order'
import { nestAnswerError, nestRefusalMessage } from '../shared/nest-tools'
import {
  HANDOVER_DIFFERENT_MACHINES,
  handoverAnswerError,
  handoverRefusalMessage
} from '../shared/handover-tools'
import type { HelperPreference } from '../shared/helper-preferences'
import type { WritingStylesView } from '../shared/writing-styles'
import type { ElevenLabsVoice, IntegrationsStatus } from '../shared/elevenlabs'
import type { DecisionPreference } from '../shared/decision-preferences'
import type { SpeakResult } from '../shared/speech'
import type { ElectronAPI, SessionRecord, SessionInfo } from './index.d'
import type {
  FleetDesktopAPI,
  FleetSettingsEvent,
  FleetSnapshot,
  FleetRequests,
  FleetRoutines,
  FleetWorkspaces
} from './fleet-types'
// ── Lane B (harness wave): provider connections ──
import type { ProviderConnection } from './index.d'
// Lane C of the harness wave (PRDCT-4496): the models catalogue
import type { ModelsCatalogView } from '@clave/contract/settings/models-catalog-view'
// Lane C of the harness wave (PRDCT-4496): a connection's usage line
import type { ProviderUsageLineView } from '@clave/contract/settings/provider-usage-view'
import type { HarnessUsageView } from '@clave/contract/settings/harness-usage-view'

interface FleetPorts {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  changed(callback: () => void): () => void
  connect(endpoint: Endpoint): Promise<Backing>
  /** Main's version decisions as it publishes them (issue #266). */
  versions?(callback: (statuses: ServerVersionStatus[]) => void): () => void
}
const noop = (): void => {}
/** How long after a connection could not be acquired the window tries again
 *  by itself (`createFleetClient`'s `retryMs`): until PRDCT-4165 a first
 *  attempt that failed at boot stood for the life of the window. */
const CONNECT_RETRY_MS = 20_000
/** How long after a failed read of a server's tabs the window reads it again
 *  by itself, the first time and at most (PRDCT-5504): the wait doubles from
 *  one to the other while the reads keep failing. */
const SNAPSHOT_RETRY_FIRST_MS = 2_000
const SNAPSHOT_RETRY_LAST_MS = 60_000
const LOGGED_STATES: ReadonlySet<ServerConnectionStatus['state']> = new Set([
  'connected',
  'offline',
  'unauthorized',
  'disconnected'
])
const remote = (id: string): boolean => parseSessionKey(id).serverId !== LOCAL_SERVER_ID
const key = (serverId: string, id: string): string => sessionKey({ serverId, sessionId: id })

/** Only identities are transformed. Paths and transcript contents remain wire data. */
export function ownedLayout(serverId: string, layout: LayoutSnapshot): LayoutSnapshot {
  const groups = new Set(layout.groups.map((g) => g.id))
  return {
    ...layout,
    groups: layout.groups.map((g) => ({
      ...g,
      id: resourceKey('group', serverId, g.id),
      sessionIds: g.sessionIds.map((id) => key(serverId, id)),
      workspaceId: g.workspaceId ? resourceKey('workspace', serverId, g.workspaceId) : undefined,
      terminals: g.terminals.map((t) => ({
        ...t,
        sessionId: t.sessionId ? key(serverId, t.sessionId) : null
      }))
    })),
    displayOrder: layout.displayOrder.map((id) =>
      resourceKey(groups.has(id) ? 'group' : 'session', serverId, id)
    )
  }
}
export function wireLayout(serverId: string, layout: WindowLayout): WindowLayout {
  const decode = (kind: 'session' | 'group' | 'workspace', value: string): string => {
    const ref = parseResourceKey(kind, value)
    if (ref.serverId !== serverId)
      throw new Error('A shared layout cannot contain another server owner.')
    return ref.id
  }
  const groupIds = new Set(layout.groups.map((g) => g.id))
  return {
    groups: layout.groups.map((g) => ({
      ...g,
      id: decode('group', g.id),
      collapsed: false,
      sessionIds: g.sessionIds.map((id) => decode('session', id)),
      workspaceId: g.workspaceId ? decode('workspace', g.workspaceId) : undefined,
      terminals: g.terminals.map((t) => ({
        ...t,
        sessionId: t.sessionId ? decode('session', t.sessionId) : null
      }))
    })),
    displayOrder: layout.displayOrder.map((id) =>
      decode(groupIds.has(id) ? 'group' : 'session', id)
    )
  }
}

/** Preserve the existing local bridge; remote IDs can only reach their exact backing. */
export function createFleetDesktop(local: ElectronAPI, ports: FleetPorts): ElectronAPI {
  const snapshotListeners = new Set<(snapshot: FleetSnapshot) => void>()
  const requestListeners = new Set<(snapshot: FleetRequests) => void>()
  const settingsListeners = new Set<(event: FleetSettingsEvent) => void>()
  const statusListeners = new Set<(status: ServerConnectionStatus) => void>()
  const connectionListeners = new Set<(connections: SavedServerConnection[]) => void>()
  const workspaceListeners = new Set<(update: FleetWorkspaces) => void>()
  let connections: SavedServerConnection[] = []
  const watched = new Map<string, { backing: Backing; off: () => void }>()
  const pendingSnapshots = new Map<string, Promise<FleetSnapshot>>()
  const queuedSnapshots = new Set<string>()
  const lastSnapshots = new Map<string, FleetSnapshot>()
  const streamRefs = new Map<string, { refs: number; release: () => void }>()
  const chains = new Map<string, Promise<void>>()
  const attachmentSessions = new Map<string, string>()
  const generations = new Map<string, number>()
  // A read of a server's tabs that fails is read again by itself (PRDCT-5504,
  // Valentin's report #423): a window that kept what it had until the
  // server's next event showed a quiet server's tabs out of date for good,
  // a tab started from the phone missing, a finished turn still working.
  // One timer per server, 2 s after the first failure and twice as long
  // after each retry that fails too, up to once a minute; a read that lands
  // ends it, and so does whatever ends the connection it was for
  // (`invalidate`), since a connection that comes back reads anew.
  const retries = new Map<string, { timer?: ReturnType<typeof setTimeout>; wait: number }>()
  const forgetRetry = (serverId: string): void => {
    const retry = retries.get(serverId)
    if (retry?.timer !== undefined) clearTimeout(retry.timer)
    retries.delete(serverId)
  }
  const retryLater = (serverId: string): void => {
    const retry = retries.get(serverId) ?? { wait: SNAPSHOT_RETRY_FIRST_MS }
    retries.set(serverId, retry)
    if (retry.timer !== undefined) return
    const wait = retry.wait
    retry.wait = Math.min(wait * 2, SNAPSHOT_RETRY_LAST_MS)
    retry.timer = setTimeout(() => {
      retry.timer = undefined
      refresh(serverId)
    }, wait)
  }
  const invalidate = (serverId: string): void => {
    generations.set(serverId, (generations.get(serverId) ?? 0) + 1)
    forgetRetry(serverId)
    pendingSnapshots.delete(serverId)
    queuedSnapshots.delete(serverId)
    for (const [id, held] of streamRefs)
      if (parseSessionKey(id).serverId === serverId) {
        held.release()
        streamRefs.delete(id)
      }
  }
  const fleet = createFleetClient({
    // Main answers no endpoint for a credential it cannot read (the keychain
    // not open yet at boot, the saved token gone), so the state says
    // "credentials unavailable" rather than "unreachable", and writes the
    // reason in its log where the refusal happens (PRDCT-4165); its other
    // refusals (a connection disabled meanwhile) still throw and stand as
    // unreachable until the next sync.
    resolve: async (serverId) =>
      (await ports.invoke(FLEET_IPC.endpoint, serverId)) as Endpoint | null,
    connect: (endpoint) => ports.connect(endpoint),
    retryMs: CONNECT_RETRY_MS
  })
  const backing = (serverId: string): Promise<Backing> => fleet.backing(serverId)
  // Every change of a server's state that a person would want to find in the
  // log afterwards (PRDCT-4165): connected, offline with its reason, the token
  // refused, disconnected. The retries of the socket between two of those are
  // not written. Main holds no connection of its own, so the window tells it.
  const lastReported = new Map<string, string>()
  fleet.onStatus((status) => {
    if (!LOGGED_STATES.has(status.state)) return
    const line = `${status.state}:${status.error ?? ''}`
    if (lastReported.get(status.serverId) === line) return
    lastReported.set(status.serverId, line)
    void ports.invoke(FLEET_IPC.status, status).catch(noop)
  })
  // A socket can die without closing: the machine slept, the network went and
  // came back. These are the moments the window knows of, so it asks every
  // server's socket at once whether its server is still there; a silent one
  // is replaced, and the welcome that follows brings the re-read below
  // (PRDCT-4668). Tests load this module without a DOM: no globals, no hook.
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const probe = (): void => fleet.probe()
    window.addEventListener('online', probe)
    window.addEventListener('focus', probe)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') probe()
    })
  }
  const scopeRecord = (serverId: string, record: SessionRecord): SessionRecord => ({
    ...record,
    id: key(serverId, record.id),
    workspaceId: record.workspaceId
      ? resourceKey('workspace', serverId, record.workspaceId)
      : undefined,
    link:
      record.link?.kind === 'group-terminal'
        ? { ...record.link, groupId: resourceKey('group', serverId, record.link.groupId) }
        : record.link?.kind === 'session-view'
          ? { ...record.link, ownerId: key(serverId, record.link.ownerId) }
          : record.link,
    spawnedBy: record.spawnedBy ? key(serverId, record.spawnedBy) : undefined
  })
  const watchRequests = (serverId: string, b: Backing): void => {
    if (watched.get(serverId)?.backing === b) return
    watched.get(serverId)?.off()
    const off = b.api.requests.watch(
      b.push,
      (snapshot) => {
        const scoped: FleetRequests = {
          serverId,
          revision: snapshot.revision,
          pending: snapshot.pending.map((r) => ({
            ...r,
            id: resourceKey('request', serverId, r.id),
            sessionId: key(serverId, r.sessionId)
          }))
        }
        for (const listener of requestListeners) listener(scoped)
      },
      noop
    )
    watched.set(serverId, { backing: b, off })
  }
  const toSettingsEvent = (serverId: string, event: ServerEvent): FleetSettingsEvent | null => {
    switch (event._tag) {
      case 'accounts.claude_changed':
        return { serverId, kind: 'claude-accounts', accounts: [...event.accounts] }
      case 'accounts.codex_changed':
        return { serverId, kind: 'codex-accounts', accounts: [...event.accounts] }
      case 'usage.claude_read':
        return {
          serverId,
          kind: 'claude-usage',
          accountId: event.accountId,
          result: event.result as UsageAnswer
        }
      case 'usage.codex_read':
        return {
          serverId,
          kind: 'codex-usage',
          accountId: event.accountId,
          result: event.result as UsageAnswer
        }
      // ── Lane B (harness wave): provider connections ──
      case 'accounts.providers_changed':
        return {
          serverId,
          kind: 'provider-connections',
          connections: [...event.connections] as ProviderConnection[]
        }
      default:
        return null
    }
  }
  const snapshot = (serverId: string): Promise<FleetSnapshot> => {
    const running = pendingSnapshots.get(serverId)
    if (running) return running
    const generation = generations.get(serverId) ?? 0
    const read = (async (): Promise<FleetSnapshot> => {
      const b = await backing(serverId)
      watchRequests(serverId, b)
      // Taken before the reads go out (PRDCT-5399): what they answer is the
      // server as it stood at this moment or later, never earlier.
      const readAt = Date.now()
      const [sessions, records, layout] = await Promise.all([
        b.api.sessions.list(),
        b.api.sessions.listAdoptable(),
        b.api.sidebar.getLayout('server')
      ])
      const result: FleetSnapshot = {
        serverId,
        sessions: sessions.map((s) => ({
          ...s,
          id: key(serverId, s.id),
          groupId: s.groupId ? resourceKey('group', serverId, s.groupId) : undefined
        })),
        records: records.map((r) => scopeRecord(serverId, r as SessionRecord)),
        layout: ownedLayout(serverId, layout),
        readAt
      }
      if (
        generation !== (generations.get(serverId) ?? 0) ||
        !connections.some((c) => c.id === serverId && c.enabled)
      )
        throw new Error('Server discovery was cancelled.')
      lastSnapshots.set(serverId, result)
      for (const listener of snapshotListeners) listener(result)
      return result
    })()
    pendingSnapshots.set(serverId, read)
    // A read that landed ends the retries; one that failed for this very
    // connection is tried again. A read cancelled because a newer one or a
    // disconnect replaced it is not: the newer read stands for it.
    void read.then(
      () => forgetRetry(serverId),
      () => {
        if (
          generation === (generations.get(serverId) ?? 0) &&
          connections.some((c) => c.id === serverId && c.enabled)
        )
          retryLater(serverId)
      }
    )
    void read
      .finally(() => {
        if (pendingSnapshots.get(serverId) !== read) return
        pendingSnapshots.delete(serverId)
        if (queuedSnapshots.delete(serverId)) refresh(serverId)
      })
      .catch(noop)
    return read
  }
  const refresh = (serverId: string): void => {
    if (pendingSnapshots.has(serverId)) {
      queuedSnapshots.add(serverId)
      return
    }
    void snapshot(serverId).catch(noop)
  }
  // ── Server workspaces (#241) ──────────────────────────────────────────────
  // A server keeps its own workspace registry; the desktop wraps each id as a
  // remote key. What reaches the renderer comes over the server's live push
  // socket only: the list the server sends each socket at its welcome, then
  // every change. One socket is one connection to one process, and the
  // client drops the frames of a socket it replaced, so these lists arrive
  // in the order that process sent them; an HTTP answer carries no order
  // against them (a late one may come from a process since restarted) and is
  // never published. Within one process the revision decides, since the
  // welcome list and a change can cross; a list from another process means
  // the server restarted, and is taken.
  type Stamp = { revision: number; instance: string }
  const stamps = new Map<string, Stamp>()
  const scopeWorkspace = (serverId: string, ws: Workspace): Workspace => ({
    id: resourceKey('workspace', serverId, ws.id),
    name: ws.name,
    rootDir: ws.rootDir,
    profileFile: ws.profileFile,
    createdAt: ws.createdAt,
    // The key pairs it with a Mac workspace of the same key (PRDCT-5822).
    ...(typeof ws.key === 'string' && { key: ws.key }),
    // The Claude account its sessions run on when none is picked (PRDCT-6183).
    ...(typeof ws.claudeAccount === 'string' && { claudeAccount: ws.claudeAccount })
  })
  const publishWorkspaces = (serverId: string, list: readonly Workspace[], stamp: Stamp): void => {
    const last = stamps.get(serverId)
    if (last && last.instance === stamp.instance && stamp.revision <= last.revision) return
    stamps.set(serverId, { revision: stamp.revision, instance: stamp.instance })
    const workspaces = list.map((ws) => scopeWorkspace(serverId, ws))
    for (const listener of workspaceListeners) listener({ serverId, workspaces })
  }
  const loadWorkspaces = async (serverId: string): Promise<Workspace[]> => {
    const b = await backing(serverId)
    const state = await b.api.settings.workspaces.load()
    return (state.workspaces as Workspace[]).map((ws) => scopeWorkspace(serverId, ws))
  }
  // A write replaces the server's whole list, so it is made against the
  // stamp it read, and the server refuses it as `stale` when another writer
  // got in between; it is then read and applied again. Its answer goes back
  // to the caller; the list it made reaches the renderer as the change.
  const registryChains = new Map<string, Promise<unknown>>()
  const STALE_RETRIES = 5
  /** One registry change of this window at a time, per server. */
  const onRegistryChain = <T>(serverId: string, change: () => Promise<T>): Promise<T> => {
    const run = (registryChains.get(serverId) ?? Promise.resolve()).catch(noop).then(change)
    registryChains.set(serverId, run)
    return run
  }
  const editRegistry = <T>(
    serverId: string,
    edit: (current: Workspace[]) => { next: Workspace[]; result: T }
  ): Promise<T> =>
    onRegistryChain(serverId, async () => {
      const b = await backing(serverId)
      for (let attempt = 0; ; attempt++) {
        const state = await b.api.settings.workspaces.load()
        const { next, result } = edit([...(state.workspaces as Workspace[])])
        const written = await b.api.settings.workspaces.updateRegistry(next, undefined, {
          revision: state.revision,
          instance: state.instance
        })
        if (written.ok) return result
        if (written.reason !== 'stale' || attempt >= STALE_RETRIES)
          throw new Error(REGISTRY_REFUSED)
      }
    })
  // ── Issue #266: main reads a server's version again when this window hears
  // its upgrade change or its (re)welcome, the way an upgraded server returns ──
  const versionChanged = (serverId: string): void => {
    void ports.invoke(FLEET_IPC.versionRefresh, serverId).catch(noop)
  }
  fleet.onStatus((status) => {
    for (const listener of statusListeners) listener(status)
    if (status.state === 'connected') {
      invalidate(status.serverId)
      refresh(status.serverId)
      versionChanged(status.serverId)
    }
  })
  // A server's settings as they change: the fleet client's one subscription
  // per backing, which it drops itself when the backing is disconnected,
  // removed or replaced, so no settings listener outlives its connection.
  fleet.onEvent(({ serverId, value }) => {
    const event = toSettingsEvent(serverId, value.event)
    if (event) for (const listener of settingsListeners) listener(event)
  })
  fleet.onEvent(({ serverId, value }) => {
    const tag = value.event._tag
    if (tag === 'server.upgrade_changed') versionChanged(serverId)
    if (tag === 'sidebar.layout_changed' || tag.startsWith('session.')) refresh(serverId)
    if (value.event._tag === 'workspaces.state_changed')
      publishWorkspaces(serverId, value.event.workspaces as Workspace[], value.event)
  })
  // ── PRDCT-4149: the routines a connected server runs ─────────────────────
  // Read at each connect and at each `routines.changed` it pushes, and
  // published to the window, which merges them with its own server's. A read
  // that fails publishes nothing: a server that runs no routines answers
  // `CapabilityUnavailable`, a server gone answers nothing, and the window
  // keeps the last listing and reads reachability from the fleet statuses.
  // Only the newest read of a server publishes, so two reads crossing on the
  // wire never put an older listing over a newer one.
  const routinesListeners = new Set<(update: FleetRoutines) => void>()
  const routineReads = new Map<string, number>()
  const readRoutines = async (serverId: string): Promise<RoutinesListing> => {
    const ticket = (routineReads.get(serverId) ?? 0) + 1
    routineReads.set(serverId, ticket)
    const listing = await (await backing(serverId)).api.routines.list()
    // The same guard as a snapshot's: a connection removed or disabled while
    // the read was on the wire publishes nothing for it.
    if (
      routineReads.get(serverId) === ticket &&
      connections.some((c) => c.id === serverId && c.enabled)
    )
      for (const listener of routinesListeners) listener({ serverId, listing })
    return listing
  }
  const publishRoutines = (serverId: string): void => {
    void readRoutines(serverId).catch(noop)
  }
  fleet.onStatus((status) => {
    if (status.state === 'connected') publishRoutines(status.serverId)
  })
  fleet.onEvent(({ serverId, value }) => {
    if (value.event._tag === 'routines.changed') publishRoutines(serverId)
  })
  let savedRead: Promise<SavedServerConnection[]> | null = null
  let watchingChanges = false
  let syncQueued = false
  const sync = (): Promise<SavedServerConnection[]> => {
    if (!watchingChanges) {
      watchingChanges = true
      ports.changed(() => {
        void sync().catch(noop)
      })
    }
    if (savedRead) {
      syncQueued = true
      return savedRead
    }
    const run = (async () => {
      const next = (await ports.invoke(FLEET_IPC.list)) as SavedServerConnection[] | null
      const previous = connections
      connections = Array.isArray(next) ? next : []
      for (const old of previous) {
        // Kept only while it is still enabled at the same address with the
        // same credential: a stamp that moved (a token or an address replaced
        // by another window or by `clave server add`) connects again.
        const kept = connections.some(
          (c) => c.id === old.id && c.enabled && c.url === old.url && c.stamp === old.stamp
        )
        if (!kept) {
          invalidate(old.id)
          if (!connections.some((c) => c.id === old.id)) lastSnapshots.delete(old.id)
          watched.get(old.id)?.off()
          watched.delete(old.id)
          await fleet.disconnect(old.id)
        }
      }
      for (const listener of connectionListeners) listener(connections)
      // One stalled owner cannot hold back discovery or any other owner's boot.
      for (const connection of connections) {
        if (connection.enabled) void fleet.connect(connection.id).catch(noop)
      }
      return connections
    })()
    savedRead = run
    void run
      .finally(() => {
        if (savedRead === run) savedRead = null
        if (syncQueued) {
          syncQueued = false
          void sync().catch(noop)
        }
      })
      .catch(noop)
    return run
  }
  const route = async <T>(
    id: string,
    localCall: (id: string) => Promise<T>,
    call: (b: Backing, wireId: string) => Promise<T>
  ): Promise<T> => {
    const ref = parseSessionKey(id)
    return ref.serverId === LOCAL_SERVER_ID
      ? localCall(ref.sessionId)
      : call(await backing(ref.serverId), ref.sessionId)
  }
  const listen = <T>(
    id: string,
    localCall: () => () => void,
    bind: (b: Backing, wireId: string, callback: (value: T) => void) => () => void,
    callback: (value: T) => void
  ): (() => void) => {
    const ref = parseSessionKey(id)
    if (ref.serverId === LOCAL_SERVER_ID) return localCall()
    let gone = false
    let off = noop
    let bound: Backing | null = null
    const bindCurrent = (): void => {
      void backing(ref.serverId).then((b) => {
        if (gone || bound === b) return
        off()
        bound = b
        off = bind(b, ref.sessionId, callback)
      }, noop)
    }
    const stopStatus = fleet.onStatus((status) => {
      if (status.serverId !== ref.serverId) return
      if (status.state === 'connected') bindCurrent()
      if (status.state === 'disconnected') {
        off()
        off = noop
        bound = null
      }
    })
    bindCurrent()
    return () => {
      gone = true
      stopStatus()
      off()
    }
  }
  const terminal = (
    id: string,
    localCall: () => void | Promise<void>,
    call: (b: Backing, wireId: string) => Promise<void>
  ): Promise<void> => {
    if (!remote(id)) return Promise.resolve(localCall())
    const next = (chains.get(id) ?? Promise.resolve())
      .catch(noop)
      .then(() => route(id, async () => {}, call))
    chains.set(id, next)
    void next
      .finally(() => {
        if (chains.get(id) === next) chains.delete(id)
      })
      .catch(noop)
    // The callers of a terminal verb (a pane's size, a start, typed bytes)
    // fire and forget, as the bridge declares them: a server that does not
    // answer (its daemon stopping) used to surface as an uncaught rejection
    // in the window (PRDCT-4198). Said once in the console, never thrown.
    return next.catch((error: unknown) => {
      console.warn(
        `[fleet] a terminal call did not reach the server of ${id}: ${error instanceof Error ? error.message : String(error)}`
      )
    })
  }
  const fileLocation = (
    root: string,
    path: string
  ): { serverId: string; root: string; path: string } => {
    const ref = parseResourceKey('file', root)
    const file = path.startsWith('clave-owner:')
      ? parseResourceKey('file', path)
      : { serverId: ref.serverId, id: path }
    if (file.serverId !== ref.serverId)
      throw new Error('File and root have different server owners.')
    return { serverId: ref.serverId, root: ref.id, path: file.id }
  }
  const fileRoute = async <T>(
    root: string,
    path: string,
    localCall: () => Promise<T>,
    call: (b: Backing, location: { root: string; path: string }) => Promise<T>
  ): Promise<T> => {
    const location = fileLocation(root, path)
    return location.serverId === LOCAL_SERVER_ID
      ? localCall()
      : call(await backing(location.serverId), location)
  }
  // ── Wave wcs1023, lane C: the git panel on a server's checkout (#242) ──
  // A repository is named by the key of its folder: `resourceKey('file',
  // serverId, path)` for a server's, the plain path for the Mac's own. The
  // owner of the key answers, and every path the server answers (a repo
  // root, a worktree's source, a discovered repo, a batch's repo) comes back
  // under that owner's key, so the renderer never holds a server path that
  // reads like a Mac one: the same folder on two machines is two repositories
  // to every store keyed by folder.
  const gitRef = (key: string): { serverId: string; id: string } => parseResourceKey('file', key)
  const ownedPath = (owner: string, path: string): string => resourceKey('file', owner, path)
  // A folder that is no repository answers an empty `repoRoot`: nothing to
  // key, and `resourceKey` refuses an empty id (verifier round 1, finding 2).
  const ownedStatus = (owner: string, status: WireGitStatus): WireGitStatus => ({
    ...status,
    repoRoot: status.repoRoot ? ownedPath(owner, status.repoRoot) : status.repoRoot,
    ...(status.worktree && {
      worktree: { ...status.worktree, of: ownedPath(owner, status.worktree.of) }
    })
  })
  const loose = <T>(value: unknown): T => value as T
  const gitRoute = async <T>(
    cwd: string,
    localCall: () => Promise<T>,
    call: (b: Backing, path: string, owner: string) => Promise<T>
  ): Promise<T> => {
    const ref = gitRef(cwd)
    return ref.serverId === LOCAL_SERVER_ID
      ? localCall()
      : call(await backing(ref.serverId), ref.id, ref.serverId)
  }
  /** A batch names repositories of ONE owner: a list that spans two servers
   *  is refused before anything runs anywhere. An empty list is the Mac's. */
  const gitBatch = async <T>(
    keys: string[],
    localCall: () => Promise<T>,
    call: (b: Backing, paths: string[], owner: string) => Promise<T>
  ): Promise<T> => {
    const refs = keys.map(gitRef)
    const owner = refs[0]?.serverId ?? LOCAL_SERVER_ID
    if (refs.some((ref) => ref.serverId !== owner))
      throw new Error('A git batch cannot span two servers.')
    return owner === LOCAL_SERVER_ID
      ? localCall()
      : call(
          await backing(owner),
          refs.map((ref) => ref.id),
          owner
        )
  }
  // What this Mac watches on each server is ONE complete map per owner (every
  // panel's subscription with its paths), named by this preload's namespace
  // (one per Mac window) and replaced as a whole under an increasing
  // generation: a panel's set changing, a panel closing, a connection
  // opening all send the current complete map, and the server keeps only the
  // newest generation it has seen. There are no single watches to order, no
  // removals to remember, nothing to replay but the map itself
  // (`lane-c/watch-rule.md`). Two Macs never share a namespace.
  const gitNamespace = `mac-${Math.random().toString(36).slice(2, 10)}`
  const gitDesired = new Map<string, Map<string, string[]>>()
  const gitGeneration = new Map<string, number>()
  /** Counts an owner's connections: an answer that crossed one came from a
   *  daemon that may be gone and says nothing about the one now there. */
  const gitEpoch = new Map<string, number>()
  const gitMapOf = (owner: string): GitWatchSubscription[] =>
    [...(gitDesired.get(owner) ?? [])].map(([id, paths]) => ({ id, paths }))
  const sameMap = (
    a: ReadonlyArray<GitWatchSubscription>,
    b: ReadonlyArray<GitWatchSubscription>
  ): boolean => JSON.stringify(a) === JSON.stringify(b)
  /** Send `owner` this Mac's current complete map. Answers what the server
   *  watches per subscription while the map it described is still the
   *  current one (a later send of the SAME map, a connection's, changes
   *  nothing about it); null when the map moved on or the owner is
   *  unreachable (it hears the current map at its next connection). */
  const gitSync = async (owner: string): Promise<ReadonlyArray<GitWatchSubscription> | null> => {
    const subscriptions = gitMapOf(owner)
    const generation = (gitGeneration.get(owner) ?? 0) + 1
    gitGeneration.set(owner, generation)
    try {
      const b = await backing(owner)
      // The connection this sync rides is the one it was made on; only a
      // connection opening after it makes the answer cross one.
      const epoch = gitEpoch.get(owner) ?? 0
      const answered = await b.api.git.syncWatches(gitNamespace, generation, subscriptions)
      // An answer that crossed a connection of this owner (the connection
      // dropped and came back, a daemon restarted) came from a daemon that may
      // be gone: it says nothing about the one now there, which the
      // connection's own sync addresses. The panel polls until its next set.
      if (gitEpoch.get(owner) !== epoch) return null
      return sameMap(subscriptions, gitMapOf(owner)) ? answered : null
    } catch {
      return null
    }
  }
  fleet.onStatus((status) => {
    // Every connection, the first included, whatever else is in flight: a
    // server that lost its state gets the map back, one that kept it applies
    // the same map again. A sync still in flight may be answered by a daemon
    // that is gone; this one reaches the daemon that is there.
    if (status.state !== 'connected') return
    gitEpoch.set(status.serverId, (gitEpoch.get(status.serverId) ?? 0) + 1)
    if (gitDesired.has(status.serverId)) void gitSync(status.serverId)
  })
  // The batches THIS Mac has in flight on a server, by the id it gave each
  // one: a server publishes a batch's progress to every attached Mac, and two
  // Macs may run the same op on the same repositories at once, so neither the
  // op nor the paths tell a batch apart (verifier rounds 1 and 2). The id
  // travels with the command and comes back on every event of that batch;
  // only an event of a batch in flight here reaches the renderer.
  const runningBatches = new Set<string>()
  let batchSerial = 0
  const gitBatchOp = async <T>(
    keys: string[],
    localCall: () => Promise<T>,
    call: (b: Backing, paths: string[], owner: string, batchId: string) => Promise<T>
  ): Promise<T> =>
    gitBatch(keys, localCall, async (b, paths, owner) => {
      const batchId = `${gitNamespace}:${++batchSerial}`
      runningBatches.add(batchId)
      try {
        return await call(b, paths, owner, batchId)
      } finally {
        runningBatches.delete(batchId)
      }
    })
  const scopeEvent = (sessionId: string, event: SessionEvent): SessionEvent => {
    if (event.type !== 'user_message' || !event.attachments) return event
    const ref = parseSessionKey(sessionId)
    return {
      ...event,
      // A session record names a tab, not a file: it carries no path to scope.
      attachments: event.attachments.map((file) => {
        // A group the server's agent was handed by its bare ids (PRDCT-5032):
        // the group and each of its tabs keyed back, as a tab is below.
        if (isGroupAttachment(file))
          return file.reachable === false
            ? file
            : {
                ...file,
                groupId: resourceKey('group', ref.serverId, file.groupId),
                sessions: file.sessions.map((tab) => ({
                  ...tab,
                  sessionId: sessionKey({ serverId: ref.serverId, sessionId: tab.sessionId })
                }))
              }
        // A tab the server's agent was handed by its bare id: the key this
        // Mac names it by, the same rewrite the send boundary undid. One
        // marked out of reach was never the server's, and keeps its id.
        if (!isFileAttachment(file))
          return file.reachable === false
            ? file
            : {
                ...file,
                sessionId: sessionKey({ serverId: ref.serverId, sessionId: file.sessionId })
              }
        const path = resourceKey('file', ref.serverId, file.path)
        attachmentSessions.set(path, ref.sessionId)
        return { ...file, path }
      })
    }
  }
  const wireOptions = async (
    serverId: string,
    options: Parameters<ElectronAPI['spawnSession']>[1]
  ): Promise<Parameters<ElectronAPI['spawnSession']>[1]> => {
    if (!options) return options
    if (options.adoptSessionId)
      throw new Error('Remote recovered sessions require explicit Resume.')
    const decode = (kind: 'workspace' | 'group' | 'session', id: string): string => {
      const ref = parseResourceKey(kind, id)
      if (ref.serverId !== serverId) throw new Error('Launch context belongs to another server.')
      return ref.id
    }
    const sameServerParent = (id: string): string | undefined => {
      try {
        const ref = parseResourceKey('session', id)
        return ref.serverId === serverId ? ref.id : undefined
      } catch {
        return undefined
      }
    }
    const decoded = {
      ...options,
      workspaceId: options.workspaceId ? decode('workspace', options.workspaceId) : undefined,
      link:
        options.link?.kind === 'group-terminal'
          ? { ...options.link, groupId: decode('group', options.link.groupId) }
          : options.link?.kind === 'session-view'
            ? { ...options.link, ownerId: decode('session', options.link.ownerId) }
            : options.link,
      // A parent on another server (a local agent opening a remote tab) is
      // no parent there: the tab opens all the same, unfolded.
      spawnedBy: options.spawnedBy ? sameServerParent(options.spawnedBy) : undefined,
      // The opener a successor answers (PRDCT-5678), a tab of that server too.
      openedBy: options.openedBy ? sameServerParent(options.openedBy) : undefined
    }
    if (options.launchProfileId && !options.launchProfile) {
      const prefs = await local.launchProfilesList()
      const profile = [...BUILT_IN_LAUNCH_PROFILES, ...prefs.customProfiles].find(
        (profile) => profile.id === options.launchProfileId
      )
      if (profile)
        decoded.launchProfile = {
          id: profile.id,
          name: profile.name,
          family: profile.family,
          command: [...profile.command],
          additionalArgs: [...profile.additionalArgs],
          ...(profile.sourceProfileId ? { sourceProfileId: profile.sourceProfileId } : {}),
          ...(profile.pi ? { pi: profile.pi } : {})
        }
    }
    return decoded
  }
  const eventListener = <T extends ServerEvent['_tag']>(
    tag: T,
    callback: (event: Extract<ServerEvent, { _tag: T }>, serverId: string) => void
  ): (() => void) =>
    fleet.onEvent(({ serverId, value }) => {
      if (value.event._tag === tag)
        callback(value.event as Extract<ServerEvent, { _tag: T }>, serverId)
    })
  const both =
    (a: () => void, b: () => void): (() => void) =>
    () => {
      a()
      b()
    }
  // Files and workspace files (#243): the window sends whole tree state,
  // while each server owns its watches, files, and trust decisions.
  const namespace = crypto.randomUUID()
  type Tree = { owner: string; root: string; dirs: string[] }
  let tree: Tree | null = null
  let treeGeneration = 0
  const treeOwners = new Set<string>()
  const treeChains = new Map<string, Promise<unknown>>()
  const fsListeners = new Set<Parameters<ElectronAPI['onFsChanged']>[0]>()
  let renewTree: ReturnType<typeof setInterval> | undefined
  const sendTree = (owner: string): Promise<void> => {
    treeOwners.add(owner)
    const next = (treeChains.get(owner) ?? Promise.resolve())
      .catch(noop)
      .then(async () => {
        const b = await backing(owner)
        await b.api.files.syncWatch({
          namespace,
          generation: treeGeneration,
          tree: tree?.owner === owner ? { root: tree.root, dirs: [...tree.dirs] } : null
        })
      })
      .catch((error: unknown) => {
        console.warn(
          '[clave] folder watch not sent to the server',
          error instanceof Error ? error.message : 'The server could not accept the folder watch.'
        )
      })
    treeChains.set(owner, next)
    return next
  }
  const changeTree = (next: Tree | null): Promise<void> => {
    const previous = tree
    tree = next
    treeGeneration += 1
    if (renewTree !== undefined) clearInterval(renewTree)
    renewTree = undefined
    const tasks: Promise<unknown>[] = []
    if (previous && previous.owner !== LOCAL_SERVER_ID && previous.owner !== next?.owner)
      tasks.push(sendTree(previous.owner))
    if (next?.owner === LOCAL_SERVER_ID) tasks.push(local.watchDir(next.root, next.dirs))
    else {
      if (previous?.owner === LOCAL_SERVER_ID) tasks.push(local.unwatchDir())
      if (next) {
        tasks.push(sendTree(next.owner))
        renewTree = setInterval(() => {
          if (tree && tree.owner !== LOCAL_SERVER_ID) void sendTree(tree.owner).catch(noop)
        }, 5 * 60_000)
        renewTree.unref?.()
      }
    }
    return Promise.all(tasks).then(() => undefined)
  }
  const claveWatches = new Map<string, Set<string>>()
  // PRDCT-5399: each watched file of a server, the revision this window last
  // heard of it (its first watch's answer, then each change's), and how many
  // changes it heard. A change told while the window's connection was down
  // is lost; at the reconnect the window asks each file's revision again and
  // tells its readers of the files whose revision moved, as a change heard
  // live would. A file that did not change is read by nobody: reading every
  // file again would ask the trust question again for an untrusted one and
  // reload every page riding the notice.
  type Heard = { revision?: string; changes: number }
  const claveHeard = new Map<string, Map<string, Heard>>()
  const heardOf = (owner: string, path: string): Heard => {
    let byPath = claveHeard.get(owner)
    if (!byPath) claveHeard.set(owner, (byPath = new Map()))
    let heard = byPath.get(path)
    if (!heard) byPath.set(path, (heard = { changes: 0 }))
    return heard
  }
  const claveChangeListeners = new Set<(path: string) => void>()
  const claveChains = new Map<string, Promise<unknown>>()
  const claveQueue = (owner: string, run: (b: Backing) => Promise<void>): Promise<void> => {
    const next = (claveChains.get(owner) ?? Promise.resolve())
      .catch(noop)
      .then(async () => run(await backing(owner)))
    claveChains.set(owner, next)
    return next
  }
  const relays = new Map<string, ReturnType<typeof createReviewRelay>>()
  const reviewRelay = (owner: string): ReturnType<typeof createReviewRelay> => {
    let relay = relays.get(owner)
    if (!relay) {
      relay = createReviewRelay({
        showDialog: (review) =>
          ports.invoke('clave:review-dialog', {
            ...review,
            server: connections.find((c) => c.id === owner)?.name ?? owner
          }) as Promise<ReviewAnswer>,
        answer: async (reviewId, answer) =>
          (await backing(owner)).api.workspaceFiles.answerReview(reviewId, answer)
      })
      relays.set(owner, relay)
    }
    return relay
  }
  const pushOpenOrFail = (b: Backing): Promise<void> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('The server’s push channel did not open in time.')),
        15_000
      )
      b.push.whenOpen().then(
        () => {
          clearTimeout(timer)
          resolve()
        },
        (error) => {
          clearTimeout(timer)
          reject(error)
        }
      )
    })
  fleet.onEvent(({ serverId, value }) => {
    relays.get(serverId)?.onEvent(value)
    const event = value.event
    if (
      event._tag === 'files.dirs_changed' &&
      event.namespace === namespace &&
      tree?.owner === serverId &&
      tree.root === event.root
    )
      for (const cb of fsListeners) cb(resourceKey('file', serverId, event.root), [...event.dirs])
  })
  // Every change a server tells of a file this window watches: its revision
  // is the last heard (PRDCT-5399). Before its readers re-read it.
  fleet.onEvent(({ serverId, value }) => {
    const event = value.event
    if (event._tag !== 'workspace_files.changed') return
    if (!claveWatches.get(serverId)?.has(event.path)) return
    const heard = heardOf(serverId, event.path)
    heard.changes += 1
    heard.revision = event.revision
  })
  /** Ask a watched file's revision; `learn` takes it as the last heard
   *  unless a change was heard while the answer travelled. Null when the
   *  server cannot tell, undefined when it did not answer (an older server
   *  without the query, a connection gone): nothing is decided then. */
  const askRevision = async (
    owner: string,
    path: string,
    b: Backing
  ): Promise<{ now: string | null | undefined; raced: boolean }> => {
    const changes = heardOf(owner, path).changes
    const now = await Promise.resolve()
      .then(() => b.api.workspaceFiles.revision(path))
      .then(
        (revision) => revision,
        () => undefined
      )
    return { now, raced: heardOf(owner, path).changes !== changes }
  }
  const learnRevision = async (owner: string, path: string, b: Backing): Promise<void> => {
    const { now, raced } = await askRevision(owner, path, b)
    if (raced || typeof now !== 'string' || !claveWatches.get(owner)?.has(path)) return
    const heard = heardOf(owner, path)
    if (heard.revision === undefined) heard.revision = now
  }
  /** A reconnect: the watch set again, then the file's revision compared
   *  with the last heard. Its readers hear of it only when it moved; a file
   *  whose revision was never heard takes this one as its starting point. */
  const rewatch = async (owner: string, path: string, b: Backing): Promise<void> => {
    await b.api.workspaceFiles.watch(path, `fleet:${namespace}`)
    const { now, raced } = await askRevision(owner, path, b)
    // A change told meanwhile reached its readers live.
    if (raced || typeof now !== 'string' || !claveWatches.get(owner)?.has(path)) return
    const heard = heardOf(owner, path)
    const last = heard.revision
    heard.revision = now
    if (last === undefined || last === now) return
    const changed = resourceKey('file', owner, path)
    for (const cb of [...claveChangeListeners]) cb(changed)
  }
  fleet.onStatus((status) => {
    if (status.state !== 'connected') return
    const owner = status.serverId
    if (treeOwners.has(owner)) {
      void sendTree(owner).catch(noop)
      if (tree?.owner === owner)
        for (const cb of fsListeners) cb(resourceKey('file', owner, tree.root), ['.', ...tree.dirs])
    }
    for (const path of claveWatches.get(owner) ?? [])
      void claveQueue(owner, (b) => rewatch(owner, path, b)).catch(noop)
  })
  const claveLocation = (
    path: string,
    root?: string
  ): { owner: string; path: string; root?: string } => {
    const file = parseResourceKey('file', path)
    const base = root === undefined ? undefined : parseResourceKey('file', root)
    if (base && file.serverId !== base.serverId)
      throw new Error('Workspace file and root have different server owners.')
    return { owner: file.serverId, path: file.id, ...(base ? { root: base.id } : {}) }
  }
  const workspaceFiles: Pick<
    ElectronAPI,
    | 'readClaveFile'
    | 'writeClaveFile'
    | 'claveFileExists'
    | 'discoverClaveFiles'
    | 'discoverClaveFilesRecursive'
    | 'readAutoDiscoverConfig'
    | 'watchClaveFile'
    | 'unwatchClaveFile'
    | 'onClaveFileChanged'
    | 'trustWorkspaceRoot'
    | 'untrustWorkspaceRoot'
    | 'listTrustedRoots'
  > = {
    readClaveFile: async (path, root) => {
      const ref = claveLocation(path, root)
      if (ref.owner === LOCAL_SERVER_ID) return local.readClaveFile(path, root)
      const relay = reviewRelay(ref.owner)
      const b = await backing(ref.owner)
      await pushOpenOrFail(b)
      const read = relay.begin()
      try {
        return (await b.api.workspaceFiles.read(ref.path, {
          rootDir: ref.root,
          requestId: read.requestId
        })) as Awaited<ReturnType<ElectronAPI['readClaveFile']>>
      } finally {
        read.done()
      }
    },
    writeClaveFile: async (path, data, root) => {
      const ref = claveLocation(path, root)
      if (ref.owner === LOCAL_SERVER_ID) return local.writeClaveFile(path, data, root)
      return (await backing(ref.owner)).api.workspaceFiles.write(ref.path, data, ref.root)
    },
    claveFileExists: async (path) => {
      const ref = claveLocation(path)
      return ref.owner === LOCAL_SERVER_ID
        ? local.claveFileExists(path)
        : (await backing(ref.owner)).api.workspaceFiles.exists(ref.path)
    },
    discoverClaveFiles: async (path) => {
      const ref = claveLocation(path)
      if (ref.owner === LOCAL_SERVER_ID) return local.discoverClaveFiles(path)
      return (await (await backing(ref.owner)).api.workspaceFiles.discover(ref.path)).map((f) => ({
        ...f,
        path: resourceKey('file', ref.owner, f.path),
        rootDir: f.rootDir === null ? null : resourceKey('file', ref.owner, f.rootDir)
      }))
    },
    discoverClaveFilesRecursive: async (path, config) => {
      const ref = claveLocation(path)
      if (ref.owner === LOCAL_SERVER_ID) return local.discoverClaveFilesRecursive(path, config)
      return (
        await (await backing(ref.owner)).api.workspaceFiles.discoverRecursive(ref.path, config)
      ).map((f) => ({
        ...f,
        path: resourceKey('file', ref.owner, f.path),
        rootDir: resourceKey('file', ref.owner, f.rootDir)
      }))
    },
    readAutoDiscoverConfig: async (path) => {
      const ref = claveLocation(path)
      return (
        ref.owner === LOCAL_SERVER_ID
          ? await local.readAutoDiscoverConfig(path)
          : await (await backing(ref.owner)).api.workspaceFiles.autoDiscover(ref.path)
      ) as Awaited<ReturnType<ElectronAPI['readAutoDiscoverConfig']>>
    },
    watchClaveFile: (path) => {
      const ref = claveLocation(path)
      if (ref.owner === LOCAL_SERVER_ID) return local.watchClaveFile(path)
      let paths = claveWatches.get(ref.owner)
      if (!paths) claveWatches.set(ref.owner, (paths = new Set()))
      paths.add(ref.path)
      return claveQueue(ref.owner, async (b) => {
        await b.api.workspaceFiles.watch(ref.path, `fleet:${namespace}`)
        // The starting point a reconnect compares with (PRDCT-5399); a
        // server that cannot tell it leaves the watch as it always was.
        await learnRevision(ref.owner, ref.path, b)
      })
    },
    unwatchClaveFile: (path) => {
      const ref = claveLocation(path)
      if (ref.owner === LOCAL_SERVER_ID) return local.unwatchClaveFile(path)
      claveWatches.get(ref.owner)?.delete(ref.path)
      claveHeard.get(ref.owner)?.delete(ref.path)
      return claveQueue(ref.owner, (b) =>
        b.api.workspaceFiles.unwatch(ref.path, `fleet:${namespace}`)
      )
    },
    onClaveFileChanged: (cb) => {
      // A reconnect's word that a server file changed while away (PRDCT-5399).
      claveChangeListeners.add(cb)
      const off = both(
        local.onClaveFileChanged(cb),
        eventListener('workspace_files.changed', (event, owner) =>
          cb(resourceKey('file', owner, event.path))
        )
      )
      return () => {
        claveChangeListeners.delete(cb)
        off()
      }
    },
    trustWorkspaceRoot: async (path) => {
      const ref = claveLocation(path)
      return ref.owner === LOCAL_SERVER_ID
        ? local.trustWorkspaceRoot(path)
        : (await backing(ref.owner)).api.workspaceFiles.trustRoot(ref.path)
    },
    untrustWorkspaceRoot: async (path) => {
      const ref = claveLocation(path)
      return ref.owner === LOCAL_SERVER_ID
        ? local.untrustWorkspaceRoot(path)
        : (await backing(ref.owner)).api.workspaceFiles.untrustRoot(ref.path)
    },
    listTrustedRoots: async () => {
      const roots = await local.listTrustedRoots()
      const lists = await Promise.all(
        fleet
          .list()
          .filter((s) => s.state === 'connected')
          .map(async ({ serverId }) => {
            try {
              return (await (await backing(serverId)).api.workspaceFiles.trustedRoots()).map((p) =>
                resourceKey('file', serverId, p)
              )
            } catch {
              return []
            }
          })
      )
      return [...roots, ...lists.flat()]
    }
  }

  const shared: FleetDesktopAPI = {
    fleetList: sync,
    fleetSave: async (input) => {
      const saved = (await ports.invoke(FLEET_IPC.save, input)) as SavedServerConnection
      if (input.id) {
        invalidate(input.id)
        watched.get(input.id)?.off()
        watched.delete(input.id)
        await fleet.disconnect(input.id)
      }
      await sync()
      return saved
    },
    fleetConnect: async (id) => {
      await ports.invoke(FLEET_IPC.connect, id)
      await sync()
      await fleet.connect(id)
    },
    fleetDisconnect: async (id) => {
      invalidate(id)
      await ports.invoke(FLEET_IPC.disconnect, id)
      watched.get(id)?.off()
      watched.delete(id)
      await fleet.disconnect(id)
      await sync()
    },
    fleetRemove: async (id) => {
      invalidate(id)
      lastSnapshots.delete(id)
      await ports.invoke(FLEET_IPC.remove, id)
      watched.get(id)?.off()
      watched.delete(id)
      await fleet.remove(id)
      await sync()
    },
    fleetSnapshot: snapshot,
    fleetStart: async (serverId, cwd, options) => {
      if (serverId === LOCAL_SERVER_ID) return local.spawnSession(cwd, options)
      const b = await backing(serverId)
      const info = await b.api.sessions.start({
        cwd,
        options: await wireOptions(serverId, options)
      })
      refresh(serverId)
      return { ...info, id: key(serverId, info.id) } as SessionInfo
    },
    fleetScreen: async (sessionId, lines) => {
      const ref = parseSessionKey(sessionId)
      if (ref.serverId === LOCAL_SERVER_ID)
        throw new Error('A tab of this Mac is read from its pane, not from a server.')
      const b = await backing(ref.serverId)
      const screen = await b.api.sessions.screen(ref.sessionId, lines)
      return { lines: [...screen.lines] }
    },
    fleetLaunchSettings: async (serverId) => {
      const { api } = await backing(serverId)
      const [profiles, claudeAccounts, codexAccounts] = await Promise.all([
        api.settings.launchProfiles.list(),
        api.settings.claudeAccounts.list(),
        api.settings.codexAccounts.list()
      ])
      return {
        profiles: profiles as LaunchSettings['profiles'],
        claudeAccounts: [...claudeAccounts],
        codexAccounts: [...codexAccounts]
      }
    },
    fleetAccounts: async (serverId) => {
      const { api } = await backing(serverId)
      const [claude, migrated, codex] = await Promise.all([
        api.settings.claudeAccounts.list(),
        api.settings.claudeAccounts.migrated(),
        api.settings.codexAccounts.list()
      ])
      return { claude: [...claude], codex: [...codex], migrated: [...migrated] }
    },
    fleetUsage: async (serverId, provider, accountId, force) => {
      const { api } = await backing(serverId)
      const options = force === undefined ? undefined : { force }
      const read =
        provider === 'codex'
          ? await api.settings.usage.readCodex(accountId, options)
          : await api.settings.usage.readClaude(accountId, options)
      return read as UsageAnswer
    },
    fleetUsageSnapshot: async (serverId, provider) => {
      const { api } = await backing(serverId)
      const snapshot =
        provider === 'codex'
          ? await api.settings.usage.codexSnapshot()
          : await api.settings.usage.claudeSnapshot()
      return snapshot as Record<string, UsageAnswer>
    },
    fleetLaunchProfileUpsert: async (serverId, profile) => {
      const { api } = await backing(serverId)
      return (await api.settings.launchProfiles.upsert(profile)) as LaunchSettings['profiles']
    },
    fleetLaunchProfileDelete: async (serverId, profileId) => {
      const { api } = await backing(serverId)
      return (await api.settings.launchProfiles.delete(profileId)) as LaunchSettings['profiles']
    },
    fleetLaunchProfileSetGlobal: async (serverId, family, profileId) => {
      const { api } = await backing(serverId)
      return (await api.settings.launchProfiles.setGlobal(
        family,
        profileId
      )) as LaunchSettings['profiles']
    },
    // The helpers live on the machine that runs them: a server's are read
    // and written there, never on this Mac (PRDCT-4330).
    fleetHelpers: async (serverId) => {
      if (serverId === LOCAL_SERVER_ID) return local.helpersList()
      const { api } = await backing(serverId)
      return [...(await api.settings.helpers.list())] as HelperPreference[]
    },
    fleetHelperSet: async (serverId, helperId, patch) => {
      if (serverId === LOCAL_SERVER_ID) return local.helperSet(helperId, patch)
      const { api } = await backing(serverId)
      return [...(await api.settings.helpers.set(helperId, patch))] as HelperPreference[]
    },
    // The decisions' switches too (PRDCT-5179): on the machine that asks Jev.
    fleetDecisions: async (serverId) => {
      if (serverId === LOCAL_SERVER_ID) return local.decisionsList()
      const { api } = await backing(serverId)
      return [...(await api.settings.decisions.list())] as DecisionPreference[]
    },
    fleetDecisionSet: async (serverId, decisionId, patch) => {
      if (serverId === LOCAL_SERVER_ID) return local.decisionSet(decisionId, patch)
      const { api } = await backing(serverId)
      return [...(await api.settings.decisions.set(decisionId, patch))] as DecisionPreference[]
    },
    // The writing styles too (PRDCT-5166): a server's are the ones its tabs
    // start with, kept there; this Mac's go over its own route.
    fleetWritingStyles: async (serverId) => {
      if (serverId === LOCAL_SERVER_ID) return local.writingStylesList()
      const { api } = await backing(serverId)
      return (await api.settings.writingStyles.list()) as WritingStylesView
    },
    fleetWritingStyleSave: async (serverId, draft) => {
      if (serverId === LOCAL_SERVER_ID) return local.writingStyleSave(draft)
      const { api } = await backing(serverId)
      return (await api.settings.writingStyles.save(draft)) as WritingStylesView
    },
    fleetWritingStyleDelete: async (serverId, id) => {
      if (serverId === LOCAL_SERVER_ID) return local.writingStyleDelete(id)
      const { api } = await backing(serverId)
      return (await api.settings.writingStyles.remove(id)) as WritingStylesView
    },
    fleetWritingStyleSetDefault: async (serverId, id) => {
      if (serverId === LOCAL_SERVER_ID) return local.writingStyleSetDefault(id)
      const { api } = await backing(serverId)
      return (await api.settings.writingStyles.setDefault(id)) as WritingStylesView
    },
    fleetWritingStyleImportClaude: async (serverId) => {
      if (serverId === LOCAL_SERVER_ID) return local.writingStyleImportClaude()
      const { api } = await backing(serverId)
      return (await api.settings.writingStyles.importClaude()) as WritingStylesView
    },
    // The integrations too (PRDCT-4410): a server's key is sealed on that
    // server, this Mac's over its own route; neither lands on the other.
    fleetIntegrations: async (serverId) => {
      if (serverId === LOCAL_SERVER_ID) return local.integrationsRead()
      const { api } = await backing(serverId)
      return (await api.settings.integrations.read()) as IntegrationsStatus
    },
    fleetElevenLabsSetKey: async (serverId, apiKey) => {
      if (serverId === LOCAL_SERVER_ID) return local.elevenLabsSetKey(apiKey)
      const { api } = await backing(serverId)
      return (await api.settings.integrations.setElevenLabsKey(apiKey)) as IntegrationsStatus
    },
    fleetElevenLabsCheck: async (serverId) => {
      if (serverId === LOCAL_SERVER_ID) return local.elevenLabsCheck()
      const { api } = await backing(serverId)
      return (await api.settings.integrations.checkElevenLabs()) as IntegrationsStatus
    },
    fleetElevenLabsRemove: async (serverId) => {
      if (serverId === LOCAL_SERVER_ID) return local.elevenLabsRemove()
      const { api } = await backing(serverId)
      return (await api.settings.integrations.removeElevenLabsKey()) as IntegrationsStatus
    },
    fleetElevenLabsSetVoice: async (serverId, voiceId, voiceName, modelId) => {
      if (serverId === LOCAL_SERVER_ID) return local.elevenLabsSetVoice(voiceId, voiceName, modelId)
      const { api } = await backing(serverId)
      return (await api.settings.integrations.setElevenLabsVoice(
        voiceId,
        voiceName,
        modelId
      )) as IntegrationsStatus
    },
    fleetElevenLabsVoices: async (serverId) => {
      if (serverId === LOCAL_SERVER_ID) return local.elevenLabsVoices()
      const { api } = await backing(serverId)
      const { voices } = await api.settings.integrations.listElevenLabsVoices()
      return { voices: voices.map((v) => ({ ...v, labels: { ...v.labels } })) as ElevenLabsVoice[] }
    },
    fleetElevenLabsPreview: async (serverId, voiceId) => {
      if (serverId === LOCAL_SERVER_ID) return local.elevenLabsPreview(voiceId)
      const { api } = await backing(serverId)
      return (await api.speech.preview({ voiceId })) as SpeakResult
    },
    // The Jev key (PRDCT-5179): sealed on the server beside its ElevenLabs key.
    fleetJevSetKey: async (serverId, apiKey) => {
      if (serverId === LOCAL_SERVER_ID) return local.jevSetKey(apiKey)
      const { api } = await backing(serverId)
      return (await api.settings.integrations.setJevKey(apiKey)) as IntegrationsStatus
    },
    fleetJevCheck: async (serverId) => {
      if (serverId === LOCAL_SERVER_ID) return local.jevCheck()
      const { api } = await backing(serverId)
      return (await api.settings.integrations.checkJev()) as IntegrationsStatus
    },
    fleetJevRemove: async (serverId) => {
      if (serverId === LOCAL_SERVER_ID) return local.jevRemove()
      const { api } = await backing(serverId)
      return (await api.settings.integrations.removeJevKey()) as IntegrationsStatus
    },
    fleetSaveLayout: async (serverId, layout, baseRevision) => {
      const b = await backing(serverId)
      const result = await b.api.sidebar.saveLayout({
        windowKey: 'server',
        baseRevision,
        ...wireLayout(serverId, layout)
      })
      return ownedLayout(serverId, result)
    },
    fleetWorkspaces: loadWorkspaces,
    // The server adds it (PRDCT-5822): it checks the folder on its disk,
    // the overlap and the key, trusts the root and mints the id; this window
    // only refuses a relative path, which the server's folder picker never
    // gives. The list carrying it arrives as the change, as ever.
    fleetAddWorkspace: async (serverId, input) => {
      const typed = input.rootDir.trim()
      if (!typed.startsWith('/')) throw new Error('Choose an absolute folder on the server.')
      const request = {
        rootDir: normalFolder(typed),
        ...(input.key !== undefined && { key: input.key }),
        ...(input.claudeAccount !== undefined && { claudeAccount: input.claudeAccount }),
        ...(input.name !== undefined && { name: input.name }),
        ...(input.profileFile !== undefined && { profileFile: input.profileFile })
      }
      const answer = await onRegistryChain(serverId, async () => {
        const b = await backing(serverId)
        try {
          return await b.api.settings.workspaces.add(request)
        } catch (error) {
          if (!isWorkspaceAddMissing(error)) throw error
          return addWorkspaceOnOlderServer(b.api, request)
        }
      })
      if (!answer.ok) throw new Error(answer.message)
      return scopeWorkspace(serverId, answer.workspace as Workspace)
    },
    fleetRemoveWorkspace: async (workspaceId) => {
      const ref = parseResourceKey('workspace', workspaceId)
      if (ref.serverId === LOCAL_SERVER_ID) throw new Error('Not a server workspace.')
      await editRegistry(ref.serverId, (current) => ({
        next: current.filter((ws) => ws.id !== ref.id),
        result: undefined
      }))
    },
    fleetReorderWorkspaces: async (serverId, workspaceIds) => {
      const ids = workspaceIds.map((key) => {
        const ref = parseResourceKey('workspace', key)
        if (ref.serverId !== serverId) throw new Error('Not a workspace of this server.')
        return ref.id
      })
      await editRegistry(serverId, (current) => ({
        next: orderByIds(current, ids),
        result: undefined
      }))
    },
    fleetResolve: async (requestKey, response) => {
      const ref = parseResourceKey('request', requestKey)
      const b = await backing(ref.serverId)
      return b.api.requests.resolve({ requestId: ref.id, response })
    },
    fleetDownload: (root, path, open = false) =>
      fileRoute(
        root,
        path,
        async () => {
          throw new Error('Use local file actions for local files.')
        },
        async (b, location) => {
          const file = await b.api.files.download(location)
          await ports.invoke(open ? 'fs:open-download' : 'fs:save-download', file)
        }
      ),
    fleetUpload: (root, path, sourcePath) =>
      fileRoute(
        root,
        path,
        async () => {
          throw new Error('Use local file actions for local files.')
        },
        async (b, location) => {
          const source = (await ports.invoke('sessions:files', {
            type: 'upload-source',
            source: { path: sourcePath }
          })) as Extract<FileAttachmentSource, { kind: 'upload' }>
          await b.api.files.upload({ ...location, base64: source.base64 })
        }
      ),
    onFleetSnapshot: (callback) => {
      snapshotListeners.add(callback)
      return () => {
        snapshotListeners.delete(callback)
      }
    },
    onFleetSettingsEvent: (callback) => {
      settingsListeners.add(callback)
      return () => {
        settingsListeners.delete(callback)
      }
    },
    onFleetRequests: (callback) => {
      requestListeners.add(callback)
      return () => {
        requestListeners.delete(callback)
      }
    },
    onFleetStatus: (callback) => {
      statusListeners.add(callback)
      for (const status of fleet.list()) callback(status)
      return () => {
        statusListeners.delete(callback)
      }
    },
    onFleetConnectionsChanged: (callback) => {
      connectionListeners.add(callback)
      return () => {
        connectionListeners.delete(callback)
      }
    },
    onFleetWorkspaces: (callback) => {
      workspaceListeners.add(callback)
      return () => {
        workspaceListeners.delete(callback)
      }
    },
    // ── PRDCT-4149: a connected server's routines, each act routed to it by id ──
    fleetRoutines: readRoutines,
    fleetRoutineRunNow: async (serverId, key) => (await backing(serverId)).api.routines.runNow(key),
    fleetRoutineDismiss: async (serverId, runId) =>
      (await backing(serverId)).api.routines.dismiss(runId),
    fleetRoutineDiscussion: async (serverId, runId, mode) => {
      // The window the discussion lands in: this one, by its persisted key,
      // as the local bridge's `routinesOpenDiscussion` names it.
      const identity = (await ports.invoke('window:identity')) as { windowKey?: string } | null
      const b = await backing(serverId)
      const { sessionId } = await b.api.routines.openDiscussion(
        runId,
        identity?.windowKey ?? '',
        mode
      )
      // The session is the server's now: the next snapshot lists it here.
      refresh(serverId)
      return { sessionId: key(serverId, sessionId) }
    },
    fleetRoutineDeck: async (serverId, runId) => (await backing(serverId)).api.routines.deck(runId),
    // ── PRDCT-4242: the routines a connected server keeps in its own store ──
    fleetRoutineCreate: async (serverId, input) =>
      (await backing(serverId)).api.routines.create(input),
    fleetRoutineUpdate: async (serverId, key, patch) =>
      (await backing(serverId)).api.routines.update(key, patch),
    fleetRoutineDelete: async (serverId, key) => (await backing(serverId)).api.routines.delete(key),
    fleetRoutinePause: async (serverId, key, paused) =>
      (await backing(serverId)).api.routines.pause(key, paused),
    onFleetRoutines: (callback) => {
      routinesListeners.add(callback)
      return () => {
        routinesListeners.delete(callback)
      }
    },
    // ── Issue #266: main reads the servers' versions, never this window ──
    fleetServerVersions: async (refresh) =>
      (await ports.invoke(FLEET_IPC.versions, refresh === true)) as ServerVersionStatus[],
    fleetUpgradeServer: async (serverId) =>
      (await ports.invoke(FLEET_IPC.upgradeNow, serverId)) as ServerVersionStatus,
    fleetSetServerName: async (serverId, name) =>
      (await ports.invoke(FLEET_IPC.setServerName, serverId, name)) as ServerVersionStatus,
    onFleetServerVersions: (callback) => ports.versions?.(callback) ?? noop,
    // ── Lane B (harness wave): provider connections ──
    // PRDCT-4426: a server's keys are sealed on that server, this Mac's over
    // its own route; neither lands on the other, and none comes back.
    fleetProviderConnections: async (serverId) => {
      if (serverId === LOCAL_SERVER_ID) return local.providerConnectionsList()
      const { api } = await backing(serverId)
      return [...(await api.settings.providerConnections.list())] as ProviderConnection[]
    },
    fleetProviderConnectionAdd: async (serverId, input) => {
      if (serverId === LOCAL_SERVER_ID) return local.providerConnectionAdd(input)
      const { api } = await backing(serverId)
      return (await api.settings.providerConnections.add(input)) as ProviderConnection
    },
    fleetProviderConnectionRename: async (serverId, id, label) => {
      if (serverId === LOCAL_SERVER_ID) return local.providerConnectionRename(id, label)
      const { api } = await backing(serverId)
      return (await api.settings.providerConnections.rename(id, label)) as ProviderConnection
    },
    fleetProviderConnectionRemove: async (serverId, id) => {
      if (serverId === LOCAL_SERVER_ID) return local.providerConnectionRemove(id)
      const { api } = await backing(serverId)
      return api.settings.providerConnections.remove(id)
    },
    fleetProviderConnectionSetKey: async (serverId, id, apiKey) => {
      if (serverId === LOCAL_SERVER_ID) return local.providerConnectionSetKey(id, apiKey)
      const { api } = await backing(serverId)
      return (await api.settings.providerConnections.setKey(id, apiKey)) as ProviderConnection
    },
    // Lane C of the harness wave (PRDCT-4496): the models catalogue, read on
    // the server that runs the tab; this Mac's over its own route.
    fleetModelsCatalog: async (serverId, input) => {
      if (serverId === LOCAL_SERVER_ID) return local.modelsCatalogRead(input)
      const { api } = await backing(serverId)
      return (await api.settings.modelsCatalog.read(input ?? {})) as ModelsCatalogView
    },
    // Lane C of the harness wave (PRDCT-4496): a connection's usage line, read
    // on the server that holds the connection; this Mac's over its own route.
    fleetProviderUsage: async (serverId, input) => {
      if (serverId === LOCAL_SERVER_ID) return local.providerUsageRead(input)
      const { api } = await backing(serverId)
      return (await api.settings.providerUsage.read(input)) as ProviderUsageLineView
    },
    // PRDCT-4551: what Pi and OpenCode tabs used, per connection, read on the
    // server that runs the tabs; this Mac's over its own route.
    fleetHarnessUsage: async (serverId, input) => {
      if (serverId === LOCAL_SERVER_ID) return local.harnessUsageRead(input)
      const { api } = await backing(serverId)
      return (await api.settings.harnessUsage.read(input)) as HarnessUsageView
    }
  }
  type LaunchSettings = Awaited<ReturnType<FleetDesktopAPI['fleetLaunchSettings']>>
  type UsageAnswer = Awaited<ReturnType<FleetDesktopAPI['fleetUsage']>>
  // ── PRDCT-4327: the digests' answers, as the bridge types them ──
  type DigestAnswer = Awaited<ReturnType<ElectronAPI['exchangeDigest']>>
  type DigestsFiled = Awaited<ReturnType<ElectronAPI['exchangeDigestsOf']>>
  type WorkDigestAnswer = Awaited<ReturnType<ElectronAPI['workDigest']>>
  type WorkDigestsFiled = Awaited<ReturnType<ElectronAPI['workDigestsOf']>>
  type SpokenAnswer = Awaited<ReturnType<ElectronAPI['spokenRendering']>>
  type SpokenFiled = Awaited<ReturnType<ElectronAPI['spokenRenderingsOf']>>
  type PageTitleAnswer = Awaited<ReturnType<ElectronAPI['pageTitle']>>
  // ── PRDCT-4411: the speech's answer ──
  type SpeakAnswer = Awaited<ReturnType<ElectronAPI['speakText']>>
  // ── PRDCT-5179: the decisions' answer ──
  type TabProjectsAnswer = Awaited<ReturnType<ElectronAPI['readTabProjects']>>
  type PageTitlesFiled = Awaited<ReturnType<ElectronAPI['pageTitlesOf']>>
  // ── PRDCT-4474: a session's artefact, on the server the session runs on ──
  // A server's preview is on THAT server's loopback: the window frames it
  // through a loopback port of this Mac (`forwards:open`, main's forwarder),
  // opened on the lease the server's hold answers. Each hold remembers its
  // lease and the forward it opened, so a renewal that answers a new lease
  // (the server started the preview again) moves the frame to a new forward,
  // and a release lets go of both.
  type ArtefactsAPI = ElectronAPI['artefacts']
  type ForwardOpened = { url: string; key: string }
  const remoteHolds = new Map<string, { serverId: string; lease: string; forward: ForwardOpened }>()
  const keyedArtefact = (owner: string, artefact: Artefact): Artefact => ({
    ...artefact,
    sessionId: key(owner, artefact.sessionId)
  })
  const releaseForward = (forward: ForwardOpened): void => {
    void ports.invoke('forwards:release', forward.key).catch(noop)
  }
  /** A call about a machine's own Slideless (PRDCT-4474, PRDCT-4266): this Mac's
   *  without a server id, else the server named, which is handed the arguments only. */
  const onMachine = async <R>(
    serverId: string | undefined,
    mine: () => Promise<R>,
    theirs: (api: Backing['api']) => Promise<R>
  ): Promise<R> =>
    serverId === undefined || serverId === LOCAL_SERVER_ID
      ? mine()
      : theirs((await backing(serverId)).api)
  const artefacts: ArtefactsAPI = {
    ...local.artefacts,
    list: async () => {
      // Each source answers or contributes nothing: an older server without
      // the domain, or a connection down, never empties the others.
      const own = local.artefacts.list().catch((): Artefact[] => [])
      const servers = connections
        .filter((c) => c.enabled)
        .map(async (c) => {
          try {
            const listed = await (await backing(c.id)).api.artefacts.list()
            return listed.map((a) => keyedArtefact(c.id, a))
          } catch {
            return []
          }
        })
      return (await Promise.all([own, ...servers])).flat()
    },
    hold: (id, holdId, target) =>
      route(
        id,
        (wireId) =>
          target === undefined
            ? local.artefacts.hold(wireId, holdId)
            : local.artefacts.hold(wireId, holdId, target),
        async (b, wireId) => {
          const serverId = parseSessionKey(id).serverId
          // One of the session's artefacts (PRDCT-5022), named only when it is asked.
          const preview =
            target === undefined
              ? await b.api.artefacts.hold(wireId, holdId)
              : await b.api.artefacts.hold(wireId, holdId, target)
          const known = holdId === undefined ? undefined : remoteHolds.get(holdId)
          if (known && known.serverId === serverId && known.lease === preview.lease) {
            if (preview.holdId !== holdId) {
              remoteHolds.delete(holdId!)
              remoteHolds.set(preview.holdId, known)
            }
            return { url: known.forward.url, holdId: preview.holdId, ttlMs: preview.ttlMs }
          }
          // A new lease: the new forward opens BEFORE the old one goes, so
          // the frame never points at a port that is already closed.
          const forward = (await ports.invoke(
            'forwards:open',
            serverId,
            preview.lease
          )) as ForwardOpened
          if (known) {
            remoteHolds.delete(holdId!)
            releaseForward(known.forward)
          }
          remoteHolds.set(preview.holdId, { serverId, lease: preview.lease, forward })
          return { url: forward.url, holdId: preview.holdId, ttlMs: preview.ttlMs }
        }
      ),
    release: async (id, holdId) => {
      const known = remote(id) ? remoteHolds.get(holdId) : undefined
      if (known) remoteHolds.delete(holdId)
      try {
        await route(
          id,
          (wireId) => local.artefacts.release(wireId, holdId),
          (b, wireId) => b.api.artefacts.release(wireId, holdId)
        )
      } finally {
        // The server may be gone: this Mac's port is let go of all the same.
        if (known) releaseForward(known.forward)
      }
    },
    saveVersion: (id, target) =>
      route(
        id,
        (wireId) =>
          target === undefined
            ? local.artefacts.saveVersion(wireId)
            : local.artefacts.saveVersion(wireId, target),
        (b, wireId) =>
          target === undefined
            ? b.api.artefacts.saveVersion(wireId)
            : b.api.artefacts.saveVersion(wireId, target)
      ),
    versions: (id, target) =>
      route(
        id,
        (wireId) =>
          target === undefined
            ? local.artefacts.versions(wireId)
            : local.artefacts.versions(wireId, target),
        (b, wireId) =>
          target === undefined
            ? b.api.artefacts.versions(wireId)
            : b.api.artefacts.versions(wireId, target)
      ),
    close: (id, target) =>
      route(
        id,
        (wireId) =>
          target === undefined
            ? local.artefacts.close(wireId)
            : local.artefacts.close(wireId, target),
        (b, wireId) =>
          target === undefined
            ? b.api.artefacts.close(wireId)
            : b.api.artefacts.close(wireId, target)
      ),
    onChanged: (cb) =>
      both(
        local.artefacts.onChanged(cb),
        eventListener('artefact.changed', (event, owner) =>
          cb({
            sessionId: key(owner, event.sessionId),
            artefact: event.artefact ? keyedArtefact(owner, event.artefact) : null,
            ...(event.artefacts && {
              artefacts: event.artefacts.map((a) => keyedArtefact(owner, a))
            })
          })
        )
      ),
    onPreviewExited: (cb) =>
      both(
        local.artefacts.onPreviewExited(cb),
        eventListener('artefact.preview_exited', (event, owner) => cb(key(owner, event.sessionId)))
      ),
    onPresentRequested: (cb) =>
      both(
        local.artefacts.onPresentRequested(cb),
        eventListener('artefact.present_requested', (event, owner) =>
          cb(key(owner, event.sessionId))
        )
      ),
    slidelessState: async (serverId) =>
      serverId === undefined || serverId === LOCAL_SERVER_ID
        ? local.artefacts.slidelessState()
        : (await backing(serverId)).api.artefacts.slidelessState(),
    installSlideless: async (serverId) =>
      serverId === undefined || serverId === LOCAL_SERVER_ID
        ? local.artefacts.installSlideless()
        : (await backing(serverId)).api.artefacts.installSlideless(),
    onSlidelessState: (cb) =>
      both(
        local.artefacts.onSlidelessState(cb),
        eventListener('slideless.state_changed', (event, owner) =>
          cb({ serverId: owner, state: event.state })
        )
      ),
    // ── PRDCT-4266: the Slideless accounts of a machine ──
    slidelessAccounts: (serverId) =>
      onMachine(
        serverId,
        () => local.artefacts.slidelessAccounts(),
        (api) => api.artefacts.slidelessAccounts()
      ),
    checkSlidelessAccounts: (serverId) =>
      onMachine(
        serverId,
        () => local.artefacts.checkSlidelessAccounts(),
        (api) => api.artefacts.checkSlidelessAccounts()
      ),
    addSlidelessSite: (url, serverId) =>
      onMachine(
        serverId,
        () => local.artefacts.addSlidelessSite(url),
        (api) => api.artefacts.addSlidelessSite(url)
      ),
    setNewLinksSite: (origin, serverId) =>
      onMachine(
        serverId,
        () => local.artefacts.setNewLinksSite(origin),
        (api) => api.artefacts.setNewLinksSite(origin)
      ),
    runSlidelessFix: (origin, kind, serverId) =>
      onMachine(
        serverId,
        () => local.artefacts.runSlidelessFix(origin, kind),
        (api) => api.artefacts.runSlidelessFix(origin, kind)
      ),
    startSlidelessSignIn: (origin, options, serverId) =>
      onMachine(
        serverId,
        () => local.artefacts.startSlidelessSignIn(origin, options),
        (api) => api.artefacts.startSlidelessSignIn(origin, options)
      ),
    answerSlidelessSignIn: (id, code, serverId) =>
      onMachine(
        serverId,
        () => local.artefacts.answerSlidelessSignIn(id, code),
        (api) => api.artefacts.answerSlidelessSignIn(id, code)
      ),
    cancelSlidelessSignIn: (id, serverId) =>
      onMachine(
        serverId,
        () => local.artefacts.cancelSlidelessSignIn(id),
        (api) => api.artefacts.cancelSlidelessSignIn(id)
      ),
    pasteSlidelessKey: (origin, key, serverId) =>
      onMachine(
        serverId,
        () => local.artefacts.pasteSlidelessKey(origin, key),
        (api) => api.artefacts.pasteSlidelessKey(origin, key)
      ),
    // ── PRDCT-4266: an artefact's deck and its links, on the server the session runs on ──
    artefactDeck: (id, target) =>
      route(
        id,
        (wireId) => local.artefacts.artefactDeck(wireId, target),
        (b, wireId) => b.api.artefacts.artefactDeck(wireId, target)
      ),
    shareArtefact: (id, target, request) =>
      route(
        id,
        (wireId) => local.artefacts.shareArtefact(wireId, target, request),
        (b, wireId) => b.api.artefacts.shareArtefact(wireId, target, request)
      ),
    revokeArtefactLink: (id, target, tokenId) =>
      route(
        id,
        (wireId) => local.artefacts.revokeArtefactLink(wireId, target, tokenId),
        (b, wireId) => b.api.artefacts.revokeArtefactLink(wireId, target, tokenId)
      )
  }
  // ── PRDCT-6246: a group's pages, on the server that read its `.clave`: a
  // connected server's preview is framed through a loopback port of this Mac
  // (`forwards:open`), as an artefact's is, its forward kept per hold. ──
  type PagesAPI = ElectronAPI['pages']
  const pageHolds = new Map<string, { serverId: string; lease: string; forward: ForwardOpened }>()
  const pages: PagesAPI = {
    hold: async (serverId, key, holdId) => {
      if (serverId === LOCAL_SERVER_ID) return local.pages.hold(serverId, key, holdId)
      const { api } = await backing(serverId)
      const held = await api.addons.holdPage(key, holdId)
      const state = held.state as Awaited<ReturnType<PagesAPI['state']>>
      const known = holdId === undefined ? undefined : pageHolds.get(holdId)
      if (!held.preview) {
        if (known) {
          pageHolds.delete(holdId!)
          releaseForward(known.forward)
        }
        return { holdId: held.holdId, state, url: null, ttlMs: null }
      }
      if (known && known.serverId === serverId && known.lease === held.preview.lease) {
        if (held.holdId !== holdId) {
          pageHolds.delete(holdId!)
          pageHolds.set(held.holdId, known)
        }
        return { holdId: held.holdId, state, url: known.forward.url, ttlMs: held.preview.ttlMs }
      }
      // A new lease: the new forward opens before the old one goes.
      const forward = (await ports.invoke(
        'forwards:open',
        serverId,
        held.preview.lease
      )) as ForwardOpened
      if (known) {
        pageHolds.delete(holdId!)
        releaseForward(known.forward)
      }
      pageHolds.set(held.holdId, { serverId, lease: held.preview.lease, forward })
      return { holdId: held.holdId, state, url: forward.url, ttlMs: held.preview.ttlMs }
    },
    release: async (serverId, key, holdId) => {
      if (serverId === LOCAL_SERVER_ID) return local.pages.release(serverId, key, holdId)
      const known = pageHolds.get(holdId)
      if (known) pageHolds.delete(holdId)
      try {
        await (await backing(serverId)).api.addons.releasePage(key, holdId)
      } finally {
        if (known) releaseForward(known.forward)
      }
    },
    rebuild: async (serverId, key) =>
      serverId === LOCAL_SERVER_ID
        ? local.pages.rebuild(serverId, key)
        : ((await (await backing(serverId)).api.addons.rebuildPage(key)) as Awaited<
            ReturnType<PagesAPI['rebuild']>
          >),
    state: async (serverId, key) =>
      serverId === LOCAL_SERVER_ID
        ? local.pages.state(serverId, key)
        : ((await (await backing(serverId)).api.addons.pageState(key)) as Awaited<
            ReturnType<PagesAPI['state']>
          >),
    variants: async (serverId, key) =>
      serverId === LOCAL_SERVER_ID
        ? local.pages.variants(serverId, key)
        : ((await (await backing(serverId)).api.addons.pageVariants(key)) as Awaited<
            ReturnType<PagesAPI['variants']>
          >),
    onChanged: (cb) =>
      both(
        local.pages.onChanged(cb),
        eventListener('page.changed', (event, owner) =>
          cb(owner, {
            key: event.key,
            state: event.state as Awaited<ReturnType<PagesAPI['state']>>,
            updated: event.updated
          })
        )
      )
  }
  const api: ElectronAPI = {
    ...local,
    ...shared,
    artefacts,
    pages,
    sessionsList: async () => {
      const own = await local.sessionsList()
      return [...own, ...connections.flatMap((c) => lastSnapshots.get(c.id)?.sessions ?? [])]
    },
    sessionsTimeline: (id, before, limit) =>
      route(
        id,
        (wireId) => local.sessionsTimeline(wireId, before, limit),
        async (b, wireId) => {
          const page = await b.api.sessions.timeline(wireId, before, limit)
          return page === null
            ? null
            : {
                ...page,
                items: page.items.map((item) => ({
                  ...item,
                  event: scopeEvent(id, item.event as SessionEvent)
                }))
              }
        }
      ),
    sessionsHistory: (id, before, limit) =>
      route(
        id,
        (wireId) => local.sessionsHistory(wireId, before, limit),
        async (b, wireId) => {
          const page = await b.api.sessions.history(wireId, before, limit)
          return {
            ...page,
            items: page.items.map((item) => ({
              ...item,
              event: scopeEvent(id, item.event as SessionEvent)
            }))
          }
        }
      ),
    sessionsModels: (id) =>
      route(id, local.sessionsModels, async (b, wireId) =>
        (await b.api.sessions.models(wireId)).map((m) => ({
          ...m,
          efforts: m.efforts ? [...m.efforts] : undefined
        }))
      ),
    sessionsCommands: (id) =>
      route(
        id,
        local.sessionsCommands,
        async (b, wireId) =>
          [...(await b.api.sessions.commands(wireId))] as Awaited<
            ReturnType<ElectronAPI['sessionsCommands']>
          >
      ),
    sessionsCapabilities: (id) =>
      route(id, local.sessionsCapabilities, (b, wireId) => b.api.sessions.capabilities(wireId)),
    // ── PRDCT-4327: a digest is read by the server the tab runs on, on its own
    // record of the session; the launch the view read off the tab stays here ──
    exchangeDigest: (request) =>
      route(
        request.sessionId,
        () => local.exchangeDigest(request),
        async (b, wireId) =>
          (await b.api.digests.exchange({
            sessionId: wireId,
            key: request.key,
            messages: request.messages
          })) as DigestAnswer
      ),
    exchangeDigestsOf: (id) =>
      route(
        id,
        () => local.exchangeDigestsOf(id),
        async (b, wireId) => (await b.api.digests.exchangesOf(wireId)) as DigestsFiled
      ),
    workDigest: (request) =>
      route(
        request.sessionId,
        () => local.workDigest(request),
        async (b, wireId) =>
          (await b.api.digests.work({
            sessionId: wireId,
            key: request.key,
            notes: request.notes,
            tools: request.tools
          })) as WorkDigestAnswer
      ),
    workDigestsOf: (id) =>
      route(
        id,
        () => local.workDigestsOf(id),
        async (b, wireId) => (await b.api.digests.workOf(wireId)) as WorkDigestsFiled
      ),
    // Folio's two reads, routed the same way.
    spokenRendering: (request) =>
      route(
        request.sessionId,
        () => local.spokenRendering(request),
        async (b, wireId) =>
          (await b.api.digests.spoken({
            sessionId: wireId,
            key: request.key,
            markdown: request.markdown
          })) as SpokenAnswer
      ),
    spokenRenderingsOf: (id) =>
      route(
        id,
        () => local.spokenRenderingsOf(id),
        async (b, wireId) => (await b.api.digests.spokenOf(wireId)) as SpokenFiled
      ),
    // Folio's speech (PRDCT-4411): spoken by the server the tab runs on, with
    // its ElevenLabs key and voice.
    speakText: (request) =>
      route(
        request.sessionId,
        () => local.speakText(request),
        async (b, wireId) =>
          (await b.api.speech.speak({ sessionId: wireId, text: request.text })) as SpeakAnswer
      ),
    // Which projects tabs work on (PRDCT-5179): read by the server that owns
    // them, with its key. One call, one owner: the first id's; a list that
    // mixes machines is refused in words, never split behind the caller.
    readTabProjects: async (sessionIds) => {
      if (sessionIds.length === 0) return { tabs: [] }
      const refs = sessionIds.map(parseSessionKey)
      const owner = refs[0].serverId
      if (refs.some((ref) => ref.serverId !== owner))
        throw new Error('These tabs run on different machines: read each machine’s tabs apart.')
      if (owner === LOCAL_SERVER_ID) return local.readTabProjects(sessionIds)
      const b = await backing(owner)
      const { tabs } = await b.api.decisions.readTabProjects(refs.map((ref) => ref.sessionId))
      return {
        tabs: tabs.map((tab) => ({
          ...(tab as TabProjectsAnswer['tabs'][number]),
          sessionId: key(owner, tab.sessionId)
        }))
      }
    },
    pageTitle: (request) =>
      route(
        request.sessionId,
        () => local.pageTitle(request),
        async (b, wireId) =>
          (await b.api.digests.title({
            sessionId: wireId,
            key: request.key,
            message: request.message
          })) as PageTitleAnswer
      ),
    pageTitlesOf: (id) =>
      route(
        id,
        () => local.pageTitlesOf(id),
        async (b, wireId) => (await b.api.digests.titleOf(wireId)) as PageTitlesFiled
      ),
    sessionsSetView: (id, viewId) =>
      route(
        id,
        (wireId) => local.sessionsSetView(wireId, viewId),
        async (b, wireId) => ({ ...(await b.api.sessions.setView(wireId, viewId)), id })
      ),
    sessionsWrite: (id, input) =>
      route(
        id,
        (wireId) => local.sessionsWrite(wireId, input),
        (b, wireId) =>
          b.api.sessions.write(
            wireId,
            input instanceof Uint8Array ? { type: 'bytes', data: input } : (input as SessionWrite)
          )
      ),
    killSession: (id) =>
      route(id, local.killSession, async (b, wireId) => {
        await b.api.sessions.stop(wireId)
        refresh(parseSessionKey(id).serverId)
      }),
    restartSession: (id, overrides, requestId) =>
      route(
        id,
        (wireId) => local.restartSession(wireId, overrides, requestId),
        async (b, wireId) => {
          const { resendRejected, onlyIfStopped, ...account } = overrides
          const result =
            onlyIfStopped === true
              ? await b.api.sessions.restart(wireId, account, resendRejected, requestId, true)
              : await b.api.sessions.restart(wireId, account, resendRejected, requestId)
          refresh(parseSessionKey(id).serverId)
          return { ...result, id } as Awaited<ReturnType<ElectronAPI['restartSession']>>
        }
      ),
    setSessionDisplayName: (id, name, renamed) =>
      route(
        id,
        (wireId) => local.setSessionDisplayName(wireId, name, renamed),
        (b, wireId) =>
          b.api.sessions.keepOnRecord(wireId, { name: { displayName: name, userRenamed: renamed } })
      ),
    // PRDCT-4997: a tab is nested under a tab of its own machine, so both ends
    // go to the one server that owns them, each by its wire id; a pair split
    // across machines is refused before any server is asked.
    sessionsNest: (id, under) => {
      const owner = parseSessionKey(id).serverId
      const parent = under === null ? null : parseSessionKey(under)
      if (parent && parent.serverId !== owner)
        return Promise.reject(
          new Error(
            nestRefusalMessage(
              'The two tabs are on different machines: a tab is nested under a tab of its own machine'
            )
          )
        )
      const underWireId = parent ? parent.sessionId : null
      return route(
        id,
        (wireId) => local.sessionsNest(wireId, underWireId),
        async (b, wireId) => {
          // The server's no as a plain Error marked as a refusal, as this
          // Mac's road gives it.
          const result = await b.api.sessions.nest(wireId, underWireId).catch((error: unknown) => {
            throw nestAnswerError(error)
          })
          refresh(owner)
          return {
            id: key(owner, result.id),
            under: result.under === null ? null : key(owner, result.under),
            changed: result.changed
          }
        }
      )
    },
    // PRDCT-5399: a server tab's work changes on the server that owns it, as
    // its nesting does: since its lane shows here, the entry's menu (a
    // handover completed, a role given) and the window's agent tools reach
    // that server, never this Mac's. A handover to a tab of another machine
    // is refused; what changed comes back keyed by that server.
    sessionsChangeWork: (id, change) => {
      const owner = parseSessionKey(id).serverId
      const to = change.type === 'offer' ? parseSessionKey(change.to) : null
      if (to && to.serverId !== owner)
        return Promise.reject(
          new Error(
            'The two tabs are on different machines: a handover goes to a tab of the same machine'
          )
        )
      const wireChange: WorkChange =
        to && change.type === 'offer' ? { ...change, to: to.sessionId } : change
      return route(
        id,
        (wireId) => local.sessionsChangeWork(wireId, wireChange),
        async (b, wireId) => {
          // A tab gone from its server answers its id alone, which the menu
          // would show as data: said in words instead. The rule's refusals
          // keep the server's own sentence.
          const result = await b.api.sessions
            .changeWork(wireId, wireChange)
            .catch((error: unknown) => {
              throw (error as { _tag?: unknown } | null)?._tag === 'SessionNotFound'
                ? new Error('This tab is no longer on its server.')
                : error
            })
          refresh(owner)
          return {
            changed: result.changed.map((update) => ({
              id: key(owner, update.id),
              work: update.work?.from
                ? { ...update.work, from: key(owner, update.work.from) }
                : update.work
            })),
            renamed: result.renamed.map((rename) => ({
              id: key(owner, rename.id),
              name: rename.name
            })),
            // The openers an accepted handover re-pointed, keyed by the owner.
            openers: result.openers.map((o) => ({
              id: key(owner, o.id),
              openedBy: o.openedBy === null ? null : key(owner, o.openedBy)
            }))
          }
        }
      )
    },
    // PRDCT-5678: a handover is between two tabs of one machine, as a
    // nesting: both go to the server that owns them, by their wire ids, a
    // pair split across machines refused before any server is asked, and
    // every id of the plan comes back keyed by that server. A server older
    // than the handover, or a tab gone from it, is said in words.
    sessionsHandOver: (from, to, name) => {
      const owner = parseSessionKey(from).serverId
      const successor = parseSessionKey(to)
      if (successor.serverId !== owner)
        return Promise.reject(new Error(handoverRefusalMessage(HANDOVER_DIFFERENT_MACHINES)))
      return route(
        from,
        (wireId) => local.sessionsHandOver(wireId, successor.sessionId, name),
        async (b, wireId) => {
          const plan = await b.api.sessions
            .handOver(wireId, successor.sessionId, name !== undefined ? { name } : {})
            .catch((error: unknown) => {
              throw handoverAnswerError(error)
            })
          if (plan.changed) refresh(owner)
          const k = (id: string): string => key(owner, id)
          const kn = (id: string | null): string | null => (id === null ? null : k(id))
          return {
            ...plan,
            from: k(plan.from),
            to: k(plan.to),
            renamed: plan.renamed.map((r) => ({ id: k(r.id), name: r.name })),
            nested: plan.nested.map((n) => ({ id: k(n.id), under: kn(n.under) })),
            openers: plan.openers.map((o) => ({ id: k(o.id), openedBy: kn(o.openedBy) })),
            work: plan.work.map((u) => ({
              id: k(u.id),
              work: u.work?.from ? { ...u.work, from: k(u.work.from) } : u.work
            })),
            fold: plan.fold.map(k)
          }
        }
      )
    },
    sessionsPreviewHandOver: (from) => {
      const owner = parseSessionKey(from).serverId
      return route(
        from,
        (wireId) => local.sessionsPreviewHandOver(wireId),
        async (b, wireId) => {
          const preview = await b.api.sessions.previewHandOver(wireId).catch((error: unknown) => {
            throw handoverAnswerError(error)
          })
          return {
            ...preview,
            under: preview.under === null ? null : key(owner, preview.under),
            openedBy: preview.openedBy === null ? null : key(owner, preview.openedBy),
            // A workspace of that server, as this window names it (`scopeRecord`).
            workspaceId:
              preview.workspaceId === null
                ? null
                : resourceKey('workspace', owner, preview.workspaceId)
          }
        }
      )
    },
    setSessionViewRecord: (id, view) =>
      route(
        id,
        (wireId) => local.setSessionViewRecord(wireId, view),
        (b, wireId) => b.api.sessions.keepOnRecord(wireId, { page: view })
      ),
    // A `/clear` in a server's tab reaches that server's record, never this
    // Mac's own server, which holds no such tab (PRDCT-4321): the server's
    // History then lists the conversation the tab runs after the clear.
    setSessionClaudeSessionId: (id, claudeSessionId) =>
      route(
        id,
        (wireId) => local.setSessionClaudeSessionId(wireId, claudeSessionId),
        async (b, wireId) => {
          if (!claudeSessionId) return
          await b.api.sessions.keepOnRecord(wireId, { claudeSessionId })
        }
      ),
    setSessionWorkspace: (id, workspaceId) =>
      route(
        id,
        (wireId) => local.setSessionWorkspace(wireId, workspaceId),
        (b, wireId) => {
          const ref = workspaceId ? parseResourceKey('workspace', workspaceId) : null
          if (ref && ref.serverId !== parseSessionKey(id).serverId)
            throw new Error('Workspace belongs to another server.')
          return b.api.sessions.keepOnRecord(wireId, { workspaceId: ref?.id ?? null })
        }
      ),
    writeSession: (id, data) =>
      terminal(
        id,
        () => local.writeSession(id, data),
        (b, wireId) =>
          b.api.sessions.write(wireId, { type: 'bytes', data: new TextEncoder().encode(data) })
      ),
    startSession: (id, cols, rows) =>
      terminal(
        id,
        () => local.startSession(id, cols, rows),
        (b, wireId) => b.api.sessions.resize(wireId, cols, rows)
      ),
    resizeSession: (id, cols, rows) =>
      terminal(
        id,
        () => local.resizeSession(id, cols, rows),
        (b, wireId) => b.api.sessions.resize(wireId, cols, rows)
      ),
    sessionsSubscribe: (id) =>
      route(id, local.sessionsSubscribe, async (b, wireId) => {
        let held = streamRefs.get(id)
        if (!held) {
          held = { refs: 0, release: b.push.subscribe(wireId, noop) }
          streamRefs.set(id, held)
        }
        held.refs++
        try {
          return { ...(await b.push.subscribed(wireId)), id } as Awaited<
            ReturnType<ElectronAPI['sessionsSubscribe']>
          >
        } catch (error) {
          if (--held.refs === 0) {
            held.release()
            streamRefs.delete(id)
          }
          throw error
        }
      }),
    sessionsUnsubscribe: async (id) => {
      if (!remote(id)) return local.sessionsUnsubscribe(id)
      const held = streamRefs.get(id)
      if (held && --held.refs === 0) {
        held.release()
        streamRefs.delete(id)
      }
    },
    onSessionStream: (id, cb) =>
      listen(
        id,
        () => local.onSessionStream(id, cb),
        (b, wireId, callback) =>
          b.push.subscribe(wireId, (value) => {
            const stream = value as SessionStream
            callback(
              stream.kind === 'event' ? { ...stream, event: scopeEvent(id, stream.event) } : stream
            )
          }),
        cb
      ),
    onSessionStreamExit: (id, cb) =>
      listen(
        id,
        () => local.onSessionStreamExit(id, cb),
        (b, wireId, callback) => b.push.subscribe(wireId, noop, callback),
        cb
      ),
    onSessionData: (id, cb) =>
      listen(
        id,
        () => local.onSessionData(id, cb),
        (b, wireId, callback) => {
          const decoder = new TextDecoder()
          // The daemon replays its retained terminal checkpoint on each subscription.
          // Reset before welcome's resubscribe so that history replaces old paint.
          const reset = (): void => callback('\x1bc')
          const offStatus = b.push.onStatus((status) => {
            if (status === 'open') reset()
          })
          reset()
          const offStream = b.push.subscribe(wireId, (s) => {
            const stream = s as SessionStream
            if (stream.kind === 'pty') callback(decoder.decode(stream.data, { stream: true }))
          })
          return () => {
            offStatus()
            offStream()
          }
        },
        cb
      ),
    onSessionExit: (id, cb) =>
      listen(
        id,
        () => local.onSessionExit(id, cb),
        (b, wireId, callback) => b.push.subscribe(wireId, noop, callback),
        cb
      ),
    spawnSession: (cwd, options) => {
      const target =
        options?.link?.kind === 'group-terminal'
          ? parseResourceKey('group', options.link.groupId).serverId
          : options?.link?.kind === 'session-view'
            ? parseSessionKey(options.link.ownerId).serverId
            : LOCAL_SERVER_ID
      return target === LOCAL_SERVER_ID
        ? local.spawnSession(cwd, options)
        : shared.fleetStart(target, cwd, options)
    },
    onSessionAutoTitle: (id, cb) =>
      remote(id)
        ? eventListener('session.title_changed', (event, owner) => {
            if (key(owner, event.id) === id) cb(event.title)
          })
        : local.onSessionAutoTitle(id, cb),
    onAgentState: (id, cb) =>
      remote(id)
        ? eventListener('session.state_changed', (event, owner) => {
            if (key(owner, event.id) === id) cb(event.state)
          })
        : local.onAgentState(id, cb),
    onPlanDetected: (id, cb) =>
      remote(id)
        ? eventListener('session.plan_detected', (event, owner) => {
            if (key(owner, event.id) === id) cb(resourceKey('file', owner, event.path))
          })
        : local.onPlanDetected(id, cb),
    onClearDetected: (id, cb) =>
      remote(id)
        ? eventListener('session.cleared', (event, owner) => {
            if (key(owner, event.id) === id) cb(event.providerSessionId)
          })
        : local.onClearDetected(id, cb),
    onSessionRenamed: (cb) =>
      both(
        local.onSessionRenamed(cb),
        eventListener('session.renamed', (event, owner) =>
          cb({ id: key(owner, event.id), name: event.name })
        )
      ),
    // PRDCT-5399: a server tab's work assignment (PRDCT-4123) and its project
    // reading (PRDCT-5179), keyed by the server that told them, the tab a
    // handover came from keyed the same way. Only this Mac's server's were
    // heard until then, so a server's tabs had no lane entry here.
    onSessionWorkChanged: (cb) =>
      both(
        local.onSessionWorkChanged(cb),
        eventListener('session.work_changed', (event, owner) => {
          const work = event.work as WorkAssignment | null
          cb({
            id: key(owner, event.id),
            work: work?.from ? { ...work, from: key(owner, work.from) } : work
          })
        })
      ),
    onSessionProjectsRead: (cb) =>
      both(
        local.onSessionProjectsRead(cb),
        eventListener('session.projects_read', (event, owner) =>
          cb({ id: key(owner, event.id), projects: event.projects as TabProjects | null })
        )
      ),
    // PRDCT-4997: a server's nesting, both ends keyed by the server that told it.
    onSessionNested: (cb) =>
      both(
        local.onSessionNested(cb),
        eventListener('session.nested', (event, owner) =>
          cb({ id: key(owner, event.id), under: event.under ? key(owner, event.under) : null })
        )
      ),
    // PRDCT-5678: a server's opener re-pointed by a handover, both ends keyed.
    onSessionOpenerChanged: (cb) =>
      both(
        local.onSessionOpenerChanged(cb),
        eventListener('session.opener_changed', (event, owner) =>
          cb({
            id: key(owner, event.id),
            openedBy: event.openedBy ? key(owner, event.openedBy) : null
          })
        )
      ),
    // PRDCT-6508: a server's page attached or taken off, keyed by that server,
    // so an agent's attach shows the page beside a server tab as it happens
    // (the snapshot alone cannot tell the same address attached again).
    onSessionPageChanged: (cb) =>
      both(
        local.onSessionPageChanged(cb),
        eventListener('session.page_changed', (event, owner) =>
          cb({
            id: key(owner, event.id),
            page: event.page,
            servingSessionId: event.servingSessionId ? key(owner, event.servingSessionId) : null
          })
        )
      ),
    onSessionTyped: (cb) =>
      both(
        local.onSessionTyped(cb),
        eventListener('session.typed', (event, owner) =>
          cb({ id: key(owner, event.id), from: event.from })
        )
      ),
    onSessionRestarting: (cb) =>
      both(
        local.onSessionRestarting(cb),
        eventListener('session.restarting', (event, owner) => cb({ id: key(owner, event.id) }))
      ),
    onSessionModelChanged: (cb) =>
      both(
        local.onSessionModelChanged(cb),
        eventListener('session.model_changed', (event, owner) =>
          cb({ id: key(owner, event.id), model: event.model })
        )
      ),
    onSessionConnectionChanged: (cb) =>
      both(
        local.onSessionConnectionChanged(cb),
        eventListener('session.connection_changed', (event, owner) =>
          cb({ id: key(owner, event.id), leftFor: event.leftFor })
        )
      ),
    // A server tab's CLI reported its limit (PRDCT-4329): the server pushes
    // it to every client, and the chat draws its limit card from it rather
    // than the "server ended" pane.
    onSessionLimitReported: (cb) =>
      both(
        local.onSessionLimitReported(cb),
        eventListener('session.limit_reported', (event, owner) =>
          cb({ id: key(owner, event.id), report: reportFromWire(event) })
        )
      ),
    // The account served that tab a turn again (PRDCT-4415): keyed by its
    // server, as the report was.
    onSessionLimitCleared: (cb) =>
      both(
        local.onSessionLimitCleared(cb),
        eventListener('session.limit_cleared', (event, owner) => cb({ id: key(owner, event.id) }))
      ),
    onSessionRestarted: (cb) =>
      both(
        local.onSessionRestarted(cb),
        eventListener('session.restarted', (event, owner) =>
          cb({ ...event, id: key(owner, event.id) })
        )
      ),
    sessionsReportState: (id, state) =>
      remote(id) ? Promise.resolve() : local.sessionsReportState(id, state),
    openPath: async (path) => {
      const ref = parseResourceKey('file', path)
      if (ref.serverId === LOCAL_SERVER_ID) return local.openPath(path)
      await shared.fleetDownload(resourceKey('file', ref.serverId, '/'), ref.id, true)
      return ''
    },
    readImageAsDataUrl: (path) => {
      const ref = parseResourceKey('file', path)
      return ref.serverId === LOCAL_SERVER_ID
        ? local.readImageAsDataUrl(path)
        : backing(ref.serverId).then(
            async (b) =>
              (
                await b.api.files.previewAttachment({
                  sessionId: 'file-preview',
                  root: '/',
                  path: ref.id
                })
              ).image ?? null
          )
    },
    sessionsFiles: {
      ...local.sessionsFiles,
      prepare: (id: string, source: AttachmentSource) =>
        route(
          id,
          (wireId) => local.sessionsFiles.prepare(wireId, source),
          async (b, wireId) => {
            let upload: FileAttachmentSource
            if (source.path?.startsWith('clave-owner:')) {
              const file = parseResourceKey('file', source.path)
              if (file.serverId !== parseSessionKey(id).serverId)
                throw new Error('File belongs to another server.')
              upload = { kind: 'file', root: '/', path: file.id }
            } else
              upload = (await ports.invoke('sessions:files', {
                type: 'upload-source',
                source
              })) as FileAttachmentSource
            const attachment = await b.api.files.prepareAttachment({
              sessionId: wireId,
              source: upload
            })
            return {
              ...attachment,
              path: resourceKey('file', parseSessionKey(id).serverId, attachment.path)
            }
          }
        ),
      preview: async (file: FileAttachment) => {
        const ref = parseResourceKey('file', file.path)
        if (ref.serverId === LOCAL_SERVER_ID) return local.sessionsFiles.preview(file)
        const { api } = await backing(ref.serverId)
        // Managed attachment paths include their server-local session directory.
        const sessionId = attachmentSessions.get(file.path)
        if (!sessionId) throw new Error('The attachment owner session is required.')
        return api.files.previewAttachment({ sessionId, path: ref.id })
      },
      open: async (file) => {
        const ref = parseResourceKey('file', file.path)
        if (ref.serverId === LOCAL_SERVER_ID) return local.sessionsFiles.open(file)
        const { api } = await backing(ref.serverId)
        await ports.invoke(
          'fs:open-download',
          await api.files.download({ root: '/', path: ref.id })
        )
      }
    },
    listFiles: async (root) => {
      const ref = parseResourceKey('file', root)
      if (ref.serverId === LOCAL_SERVER_ID) return local.listFiles(root)
      const b = await backing(ref.serverId)
      const result = await b.api.files.listAll({ root: ref.id })
      return { files: [...result.files], truncated: result.truncated }
    },
    pluginsViewLease: (pluginId, viewId, id) =>
      remote(id)
        ? Promise.reject(
            new Error('Remote plugin surface views are unavailable. Use a native session view.')
          )
        : local.pluginsViewLease(pluginId, viewId, id),
    // Focus can name a file tab as well as a session. No remote resource is
    // a session hosted by the Mac's plugin runtime.
    pluginsContext: (id) =>
      id?.startsWith('clave-owner:') ? Promise.resolve() : local.pluginsContext(id),
    readDir: (root, path) =>
      fileRoute(
        root,
        path,
        () => local.readDir(root, path),
        async (b, location) => {
          const { FILE_TREE_IGNORED } = await import('@clave/contract/files')
          const ignored = new Set<string>(FILE_TREE_IGNORED)
          return [...(await b.api.files.list(location)).entries].filter(
            (e) => !ignored.has(e.name)
          ) as Awaited<ReturnType<ElectronAPI['readDir']>>
        }
      ),
    readFile: (root, path) =>
      fileRoute(
        root,
        path,
        () => local.readFile(root, path),
        async (b, location) => ({ ...(await b.api.files.read(location)) })
      ),
    statFile: (root, path) =>
      fileRoute(
        root,
        path,
        () => local.statFile(root, path),
        async (b, location) => ({ ...(await b.api.files.stat(location)) })
      ),
    writeFile: (root, path, content) =>
      fileRoute(
        root,
        path,
        () => local.writeFile(root, path, content),
        (b, location) => b.api.files.write({ ...location, content })
      ),
    createFile: (root, path) =>
      fileRoute(
        root,
        path,
        () => local.createFile(root, path),
        (b, location) => b.api.files.createFile(location)
      ),
    createDirectory: (root, path) =>
      fileRoute(
        root,
        path,
        () => local.createDirectory(root, path),
        (b, location) => b.api.files.createDirectory(location)
      ),
    ...workspaceFiles,
    watchDir: (root, dirs) => {
      const ref = parseResourceKey('file', root)
      return changeTree({ owner: ref.serverId, root: ref.id, dirs: [...(dirs ?? [])] })
    },
    unwatchDir: () => changeTree(null),
    onFsChanged: (cb) => {
      fsListeners.add(cb)
      return both(local.onFsChanged(cb), () => {
        fsListeners.delete(cb)
      })
    },
    showItemInFolder: async (path) => {
      if (parseResourceKey('file', path).serverId !== LOCAL_SERVER_ID)
        throw new Error('Remote files cannot be revealed on this Mac.')
      await local.showItemInFolder(path)
    },
    existsSync: (root, path) => {
      if (parseResourceKey('file', root).serverId !== LOCAL_SERVER_ID) return false
      return local.existsSync(root, path)
    },
    // ── Wave wcs1023, lane C: the git panel on a server's checkout (#242) ──
    gitCheckIgnored: (cwd, paths) =>
      gitRoute(
        cwd,
        () => local.gitCheckIgnored(cwd, paths),
        async (b, path) => [...(await b.api.git.checkIgnored(path, paths))]
      ),
    getGitStatus: (cwd) =>
      gitRoute(
        cwd,
        () => local.getGitStatus(cwd),
        async (b, path, owner) => loose(ownedStatus(owner, await b.api.git.status(path)))
      ),
    gitRemoteUrl: (cwd) =>
      gitRoute(
        cwd,
        () => local.gitRemoteUrl(cwd),
        async (b, path) => (await b.api.git.remote(path)).url
      ),
    getGitStatusBatch: (keys) =>
      gitBatch(
        keys,
        () => local.getGitStatusBatch(keys),
        async (b, paths, owner) =>
          (await b.api.git.statusBatch(paths)).map((entry) => ({
            path: ownedPath(owner, entry.path),
            status: loose<Awaited<ReturnType<ElectronAPI['getGitStatus']>>>(
              ownedStatus(owner, entry.status)
            )
          }))
      ),
    discoverGitRepos: (cwd, force) =>
      gitRoute(
        cwd,
        () => local.discoverGitRepos(cwd, force),
        async (b, path, owner) => {
          const found = await b.api.git.discover(path, force)
          return {
            repos: found.repos.map((repo) => ({ ...repo, path: ownedPath(owner, repo.path) })),
            truncated: found.truncated
          }
        }
      ),
    gitFetch: (cwd) =>
      gitRoute(
        cwd,
        () => local.gitFetch(cwd),
        (b, path) => b.api.git.fetch(path)
      ),
    gitFetchBatch: (keys) =>
      gitBatch(
        keys,
        () => local.gitFetchBatch(keys),
        (b, paths) => b.api.git.fetchBatch(paths)
      ),
    gitRefreshRemotes: (keys) =>
      gitBatchOp(
        keys,
        () => local.gitRefreshRemotes(keys),
        async (b, paths, owner, batchId) =>
          (await b.api.git.refreshRemotes(paths, batchId)).map((r) => ({
            ...r,
            repoPath: ownedPath(owner, r.repoPath)
          }))
      ),
    // A watch set may name the Mac's repos and several servers' at once: each
    // owner gets its own share, and an owner that is not connected simply
    // watches nothing, which the panel reads as "poll these yourself".
    gitWatchRepos: async (subscriberId, keys) => {
      const byOwner = new Map<string, string[]>()
      for (const key of keys) {
        const ref = gitRef(key)
        const list = byOwner.get(ref.serverId) ?? []
        list.push(ref.id)
        byOwner.set(ref.serverId, list)
      }
      // The owners whose map this subscriber changes: where it now has paths,
      // and where it had some before (its entry leaves that owner's map).
      // EVERY map is edited now, before anything is awaited: a watch or an
      // unwatch that runs meanwhile builds on this state, and every sync sent
      // reads the map as it is then (verifier round 6).
      const remoteOwners: string[] = []
      for (const owner of new Set([
        ...byOwner.keys(),
        ...[...gitDesired].filter(([, map]) => map.has(subscriberId)).map(([owner]) => owner)
      ])) {
        if (owner === LOCAL_SERVER_ID) continue
        const paths = byOwner.get(owner) ?? []
        const map = gitDesired.get(owner) ?? new Map<string, string[]>()
        if (paths.length > 0) map.set(subscriberId, paths)
        else map.delete(subscriberId)
        gitDesired.set(owner, map)
        remoteOwners.push(owner)
      }
      const watched: string[] = []
      const remote = new Map<string, ReadonlyArray<string>>()
      await Promise.all([
        // The Mac's own watcher takes the Mac's share as before the lane, the
        // complete set each time, empty when the subscriber left the Mac.
        local
          .gitWatchRepos(subscriberId, byOwner.get(LOCAL_SERVER_ID) ?? [])
          .then((ok) => watched.push(...ok)),
        ...remoteOwners.map((owner) =>
          gitSync(owner).then((answered) => {
            const mine = answered?.find((s) => s.id === subscriberId)
            if (mine) remote.set(owner, mine.paths)
          })
        )
      ])
      // An owner's answer is reported only if this call's entry there is still
      // the current one when the whole call returns: a newer call for the same
      // panel may have moved the entry while another owner was still answering.
      for (const [owner, paths] of remote) {
        const now = gitDesired.get(owner)?.get(subscriberId) ?? []
        const asked = byOwner.get(owner) ?? []
        if (JSON.stringify(now) !== JSON.stringify(asked)) continue
        watched.push(...paths.map((path) => ownedPath(owner, path)))
      }
      return watched
    },
    gitUnwatchRepos: async (subscriberId) => {
      // The maps first, synchronously (see gitWatchRepos), then the Mac and
      // every owner that held the subscriber.
      const owners: string[] = []
      for (const [owner, map] of gitDesired) if (map.delete(subscriberId)) owners.push(owner)
      await Promise.all([
        local.gitUnwatchRepos(subscriberId),
        ...owners.map((owner) => gitSync(owner))
      ])
    },
    onGitReposChanged: (cb) =>
      both(
        local.onGitReposChanged(cb),
        eventListener('git.repos_changed', (event, owner) =>
          cb(event.repos.map((repo) => ownedPath(owner, repo)))
        )
      ),
    gitStage: (cwd, files) =>
      gitRoute(
        cwd,
        () => local.gitStage(cwd, files),
        (b, path) => b.api.git.stage(path, files)
      ),
    gitUnstage: (cwd, files) =>
      gitRoute(
        cwd,
        () => local.gitUnstage(cwd, files),
        (b, path) => b.api.git.unstage(path, files)
      ),
    gitDiscard: (cwd, files) =>
      gitRoute(
        cwd,
        () => local.gitDiscard(cwd, files),
        (b, path) => b.api.git.discard(path, files)
      ),
    gitCommit: (cwd, message) =>
      gitRoute(
        cwd,
        () => local.gitCommit(cwd, message),
        (b, path) => b.api.git.commit(path, message)
      ),
    gitPush: (cwd) =>
      gitRoute(
        cwd,
        () => local.gitPush(cwd),
        (b, path) => b.api.git.push(path)
      ),
    gitPublishBranch: (cwd) =>
      gitRoute(
        cwd,
        () => local.gitPublishBranch(cwd),
        (b, path) => b.api.git.publishBranch(path)
      ),
    gitPull: (cwd, strategy) =>
      gitRoute(
        cwd,
        () => local.gitPull(cwd, strategy),
        (b, path) => b.api.git.pull(path, strategy)
      ),
    gitDiff: (cwd, filePath, staged, isUntracked) =>
      gitRoute(
        cwd,
        () => local.gitDiff(cwd, filePath, staged, isUntracked),
        (b, path) => b.api.git.diff(path, filePath, staged, isUntracked)
      ),
    gitLog: (cwd, maxCount) =>
      gitRoute(
        cwd,
        () => local.gitLog(cwd, maxCount),
        async (b, path) => loose(await b.api.git.log(path, maxCount))
      ),
    gitOutgoingCommits: (cwd) =>
      gitRoute(
        cwd,
        () => local.gitOutgoingCommits(cwd),
        async (b, path) => loose(await b.api.git.outgoing(path))
      ),
    gitIncomingCommits: (cwd) =>
      gitRoute(
        cwd,
        () => local.gitIncomingCommits(cwd),
        async (b, path) => loose(await b.api.git.incoming(path))
      ),
    gitRangeFiles: (cwd, direction) =>
      gitRoute(
        cwd,
        () => local.gitRangeFiles(cwd, direction),
        async (b, path) => loose(await b.api.git.rangeFiles(path, direction))
      ),
    gitRangeDiff: (cwd, direction, filePath) =>
      gitRoute(
        cwd,
        () => local.gitRangeDiff(cwd, direction, filePath),
        (b, path) => b.api.git.rangeDiff(path, direction, filePath)
      ),
    gitCommitFiles: (cwd, hash) =>
      gitRoute(
        cwd,
        () => local.gitCommitFiles(cwd, hash),
        async (b, path) => loose(await b.api.git.commitFiles(path, hash))
      ),
    gitCommitDiff: (cwd, hash, filePath) =>
      gitRoute(
        cwd,
        () => local.gitCommitDiff(cwd, hash, filePath),
        (b, path) => b.api.git.commitDiff(path, hash, filePath)
      ),
    gitJourney: (cwd, maxCount) =>
      gitRoute(
        cwd,
        () => local.gitJourney(cwd, maxCount),
        async (b, path) => loose(await b.api.git.journey(path, maxCount))
      ),
    // The message is written by the server's own `claude`, on its login.
    gitGenerateCommitMessage: (cwd) =>
      gitRoute(
        cwd,
        () => local.gitGenerateCommitMessage(cwd),
        (b, path) => b.api.git.generateCommitMessage(path)
      ),
    gitSummarizePush: (cwd, commitMessages, diffStats) =>
      gitRoute(
        cwd,
        () => local.gitSummarizePush(cwd, commitMessages, diffStats),
        async (b, path) => ({ ...(await b.api.git.summarizePush(path, commitMessages, diffStats)) })
      ),
    gitMagicSync: (keys) =>
      gitBatchOp(
        keys,
        () => local.gitMagicSync(keys),
        async (b, paths, owner, batchId) =>
          (await b.api.git.magicSync(paths, batchId)).map((r) => ({
            ...r,
            actions: [...r.actions],
            repoPath: ownedPath(owner, r.repoPath)
          }))
      ),
    gitMagicPull: (keys) =>
      gitBatchOp(
        keys,
        () => local.gitMagicPull(keys),
        async (b, paths, owner, batchId) =>
          (await b.api.git.magicPull(paths, batchId)).map((r) => ({
            ...r,
            repoPath: ownedPath(owner, r.repoPath)
          }))
      ),
    onGitBatchProgress: (cb) =>
      both(
        local.onGitBatchProgress(cb),
        eventListener('git.batch_progress', (event, owner) => {
          if (event.batchId === undefined || !runningBatches.has(event.batchId)) return
          cb({
            op: event.op,
            phase: event.phase,
            repoPath: ownedPath(owner, event.repoPath),
            repoName: event.repoName,
            done: event.done,
            total: event.total
          })
        })
      )
  }
  const prepare = api.sessionsFiles.prepare
  api.sessionsFiles.prepare = async (id, source) => {
    if (
      source.path?.startsWith('clave-owner:') &&
      parseResourceKey('file', source.path).serverId !== parseSessionKey(id).serverId
    )
      throw new Error('File belongs to another server.')
    const file = await prepare(id, source)
    if (remote(id)) attachmentSessions.set(file.path, parseSessionKey(id).sessionId)
    return file
  }
  // Strip UI attachment identities at the send boundary, without altering message text.
  const write = api.sessionsWrite
  api.sessionsWrite = (id, input) => {
    if (!(input instanceof Uint8Array) && input.type === 'user_message' && input.attachments) {
      const owner = parseSessionKey(id).serverId
      input = {
        ...input,
        attachments: input.attachments.map((file) => {
          if (isGroupAttachment(file)) {
            // A dropped group goes as a dropped tab does (PRDCT-5032): as it
            // is to this Mac's agent; to a server's, by bare ids, the group
            // and its tabs, and marked out of reach unless it is the server's.
            if (!remote(id)) return file
            const group = parseResourceKey('group', file.groupId)
            return {
              ...file,
              groupId: group.id,
              sessions: file.sessions.map((tab) => ({
                ...tab,
                sessionId: parseSessionKey(tab.sessionId).sessionId
              })),
              ...(group.serverId === owner ? {} : { reachable: false as const })
            }
          }
          if (!isFileAttachment(file)) {
            // A dropped tab. A tab of this Mac goes as it is, and so does a
            // server's tab dropped on a tab of this Mac: the agent here
            // reaches it by its key (PRDCT-4166). A server's agent knows its
            // own tabs by their bare id; any other tab still goes, by its
            // bare id and marked out of reach (the composer set `reachable`),
            // so the agent knows of it without being able to call it.
            if (!remote(id)) return file
            const tab = parseSessionKey(file.sessionId)
            return tab.serverId === owner
              ? { ...file, sessionId: tab.sessionId }
              : { ...file, sessionId: tab.sessionId, reachable: false as const }
          }
          const ref = parseResourceKey('file', file.path)
          if (ref.serverId !== owner) throw new Error('Attachment belongs to a different server.')
          return remote(id) ? { ...file, path: ref.id } : file
        })
      } as SessionInput
    }
    return write(id, input)
  }
  return api
}
