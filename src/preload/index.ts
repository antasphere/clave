import { createFleetDesktop } from './fleet-desktop'
import type * as NodeClient from '@clave/client/node'
import type { ElectronAPI } from './index.d'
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
import type { AttachmentPreview, AttachmentSource, FileAttachment } from '../shared/attachments'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { UpdaterState } from '../shared/updater-types'
import { reportFromWire, type LimitReport } from '../shared/limit-report'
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
import type {
  LaunchProfile,
  LaunchProfilePreferences,
  LauncherFamily
} from '../shared/agent-launch'
import type { GitBatchProgress } from '../shared/git-batch'
import type { GitRangeDirection } from '../shared/git-range'
import {
  SERVER_SILENT,
  type HelperPreference,
  type HelperPreferencePatch
} from '../shared/helper-preferences'
import type { MergeMethod, PullRef, ReviewEvent } from '../shared/github-pull'
import type { WritingStyleDraft, WritingStylesView } from '../shared/writing-styles'
import { NEST_SERVER_NOT_NAMED, nestAnswerError } from '../shared/nest-tools'
import { HANDOVER_SERVER_NOT_NAMED, handoverAnswerError } from '../shared/handover-tools'
import type { HandoverPlan, HandoverPreview } from '@clave/contract/handover-rules'
import type { ElevenLabsModelId, ElevenLabsVoice, IntegrationsStatus } from '../shared/elevenlabs'
import type { DecisionPreference, DecisionPreferencePatch } from '../shared/decision-preferences'
import type { TabProjects } from '@clave/contract/tab-projects-rules'
import type { DecisionFailureReason as WireReason } from '@clave/contract/decisions'
import type { WindowIdentity, Workspace, WorkspaceState } from '../shared/workspace-types'
import type {
  PluginSecretPrompt,
  ProviderChoice,
  ProviderSwitchPlan,
  RestartOverridesInput,
  SessionInfo,
  // ── Lane B (harness wave): provider connections ──
  ProviderConnection,
  ProviderConnectionAddInput,
  TabProjectsRead,
  PageStateData,
  PageVariantsData
} from './index.d'
import { createMethodRouter, type Endpoint } from '@clave/client/router'
import { dualListener, workspaceStatePick, type WorkspaceStateFold } from './dual-listener'
import { createReviewRelay, createWatchLedger } from './workspace-files-relay'
import {
  addWorkspaceOnOlderServer,
  isWorkspaceAddMissing,
  type AddWorkspaceInput,
  type AddWorkspaceResult
} from './workspace-add'
import { createViewRequestTracker } from './view-request-tracker'
import {
  IPC_SERVER_ENDPOINT,
  IPC_SERVER_ENDPOINT_NAMED,
  IPC_SERVER_EXTERNAL
} from '@clave/contract/env'
import type { ServerEvent } from '@clave/contract/events'
import type { TimelinePage } from '@clave/contract/timeline'
import type { SessionWrite } from '@clave/contract/sessions'
import type { SidebarGroup } from '@clave/contract/sidebar'
import { selectAdoptableRecords, type AdoptionScope } from '../shared/adoption-scope'
import type { SessionRecord as WireSessionRecord } from '@clave/contract/sessions'
import type { WorkAssignment, WorkChange, WorkChangeResult } from '@clave/contract/work-rules'
import type { NestResult } from '@clave/contract/nest-rules'
import type {
  LOCAL_SERVER_ID as LocalServerId,
  ServerPairingChange,
  ServerPairings
} from '@clave/contract/fleet'
import {
  MIC_GET_ACCESS_CHANNEL,
  MIC_REQUEST_ACCESS_CHANNEL,
  MIC_OPEN_SETTINGS_CHANNEL,
  MIC_OPEN_SOUND_SETTINGS_CHANNEL,
  type MicAccessState
} from '../shared/mic'
import { TRIAGE_IPC, type TriagePrepareResult, type TriageSnapshot } from '../shared/triage'
import {
  ONBOARDING_IPC,
  type OnboardingAgent,
  type InstallableAgentId,
  type OnboardingInstallResult,
  type OnboardingState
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
// Lane C of the harness wave (PRDCT-4496): the models catalogue
import type { ModelsCatalogView } from '@clave/contract/settings/models-catalog-view'
// Lane C of the harness wave (PRDCT-4496): a connection's usage line
import type { ProviderUsageLineView } from '@clave/contract/settings/provider-usage-view'
import type {
  HarnessUsageRange,
  HarnessUsageView
} from '@clave/contract/settings/harness-usage-view'

/** Creates a typed IPC event listener with cleanup function. */
function createIpcListener<T extends unknown[]>(
  channel: string,
  callback: (...args: T) => void
): () => void {
  const listener = (_event: Electron.IpcRendererEvent, ...args: T): void => callback(...args)
  ipcRenderer.on(channel, listener)
  return (): void => {
    ipcRenderer.removeListener(channel, listener)
  }
}

// One main-process subscription per renderer/session; each view owns a ref.
const sessionSubscriptionRefs = new Map<string, number>()

// ── The server client (lane A) ──
// The renderer keeps calling `electronAPI` by the same names; a method moves
// to Clave's server here, one at a time, by taking a `server` arm. Until the
// shell has started the server (main answers null) every method goes over IPC
// as before; once the server is in use, its failure reaches the caller and
// nothing falls back. Main over IPC is the ONLY source of the address: an
// address in this process's environment is somebody else's server (a Clave
// started from a Clave tab inherits the outer one's) and is never read.
// The client itself (Effect and the framework underneath) loads on the first
// routed call that finds an endpoint, never at window start: measured at about
// 700 ms of synchronous requires per window when it was a static import.
let nodeClient: Promise<typeof NodeClient> | null = null
const loadNodeClient = (): Promise<typeof NodeClient> =>
  (nodeClient ??= (async () => await import('@clave/client/node'))())

const serverRouter = createMethodRouter({
  resolve: async (): Promise<Endpoint | null> => {
    const found = (await ipcRenderer.invoke(IPC_SERVER_ENDPOINT)) as
      | (Endpoint & { mode?: ServerMode })
      | null
    // The endpoint's mode is learned here too, so the terminal pane's road
    // (below) is known by the time a session started through the server has
    // a pane: a routed call always precedes one.
    if (found?.mode) serverModeKnown = found.mode
    return found ?? null
  },
  connect: async (endpoint) => {
    // The calls leave through NODE, not the page: this preload runs with
    // Node available (`sandbox: false`), so the request client goes out
    // through `@effect/platform-node` and the push socket through `ws`
    // (`@clave/client/node`). Nothing of the window's origin travels: the
    // packaged `file://` page sends no Origin, meets no Content Security
    // Policy and no preflight, and the server's CORS rules are for browser
    // pages only (ADR 0003; the round-2 verifier of lane F watched the
    // page's own fetch be refused by its CSP, with the chat view never
    // mounting behind it). The push socket is opened by the first routed
    // subscription, not before.
    const { connectThroughNode } = await loadNodeClient()
    const backing = await connectThroughNode(endpoint, { client: 'clave-preload' })
    // Every push listener waiting for the server joins it now (below).
    queueMicrotask(() => announceServer(backing))
    return backing
  }
})

/**
 * The one "server became available" signal of this preload, for every
 * domain's push listeners (the sessions here; the sidebar joins it at its
 * lane's rebase). A window that boots before the server is up makes its
 * first calls over IPC, and the shell stops its per-window sends the moment
 * the server runs, so a listener bound early would hear nothing until its
 * next routed call: `onServerAvailable` runs `wire` at once when the backing
 * is known, else the moment it is, either because a routed call connected
 * (`connect` above announces it) or because the watch below found it, asking
 * main every two seconds. A window on IPC for good (an app whose server did
 * not start) keeps asking cheaply and hears IPC. A domain that must catch up
 * on what went by between the shell's switch and the wiring does its read in
 * its own `wire`.
 */
type Backing = import('@clave/client/router').Backing
let serverBacking: Backing | null = null
// ── Lane D (wave 3): the view requests this window received from the server:
// a repeat (the server sends a waiting request again to a peer welcomed
// meanwhile, and a reconnected socket is a new peer to it) is not run again,
// and an answer goes back through the server only for a request this window
// started (`view-request-tracker.ts`). ──
const viewRequests = createViewRequestTracker()
const serverWaiters = new Set<(backing: Backing) => void>()
let serverWatching = false
const announceServer = (backing: Backing): void => {
  if (serverBacking) return
  serverBacking = backing
  // The terminal pane's road needs the mode (below): asked now, so a pane
  // mounted after the announce already knows it.
  void serverMode()
  backing.push.connect()
  for (const wire of [...serverWaiters]) wire(backing)
  serverWaiters.clear()
}
const watchForServer = (): void => {
  if (serverBacking || serverWatching) return
  serverWatching = true
  // Main says when it names the server: ask at once rather than at the next
  // tick (PRDCT-3527). The tick stays, for a window that missed the word.
  const named = (): void => {
    if (!serverBacking) void serverRouter.backing().then((b) => b && announceServer(b), noop)
  }
  ipcRenderer.on(IPC_SERVER_ENDPOINT_NAMED, named)
  const ask = (): void => {
    void serverRouter.backing().then(
      (backing) => {
        if (backing) announceServer(backing)
        else if (!serverBacking) setTimeout(ask, 2000)
      },
      () => {
        if (!serverBacking) setTimeout(ask, 2000)
      }
    )
  }
  ask()
}
/** Run `wire` once the server is there (at once when it already is); the
 *  returned function withdraws a wait that has not fired. */
function onServerAvailable(wire: (backing: Backing) => void): () => void {
  if (serverBacking) {
    wire(serverBacking)
    return noop
  }
  serverWaiters.add(wire)
  watchForServer()
  return () => {
    serverWaiters.delete(wire)
  }
}
/**
 * What the server said it cannot do, for the page. A declared
 * `CapabilityUnavailable` (a standalone server with no terminal process
 * refusing the sessions) is caught here, at the client boundary, because the
 * page cannot read it off the rejection: an Error crossing the context bridge
 * keeps its message and loses every other property, the tag included. The
 * refusal still rejects the call; the page's notice hears it through
 * `onServerRefusal`, and hears `null` when a routed call next succeeds.
 */
type ServerRefusal = { capability: string; message: string }
const refusalListeners = new Set<(refusal: ServerRefusal | null) => void>()
let refused = false
const refusalOf = (error: unknown): ServerRefusal | null => {
  if (!error || typeof error !== 'object') return null
  const tagged = error as { _tag?: unknown; capability?: unknown; message?: unknown }
  return tagged._tag === 'CapabilityUnavailable' &&
    typeof tagged.capability === 'string' &&
    typeof tagged.message === 'string'
    ? { capability: tagged.capability, message: tagged.message }
    : null
}
const tellRefusal = (refusal: ServerRefusal | null): void => {
  for (const listener of refusalListeners) listener(refusal)
}
/** A nesting the server answered with a no (PRDCT-4997), as a plain Error
 *  whose message is the sentence, marked as a refusal (`nestAnswerError`);
 *  anything else is thrown as it came. */
const plainNestRefusal = (error: unknown): never => {
  throw nestAnswerError(error)
}
/** A handover the server answered with a no (PRDCT-5678), the same way. */
const plainHandoverRefusal = (error: unknown): never => {
  throw handoverAnswerError(error)
}
/** `serverRouter.route`, with the refusal relay around every routed call. */
const viaServer = <A extends unknown[], R>(
  route: Parameters<typeof serverRouter.route<A, R>>[0]
): ((...args: A) => Promise<R>) => {
  const routed = serverRouter.route<A, R>(route)
  return async (...args) => {
    try {
      const result = await routed(...args)
      if (refused) {
        refused = false
        tellRefusal(null)
      }
      return result
    } catch (error) {
      const refusal = refusalOf(error)
      if (refusal) {
        refused = true
        tellRefusal(refusal)
      }
      throw error
    }
  }
}
/** How long a digest call waits for the window's own server before it is
 *  told the server did not answer (PRDCT-4327): the bound the restore's
 *  top-up waits for the same server (`listServerRestoreRecords`). */
const DIGEST_SERVER_WAIT_MS = 15_000
let digestsExternal: Promise<boolean> | null = null
/** The server the window will have, or none within `ms`. */
const serverWithin = (ms: number): Promise<Backing | null> =>
  new Promise((resolve) => {
    let settled = false
    let withdraw: (() => void) | null = null
    const finish = (value: Backing | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      withdraw?.()
      resolve(value)
    }
    const timer = setTimeout(() => finish(null), ms)
    withdraw = onServerAvailable((found) => finish(found))
    if (settled) withdraw()
  })
/**
 * The digests' road (PRDCT-4327). Inside the app (in-process) as every
 * session call: main over IPC until it names its server, the server after,
 * one process and one store either way. When the window's sessions live on a
 * server of their own (separate, attached: `IPC_SERVER_EXTERNAL`, known from
 * the launch), main is never asked: main does not hold the tab's record, the
 * account list it belongs to, nor the helpers' settings. The call waits for
 * that server, DIGEST_SERVER_WAIT_MS at most, and a server that never comes
 * is a rejection the card says as "the server did not answer".
 */
/** This Mac's own server id (PRDCT-6246), typed against the contract's
 *  constant: the preload imports nothing of the contract at window start. */
const LOCAL_SERVER_ID: typeof LocalServerId = 'local'
/** A call only the server answers (PRDCT-6246): waits for it, as the digests' do. */
const viaServerOnly =
  <A extends unknown[], R>(call: (backing: Backing, ...args: A) => Promise<R>) =>
  async (...args: A): Promise<R> => {
    const backing = serverBacking ?? (await serverWithin(DIGEST_SERVER_WAIT_MS))
    if (!backing) throw new Error('The server did not answer')
    return call(backing, ...args)
  }
const viaOwnServer = <A extends unknown[], R>(route: {
  ipc: (...args: A) => Promise<R>
  server: (backing: Backing, ...args: A) => Promise<R>
}): ((...args: A) => Promise<R>) => {
  const routed = viaServer<A, R>(route)
  return async (...args) => {
    digestsExternal ??= ipcRenderer.invoke(IPC_SERVER_EXTERNAL).then(
      (external) => external === true,
      () => false
    )
    if (!(await digestsExternal)) return routed(...args)
    const backing = serverBacking ?? (await serverWithin(DIGEST_SERVER_WAIT_MS))
    if (!backing) throw new Error('The server did not answer')
    return route.server(backing, ...args)
  }
}
// The bridge's reasons are the wire's own: one added to either list and not
// the other is a type error here.
type SameReasons<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const reasonsAgree: SameReasons<TabProjectsRead['reason'], WireReason | undefined> = true
void reasonsAgree
/** The decisions' read on a server (PRDCT-5179), as the bridge types it. */
const readTabProjectsOn = async (
  { api }: Backing,
  sessionIds: string[]
): Promise<{ tabs: TabProjectsRead[] }> => {
  const { tabs } = await api.decisions.readTabProjects(sessionIds)
  return { tabs: loose<TabProjectsRead[]>(tabs) }
}
/** The wire subscriptions `sessionsSubscribe` holds on the server, per session. */
const heldSubscriptions = new Map<string, () => void>()
/** Which transport a session's subscription was taken on: it is released on
 *  the same one, whatever the router would pick now, and a stream listener
 *  stays on IPC while the subscription is IPC's. */
const subscribedVia = new Map<string, 'ipc' | 'server'>()
const noop = (): void => {}
/** One subscription on the server's push channel, held until the matching
 *  unsubscribe; the answer is the server's own `subscribed` frame, which
 *  comes once the session is ready and its listeners bound, as the IPC
 *  answer did. An unknown session is the server's refusal, thrown. */
const subscribeRoute = viaServer<[string], Session>({
  ipc: async (id) => {
    // Stamped BEFORE the round trip: a server announced while the IPC
    // subscribe is in flight would otherwise find no stamp, bind the stream
    // listener on push too, and the subscription would be held on both
    // transports for its life (the verifier's round 2).
    subscribedVia.set(id, 'ipc')
    try {
      return (await ipcRenderer.invoke('sessions:subscribe', id)) as Session
    } catch (error) {
      if (subscribedVia.get(id) === 'ipc') subscribedVia.delete(id)
      throw error
    }
  },
  server: async ({ push }, id) => {
    push.connect()
    heldSubscriptions.get(id)?.()
    const release = push.subscribe(id, noop)
    heldSubscriptions.set(id, release)
    try {
      const session = (await push.subscribed(id)) as Session
      subscribedVia.set(id, 'server')
      return session
    } catch (error) {
      release()
      heldSubscriptions.delete(id)
      throw error
    }
  }
})
/** A subscription is released on the transport it was taken on; one taken
 *  over IPC and released over the server would leak in main and double every
 *  frame of a later subscription (round 1 of the verifier). */
const unsubscribeRoute = async (id: string): Promise<void> => {
  const via = subscribedVia.get(id)
  subscribedVia.delete(id)
  if (via === 'server') {
    heldSubscriptions.get(id)?.()
    heldSubscriptions.delete(id)
    return
  }
  await ipcRenderer.invoke('sessions:unsubscribe', id)
}
/** A session's subscription, taken again: on the transport it is already
 *  on, else on whatever the router picks. */
const subscribeAgain = (id: string): Promise<Session> =>
  subscribedVia.get(id) === 'ipc'
    ? (ipcRenderer.invoke('sessions:subscribe', id) as Promise<Session>)
    : subscribeRoute(id)
/** The window's own key: the server lists sessions per window the way
 *  `sessions:list` answers for the asking window. */
const windowKey = (): Promise<string | null> =>
  ipcRenderer
    .invoke('window:identity')
    .then((identity: WindowIdentity | null) => identity?.windowKey ?? null)

// ── The sidebar's road (lane C) ──
// Which transport the sidebar takes is the shell's decision, not a failure's:
// `server` when the server runs inside the app (the same instance main
// holds), `shell` when the app is attached to a server elsewhere, which has
// no windows to host. Null until the boot has decided; asked again on each
// call until it answers, and every call before that goes over IPC, which
// lands on the same instance either way. Once `server`, a server failure
// reaches the caller: nothing here falls back on an error.
type SidebarTransport = 'server' | 'shell'
let sidebarTransportKnown: SidebarTransport | null = null
const sidebarTransport = async (): Promise<SidebarTransport | null> => {
  if (sidebarTransportKnown) return sidebarTransportKnown
  const answer = (await ipcRenderer.invoke('sidebar:transport')) as SidebarTransport | null
  if (answer) sidebarTransportKnown = answer
  return answer
}
const viaSidebar = <A extends unknown[], R>(route: {
  ipc: (...args: A) => Promise<R>
  server: (backing: Backing, ...args: A) => Promise<R>
}): ((...args: A) => Promise<R>) => {
  // The server's road goes through `viaServer` and its refusal relay; the
  // IPC road never enters the relay, since nothing of it reached the server
  // and a sidebar edit must not take down a notice the sessions put up.
  const routed = viaServer<A, R>({ ipc: route.ipc, server: route.server })
  return async (...args) =>
    (await sidebarTransport()) === 'server' ? routed(...args) : route.ipc(...args)
}
/** The persisted key of a window named by its id, from the live list. */
const keyOfWindow = async (windowId: number): Promise<string | null> => {
  const list = (await ipcRenderer.invoke('window:list')) as WindowIdentity[]
  return list.find((w) => w.windowId === windowId)?.windowKey ?? null
}
// What the window hears about its sidebar: the shell sends every change over
// IPC while the sidebar's road is IPC; once it is the server, the push
// channel carries it (`sidebar.layout_changed` events) and the shell sends
// nothing, so a change is heard once. The push listener is wired on the
// first routed sidebar call, so the client is never loaded for it alone.
type SidebarLayoutSnapshot = {
  readonly windowKey: string
  readonly revision: number
  readonly groups: ReadonlyArray<unknown>
  readonly displayOrder: ReadonlyArray<string>
}
type SidebarLayoutChanged = {
  _tag: 'sidebar.layout_changed'
  layout: SidebarLayoutSnapshot
  /** Who made the change, as the server says it; absent on the catch-up read
   *  below, which recovers a change whose cause nobody heard (PRDCT-3428). */
  cause?: string
}
type SidebarSaveResult =
  | { ok: true; layout: SidebarLayoutSnapshot }
  | { ok: false; reason: 'no-window' }
  | { ok: false; reason: 'conflict'; current: SidebarLayoutSnapshot }
type MoveResult = {
  readonly moved: ReadonlyArray<string>
  readonly refused: ReadonlyArray<{
    readonly sessionId: string
    readonly reason: 'not-live' | 'not-tmux' | 'same-window'
  }>
}
const sidebarListeners = new Set<(event: SidebarLayoutChanged) => void>()
let sidebarPushWired: Backing | null = null
const listenToSidebarPush = (backing: Backing): void => {
  if (sidebarPushWired === backing) return
  sidebarPushWired = backing
  backing.push.onEvent((envelope) => {
    const event = envelope.event as { _tag: string }
    if (event._tag !== 'sidebar.layout_changed') return
    for (const listener of [...sidebarListeners]) listener(event as SidebarLayoutChanged)
  })
  backing.push.connect()
  // The catch-up: between the moment the shell's road became the server's
  // (its IPC mirror stops) and this wiring, a change may have gone by with
  // nobody to hear it. The layout is read once the socket is WELCOMED (the
  // hub sends events to welcomed peers only, so a read before the welcome
  // would leave a write between the two unheard) and handed to the
  // listeners as a change; one at or below the revision the window knows
  // is dropped by the store, so the read costs nothing when nothing moved.
  // It carries NO cause: what went by unheard may have been a move or a
  // closing window's hand-over, and a cause invented here ('command', the
  // one that selects) made the window take a running record in and select
  // it, the one thing the rule forbids for those changes (PRDCT-3428, lane
  // D's round-5 F9). Without a cause the store takes in and selects nowhere.
  void Promise.all([windowKey(), backing.push.whenOpen()]).then(
    async ([key]) => {
      if (!key) return
      try {
        const layout = await backing.api.sidebar.getLayout(key)
        const event: SidebarLayoutChanged = { _tag: 'sidebar.layout_changed', layout }
        for (const listener of [...sidebarListeners]) listener(event)
      } catch {
        // The next change arrives on the push channel; the next call tells the caller.
      }
    },
    () => {
      // The socket gave up (a refused token, a closed client): nothing to catch up on.
    }
  )
}
/** The sidebar's wire on lane A's shared signal (`onServerAvailable`): at
 *  once when the backing is known, else when it becomes known, so a window
 *  that booted before the server was up hears the sidebar the moment the
 *  server answers (with the catch-up read above). On the IPC road for good
 *  (attached mode) nothing is wired: the shell mirrors every change over
 *  IPC, and a push socket to a server that holds no layout would only read
 *  nothing from it. */
const wireSidebarPush = (backing: Backing): void => {
  void sidebarTransport().then((road) => {
    if (road === 'server') listenToSidebarPush(backing)
  })
}

/**
 * A listener on both transports. The IPC channel is bound at once, the push
 * subscription once the server is available (`onServerAvailable`, at once or
 * later); a window the server has not reached hears IPC, a window on the
 * server hears the push channel, and main sends on one or the other, never
 * both (`src/main/server/session-events.ts`). `unless` keeps a stream
 * listener off the push channel while the session's subscription was taken
 * over IPC: main serves that subscription over IPC until it is released, and
 * binding push beside it would deliver every frame twice.
 */
function onBothTransports(
  ipcOff: () => void,
  bind: (push: import('@clave/client').PushClient) => () => void,
  unless: () => boolean = () => false
): () => void {
  let pushOff: (() => void) | null = null
  let gone = false
  const withdraw = onServerAvailable((backing) => {
    if (gone || unless()) return
    pushOff = bind(backing.push)
  })
  return () => {
    gone = true
    withdraw()
    ipcOff()
    pushOff?.()
  }
}
// ── The terminal pane's road (lane C of wave 3) ──
// A terminal's start, its resizes and its bytes go over IPC inside the app,
// where the bytes are ordered and cost nothing, and to the server only when
// the app is ATTACHED to one, whose terminals run in that process (the shell
// of an attached app has none to write to). The mode is the endpoint's own
// word (`mode`, `src/main/server/endpoint.ts`), asked of main once it names
// one. The bytes keep their order over HTTP by chaining per session; the
// pane's listeners hear the bytes and the exit over IPC as always and, when
// attached, off the push channel's `pty` frames and exit instead, never both.
type ServerMode = 'in-process' | 'attached'
let serverModeKnown: ServerMode | null = null
const serverMode = async (): Promise<ServerMode | null> => {
  if (serverModeKnown) return serverModeKnown
  const found = (await ipcRenderer.invoke(IPC_SERVER_ENDPOINT)) as { mode?: ServerMode } | null
  if (found?.mode) serverModeKnown = found.mode
  return found?.mode ?? null
}
// A window whose sessions are on a server of their own loads the client it
// will reach it with while the server starts, rather than after: the import
// is about 400 ms of synchronous requires, which the launch's restore paid
// after the server had answered (PRDCT-3527). Inside the app it is not
// loaded at all, as before.
void Promise.resolve()
  .then(() => ipcRenderer.invoke(IPC_SERVER_EXTERNAL))
  .then(
    (external) => {
      if (external === true) setTimeout(() => void loadNodeClient().catch(noop), 0)
    },
    () => {}
  )
// The mode is asked for as the window starts and again whenever the server
// is announced, so by the time a terminal pane exists it is known: inside
// the app the pane's calls then stay SYNCHRONOUS sends, as they always were
// (a write that waited on a promise first reordered against the pane's
// own start and resize), and only an app known to be attached takes the
// server road.
void serverMode()
const terminalChains = new Map<string, Promise<void>>()
/**
 * Where this Mac's helpers run (PRDCT-4330): on the server process behind the
 * window when there is one (the separate child or an attached daemon, set at
 * boot: `IPC_SERVER_EXTERNAL`), which owns the helpers' preference and the
 * accounts; in main only when the server runs inside it (the in-process
 * server has no git service, so `viaServer` would not do). With a server of
 * its own that cannot be reached, the call is refused rather than run in
 * main, which keeps no preference.
 */
let serverExternal: Promise<boolean> | null = null
const viaHelperHost =
  <A extends unknown[], R>(route: {
    ipc: (...args: A) => Promise<R>
    server: (backing: Backing, ...args: A) => Promise<R>
  }) =>
  async (...args: A): Promise<R> => {
    serverExternal ??= Promise.resolve(ipcRenderer.invoke(IPC_SERVER_EXTERNAL)).then(
      (external) => external === true,
      () => {
        serverExternal = null
        return false
      }
    )
    if (!(await serverExternal)) return route.ipc(...args)
    // A server that cannot be reached is said in plain words, no address;
    // its own refusal ("Switched off …") passes through.
    const backing = await serverRouter.backing().catch(() => null)
    if (!backing) throw new Error(SERVER_SILENT)
    try {
      return await route.server(backing, ...args)
    } catch (error) {
      const tag = (error as { _tag?: unknown } | null)?._tag
      if (tag === 'ServerUnreachable' || tag === 'ServerRefused') throw new Error(SERVER_SILENT)
      throw error
    }
  }
const viaAttachedServer =
  <A extends unknown[]>(route: {
    ipc: (...args: A) => void
    server: (backing: Backing, ...args: A) => Promise<void>
  }) =>
  async (...args: A): Promise<void> => {
    if (serverModeKnown !== 'attached') {
      route.ipc(...args)
      if (!serverModeKnown) void serverMode()
      return
    }
    const backing = await serverRouter.backing()
    if (!backing) throw new Error('The app is attached to a server it cannot reach')
    const id = String(args[0])
    const next = (terminalChains.get(id) ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => route.server(backing, ...args))
    terminalChains.set(id, next)
    try {
      await next
    } finally {
      if (terminalChains.get(id) === next) terminalChains.delete(id)
    }
  }

/** The kill itself, on the host's road (IPC in-process, the server attached). */
const killSessionOnHost = viaServer<[string], void>({
  ipc: (id) => ipcRenderer.invoke('pty:kill', id),
  server: ({ api }, id) => api.sessions.stop(id)
})

/** A closing tab's launch into the ledger while its record is still there
 *  (PRDCT-4236): the bridge's `historyRestamp`, and the first step of its
 *  `killSession`. */
const historyRestamp = (sessionId: string): Promise<void> =>
  ipcRenderer.invoke('history:restamp', sessionId)

// ── The session records' road (wave 4, lane C) ──
// Inside the app the records are main's, and IPC lands on the one instance
// that applies the window's selection rule itself. Attached, the records are
// the standalone server's: the preload reads the whole listing off it and
// applies the rule here (`shared/adoption-scope.ts`), from the scope main
// answers over IPC. A read by id skips the rule: the re-home path asks for
// exactly those records whatever their window.
// The records a window brings back. The BOOT read (no ids) goes over IPC
// always, the fast road, so the restore never delays the rest of the boot;
// attached, IPC answers main's own empty folder and the window's own sessions
// come back through the deferred top-up (`listServerRestoreRecords`), after
// persistence is on, so an app that opens a file or a tab in the first
// seconds is never clobbered by a late restore (PRDCT-3376). A read BY IDS is
// the re-home path (post-boot): attached it must reach the server, which owns
// a moved session's record.

async function listSessionRecords(filter?: { ids?: string[] }): Promise<WireSessionRecord[]> {
  if (filter && Array.isArray(filter.ids) && (await serverMode()) === 'attached') {
    const backing = await serverRouter.backing()
    if (backing) return [...(await backing.api.sessions.listAdoptable(filter.ids))]
  }
  return ipcRenderer.invoke('records:list-adoptable', filter) as Promise<WireSessionRecord[]>
}

/** The server's adoptable records for the attached restore top-up, with this
 *  window's selection rule applied (`shared/adoption-scope.ts`); empty
 *  in-process, where the boot's IPC read already holds main's own. It runs
 *  AFTER the boot (persistence already on), so it WAITS, boundedly, for the
 *  server to be named and reachable: a window whose renderer finished booting
 *  before main published the endpoint must still restore its sessions, not
 *  silently show none (round-3 verifier R-F1). The wait is off the boot
 *  critical path, so it cannot delay the boot or clobber an early action; a
 *  server that never comes answers [] rather than hanging. */
async function listServerRestoreRecords(): Promise<WireSessionRecord[]> {
  const deadline = Date.now() + 15_000
  let mode = await serverMode()
  // Asked again every 150 ms, and at once when main names the server.
  let wake: () => void = noop
  const named = (): void => wake()
  ipcRenderer.on(IPC_SERVER_ENDPOINT_NAMED, named)
  try {
    while (mode === null && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 150)
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
      mode = await serverMode()
    }
  } finally {
    ipcRenderer.removeListener(IPC_SERVER_ENDPOINT_NAMED, named)
  }
  if (mode !== 'attached') return []
  // Ride the server's own arrival (`onServerAvailable`: at once when a backing
  // is known, else when a routed call or the watch connects one), and never
  // force the connect from here. A connect made at the boot mark fires every
  // listener's catch-up over the state the window has just loaded (the pins
  // the switcher reads), which is how this top-up once made switcher-collapse
  // red attached while bare dev stayed green; the watch connects on its own
  // tick for every window, this read simply waits for it, boundedly.
  const backing = await new Promise<Backing | null>((resolve) => {
    let settled = false
    // `onServerAvailable` runs the wire SYNCHRONOUSLY when a backing is already
    // known, i.e. before `withdraw` below is assigned: declared first, called
    // optionally, so that path neither throws nor withdraws anything.
    let withdraw: (() => void) | null = null
    const finish = (value: Backing | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      withdraw?.()
      resolve(value)
    }
    const timer = setTimeout(() => finish(null), Math.max(0, deadline - Date.now()))
    withdraw = onServerAvailable((found) => finish(found))
    if (settled) withdraw()
  })
  if (!backing) return []
  const scope = (await ipcRenderer.invoke('records:adoption-scope')) as AdoptionScope | null
  const all = [...(await backing.api.sessions.listAdoptable())]
  return scope ? selectAdoptableRecords(all, scope) : []
}

/** Whether the boot's records read (`listSessionRecords` with no ids, over
 *  IPC) is EVERY adoptable record, or the server's come after it. Inside the
 *  app it is: main's listing is the whole folder. Attached it is not: main's
 *  folder is empty and the window's sessions come back through the top-up
 *  above; and while main has named no server yet the answer is not known, so
 *  the boot is told "not complete" and the top-up's bounded wait settles it.
 *  The boot's layout merge reads this to keep the saved layout's own session
 *  ids as survivors until the top-up has said which exist (PRDCT-3432: an
 *  attached quit flattened every group whose members the server runs). */
async function bootRecordsComplete(): Promise<boolean> {
  return (await serverMode()) === 'in-process'
}

async function discardSessionRecord(key: string): Promise<void> {
  if ((await serverMode()) === 'attached') {
    const backing = await serverRouter.backing()
    if (backing) {
      await backing.api.sessions.discardRecord(key)
      return
    }
  }
  await ipcRenderer.invoke('records:discard', key)
}

/** The IPC listener always; the push binding only once the server is there
 *  AND the app is attached to it. */
function onAttachedPush(
  ipcOff: () => void,
  bind: (push: import('@clave/client').PushClient) => () => void
): () => void {
  let pushOff: (() => void) | null = null
  let gone = false
  const withdraw = onServerAvailable((backing) => {
    void serverMode().then((mode) => {
      if (gone || mode !== 'attached') return
      pushOff = bind(backing.push)
    })
  })
  return () => {
    gone = true
    withdraw()
    ipcOff()
    pushOff?.()
  }
}
/** A server event of one tag, whatever it is about, bound once the server is
 *  there (wave 4, lane D: the facts the served agent tools publish). */
function onServerEventOf<E extends ServerEvent['_tag']>(
  tag: E,
  callback: (event: Extract<ServerEvent, { _tag: E }>) => void
): () => void {
  let off: (() => void) | null = null
  const withdraw = onServerAvailable((backing) => {
    off = backing.push.onEvent((envelope) => {
      if (envelope.event._tag === tag) callback(envelope.event as Extract<ServerEvent, { _tag: E }>)
    })
  })
  return () => {
    withdraw()
    off?.()
  }
}
// ── Wave 5, lane C: the plugins' roads (PRDCT-3433) ──
/** Which session each view lease this window took is on: the lease answer
 *  names it, and the view's event listener reads the session's own stream. */
const leaseSessions = new Map<string, string>()
/** The server's plugin events the shell cannot hear itself when the server
 *  runs apart from the app: a plugin's notification, which the shell shows,
 *  and a change of the plugins, on which the shell releases the pages of a
 *  plugin no longer active. Every window relays them; the shell acts on each
 *  once, by the event's id. Bound beside the view-request tracker in
 *  `onMcpCommand`, which every window binds at load and releases with it,
 *  rather than at module load: a waiter of its own would be one more push
 *  binding than the window's own listeners account for. */
const relayPluginEvents = (push: import('@clave/client').PushClient): (() => void) => {
  // Never throws: a test's partial push client has no `onEvent`.
  if (typeof push.onEvent !== 'function') return noop
  return push.onEvent((envelope) => {
    const event = envelope.event
    if (event._tag === 'plugins.notified')
      void ipcRenderer
        .invoke('plugins:show-notification', envelope.id, event.name, event.title, event.body)
        .catch(() => undefined)
    else if (event._tag === 'plugins.changed')
      void ipcRenderer.invoke('plugins:changed-heard', envelope.id).catch(() => undefined)
  })
}

/** A server event about one session, on the push channel. */
function onSessionEvent<E extends ServerEvent['_tag']>(
  push: import('@clave/client').PushClient,
  tag: E,
  sessionId: string,
  callback: (event: Extract<ServerEvent, { _tag: E }>) => void
): () => void {
  return push.onEvent((envelope) => {
    const event = envelope.event
    if (event._tag === tag && 'id' in event && event.id === sessionId)
      callback(event as Extract<ServerEvent, { _tag: E }>)
  })
}

/**
 * A server-event listener (lane D of wave 2, every family since): main fans
 * a settings change out on BOTH transports from the one source
 * (`src/main/settings/source.ts`: the IPC handlers and the server's events
 * bridge), and the window hears exactly one of them, IPC while the push
 * socket is not open and the push channel while it is (`dual-listener.ts`
 * beside this file, tested there). This differs from `onBothTransports`
 * above on purpose: there main picks the transport, here the window does,
 * so a window whose first call came before the server was up still hears
 * every change, and a reconnection loses none. `pick` turns the event into
 * what the callback has always received; `undefined` drops it (a window's
 * own echo).
 *
 * The push side binds when the server IS there, not when the listener is
 * bound (wave 4, lane B, PRDCT-3295): a window that boots before main names
 * the server binds these at start, the router answers "no backing" then,
 * and a one-shot ask left every listener on IPC for good; attached, main's
 * IPC fan-out is main's own managers, so that window never heard the
 * server's settings change (wave 3's lane A met it first on the `.clave`
 * watch, round 5 of its verifier, on the real app). `onServerAvailable` is
 * the preload's own signal for exactly this, the one the sessions' listeners
 * wait on, and its withdraw is the listener's unsubscribe. `catchUp` reads
 * the family's read model off the server at the welcome, so a window whose
 * state came from main over IPC lands on the server's.
 */
function viaServerEvent<E extends ServerEvent['_tag'], T>(
  channel: string,
  tag: E,
  pick: (event: Extract<ServerEvent, { _tag: E }>) => T | undefined,
  catchUp?: (api: Backing['api']) => Promise<ReadonlyArray<T>>
): (callback: (value: T) => void) => () => void {
  return dualListener<E, T>({
    bindIpc: (callback) => createIpcListener<[T]>(channel, callback),
    onPush: (ready) => onServerAvailable((backing) => ready(backing.push)),
    tag,
    pick,
    ...(catchUp && {
      catchUp: () =>
        serverBacking ? catchUp(serverBacking.api) : Promise.reject(new Error('no server'))
    })
  })
}

/** The relay address has no road but the server (issue #407). */
const noRelayYet = (): Promise<never> =>
  Promise.reject(new Error('This window has not reached its Clave server yet.'))

/** The contract's answers are readonly through and through; the renderer's
 *  types are not. Same shape (the contract was written from them). */
const loose = <T>(value: unknown): T => value as T

/** A usage snapshot as the usage listeners' catch-up delivers it: one read
 *  per account, the cached ERRORS left out, the rule of the renderer's own
 *  prime (`store/usage-store.ts`): a window taking the server's error would
 *  sit on it for the freshness window (round 1 of the lane's verifier). */
const usageCatchUp = (
  snapshot: Record<string, unknown>
): Array<{ accountId: string; result: unknown }> =>
  Object.entries(snapshot)
    .filter(([, result]) => !(typeof result === 'object' && result !== null && 'error' in result))
    .map(([accountId, result]) => ({ accountId, result }))

/** The sign-in's answer as the server (or main, before it) gives it: the
 *  status and the handoff. Routed like every settings call; the method on
 *  the bridge splits it so the handoff never reaches the page. */
type AntasphereSignInAnswer = {
  status: unknown
  handoff: { url: string; generation: number } | null
}
const antasphereSignIn = viaServer<[], AntasphereSignInAnswer>({
  ipc: () => ipcRenderer.invoke('antasphere-account:sign-in'),
  server: ({ api }) => api.settings.antasphere.signIn().then(loose<AntasphereSignInAnswer>)
})
/** Whether the handoff is still the one issued for the login in flight,
 *  asked of the manager that issued it right before the browser opens: a
 *  cancel, a sign-out or a new login since the sign-in's answer, and the
 *  link opens nothing. A read, never a start. A server that cannot answer
 *  (gone, refusing) is a no: the browser never opens on a guess. */
const antasphereConfirmHandoff = viaServer<[{ url: string; generation: number }], boolean>({
  ipc: (handoff) => ipcRenderer.invoke('antasphere-account:confirm-handoff', handoff),
  server: ({ api }, handoff) => api.settings.antasphere.confirmHandoff(handoff)
})
/**
 * This preload's own order of the account's operations, the guard between
 * the confirmation and the open. The server's confirmation is a read of the
 * manager's state when it answered; its reply can be delayed, and a cancel,
 * a sign-out or a newer sign-in can finish here before an older `true`
 * lands. So a sign-in takes a number when it starts, each of those bumps
 * the number synchronously, before anything is awaited, and the sign-in
 * checks its number after every await and once more right before the open:
 * behind, it opens nothing and answers the status it was given (the page's
 * store drops a stale answer in its turn). A status heard from the server
 * saying the login is no longer in flight (another window cancelled, the
 * browser came back, a sign-out elsewhere) bumps it too; the start's own
 * `signing-in` push does not, since that is the flow being opened.
 *
 * The boundary, stated plainly: the confirmation and the OS opening the
 * browser are two steps, not one transaction. What this guard closes is
 * everything this preload hears before it hands the URL to main; a cancel
 * on the server in the microseconds after that still lands on the manager's
 * callback check (a stale state opens nothing there), not on the browser.
 */
const antasphereCancel = viaServer<[], unknown>({
  ipc: () => ipcRenderer.invoke('antasphere-account:cancel'),
  server: ({ api }) => api.settings.antasphere.cancel()
})
const antasphereSignOut = viaServer<[], unknown>({
  ipc: () => ipcRenderer.invoke('antasphere-account:sign-out'),
  server: ({ api }) => api.settings.antasphere.signOut()
})
const antasphereChanged = viaServerEvent(
  'antasphere-account:changed',
  'accounts.antasphere_changed',
  (event) => event.status as unknown,
  // A server that holds no Antasphere account refuses the read; nothing is delivered.
  async (api) => [await api.settings.antasphere.status()]
)
let accountOp = 0
const nextAccountOp = (): number => ++accountOp
const onAccountStatus = (status: unknown): void => {
  const phase = (status as { phase?: unknown } | null)?.phase
  if (phase !== 'signing-in') nextAccountOp()
}
const profiles = loose<LaunchProfilePreferences>
type UsageRead = typeof import('@clave/contract/settings').UsageReadView.Type
type PiUsageTotals = typeof import('@clave/contract/settings').PiUsageTotalsView.Type
type RegistryWriteResult =
  typeof import('@clave/contract/settings').UpdateWorkspaceRegistry.success.Type
type PinsWriteResult = typeof import('@clave/contract/settings').UpdateWorkspacePins.success.Type

// ── The workspace files (wave 3, lane A): the review round trip and the watches ──
// A `.clave` read that goes through the server may need a review; the server
// publishes it on the push channel with the requestId this window sent, and
// the relay below shows the SHELL's dialog (over IPC, Electron's own) and
// answers the server. The listener joins the push channel the moment the
// server is known, before any read goes out (the read itself also waits for
// the welcome). The watches a window holds move to the server with it.
type ClaveFileReadResult = import('../preload/index.d').ClaveFileReadResult
type ClaveFileWriteData = import('../preload/index.d').ClaveFileWriteData
type ReviewNeeded = Extract<ServerEvent, { _tag: 'workspace_files.review_needed' }>
let answerReviewOn: Backing | null = null
const workspaceFilesRelay = createReviewRelay({
  showDialog: (review: ReviewNeeded) =>
    ipcRenderer.invoke('clave:review-dialog', {
      path: review.path,
      folder: review.folder,
      autoCommands: [...review.autoCommands],
      prompts: [...review.prompts],
      dangerous: review.dangerous,
      ...(review.routines ? { routines: [...review.routines] } : {}),
      ...(review.pages ? { pages: [...review.pages] } : {})
    }) as Promise<{ response: 0 | 1 | 2; checkboxChecked: boolean }>,
  answer: (reviewId, answer) => {
    if (!answerReviewOn) return Promise.reject(new Error('no server to answer the review on'))
    return answerReviewOn.api.workspaceFiles.answerReview(reviewId, answer)
  }
})
// This window names itself as the HOLDER of its watches, one name per road:
// in the shipped app the two roads reach the one instance main holds, and a
// watch handed from IPC to the server must be released on the IPC name and
// kept on the server's, or the hand-over would close the watcher (round 1
// of the lane's verifier). Two windows on one file are two holders.
const windowHolder = crypto.randomUUID()
const workspaceFileWatches = createWatchLedger({
  ipc: {
    watch: (p) => ipcRenderer.invoke('clave:watch-file', p, `ipc:${windowHolder}`) as Promise<void>,
    unwatch: (p) =>
      ipcRenderer.invoke('clave:unwatch-file', p, `ipc:${windowHolder}`) as Promise<void>
  },
  server: {
    watch: async (p) => {
      const backing = await serverRouter.backing()
      if (!backing) throw new Error('no server to watch on')
      await backing.api.workspaceFiles.watch(p, `server:${windowHolder}`)
    },
    unwatch: async (p) => {
      const backing = await serverRouter.backing()
      if (!backing) throw new Error('no server to unwatch on')
      await backing.api.workspaceFiles.unwatch(p, `server:${windowHolder}`)
    }
  }
})
/** The push welcome, or a failure after fifteen seconds: a socket stuck
 *  reconnecting must fail a read the way the HTTP road fails, not hang it. */
const PUSH_OPEN_DEADLINE_MS = 15_000
const pushOpenOrFail = (push: import('@clave/client').PushClient): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('The server’s push channel did not open in time.')),
      PUSH_OPEN_DEADLINE_MS
    )
    push.whenOpen().then(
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
/** Join the server for the workspace files: the review listener on the push
 *  channel, the answer road, the watches moved. Wired on the first routed
 *  read (which also waits for the welcome) or on the first watch, never at
 *  window start, so the client is never loaded for it alone. */
let workspaceFilesWired: Backing | null = null
const wireWorkspaceFiles = (backing: Backing): void => {
  if (workspaceFilesWired === backing) return
  workspaceFilesWired = backing
  answerReviewOn = backing
  backing.push.onEvent(workspaceFilesRelay.onEvent)
  backing.push.connect()
  void workspaceFileWatches.moveToServer()
}
let workspaceFilesWaiting = false
const watchWorkspaceFilesServer = (): void => {
  if (workspaceFilesWaiting) return
  workspaceFilesWaiting = true
  onServerAvailable(wireWorkspaceFiles)
}

/** The same record write on main's copy of the records, BEFORE the
 *  server's: the window's boot lists the records to bring back from main's
 *  folder (PRDCT-3530), so a field kept on the server's record alone came
 *  back stale after a quit (wave 6, lane A), and a server that is down must
 *  not cost main's copy the write IPC always made (round 4 of the lane's
 *  verifier). Main writes only a record it has; its refusal is swallowed, the
 *  server's write still runs and the caller hears the server's answer. */
const alsoMain = async (channel: string, ...args: unknown[]): Promise<void> => {
  try {
    await ipcRenderer.invoke(channel, ...args)
  } catch {
    // Main's copy is the boot's fallback source; the server's record stands.
  }
}

const electronAPI = {
  // ── The server (lane A): what it refused, for the page's notice ──
  onServerRefusal: (callback: (refusal: ServerRefusal | null) => void): (() => void) => {
    refusalListeners.add(callback)
    return () => {
      refusalListeners.delete(callback)
    }
  },
  // ── Wave 6, lane A: the window's server connection, opened or back (PRDCT-3526) ──
  // Heard when the server becomes available to this window and at every
  // welcome of its push channel after that (a reconnection included): the
  // moment a read that was lost while the server was busy or gone is worth
  // asking again. A window on IPC for good never hears it.
  onServerConnected: (callback: () => void): (() => void) => {
    let off: () => void = noop
    let gone = false
    const withdraw = onServerAvailable((backing) => {
      if (gone) return
      off = backing.push.onStatus((status) => {
        if (status === 'open') callback()
      })
      if (backing.push.status === 'open') callback()
    })
    return () => {
      gone = true
      withdraw()
      off()
    }
  },
  // Which tab opened which, as main keeps it (PRDCT-4193): main's own, never
  // the server's, since it holds the opens this Mac made on other servers.
  lineageParents: (): Promise<Record<string, string>> => ipcRenderer.invoke('lineage:parents'),
  // ── Sessions (lane A): every call goes to the server once main names it ──
  sessionsList: viaServer<[], Session[]>({
    ipc: () => ipcRenderer.invoke('sessions:list'),
    server: async ({ api }) => {
      const key = await windowKey()
      return key ? [...(await api.sessions.list(key))] : []
    }
  }),
  sessionsSubscribe: async (id: string): Promise<Session> => {
    sessionSubscriptionRefs.set(id, (sessionSubscriptionRefs.get(id) ?? 0) + 1)
    try {
      return await subscribeAgain(id)
    } catch (error) {
      const refs = (sessionSubscriptionRefs.get(id) ?? 1) - 1
      if (refs > 0) sessionSubscriptionRefs.set(id, refs)
      else sessionSubscriptionRefs.delete(id)
      throw error
    }
  },
  sessionsUnsubscribe: (id: string): Promise<void> => {
    const refs = sessionSubscriptionRefs.get(id) ?? 0
    if (refs > 1) {
      sessionSubscriptionRefs.set(id, refs - 1)
      return Promise.resolve()
    }
    sessionSubscriptionRefs.delete(id)
    return unsubscribeRoute(id)
  },
  sessionsWrite: viaServer<[string, Uint8Array | SessionInput], void>({
    ipc: (id, input) => ipcRenderer.invoke('sessions:write', id, input),
    server: ({ api }, id, input) =>
      api.sessions.write(
        id,
        input instanceof Uint8Array ? { type: 'bytes', data: input } : (input as SessionWrite)
      )
  }),
  sessionsSetView: viaServer<[string, string | null], Session>({
    ipc: (id, viewId) => ipcRenderer.invoke('sessions:set-view', id, viewId),
    server: ({ api }, id, viewId) => api.sessions.setView(id, viewId) as Promise<Session>
  }),
  sessionsModels: viaServer<[string], ModelOption[]>({
    ipc: (id) => ipcRenderer.invoke('sessions:models', id),
    server: async ({ api }, id) => [...(await api.sessions.models(id))] as ModelOption[]
  }),
  // ── PRDCT-4300: provider then model, and the conversation moves. These
  // run on this Mac over IPC whatever server holds the sessions: the CLIs,
  // the transcripts and the account homes are here. ──
  adaptersList: (): Promise<ProviderChoice[]> => ipcRenderer.invoke('adapters:list'),
  adaptersModels: (adapterId: string, cwd: string): Promise<ModelOption[]> =>
    ipcRenderer.invoke('adapters:models', adapterId, cwd),
  providerSwitchPlan: (sessionId: string, adapterId: string): Promise<ProviderSwitchPlan> =>
    ipcRenderer.invoke('provider-switch:plan', sessionId, adapterId),
  providerSwitchConvert: (
    sessionId: string,
    target: { codexAccountId?: string; model?: string }
  ): Promise<{ ok: true; threadId: string } | { ok: false; reason: string }> =>
    ipcRenderer.invoke('provider-switch:convert', sessionId, target),
  providerSwitchHandoff: (
    sessionId: string,
    tape: string
  ): Promise<{ path: string; diffStat: string | null }> =>
    ipcRenderer.invoke('provider-switch:handoff', sessionId, tape),
  sessionsCommands: viaServer<[string], CommandOption[]>({
    ipc: (id) => ipcRenderer.invoke('sessions:commands', id),
    server: async ({ api }, id) => [...(await api.sessions.commands(id))] as CommandOption[]
  }),
  sessionsControl: viaServer<[string, SessionControl], Record<string, unknown>>({
    ipc: (id, request) => ipcRenderer.invoke('sessions:control', id, request),
    server: ({ api }, id, request) =>
      api.sessions.control(id, request) as Promise<Record<string, unknown>>
  }),
  sessionsCapabilities: viaServer<[string], { images: boolean }>({
    ipc: (id) => ipcRenderer.invoke('sessions:capabilities', id),
    server: ({ api }, id) => api.sessions.capabilities(id)
  }),
  sessionsHistory: viaServer<[string, number?, number?], HistoryPage>({
    ipc: (id, before, limit) => ipcRenderer.invoke('sessions:history', id, before, limit),
    server: ({ api }, id, before, limit) =>
      api.sessions.history(id, before, limit) as Promise<HistoryPage>
  }),
  sessionsTimeline: viaServer<[string, number?, number?], TimelinePage | null>({
    ipc: (id, before, limit) => ipcRenderer.invoke('sessions:timeline', id, before, limit),
    server: ({ api }, id, before, limit) => api.sessions.timeline(id, before, limit)
  }),
  // The composer's files: prepared into a session's attachment records here,
  // read again in main when the message is sent.
  sessionsFiles: {
    prepare: (sessionId: string, source: AttachmentSource): Promise<FileAttachment> =>
      ipcRenderer.invoke('sessions:files', { type: 'prepare', sessionId, source }),
    pick: (): Promise<string[]> => ipcRenderer.invoke('sessions:files', { type: 'pick' }),
    preview: (file: FileAttachment): Promise<AttachmentPreview> =>
      ipcRenderer.invoke('sessions:files', { type: 'preview', file }),
    open: (file: FileAttachment): Promise<void> =>
      ipcRenderer.invoke('sessions:files', { type: 'open', file })
  },
  onSessionStream: (id: string, callback: (stream: SessionStream) => void) =>
    onBothTransports(
      createIpcListener(`sessions:stream:${id}`, callback),
      (push) => push.subscribe(id, callback as (stream: unknown) => void),
      () => subscribedVia.get(id) === 'ipc'
    ),
  onSessionStreamExit: (id: string, callback: (code: number) => void) =>
    onBothTransports(
      createIpcListener(`sessions:exit:${id}`, callback),
      (push) => push.subscribe(id, noop, callback),
      () => subscribedVia.get(id) === 'ipc'
    ),

  // ── Wave 5, lane C: the plugins, served (PRDCT-3433) ──
  // The store, the host and the view leases are the server's. A page's URL is
  // the shell's, minted by the preview protocol from the file the server
  // named and released by the shell when the page is gone, so the lease, the
  // revoke, the panel and the focus report go through the IPC arms in both
  // modes: the arms answer from the plugins the boot named. A view's events are the
  // session's own stream, heard on the transport the session's subscription
  // is on: the lease fixes the session and this file remembers which, so
  // nothing per-lease crosses from main. "Link folder…" keeps its IPC road
  // because the folder dialog is the shell's.
  pluginsList: viaServer<[], import('../main/plugins/plugin-store').PluginRecord[]>({
    ipc: () => ipcRenderer.invoke('plugins:list'),
    server: async ({ api }) =>
      [
        ...(await api.plugins.list())
      ] as unknown as import('../main/plugins/plugin-store').PluginRecord[]
  }),
  pluginsViewLease: async (
    pluginId: string,
    viewId: string,
    sessionId: string
  ): Promise<{ leaseId: string; url: string; sessionId: string }> => {
    const lease = (await ipcRenderer.invoke('plugins:view-lease', pluginId, viewId, sessionId)) as {
      leaseId: string
      url: string
      sessionId: string
    }
    leaseSessions.set(lease.leaseId, lease.sessionId)
    return lease
  },
  pluginsViewRequest: viaServer<[string, string, unknown?], unknown>({
    ipc: (leaseId, method, params) =>
      ipcRenderer.invoke('plugins:view-request', leaseId, method, params),
    server: ({ api }, leaseId, method, params) => api.plugins.requestView(leaseId, method, params)
  }),
  pluginsViewRevoke: async (leaseId: string): Promise<void> => {
    leaseSessions.delete(leaseId)
    await ipcRenderer.invoke('plugins:view-revoke', leaseId)
  },
  onPluginViewEvent: (leaseId: string, callback: (event: SessionEvent) => void) => {
    const sessionId = leaseSessions.get(leaseId)
    if (!sessionId) return noop
    // The lease's session and no other: the guest never named it, the lease
    // did. A session nobody in this window subscribed to yet (a surface view
    // alone on it) is subscribed here and released with the listener.
    const taken = !subscribedVia.has(sessionId)
    if (taken) void subscribeRoute(sessionId).catch(() => undefined)
    const onStream = (stream: SessionStream): void => {
      if (stream.kind === 'event') callback(stream.event)
    }
    const off = onBothTransports(
      createIpcListener(`sessions:stream:${sessionId}`, onStream),
      (push) => push.subscribe(sessionId, onStream as (stream: unknown) => void),
      () => subscribedVia.get(sessionId) === 'ipc'
    )
    return () => {
      off()
      if (taken) void unsubscribeRoute(sessionId).catch(() => undefined)
    }
  },
  pluginsEnable: viaServer<[string, import('@clave/plugin-sdk').PluginPermission[]], void>({
    ipc: (id, grants) => ipcRenderer.invoke('plugins:enable', id, grants),
    server: ({ api }, id, grants) => api.plugins.enable(id, grants)
  }),
  pluginsDisable: viaServer<[string], void>({
    ipc: (id) => ipcRenderer.invoke('plugins:disable', id),
    server: ({ api }, id) => api.plugins.disable(id)
  }),
  pluginsLink: (folder?: string) => ipcRenderer.invoke('plugins:link', folder),
  pluginsRemove: viaServer<[string], void>({
    ipc: (id) => ipcRenderer.invoke('plugins:remove', id),
    server: ({ api }, id) => api.plugins.remove(id)
  }),
  pluginsCommand: viaServer<[string, string], void>({
    ipc: (id, command) => ipcRenderer.invoke('plugins:command', id, command),
    server: ({ api }, id, command) => api.plugins.command(id, command)
  }),
  pluginsInvokeAction: viaServer<
    [string, string, import('@clave/plugin-sdk').PluginActionTarget],
    import('@clave/plugin-sdk').PluginActionResult
  >({
    ipc: (pluginId, actionId, target) =>
      ipcRenderer.invoke('plugins:action-invoke', pluginId, actionId, target),
    server: ({ api }, pluginId, actionId, target) =>
      api.plugins.invokeAction(pluginId, actionId, target)
  }),
  pluginsPreviewAction: viaServer<
    [string, string, import('@clave/plugin-sdk').PluginActionTarget],
    import('@clave/plugin-sdk').PluginActionPreviewRow[]
  >({
    ipc: (pluginId, actionId, target) =>
      ipcRenderer.invoke('plugins:action-preview', pluginId, actionId, target),
    server: ({ api }, pluginId, actionId, target) =>
      api.plugins.previewAction(pluginId, actionId, target).then((rows) => [...rows])
  }),
  pluginsPanel: (id: string, panel: string) =>
    ipcRenderer.invoke('plugins:panel', id, panel) as Promise<{ url: string }>,
  // The focus report goes through the arm in both modes too: the shell keys
  // the window and clears its report on the window's own `closed` event,
  // which only the shell sees. A routed call takes the server arm in-process
  // as well (the in-process server names an endpoint) and skipped that watch.
  pluginsContext: (sessionId: string | null) =>
    ipcRenderer.invoke('plugins:context', sessionId) as Promise<void>,
  pluginsSecrets: viaServer<[], PluginSecretPrompt[]>({
    ipc: () => ipcRenderer.invoke('plugins:secrets'),
    server: async ({ api }) => [...(await api.plugins.secrets())] as PluginSecretPrompt[]
  }),
  pluginsSecretReply: viaServer<[string, string | null], void>({
    ipc: (id, value) => ipcRenderer.invoke('plugins:secret-reply', id, value),
    server: ({ api }, id, value) => api.plugins.replySecret(id, value)
  }),
  // The one `plugins.changed` the window hears: IPC from the shell's own
  // service while the push socket is not open, the push channel while it is.
  // The event carries nothing, so the pick answers null, never undefined: the
  // dual listener drops an event whose pick answers undefined, and a window
  // attached to a server apart heard no plugin change at all. No catch-up at
  // the welcome: every store re-lists on hearing a change and listed at its
  // mount, and a welcome's re-list went to five subscribers at once, a
  // full-tree re-render that landed on a chat's first rows while the
  // transcript's virtualiser still hid them unmeasured (plugin-views.spec).
  onPluginsChanged: (callback: () => void) =>
    viaServerEvent<'plugins.changed', null>(
      'plugins:changed',
      'plugins.changed',
      () => null
    )(callback),
  /** Which OS the window is on. The renderer needs it for exactly one class of
   *  decision: chrome that holds room for the platform's own window buttons.
   *  Only macOS puts them INSIDE our chrome (`titleBarStyle: 'hiddenInset'`,
   *  src/main/index.ts); Windows and Linux keep a native frame and draw them
   *  above it, so clearance held on those platforms is a hole. Sync, not an
   *  invoke: it is a constant for the life of the process and chrome laid out
   *  after a round-trip would jump on first paint. */
  platform: process.platform,

  // ── Settings (lane D): launch profiles, every one with a server arm ──
  launchProfilesList: viaServer<[], LaunchProfilePreferences>({
    ipc: () => ipcRenderer.invoke('launch-profiles:list'),
    server: async ({ api }) => profiles(await api.settings.launchProfiles.list())
  }),
  launchProfileUpsert: viaServer<[LaunchProfile], LaunchProfilePreferences>({
    ipc: (profile) => ipcRenderer.invoke('launch-profiles:upsert', profile),
    server: async ({ api }, profile) => profiles(await api.settings.launchProfiles.upsert(profile))
  }),
  launchProfileDelete: viaServer<[string], LaunchProfilePreferences>({
    ipc: (profileId) => ipcRenderer.invoke('launch-profiles:delete', profileId),
    server: async ({ api }, profileId) =>
      profiles(await api.settings.launchProfiles.delete(profileId))
  }),
  launchProfileSetGlobal: viaServer<[LauncherFamily, string | null], LaunchProfilePreferences>({
    ipc: (family, profileId) =>
      ipcRenderer.invoke('launch-profiles:set-global', { family, profileId }),
    server: async ({ api }, family, profileId) =>
      profiles(await api.settings.launchProfiles.setGlobal(family, profileId))
  }),
  launchProfileSetWorkspace: viaServer<
    [string, LauncherFamily, string | null],
    LaunchProfilePreferences
  >({
    ipc: (workspaceId, family, profileId) =>
      ipcRenderer.invoke('launch-profiles:set-workspace', { workspaceId, family, profileId }),
    server: async ({ api }, workspaceId, family, profileId) =>
      profiles(await api.settings.launchProfiles.setWorkspace(workspaceId, family, profileId))
  }),
  // ── Settings: the helpers of this Mac (PRDCT-4330), with a server arm ──
  helpersList: viaServer<[], HelperPreference[]>({
    ipc: () => ipcRenderer.invoke('helpers:list'),
    server: async ({ api }) => loose<HelperPreference[]>(await api.settings.helpers.list())
  }),
  helperSet: viaServer<[string, HelperPreferencePatch], HelperPreference[]>({
    ipc: (helperId, patch) => ipcRenderer.invoke('helpers:set', { helperId, patch }),
    server: async ({ api }, helperId, patch) =>
      loose<HelperPreference[]>(await api.settings.helpers.set(helperId, patch))
  }),
  // ── Settings: the decisions' switches of this Mac (PRDCT-5179), the same road ──
  decisionsList: viaServer<[], DecisionPreference[]>({
    ipc: () => ipcRenderer.invoke('decisions:list'),
    server: async ({ api }) => loose<DecisionPreference[]>(await api.settings.decisions.list())
  }),
  decisionSet: viaServer<[string, DecisionPreferencePatch], DecisionPreference[]>({
    ipc: (decisionId, patch) => ipcRenderer.invoke('decisions:set', { decisionId, patch }),
    server: async ({ api }, decisionId, patch) =>
      loose<DecisionPreference[]>(await api.settings.decisions.set(decisionId, patch))
  }),
  // ── Settings: the writing styles of this Mac (PRDCT-5166), with a server arm ──
  writingStylesList: viaServer<[], WritingStylesView>({
    ipc: () => ipcRenderer.invoke('writing-styles:list'),
    server: async ({ api }) => loose<WritingStylesView>(await api.settings.writingStyles.list())
  }),
  writingStyleSave: viaServer<[WritingStyleDraft], WritingStylesView>({
    ipc: (draft) => ipcRenderer.invoke('writing-styles:save', draft),
    server: async ({ api }, draft) =>
      loose<WritingStylesView>(await api.settings.writingStyles.save(draft))
  }),
  writingStyleDelete: viaServer<[string], WritingStylesView>({
    ipc: (id) => ipcRenderer.invoke('writing-styles:delete', id),
    server: async ({ api }, id) =>
      loose<WritingStylesView>(await api.settings.writingStyles.remove(id))
  }),
  writingStyleSetDefault: viaServer<[string | null], WritingStylesView>({
    ipc: (id) => ipcRenderer.invoke('writing-styles:set-default', id),
    server: async ({ api }, id) =>
      loose<WritingStylesView>(await api.settings.writingStyles.setDefault(id))
  }),
  writingStyleImportClaude: viaServer<[], WritingStylesView>({
    ipc: () => ipcRenderer.invoke('writing-styles:import-claude'),
    server: async ({ api }) =>
      loose<WritingStylesView>(await api.settings.writingStyles.importClaude())
  }),
  // ── Settings: the integrations of this Mac (PRDCT-4410), with a server arm ──
  // The key goes in once and comes back in no answer, on either road.
  integrationsRead: viaServer<[], IntegrationsStatus>({
    ipc: () => ipcRenderer.invoke('integrations:read'),
    server: async ({ api }) => loose<IntegrationsStatus>(await api.settings.integrations.read())
  }),
  elevenLabsSetKey: viaServer<[string], IntegrationsStatus>({
    ipc: (apiKey) => ipcRenderer.invoke('integrations:elevenlabs-set-key', apiKey),
    server: async ({ api }, apiKey) =>
      loose<IntegrationsStatus>(await api.settings.integrations.setElevenLabsKey(apiKey))
  }),
  elevenLabsCheck: viaServer<[], IntegrationsStatus>({
    ipc: () => ipcRenderer.invoke('integrations:elevenlabs-check'),
    server: async ({ api }) =>
      loose<IntegrationsStatus>(await api.settings.integrations.checkElevenLabs())
  }),
  elevenLabsRemove: viaServer<[], IntegrationsStatus>({
    ipc: () => ipcRenderer.invoke('integrations:elevenlabs-remove'),
    server: async ({ api }) =>
      loose<IntegrationsStatus>(await api.settings.integrations.removeElevenLabsKey())
  }),
  elevenLabsSetVoice: viaServer<
    [string, string, ElevenLabsModelId | undefined],
    IntegrationsStatus
  >({
    ipc: (voiceId, voiceName, modelId) =>
      ipcRenderer.invoke('integrations:elevenlabs-set-voice', { voiceId, voiceName, modelId }),
    server: async ({ api }, voiceId, voiceName, modelId) =>
      loose<IntegrationsStatus>(
        await api.settings.integrations.setElevenLabsVoice(voiceId, voiceName, modelId)
      )
  }),
  elevenLabsVoices: viaServer<[], { voices: ElevenLabsVoice[] }>({
    ipc: () => ipcRenderer.invoke('integrations:elevenlabs-voices'),
    server: async ({ api }) =>
      loose<{ voices: ElevenLabsVoice[] }>(await api.settings.integrations.listElevenLabsVoices())
  }),
  // A voice's preview sample (PRDCT-4411), fetched by this Mac's server.
  elevenLabsPreview: viaServer<[string], SpeakResult>({
    ipc: (voiceId) => ipcRenderer.invoke('speech:preview', voiceId),
    server: async ({ api }, voiceId) => (await api.speech.preview({ voiceId })) as SpeakResult
  }),
  // The Jev key (PRDCT-5179), on the ElevenLabs key's road: in once, never back.
  jevSetKey: viaServer<[string], IntegrationsStatus>({
    ipc: (apiKey) => ipcRenderer.invoke('integrations:jev-set-key', apiKey),
    server: async ({ api }, apiKey) =>
      loose<IntegrationsStatus>(await api.settings.integrations.setJevKey(apiKey))
  }),
  jevCheck: viaServer<[], IntegrationsStatus>({
    ipc: () => ipcRenderer.invoke('integrations:jev-check'),
    server: async ({ api }) => loose<IntegrationsStatus>(await api.settings.integrations.checkJev())
  }),
  jevRemove: viaServer<[], IntegrationsStatus>({
    ipc: () => ipcRenderer.invoke('integrations:jev-remove'),
    server: async ({ api }) =>
      loose<IntegrationsStatus>(await api.settings.integrations.removeJevKey())
  }),
  spawnSession: viaServer<
    [
      string,
      {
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
        piThinking?: import('../shared/agent-launch').PiThinkingLevel
        initialCommand?: string
        autoExecute?: boolean
        initialPrompt?: string
        tmuxMode?: boolean
        adoptTmuxName?: string
        adoptSessionId?: string
        configDir?: string
        claudeProfileId?: string
        claudeProfileLabel?: string
        codexAccountId?: string
        codexAccountLabel?: string
        permissionMode?: 'default' | 'acceptEdits' | 'plan' | 'auto' | 'dontAsk'
        effort?: string
        allowDangerous?: boolean
        workspaceId?: string
        link?:
          | { kind: 'group-terminal'; groupId: string; terminalId: string }
          | { kind: 'session-view'; ownerId: string }
          | { kind: 'toolbar'; key: string }
        // Lane C of the harness wave (PRDCT-4496): the stored connection a Pi or OpenCode tab runs on; never its value.
        connectionId?: string
        connectionLabel?: string
        // The writing style the tab starts with (PRDCT-5166): a style's id or exact name, or `none`.
        writingStyle?: string
      }?
    ],
    SessionInfo
  >({
    ipc: (cwd, options) => ipcRenderer.invoke('pty:spawn', cwd, options),
    server: async ({ api }, cwd, options) => {
      const identity: WindowIdentity | null = await ipcRenderer.invoke('window:identity')
      const workspaceId = options?.workspaceId ?? identity?.workspaceId
      const spawnOptions =
        workspaceId != null ? { ...options, workspaceId } : options && { ...options }
      // A Mac-local start resolves its own profile ids on both transports.
      if (spawnOptions) delete spawnOptions.launchProfile
      return (await api.sessions.start({
        cwd,
        ...(identity?.windowKey && { windowKey: identity.windowKey }),
        ...(spawnOptions && { options: spawnOptions })
      })) as SessionInfo
    }
  }),

  writeSession: viaAttachedServer<[string, string]>({
    ipc: (id, data) => ipcRenderer.send('pty:write', id, data),
    server: ({ api }, id, data) =>
      api.sessions.write(id, { type: 'bytes', data: new TextEncoder().encode(data) })
  }),

  startSession: viaAttachedServer<[string, number, number]>({
    ipc: (id, cols, rows) => ipcRenderer.send('pty:start', id, cols, rows),
    server: ({ api }, id, cols, rows) => api.sessions.resize(id, cols, rows)
  }),

  resizeSession: viaAttachedServer<[string, number, number]>({
    ipc: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
    server: ({ api }, id, cols, rows) => api.sessions.resize(id, cols, rows)
  }),

  // Every close of the window goes through here (the sidebar's, the header's,
  // the keyboard's, a group's, an Ongoing end, the agent's window road): the
  // History is told what the tab runs on from its record BEFORE the kill
  // deletes it (PRDCT-4236, round 7), and never waits long nor fails the
  // close for it. A tab of a connected server keeps its own History there.
  killSession: async (id: string): Promise<void> => {
    if (!id.startsWith('clave-owner:')) await historyRestamp(id).catch(() => undefined)
    return killSessionOnHost(id)
  },

  listSessions: () => ipcRenderer.invoke('pty:list'),

  // A tab's name and page, kept on the records the next launch restores it
  // from (wave 6, lane A, PRDCT-3526): the server's once main names it and
  // main's (`alsoMain`) after it, because the window's boot still lists the
  // records to bring back from main's folder (PRDCT-3530) and a tab renamed
  // on the server's record alone came back under its old name.
  setSessionDisplayName: viaServer<[string, string | null, boolean], void>({
    ipc: (id, displayName, userRenamed) =>
      ipcRenderer.invoke('session:set-display-name', id, displayName, userRenamed),
    // The server's record first since PRDCT-5678: a person's rename carries
    // the chain there, read off the name the tab showed BEFORE the write, and
    // main's copy written first would already show the new name when main is
    // the server (in process), so nothing would be carried.
    server: async ({ api }, id, displayName, userRenamed) => {
      try {
        await api.sessions.keepOnRecord(id, {
          name: { displayName, userRenamed: userRenamed === true }
        })
      } finally {
        await alsoMain('session:set-display-name', id, displayName, userRenamed)
      }
    }
  }),
  setSessionViewRecord: viaServer<
    [string, { url: string; title?: string; command?: string; cwd?: string } | null],
    void
  >({
    ipc: (id, view) => ipcRenderer.invoke('session:set-view', id, view),
    server: async ({ api }, id, view) => {
      await alsoMain('session:set-view', id, view)
      await api.sessions.keepOnRecord(id, {
        page:
          view && typeof view.url === 'string' && view.url.length > 0
            ? {
                url: view.url,
                ...(typeof view.title === 'string' ? { title: view.title } : {}),
                ...(typeof view.command === 'string' ? { command: view.command } : {}),
                ...(typeof view.cwd === 'string' ? { cwd: view.cwd } : {})
              }
            : null
      })
    }
  }),

  // ── PRDCT-4123: which work a tab does, on its record ──
  // The server's command alone: there is no IPC road for it, since the
  // server always runs, in-process or attached; a call made before main has
  // named it is refused rather than kept on main's copy of the record.
  sessionsChangeWork: viaServer<[string, WorkChange], WorkChangeResult>({
    ipc: () => Promise.reject(new Error('Clave server is not available')),
    server: ({ api }, id, change) => api.sessions.changeWork(id, change)
  }),

  // ── PRDCT-4997: which tab a tab is nested under, on its record ──
  // The server's command alone, as the work's. A refusal reaches the window
  // as a plain Error carrying the server's sentence, marked as a refusal: a
  // tagged error keeps only its message across the context bridge, and a
  // plain one is sure to.
  sessionsNest: viaServer<[string, string | null], NestResult>({
    ipc: () => Promise.reject(new Error(NEST_SERVER_NOT_NAMED)),
    server: ({ api }, id, under) => api.sessions.nest(id, under).catch(plainNestRefusal)
  }),

  // ── PRDCT-5678: a tab handed over to its successor, on the records ──
  // The server's command alone, as the nesting's, its refusal a plain Error
  // carrying the rule's sentence, marked.
  sessionsHandOver: viaServer<[string, string, string | undefined], HandoverPlan>({
    ipc: () => Promise.reject(new Error(HANDOVER_SERVER_NOT_NAMED)),
    server: ({ api }, from, to, name) =>
      api.sessions
        .handOver(from, to, name !== undefined ? { name } : {})
        .catch(plainHandoverRefusal)
  }),
  sessionsPreviewHandOver: viaServer<[string], HandoverPreview>({
    ipc: () => Promise.reject(new Error(HANDOVER_SERVER_NOT_NAMED)),
    server: ({ api }, from) => api.sessions.previewHandOver(from).catch(plainHandoverRefusal)
  }),

  // Kept on the server's record once main names it, like the name (round 1
  // of wave 6 lane A's verifier): over IPC it reached main's copy only.
  setSessionWorkspace: viaServer<[string, string | null], void>({
    ipc: (id, workspaceId) => ipcRenderer.invoke('session:set-workspace', id, workspaceId),
    server: async ({ api }, id, workspaceId) => {
      await alsoMain('session:set-workspace', id, workspaceId)
      await api.sessions.keepOnRecord(id, { workspaceId })
    }
  }),

  tmuxAvailable: () => ipcRenderer.invoke('tmux:available'),

  // This window's own records (plus the orphans, for the primary); `ids`
  // fetches specific records whatever their window (the re-home path). The
  // road is the mode's: inside the app (or before a server is named) IPC
  // lands on main's own listing, which applies the selection rule itself;
  // attached, the records are the SERVER's, so the preload reads the whole
  // listing off the server and applies the same rule here, from the scope
  // main answers over IPC (`records:adoption-scope`, `shared/adoption-scope.ts`).
  // By id the rule does not apply: the re-home path wants exactly those.
  listSessionRecords: (filter?: { ids?: string[] }) => listSessionRecords(filter),
  adoptRunningChats: (): Promise<WireSessionRecord[]> =>
    ipcRenderer.invoke('records:adopt-running-chats'),
  onSessionRegistered: (callback: () => void) =>
    onServerEventOf('session.registered', () => callback()),

  // The attached restore top-up: the server's surviving records for this
  // window, empty in-process (PRDCT-3376).
  listServerRestoreRecords: () => listServerRestoreRecords(),
  serverHasRestoreRecords: () => ipcRenderer.invoke('records:server-has-any') as Promise<boolean>,
  bootRecordsComplete: () => bootRecordsComplete(),

  discardSessionRecord: (key: string) => discardSessionRecord(key),

  // Sessions handed to this window to take in — a closing window's (with its
  // groups), or tabs moved here — as ids; the records carry the rest.
  onSessionRehome: (
    callback: (payload: { sessionIds: string[]; layout: unknown | null; focus: boolean }) => void
  ) =>
    createIpcListener<[{ sessionIds: string[]; layout: unknown | null; focus: boolean }]>(
      'session:rehome',
      callback
    ),
  // A session this window held just MOVED to another window: drop the tab
  // without touching the pty.
  onSessionRemovedForRehome: (callback: (sessionId: string) => void) =>
    createIpcListener<[string]>('session:removed-for-rehome', callback),
  // A group this window held just MOVED whole to another window: drop it
  // here without touching any pty.
  onGroupRemovedForMove: (callback: (groupId: string) => void) =>
    createIpcListener<[string]>('group:removed-for-move', callback),
  // Acknowledge a `session:rehome` once adopted (a cross-window MCP move
  // waits on it before placing the tab in a group here).
  ackRehomed: (sessionIds: string[]) => ipcRenderer.send('window:rehomed', sessionIds),

  // ── Wave 4, lane D: what the served agent tools did to a session, on the push channel ──
  // Each is a fact the server published after a tool's command (a tab
  // renamed, a page put on its row, a message typed into it, its account
  // switched, a pinned group launched); the window follows without writing
  // anything back. Push only: these facts exist only when a server runs.
  onSessionRenamed: (callback: (payload: { id: string; name: string }) => void) =>
    onServerEventOf('session.renamed', (event) => callback({ id: event.id, name: event.name })),
  // PRDCT-4123: a tab's work assignment, as the server's record now keeps it.
  onSessionWorkChanged: (
    callback: (payload: { id: string; work: WorkAssignment | null }) => void
  ) =>
    onServerEventOf('session.work_changed', (event) =>
      callback({ id: event.id, work: event.work as WorkAssignment | null })
    ),
  // PRDCT-5179: which projects a tab works on, as its record now keeps it.
  onSessionProjectsRead: (
    callback: (payload: { id: string; projects: TabProjects | null }) => void
  ) =>
    onServerEventOf('session.projects_read', (event) =>
      callback({ id: event.id, projects: event.projects as TabProjects | null })
    ),
  // PRDCT-4997: the tab a tab is nested under, as its record now keeps it.
  onSessionNested: (callback: (payload: { id: string; under: string | null }) => void) =>
    onServerEventOf('session.nested', (event) => callback({ id: event.id, under: event.under })),
  // PRDCT-5678: the tab a tab answers as its opener, as its record now keeps it.
  onSessionOpenerChanged: (callback: (payload: { id: string; openedBy: string | null }) => void) =>
    onServerEventOf('session.opener_changed', (event) =>
      callback({ id: event.id, openedBy: event.openedBy })
    ),
  onSessionPageChanged: (
    callback: (payload: {
      id: string
      page: { url: string; title?: string; command?: string; cwd?: string } | null
      servingSessionId: string | null
    }) => void
  ) =>
    onServerEventOf('session.page_changed', (event) =>
      callback({ id: event.id, page: event.page, servingSessionId: event.servingSessionId })
    ),
  onSessionTyped: (callback: (payload: { id: string; from: string | null }) => void) =>
    onServerEventOf('session.typed', (event) => callback({ id: event.id, from: event.from })),
  onSessionRestarting: (callback: (payload: { id: string }) => void) =>
    onServerEventOf('session.restarting', (event) => callback({ id: event.id })),
  // PRDCT-4256: the model a session runs on, as its provider said it. Main
  // sends it on both transports (`server/session-events.ts`), and the window
  // hears one: IPC until the push socket is welcomed, push from then on.
  onSessionModelChanged: viaServerEvent<'session.model_changed', { id: string; model: string }>(
    'session:model-changed',
    'session.model_changed',
    (event) => ({ id: event.id, model: event.model })
  ),
  // PRDCT-4540: the tab's process went off its connection, or back on it.
  onSessionConnectionChanged: viaServerEvent<
    'session.connection_changed',
    { id: string; leftFor: string | null }
  >('session:connection-changed', 'session.connection_changed', (event) => ({
    id: event.id,
    leftFor: event.leftFor
  })),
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
  ) =>
    onServerEventOf('session.restarted', (event) =>
      callback({
        id: event.id,
        resumed: event.resumed,
        account: event.account,
        requestId: event.requestId
      })
    ),
  // The pin's link is published on the server in-process and sent to the
  // window over IPC when the app is attached (main publishes nothing there):
  // one or the other, main's choice, never both.
  onPinnedGroupLaunched: (
    callback: (payload: { pinnedId: string; groupId: string; windowKey: string }) => void
  ) =>
    onBothTransports(
      createIpcListener<[{ pinnedId: string; groupId: string; windowKey: string }]>(
        'pinned-group:launched',
        callback
      ),
      (push) =>
        push.onEvent((envelope) => {
          const event = envelope.event
          if (event._tag === 'pinned_group.launched')
            callback({
              pinnedId: event.pinnedId,
              groupId: event.groupId,
              windowKey: event.windowKey
            })
        })
    ),

  onSessionData: (id: string, callback: (data: string) => void) =>
    onAttachedPush(createIpcListener<[string]>(`pty:data:${id}`, callback), (push) => {
      // One decoder per listener: a multibyte character split across two
      // frames is finished by the next one, as the shell's own decoder did.
      const decoder = new TextDecoder()
      return push.subscribe(id, (stream) => {
        const frame = stream as SessionStream
        if (frame.kind === 'pty') callback(decoder.decode(frame.data, { stream: true }))
      })
    }),

  onSessionExit: (id: string, callback: (exitCode: number) => void) =>
    onAttachedPush(createIpcListener<[number]>(`pty:exit:${id}`, callback), (push) =>
      push.subscribe(id, noop, callback)
    ),

  // A session's title, plan and clear are server events on the push channel
  // once the server runs, and per-window sends before (one or the other,
  // src/main/server/session-events.ts); a listener hears both transports.
  onSessionAutoTitle: (sessionId: string, callback: (title: string) => void) =>
    onBothTransports(
      createIpcListener<[string]>(`session:auto-title:${sessionId}`, callback),
      (push) =>
        onSessionEvent(push, 'session.title_changed', sessionId, (event) => callback(event.title))
    ),

  onPlanDetected: (sessionId: string, callback: (planPath: string) => void) =>
    onBothTransports(
      createIpcListener<[string]>(`session:plan-detected:${sessionId}`, callback),
      (push) =>
        onSessionEvent(push, 'session.plan_detected', sessionId, (event) => callback(event.path))
    ),

  // A chat session's CLI reported its account's limit and which cap it hit
  // (ADR 0002, PRDCT-4302): the policy resolves the scope against the
  // account's read and offers a model, an account or a provider. Both
  // transports, as the model change (`session.model_changed`) above.
  onSessionLimitReported: viaServerEvent<
    'session.limit_reported',
    { id: string; report: LimitReport }
  >('session:limit-reported', 'session.limit_reported', (event) => ({
    id: event.id,
    report: reportFromWire(event)
  })),
  // The account served the session a turn again (PRDCT-4415): the report the
  // window holds closes. Both transports, as the report.
  onSessionLimitCleared: viaServerEvent<'session.limit_cleared', { id: string }>(
    'session:limit-cleared',
    'session.limit_cleared',
    (event) => ({ id: event.id })
  ),
  onClearDetected: (sessionId: string, callback: (newClaudeSessionId: string | null) => void) =>
    onBothTransports(
      createIpcListener<[string | null]>(`session:clear-detected:${sessionId}`, callback),
      (push) =>
        onSessionEvent(push, 'session.cleared', sessionId, (event) =>
          callback(event.providerSessionId)
        )
    ),

  // A terminal's hook state still arrives over IPC from the PTY handlers; a
  // chat session's comes as `session.state_changed` once the server runs.
  onAgentState: (sessionId: string, callback: (state: string) => void) =>
    onBothTransports(createIpcListener<[string]>(`agent:state:${sessionId}`, callback), (push) =>
      onSessionEvent(push, 'session.state_changed', sessionId, (event) => callback(event.state))
    ),

  // ── Lane D (wave 3): the agent tools reach this window through the server ──
  // The app's MCP server asks a window through a view request: a `request`
  // frame on the push channel carrying the key of the window it is for, which
  // this window answers through the server's `views.answer` command. The IPC
  // pair (`mcp:command` in, `mcp:response` out) stays for the harness's
  // `callMcp`, which drives the dispatcher directly; the app never sends it.
  // Both roads deliver to the one dispatcher, and an answer goes back the way
  // its request came.
  onMcpCommand: (
    callback: (msg: { requestId: string; command: string; payload: unknown }) => void
  ) => {
    const offIpc = createIpcListener<[{ requestId: string; command: string; payload: unknown }]>(
      'mcp:command',
      callback
    )
    let offPush: (() => void) | null = null
    // ── Wave 5, lane C: the plugin events ride this window-long binding ──
    let offPluginEvents: (() => void) | null = null
    const withdraw = onServerAvailable((backing) => {
      const mine = windowKey()
      offPush = backing.push.onRequest((request) => {
        void mine.then((key) => {
          if (!key || request.windowKey !== key) return
          if (!viewRequests.take(request.requestId)) return
          callback({
            requestId: request.requestId,
            command: request.command,
            payload: request.payload
          })
        })
      })
      offPluginEvents = relayPluginEvents(backing.push)
    })
    return () => {
      offIpc()
      withdraw()
      offPush?.()
      offPluginEvents?.()
    }
  },

  mcpRespond: (response: { requestId: string; ok: boolean; result?: unknown; error?: string }) => {
    if (!viewRequests.owns(response.requestId)) {
      ipcRenderer.send('mcp:response', response)
      return
    }
    viewRequests.answered(response.requestId)
    const backing = serverBacking
    if (!backing) return
    void backing.api.views
      .answer({
        requestId: response.requestId,
        ok: response.ok,
        ...(response.result !== undefined && { result: response.result }),
        ...(response.error !== undefined && { error: response.error })
      })
      .catch((error: unknown) => {
        // A late answer to a request the server gave up on is nothing to do.
        console.warn('[mcp] the view request could not be answered', error)
      })
  },

  // Exchange capture: fire-and-forget observability writes — the renderer
  // never waits on these, so a capture failure can't delay a delivery.
  captureExchangeMessage: (payload: {
    ts: string
    sender: unknown
    target: unknown
    text: string
    provenance: string
    delivered: boolean
  }) => ipcRenderer.send('exchange:capture-message', payload),

  captureTabSpawn: (payload: {
    ts: string
    spawner: unknown
    session: unknown
    prompt: string | null
    model: string | null
  }) => ipcRenderer.send('exchange:capture-tab-spawn', payload),

  captureSessionState: (payload: {
    ts: string
    session: unknown
    state: string
    previous: string | null
    source: string
  }) => ipcRenderer.send('exchange:capture-session-state', payload),

  captureTabClosed: (payload: { ts: string; session: unknown; by: string; closer: unknown }) =>
    ipcRenderer.send('exchange:capture-tab-closed', payload),

  // The activity record (PRDCT-3384, PRDCT-3385): the fold over a local day
  // range, and the push when a row lands. A Codex terminal's run state, read
  // off its title by the renderer, is reported to main here.
  activityQuery: (from: string, to: string, detail = true) =>
    ipcRenderer.invoke('activity:query', { from, to, detail }),
  onActivityChanged: (callback: () => void) => createIpcListener<[]>('activity:changed', callback),
  sessionsReportState: (id: string, state: 'idle' | 'working' | 'blocked') =>
    ipcRenderer.invoke('sessions:report-state', id, state),

  // Session history (PRDCT-1738): the ledger row is fire-and-forget like the
  // capture above; the list is the dialog's one read.
  historyStamp: (row: unknown) => ipcRenderer.send('history:stamp', row),
  historyRestamp,
  historyList: () => ipcRenderer.invoke('history:list'),
  historyConversation: (
    cwd: string,
    claudeSessionId: string,
    provider?: 'claude' | 'pi',
    configDir?: string
  ) => ipcRenderer.invoke('history:conversation', { cwd, claudeSessionId, provider, configDir }),
  scrollSessionToText: (id: string, needle: string, fromBottom: number) =>
    ipcRenderer.invoke('session:scroll-to-text', id, needle, fromBottom),
  historySearch: (request: {
    requestId: string
    query: string
    scopes: string[]
    claudeSessionIds: string[]
  }) => ipcRenderer.invoke('history:search', request),
  historySearchCancel: (requestId: string) => ipcRenderer.send('history:search-cancel', requestId),
  onHistorySearchHits: (callback: (progress: { requestId: string; hits: unknown[] }) => void) =>
    createIpcListener<[{ requestId: string; hits: unknown[] }]>('history:search-hits', callback),
  // A `/clear` rotated the conversation: the record that brings the tab back
  // follows it, on the server's records once main names it (round 1 of wave 6
  // lane A's verifier); over IPC it reached main's copy only, and the tab
  // came back on its conversation from before the clear.
  setSessionClaudeSessionId: viaServer<[string, string], void>({
    ipc: (id, claudeSessionId) =>
      ipcRenderer.invoke('session:set-claude-session-id', id, claudeSessionId),
    server: async ({ api }, id, claudeSessionId) => {
      if (typeof id !== 'string' || typeof claudeSessionId !== 'string' || !claudeSessionId) return
      await alsoMain('session:set-claude-session-id', id, claudeSessionId)
      await api.sessions.keepOnRecord(id, { claudeSessionId })
    }
  }),

  secretList: () => ipcRenderer.invoke('secret:list'),

  secretSubmit: (id: string, secret: string) => ipcRenderer.invoke('secret:submit', id, secret),

  secretDismiss: (id: string) => ipcRenderer.invoke('secret:dismiss', id),

  onSecretRequestsChanged: (callback: (requests: unknown[]) => void) =>
    createIpcListener<[unknown[]]>('secret:requests-changed', callback),

  // ── PRDCT-6246: a group's pages, on this Mac's own server: the server
  // alone builds and serves them (main has no road of its own), so a call
  // waits for it. A connected server's are routed by `createFleetDesktop`. ──
  pages: {
    hold: viaServerOnly(async ({ api }, _serverId: string, key: string, holdId?: string) => {
      const held = await api.addons.holdPage(key, holdId)
      return {
        holdId: held.holdId,
        state: loose<PageStateData>(held.state),
        url: held.preview?.url ?? null,
        ttlMs: held.preview?.ttlMs ?? null
      }
    }),
    release: viaServerOnly(({ api }, _serverId: string, key: string, holdId: string) =>
      api.addons.releasePage(key, holdId)
    ),
    rebuild: viaServerOnly(async ({ api }, _serverId: string, key: string) =>
      loose<PageStateData>(await api.addons.rebuildPage(key))
    ),
    state: viaServerOnly(async ({ api }, _serverId: string, key: string) =>
      loose<PageStateData>(await api.addons.pageState(key))
    ),
    // PRDCT-6489: the variants a page offers, its list run at the ask.
    variants: viaServerOnly(async ({ api }, _serverId: string, key: string) =>
      loose<PageVariantsData>(await api.addons.pageVariants(key))
    ),
    // Main never sends on this channel: the push side alone delivers.
    onChanged: (
      callback: (
        serverId: string,
        event: { key: string; state: PageStateData; updated: boolean }
      ) => void
    ): (() => void) =>
      viaServerEvent<'page.changed', { key: string; state: PageStateData; updated: boolean }>(
        'pages:changed',
        'page.changed',
        (event) => ({
          key: event.key,
          state: loose<PageStateData>(event.state),
          updated: event.updated
        })
      )((value) => callback(LOCAL_SERVER_ID, value))
  },

  // ── PRDCT-4474: a session's artefact, on the server the session runs on.
  // This Mac's own server here, on the digests' road (`viaOwnServer`): main
  // over IPC until it names its server, the server after. A connected
  // server's sessions are routed by `createFleetDesktop`. ──
  artefacts: {
    list: viaOwnServer<[], Artefact[]>({
      ipc: () => ipcRenderer.invoke('artefacts:list'),
      server: async ({ api }) => [...(await api.artefacts.list())]
    }),
    // The preview runs on this machine's loopback: its own address is framed as it is.
    hold: viaOwnServer<[string, string?, string?], { url: string; holdId: string; ttlMs: number }>({
      ipc: (sessionId, holdId, target) =>
        ipcRenderer.invoke('artefacts:hold', sessionId, holdId, target),
      server: async ({ api }, sessionId, holdId, target) => {
        const held = await api.artefacts.hold(sessionId, holdId, target)
        return { url: held.url, holdId: held.holdId, ttlMs: held.ttlMs }
      }
    }),
    release: viaOwnServer<[string, string], void>({
      ipc: (sessionId, holdId) => ipcRenderer.invoke('artefacts:release', sessionId, holdId),
      server: ({ api }, sessionId, holdId) => api.artefacts.release(sessionId, holdId)
    }),
    saveVersion: viaOwnServer<[string, string?], { version: number; created: boolean }>({
      ipc: (sessionId, target) => ipcRenderer.invoke('artefacts:saveVersion', sessionId, target),
      server: ({ api }, sessionId, target) => api.artefacts.saveVersion(sessionId, target)
    }),
    versions: viaOwnServer<[string, string?], ArtefactVersions>({
      ipc: (sessionId, target) => ipcRenderer.invoke('artefacts:versions', sessionId, target),
      server: ({ api }, sessionId, target) => api.artefacts.versions(sessionId, target)
    }),
    close: viaOwnServer<[string, string?], void>({
      ipc: (sessionId, target) => ipcRenderer.invoke('artefacts:close', sessionId, target),
      server: ({ api }, sessionId, target) => api.artefacts.close(sessionId, target)
    }),
    onChanged: viaServerEvent<
      'artefact.changed',
      { sessionId: string; artefact: Artefact | null; artefacts?: readonly Artefact[] }
    >('artefacts:changed', 'artefact.changed', (event) => ({
      sessionId: event.sessionId,
      artefact: event.artefact,
      ...(event.artefacts && { artefacts: event.artefacts })
    })),
    onPreviewExited: viaServerEvent<'artefact.preview_exited', string>(
      'artefacts:preview-exited',
      'artefact.preview_exited',
      (event) => event.sessionId
    ),
    // PRDCT-4980: the agent asked to present the session's artefact.
    onPresentRequested: viaServerEvent<'artefact.present_requested', string>(
      'artefacts:present-requested',
      'artefact.present_requested',
      (event) => event.sessionId
    ),
    // This Mac's own copy here; a server's id is the fleet wrapper's to route.
    slidelessState: viaOwnServer<[string?], SlidelessState>({
      ipc: () => ipcRenderer.invoke('artefacts:slidelessState'),
      server: ({ api }) => api.artefacts.slidelessState()
    }),
    installSlideless: viaOwnServer<[string?], SlidelessState>({
      ipc: () => ipcRenderer.invoke('artefacts:installSlideless'),
      server: ({ api }) => api.artefacts.installSlideless()
    }),
    onSlidelessState: viaServerEvent<
      'slideless.state_changed',
      { serverId: string | null; state: SlidelessState }
    >('artefacts:slideless-state', 'slideless.state_changed', (event) => ({
      serverId: null,
      state: event.state
    })),
    // ── PRDCT-4266: the Slideless accounts of a machine. This Mac's own copy
    // here, as its state; a server's id is the fleet wrapper's to route. ──
    slidelessAccounts: viaOwnServer<[string?], SlidelessAccounts>({
      ipc: () => ipcRenderer.invoke('artefacts:slidelessAccounts'),
      server: ({ api }) => api.artefacts.slidelessAccounts()
    }),
    checkSlidelessAccounts: viaOwnServer<[string?], SlidelessAccounts>({
      ipc: () => ipcRenderer.invoke('artefacts:checkSlidelessAccounts'),
      server: ({ api }) => api.artefacts.checkSlidelessAccounts()
    }),
    addSlidelessSite: viaOwnServer<[string, string?], SlidelessAccounts>({
      ipc: (url) => ipcRenderer.invoke('artefacts:addSlidelessSite', url),
      server: ({ api }, url) => api.artefacts.addSlidelessSite(url)
    }),
    setNewLinksSite: viaOwnServer<[string | null, string?], SlidelessAccounts>({
      ipc: (origin) => ipcRenderer.invoke('artefacts:setNewLinksSite', origin),
      server: ({ api }, origin) => api.artefacts.setNewLinksSite(origin)
    }),
    runSlidelessFix: viaOwnServer<[string, string, string?], SlidelessAccounts>({
      ipc: (origin, kind) => ipcRenderer.invoke('artefacts:runSlidelessFix', origin, kind),
      server: ({ api }, origin, kind) => api.artefacts.runSlidelessFix(origin, kind)
    }),
    startSlidelessSignIn: viaOwnServer<
      [string, { email?: string; hub?: string }, string?],
      SlidelessSignIn
    >({
      ipc: (origin, options) =>
        ipcRenderer.invoke('artefacts:startSlidelessSignIn', origin, options),
      server: ({ api }, origin, options) => api.artefacts.startSlidelessSignIn(origin, options)
    }),
    // The code and the key travel as arguments only: nothing here keeps or logs them.
    answerSlidelessSignIn: viaOwnServer<[string, string, string?], SlidelessSignIn>({
      ipc: (id, code) => ipcRenderer.invoke('artefacts:answerSlidelessSignIn', id, code),
      server: ({ api }, id, code) => api.artefacts.answerSlidelessSignIn(id, code)
    }),
    cancelSlidelessSignIn: viaOwnServer<[string, string?], void>({
      ipc: (id) => ipcRenderer.invoke('artefacts:cancelSlidelessSignIn', id),
      server: ({ api }, id) => api.artefacts.cancelSlidelessSignIn(id)
    }),
    pasteSlidelessKey: viaOwnServer<[string, string, string?], SlidelessAccounts>({
      ipc: (origin, key) => ipcRenderer.invoke('artefacts:pasteSlidelessKey', origin, key),
      server: ({ api }, origin, key) => api.artefacts.pasteSlidelessKey(origin, key)
    }),
    // ── PRDCT-4266: an artefact's deck and its links, on the server the session
    // runs on: this Mac's here, a connected server's routed by `createFleetDesktop`. ──
    artefactDeck: viaOwnServer<[string, string], ArtefactDeck>({
      ipc: (sessionId, target) => ipcRenderer.invoke('artefacts:artefactDeck', sessionId, target),
      server: ({ api }, sessionId, target) => api.artefacts.artefactDeck(sessionId, target)
    }),
    shareArtefact: viaOwnServer<[string, string, ArtefactShareRequest], ArtefactShareResult>({
      ipc: (sessionId, target, request) =>
        ipcRenderer.invoke('artefacts:shareArtefact', sessionId, target, request),
      server: ({ api }, sessionId, target, request) =>
        api.artefacts.shareArtefact(sessionId, target, request)
    }),
    revokeArtefactLink: viaOwnServer<[string, string, string], ArtefactDeck>({
      ipc: (sessionId, target, tokenId) =>
        ipcRenderer.invoke('artefacts:revokeArtefactLink', sessionId, target, tokenId),
      server: ({ api }, sessionId, target, tokenId) =>
        api.artefacts.revokeArtefactLink(sessionId, target, tokenId)
    })
  },
  // PRDCT-4980: a session's deck alone in a window of its own
  // that main makes; this window holds the preview and hands main its address.
  presentation: {
    show: (sessionId: string, url: string, title: string, presentationId: string) =>
      ipcRenderer.invoke('presentation:show', sessionId, url, title, presentationId),
    close: (sessionId: string) => ipcRenderer.invoke('presentation:close', sessionId),
    onClosed: (callback: (closed: { sessionId: string; presentationId: string }) => void) =>
      createIpcListener<[{ sessionId: string; presentationId: string }]>(
        'presentation:closed',
        callback
      )
  },
  linkedDocuments: {
    getDefaultSignature: () => ipcRenderer.invoke('linked-documents:get-default-signature'),
    setDefaultSignature: (path: string) =>
      ipcRenderer.invoke('linked-documents:set-default-signature', path),
    list: () => ipcRenderer.invoke('linked-documents:list'),
    open: (sessionId: string, input: unknown) =>
      ipcRenderer.invoke('linked-documents:open', sessionId, input),
    update: (id: string, revision: number, input: unknown) =>
      ipcRenderer.invoke('linked-documents:update', id, revision, input),
    openAttachment: (id: string, attachmentId: string) =>
      ipcRenderer.invoke('linked-documents:open-attachment', id, attachmentId),
    chooseFiles: (signature?: boolean) =>
      ipcRenderer.invoke('linked-documents:choose-files', signature),
    onChanged: (callback: () => void) => createIpcListener<[]>('linked-documents:changed', callback)
  },
  // ── Issue #407: the relay address and the relay client's state (Settings → Mobile) ──
  // They live on the server and nowhere else: there is no IPC arm. A window
  // that has not reached its server yet is told so, and asks again later.
  mobileRelayRead: viaServer<[], string>({
    ipc: () => noRelayYet(),
    server: ({ api }) => api.devices.relay.get()
  }),
  mobileRelaySet: viaServer<[string], string>({
    ipc: () => noRelayYet(),
    server: ({ api }, url) => api.devices.relay.set(url)
  }),
  mobileRelayStatus: viaServer<[], import('@clave/contract/devices').MobileRelayStatus>({
    ipc: () => noRelayYet(),
    server: ({ api }) => api.devices.relay.status()
  }),
  // ── ADR 0004: the routines, the server's; IPC until the window reaches it ──
  routinesList: viaServer<[], import('@clave/contract/routines/model').RoutinesListing>({
    ipc: () => ipcRenderer.invoke('routines:list'),
    server: ({ api }) => api.routines.list()
  }),
  routinesRunNow: viaServer<[string], import('@clave/contract/routines/model').RoutineRun>({
    ipc: (key) => ipcRenderer.invoke('routines:run-now', key),
    server: ({ api }, key) => api.routines.runNow(key)
  }),
  routinesDismiss: viaServer<[string], void>({
    ipc: (runId) => ipcRenderer.invoke('routines:dismiss', runId),
    server: ({ api }, runId) => api.routines.dismiss(runId)
  }),
  routinesOpenDiscussion: viaServer<[string, 'panel' | 'tab'], { sessionId: string }>({
    ipc: async (runId, mode) => {
      const identity: WindowIdentity | null = await ipcRenderer.invoke('window:identity')
      return ipcRenderer.invoke('routines:discussion', runId, identity?.windowKey ?? '', mode)
    },
    server: async ({ api }, runId, mode) => {
      // The window the discussion lands in: this one, by its persisted key.
      const identity: WindowIdentity | null = await ipcRenderer.invoke('window:identity')
      return api.routines.openDiscussion(runId, identity?.windowKey ?? '', mode)
    }
  }),
  // PRDCT-4242: the routines the server keeps in its own store.
  routinesCreate: viaServer<
    [import('@clave/contract/routines/model').RoutineCreateInput],
    import('@clave/contract/routines/model').RoutineView
  >({
    ipc: (input) => ipcRenderer.invoke('routines:create', input),
    server: ({ api }, input) => api.routines.create(input)
  }),
  routinesUpdate: viaServer<
    [string, import('@clave/contract/routines/model').RoutinePatch],
    import('@clave/contract/routines/model').RoutineView
  >({
    ipc: (key, patch) => ipcRenderer.invoke('routines:update', key, patch),
    server: ({ api }, key, patch) => api.routines.update(key, patch)
  }),
  routinesDelete: viaServer<[string], void>({
    ipc: (key) => ipcRenderer.invoke('routines:delete', key),
    server: ({ api }, key) => api.routines.delete(key)
  }),
  routinesPause: viaServer<[string, boolean], import('@clave/contract/routines/model').RoutineView>(
    {
      ipc: (key, paused) => ipcRenderer.invoke('routines:pause', key, paused),
      server: ({ api }, key, paused) => api.routines.pause(key, paused)
    }
  ),
  // PRDCT-4241: this Mac's own name as a server, the shell's to keep.
  routinesOwnName: () => ipcRenderer.invoke('routines:own-name'),
  routinesSetOwnName: (name: string) => ipcRenderer.invoke('routines:set-own-name', name),
  onRoutinesChanged: (callback: () => void) =>
    viaServerEvent<'routines.changed', null>(
      'routines:changed',
      'routines.changed',
      () => null
    )(callback),
  routinesCacheRemoteDeck: (serverId: string, runId: string, html: string) =>
    ipcRenderer.invoke('routines:cache-remote-deck', serverId, runId, html),
  copyOfferList: () => ipcRenderer.invoke('copy-offer:list'),

  copyOfferCopy: (id: string) => ipcRenderer.invoke('copy-offer:copy', id),

  copyOfferDismiss: (id: string) => ipcRenderer.invoke('copy-offer:dismiss', id),

  copyOfferDismissSession: (sessionId: string) =>
    ipcRenderer.invoke('copy-offer:dismiss-session', sessionId),

  onCopyOffersChanged: (callback: (offers: unknown[]) => void) =>
    createIpcListener<[unknown[]]>('copy-offer:changed', callback),

  saveDiscussion: (
    cwd: string,
    claudeSessionId: string,
    sessionName: string,
    extras?: { sessionType?: string | null; locationId?: string | null }
  ) => ipcRenderer.invoke('session:save-discussion', cwd, claudeSessionId, sessionName, extras),

  savePlan: (
    cwd: string,
    claudeSessionId: string,
    sessionName: string,
    extras?: { sessionType?: string | null; locationId?: string | null }
  ) => ipcRenderer.invoke('session:save-plan', cwd, claudeSessionId, sessionName, extras),

  saveTranscript: (markdown: string, fileName: string) =>
    ipcRenderer.invoke('session:save-transcript', markdown, fileName),

  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  // What the reader needs from a run of messages other tabs sent, and the
  // title of a card of the agent's working notes (PRDCT-4212): one-shot model
  // calls read by the server that runs the tab, as every session call is
  // (PRDCT-4327): the server reads them on ITS record of the session (its
  // account list, its helper settings) and files them in its own data
  // folder. In-process, main reads them until it names its server
  // (src/main/exchange-digest.ts); a window whose server is its own process
  // never asks main (`viaOwnServer`). The launch the view sends is for
  // main's arm only: the wire carries none.
  exchangeDigest: viaOwnServer<[DigestRequest], DigestResult>({
    ipc: (request) => ipcRenderer.invoke('exchanges:digest', request),
    server: async ({ api }, { sessionId, key, messages }) =>
      (await api.digests.exchange({ sessionId, key, messages })) as DigestResult
  }),
  exchangeDigestsOf: viaOwnServer<[string], Record<string, DigestDone>>({
    ipc: (sessionId) => ipcRenderer.invoke('exchanges:digests-of', sessionId),
    server: async ({ api }, sessionId) =>
      (await api.digests.exchangesOf(sessionId)) as Record<string, DigestDone>
  }),
  workDigest: viaOwnServer<[WorkDigestRequest], WorkDigestResult>({
    ipc: (request) => ipcRenderer.invoke('work:digest', request),
    server: async ({ api }, { sessionId, key, notes, tools }) =>
      (await api.digests.work({ sessionId, key, notes, tools })) as WorkDigestResult
  }),
  workDigestsOf: viaOwnServer<[string], Record<string, WorkDigestDone>>({
    ipc: (sessionId) => ipcRenderer.invoke('work:digests-of', sessionId),
    server: async ({ api }, sessionId) =>
      (await api.digests.workOf(sessionId)) as Record<string, WorkDigestDone>
  }),
  // Folio's two reads, on the same road: an answer written for the ear (read
  // aloud), and the title of a page from the reader's message.
  spokenRendering: viaOwnServer<[SpokenRequest], SpokenResult>({
    ipc: (request) => ipcRenderer.invoke('spoken:rendering', request),
    server: async ({ api }, { sessionId, key, markdown }) =>
      (await api.digests.spoken({ sessionId, key, markdown })) as SpokenResult
  }),
  spokenRenderingsOf: viaOwnServer<[string], Record<string, SpokenDone>>({
    ipc: (sessionId) => ipcRenderer.invoke('spoken:renderings-of', sessionId),
    server: async ({ api }, sessionId) =>
      (await api.digests.spokenOf(sessionId)) as Record<string, SpokenDone>
  }),
  // Folio's speech (PRDCT-4411): a part of a page's spoken rendering in the
  // ElevenLabs voice of the server the tab runs on, with that server's key;
  // the same road as the digests.
  speakText: viaOwnServer<[SpeakRequest], SpeakResult>({
    ipc: (request) => ipcRenderer.invoke('speech:speak', request),
    server: async ({ api }, { sessionId, text }) =>
      (await api.speech.speak({ sessionId, text })) as SpeakResult
  }),
  // Which projects these tabs work on (PRDCT-5179), asked of the server the
  // tabs run on, which holds the Jev key and the records; the same road as
  // the speech. Main reads no tab for it: before main names its server, the
  // call waits for it, as the digests do for a server of their own.
  readTabProjects: viaOwnServer<[string[]], { tabs: TabProjectsRead[] }>({
    ipc: async (sessionIds) => {
      const backing = serverBacking ?? (await serverWithin(DIGEST_SERVER_WAIT_MS))
      if (!backing) throw new Error('The server did not answer')
      return readTabProjectsOn(backing, sessionIds)
    },
    server: (backing, sessionIds) => readTabProjectsOn(backing, sessionIds)
  }),
  pageTitle: viaOwnServer<[PageTitleRequest], PageTitleResult>({
    ipc: (request) => ipcRenderer.invoke('pages:title', request),
    server: async ({ api }, { sessionId, key, message }) =>
      (await api.digests.title({ sessionId, key, message })) as PageTitleResult
  }),
  pageTitlesOf: viaOwnServer<[string], Record<string, PageTitleDone>>({
    ipc: (sessionId) => ipcRenderer.invoke('pages:titles-of', sessionId),
    server: async ({ api }, sessionId) =>
      (await api.digests.titleOf(sessionId)) as Record<string, PageTitleDone>
  }),
  // The GitHub pull request panel (plugins/github). Main runs the user's own
  // `gh`; every call answers with a GithubResult rather than throwing, so the
  // panel can tell "gh is missing" from "not signed in" from "gh said no".
  githubPull: (ref: PullRef) => ipcRenderer.invoke('github:pull', ref),
  githubPullDiff: (ref: PullRef) => ipcRenderer.invoke('github:pull-diff', ref),
  githubPullComment: (ref: PullRef, body: string) =>
    ipcRenderer.invoke('github:pull-comment', ref, body),
  githubPullReview: (ref: PullRef, event: ReviewEvent, body: string) =>
    ipcRenderer.invoke('github:pull-review', ref, event, body),
  githubPullMerge: (ref: PullRef, method: MergeMethod) =>
    ipcRenderer.invoke('github:pull-merge', ref, method),
  checkPort: (port: number) => ipcRenderer.invoke('net:check-port', port) as Promise<boolean>,
  probeServerUrl: (url: string, timeoutMs?: number) =>
    ipcRenderer.invoke('net:probe-url', url, timeoutMs) as Promise<boolean>,
  // ── PRDCT-4500: a page on a server's own loopback, in a profile of that server ──
  serverViewProfile: (serverId: string) =>
    ipcRenderer.invoke('views:server-profile', serverId) as Promise<{ partition: string }>,
  probeServerViewUrl: (serverId: string, url: string, timeoutMs: number) =>
    ipcRenderer.invoke('views:probe-server-url', serverId, url, timeoutMs) as Promise<
      'up' | 'down' | 'not-carried'
    >,
  // ── Lane B (server wave): a Mac as a server, the tailnet scan ──
  serverSetupScan: () => ipcRenderer.invoke('server-setup:scan') as Promise<TailnetScan>,
  serverSetupInstallStatus: () =>
    ipcRenderer.invoke('server-setup:install-status') as Promise<ServerInstallStatus>,
  serverSetupInstall: () =>
    ipcRenderer.invoke('server-setup:install') as Promise<ServerInstallResult>,
  serverSetupCopyToken: () => ipcRenderer.invoke('server-setup:copy-token') as Promise<void>,
  onServerSetupProgress: (callback: (progress: ServerInstallProgress) => void) =>
    createIpcListener('server-setup:install-progress', callback),

  openPath: (filePath: string) => ipcRenderer.invoke('shell:openPath', filePath),

  registerHtmlPreview: (filePath: string) =>
    ipcRenderer.invoke('preview:register', filePath) as Promise<{ url: string }>,

  openFolderDialog: (defaultPath?: string) => ipcRenderer.invoke('dialog:openFolder', defaultPath),
  openFileDialog: (defaultPath?: string) => ipcRenderer.invoke('dialog:openFile', defaultPath),

  onUpdateAvailable: (callback: (version: string) => void) =>
    createIpcListener<[string]>('updater:update-available', callback),

  onUpdateDownloaded: (callback: (version: string) => void) =>
    createIpcListener<[string]>('updater:update-downloaded', callback),

  onDownloadProgress: (
    callback: (progress: {
      percent: number
      bytesPerSecond: number
      transferred: number
      total: number
    }) => void
  ) =>
    createIpcListener<
      [{ percent: number; bytesPerSecond: number; transferred: number; total: number }]
    >('updater:download-progress', callback),

  onDownloadError: (callback: (message: string) => void) =>
    createIpcListener<[string]>('updater:download-error', callback),

  onUpdaterState: (callback: (state: UpdaterState) => void) =>
    createIpcListener<[UpdaterState]>('updater:state', callback),

  onOpenSettingsSection: (callback: (section: string) => void) =>
    createIpcListener<[string]>('menu:open-settings-section', callback),

  // The menu's "Debug Clave…" (issue #227): the window opens its triage.
  onOpenTriage: (callback: () => void) => createIpcListener<[]>(TRIAGE_IPC.open, callback),

  // The first-run walk (src/main/onboarding.ts), and Help → Welcome to Clave…
  onboardingGetState: () => ipcRenderer.invoke(ONBOARDING_IPC.getState) as Promise<OnboardingState>,
  onboardingAgents: (fresh?: boolean) =>
    ipcRenderer.invoke(ONBOARDING_IPC.agents, fresh === true) as Promise<OnboardingAgent[]>,
  onboardingInstall: (id: InstallableAgentId) =>
    ipcRenderer.invoke(ONBOARDING_IPC.install, id) as Promise<OnboardingInstallResult>,
  onboardingComplete: () => ipcRenderer.invoke(ONBOARDING_IPC.complete) as Promise<void>,
  onboardingSetChatView: (viewId: string) =>
    ipcRenderer.invoke(ONBOARDING_IPC.setChatView, viewId) as Promise<void>,
  onboardingCreateFolder: (parent: string, name: string) =>
    ipcRenderer.invoke(ONBOARDING_IPC.createFolder, parent, name) as Promise<string>,
  onOpenOnboarding: (callback: () => void) => createIpcListener<[]>(ONBOARDING_IPC.open, callback),

  onMissionControlEntered: (callback: () => void) =>
    createIpcListener<[]>('mission-control:entered', callback),
  onMissionControlExited: (callback: () => void) =>
    createIpcListener<[]>('mission-control:exited', callback),
  missionControlGetEnabled: () =>
    ipcRenderer.invoke('mission-control:get-enabled') as Promise<boolean>,
  missionControlSetEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('mission-control:set-enabled', enabled),

  // The icon belongs to this Electron shell, like the updater channel,
  // telemetry consent and Mission Control. A standalone session server has
  // no Dock. Keep the write and the native consumer in the same process.
  setAppIcon: (icon: string): Promise<void> => ipcRenderer.invoke('app:set-icon', icon),
  hapticTick: (pattern?: 'alignment' | 'generic' | 'level') =>
    ipcRenderer.send('haptic:tick', pattern ?? 'alignment'),
  getUsername: () => ipcRenderer.invoke('app:get-username') as Promise<string | null>,
  saveAvatar: (sourcePath: string) =>
    ipcRenderer.invoke('app:save-avatar', sourcePath) as Promise<string | null>,
  getAppVersion: () => ipcRenderer.invoke('app:get-version') as Promise<string>,

  installUpdate: () => ipcRenderer.invoke('updater:install'),
  startDownload: (attempt?: 'first' | 'retry') =>
    ipcRenderer.invoke('updater:start-download', attempt),
  openUpdaterLog: () => ipcRenderer.invoke('updater:open-log'),
  openReleasesPage: () => ipcRenderer.invoke('updater:open-releases'),
  cancelDownload: () => ipcRenderer.invoke('updater:cancel-download'),
  getUpdaterState: () => ipcRenderer.invoke('updater:get-state') as Promise<UpdaterState>,
  checkForUpdates: () => ipcRenderer.invoke('updater:check') as Promise<UpdaterState>,
  setPrereleaseUpdates: (enabled: boolean) =>
    ipcRenderer.invoke('updater:set-prerelease-updates', enabled) as Promise<UpdaterState>,

  getAgentUpdates: () =>
    ipcRenderer.invoke('agent-updates:get-state') as Promise<AgentUpdatesState>,
  checkAgentUpdates: () => ipcRenderer.invoke('agent-updates:check') as Promise<AgentUpdatesState>,
  updateAgent: (id: AgentUpdateId) =>
    ipcRenderer.invoke('agent-updates:update', id) as Promise<AgentUpdatesState>,
  setAgentAutoUpdate: (enabled: boolean) =>
    ipcRenderer.invoke('agent-updates:set-auto', enabled) as Promise<AgentUpdatesState>,
  onAgentUpdatesState: (callback: (state: AgentUpdatesState) => void) =>
    createIpcListener<[AgentUpdatesState]>('agent-updates:state', callback),

  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  persistDroppedFile: (sourcePath: string) =>
    ipcRenderer.invoke('files:persist-dropped', sourcePath) as Promise<string | null>,

  // File system
  listFiles: (cwd: string) => ipcRenderer.invoke('fs:list-files', cwd),
  readDir: (rootCwd: string, dirPath: string) =>
    ipcRenderer.invoke('fs:read-dir', rootCwd, dirPath),
  existsSync: (rootCwd: string, relPath: string): boolean =>
    ipcRenderer.sendSync('fs:exists-sync', rootCwd, relPath),
  readFile: (rootCwd: string, filePath: string) =>
    ipcRenderer.invoke('fs:read-file', rootCwd, filePath),
  statFile: (rootCwd: string, filePath: string) => ipcRenderer.invoke('fs:stat', rootCwd, filePath),
  writeFile: (rootCwd: string, filePath: string, content: string) =>
    ipcRenderer.invoke('fs:write-file', rootCwd, filePath, content),
  createFile: (rootCwd: string, filePath: string) =>
    ipcRenderer.invoke('fs:create-file', rootCwd, filePath),
  createDirectory: (rootCwd: string, dirPath: string) =>
    ipcRenderer.invoke('fs:create-directory', rootCwd, dirPath),
  showItemInFolder: (fullPath: string) => ipcRenderer.invoke('shell:showItemInFolder', fullPath),

  // File system watching
  watchDir: (cwd: string, dirs?: string[]) => ipcRenderer.invoke('fs:watch', cwd, dirs ?? []),
  unwatchDir: () => ipcRenderer.invoke('fs:unwatch'),
  onFsChanged: (callback: (cwd: string, changedDirs: string[]) => void) =>
    createIpcListener<[string, string[]]>('fs:changed', callback),

  // ── The sidebar (lane C, PRDCT-3241) ──
  // A window's groups, terminals, views and order live on the server, one
  // layout per window key with a revision. The window reads its own at boot
  // and writes it whole with the revision it last saw; a stale write is
  // refused with the current snapshot (`reason: 'conflict'`), never merged,
  // and every change made by anyone arrives through onSidebarLayoutChanged.
  // Routed through the client when the server runs inside the app, over IPC
  // when the app is attached to a server elsewhere: that server has no
  // windows to host, so the shell keeps the sidebar (`sidebar:transport`,
  // asked until main has decided). Both roads end on one instance.
  sidebarLayoutLoad: viaSidebar<[], SidebarLayoutSnapshot>({
    ipc: () => ipcRenderer.invoke('sidebar-layout:load'),
    server: async (backing) => {
      const key = await windowKey()
      if (!key) return { windowKey: '', revision: 0, groups: [], displayOrder: [] }
      listenToSidebarPush(backing)
      return backing.api.sidebar.getLayout(key)
    }
  }),
  sidebarLayoutSave: viaSidebar<
    [data: { groups: unknown[]; displayOrder: string[] }, baseRevision?: number],
    SidebarSaveResult
  >({
    ipc: (data, baseRevision) => ipcRenderer.invoke('sidebar-layout:save', data, baseRevision),
    server: async (backing, data, baseRevision) => {
      const key = await windowKey()
      if (!key) return { ok: false, reason: 'no-window' }
      listenToSidebarPush(backing)
      try {
        const layout = await backing.api.sidebar.saveLayout({
          windowKey: key,
          ...(baseRevision !== undefined && { baseRevision }),
          groups: data.groups as unknown as ReadonlyArray<SidebarGroup>,
          displayOrder: data.displayOrder
        })
        return { ok: true, layout }
      } catch (error) {
        const conflict = error as { _tag?: string; current?: SidebarLayoutSnapshot }
        if (conflict && conflict._tag === 'LayoutConflict' && conflict.current) {
          return { ok: false, reason: 'conflict', current: conflict.current }
        }
        throw error
      }
    }
  }),
  onSidebarLayoutChanged: (callback: (event: SidebarLayoutChanged) => void): (() => void) => {
    sidebarListeners.add(callback)
    const withdraw = onServerAvailable(wireSidebarPush)
    const offIpc = createIpcListener<[SidebarLayoutChanged]>('sidebar:layout-changed', callback)
    return () => {
      sidebarListeners.delete(callback)
      withdraw()
      offIpc()
    }
  },

  // Workspace registry + pins — main-process JSON storage, same crash-safety
  // rationale as the sidebar layouts, written FIELD BY FIELD: several windows
  // share the file, and a whole-file save was last-writer-wins.
  // ── Settings (lane D): the workspaces. Through the server the write
  // carries this window's key as its origin, and the change event carries it
  // back so this window drops its own echo, the way the IPC handler skips
  // the sender. ──
  // ── Paired workspaces (PRDCT-4151): main's document, every window told.
  // The channel names are `PAIRING_IPC` in `@clave/contract/fleet`, spelled
  // here because the preload imports nothing of the contract at window
  // start (lazy-load.test.ts). ──
  serverPairingsLoad: () => ipcRenderer.invoke('server:pairings:load') as Promise<ServerPairings>,
  serverPairingsChange: (change: ServerPairingChange) =>
    ipcRenderer.invoke('server:pairings:change', change) as Promise<ServerPairings>,
  onServerPairingsChanged: (callback: (state: ServerPairings) => void) =>
    createIpcListener<[ServerPairings]>('server:pairings:changed', callback),
  workspaceLoad: viaServer<[], WorkspaceState>({
    ipc: () => ipcRenderer.invoke('workspace:load'),
    server: async ({ api }) => loose<WorkspaceState>(await api.settings.workspaces.load())
  }),
  workspaceUpdateRegistry: viaServer<[unknown[]], RegistryWriteResult>({
    ipc: (workspaces) => ipcRenderer.invoke('workspace:update-registry', workspaces),
    server: async ({ api }, workspaces) =>
      api.settings.workspaces.updateRegistry(
        workspaces as Workspace[],
        (await windowKey()) ?? undefined
      )
  }),
  // The server adds the workspace itself (PRDCT-5822); a server released
  // before the command is asked the older way (`addWorkspaceOnOlderServer`).
  workspaceAdd: viaServer<[AddWorkspaceInput], AddWorkspaceResult>({
    ipc: (input) => ipcRenderer.invoke('workspace:add', input),
    server: async ({ api }, input) => {
      const origin = (await windowKey()) ?? undefined
      try {
        return await api.settings.workspaces.add(input, origin)
      } catch (error) {
        if (!isWorkspaceAddMissing(error)) throw error
        return addWorkspaceOnOlderServer(api, input, origin)
      }
    }
  }),
  workspaceUpdatePins: viaServer<[string | null | 'all', unknown[]], PinsWriteResult>({
    ipc: (scope, pins) => ipcRenderer.invoke('workspace:update-pins', scope, pins),
    server: async ({ api }, scope, pins) =>
      api.settings.workspaces.updatePins(scope, pins, (await windowKey()) ?? undefined)
  }),
  workspaceSetLastActive: viaServer<[string | null], { ok: true }>({
    ipc: (workspaceId) => ipcRenderer.invoke('workspace:set-last-active', workspaceId),
    server: async ({ api }, workspaceId) => {
      await api.settings.workspaces.setLastActive(workspaceId)
      return { ok: true as const }
    }
  }),
  // The value carries the state's stamp (wave 5, lane A, PRDCT-3405): the
  // renderer drops a fold that is not newer than what it holds, which is
  // what keeps the catch-up read at a welcome from resetting pins the
  // window wrote after the read went out.
  onWorkspaceStateChanged: (callback: (state: WorkspaceStateFold) => void): (() => void) => {
    // This window's key, read once: the echo test needs it synchronously.
    let mine: string | null = null
    void windowKey().then((key) => {
      mine = key
    })
    return viaServerEvent(
      'workspace:state-changed',
      'workspaces.state_changed',
      workspaceStatePick(() => mine),
      async (api) => {
        const state = await api.settings.workspaces.load()
        return [
          {
            workspaces: [...state.workspaces],
            pins: [...state.pins],
            revision: state.revision,
            instance: state.instance
          }
        ]
      }
    )(callback)
  },

  // This window's identity — its id, its persisted key, the workspace it
  // shows, whether it is the primary. A renderer only ever learns its own;
  // pushed again when the primary is re-elected.
  windowIdentity: () => ipcRenderer.invoke('window:identity'),
  onWindowIdentityChanged: (callback: (identity: unknown) => void) =>
    createIpcListener<[unknown]>('window:identity-changed', callback),
  // Tell main this window now shows a workspace (persisted; the next spawn
  // stamps against it). Any window may show any workspace.
  windowSetWorkspace: (workspaceId: string | null) =>
    ipcRenderer.invoke('window:set-workspace', workspaceId),
  // Whether THIS window is fullscreen — macOS hides the traffic lights there,
  // so the chrome that keeps clear of them closes the gap.
  windowIsFullScreen: () => ipcRenderer.invoke('window:is-fullscreen'),
  onWindowFullScreenChanged: (callback: (fullScreen: boolean) => void) =>
    createIpcListener<[boolean]>('window:fullscreen-changed', callback),
  // Every open window, for the "move to window" pickers.
  windowList: () => ipcRenderer.invoke('window:list'),
  // A new window — the app once more — on a workspace (default: this one's).
  windowOpen: (workspaceId?: string) => ipcRenderer.invoke('window:open', workspaceId),
  // Move live tabs (tmux-backed) to another window, id and scrollback kept:
  // a command of the sidebar domain, which detaches and re-homes through
  // the shell. The pickers name a window by id; the wire names it by key.
  windowMoveSessions: viaSidebar<[sessionIds: string[], targetWindowId: number], MoveResult>({
    ipc: (sessionIds, targetWindowId) =>
      ipcRenderer.invoke('window:move-sessions', sessionIds, targetWindowId),
    server: async (backing, sessionIds, targetWindowId) => {
      const targetWindowKey = await keyOfWindow(targetWindowId)
      if (!targetWindowKey) {
        return {
          moved: [],
          refused: sessionIds.map((id) => ({ sessionId: id, reason: 'not-live' }))
        }
      }
      return backing.api.sidebar.moveSessions({ sessionIds, targetWindowKey, focus: true })
    }
  }),
  // Move a whole group (its live members and terminals with it) to another
  // window. The domain holds the group; the renderer names it by id.
  windowMoveGroup: viaSidebar<
    [group: unknown, targetWindowId: number],
    MoveResult & { ok: boolean }
  >({
    ipc: (group, targetWindowId) => ipcRenderer.invoke('window:move-group', group, targetWindowId),
    server: async (backing, group, targetWindowId) => {
      const groupId = (group as { id?: unknown } | null)?.id
      const [windowKeyOfMine, targetWindowKey] = await Promise.all([
        windowKey(),
        keyOfWindow(targetWindowId)
      ])
      if (typeof groupId !== 'string' || !windowKeyOfMine || !targetWindowKey) {
        return { ok: false, moved: [], refused: [] }
      }
      if (windowKeyOfMine === targetWindowKey) return { ok: false, moved: [], refused: [] }
      try {
        return await backing.api.sidebar.moveGroup({
          windowKey: windowKeyOfMine,
          groupId,
          targetWindowKey
        })
      } catch (error) {
        if ((error as { _tag?: string })?._tag === 'GroupNotFound') {
          return { ok: false, moved: [], refused: [] }
        }
        throw error
      }
    }
  }),

  // Usage. The Claude read is per account (the machine login when omitted);
  // main polls every account on its own clock and pushes each result.
  // ── Settings (lane D): usage, accounts, logins, every one with a server arm ──
  getUsageLimits: viaServer<[string?, { force?: boolean }?], UsageRead>({
    ipc: (accountId, options) => ipcRenderer.invoke('usage:get-limits', accountId, options),
    server: ({ api }, accountId, options) =>
      api.settings.usage.readClaude(accountId, options).then(loose<UsageRead>)
  }),
  getClaudeUsageSnapshot: viaServer<[], Record<string, UsageRead>>({
    ipc: () => ipcRenderer.invoke('usage:claude-snapshot'),
    server: ({ api }) => api.settings.usage.claudeSnapshot().then(loose<Record<string, UsageRead>>)
  }),
  onClaudeAccountUsage: viaServerEvent(
    'usage:claude-account',
    'usage.claude_read',
    (event) => ({ accountId: event.accountId, result: event.result as unknown }),
    async (api) => usageCatchUp(await api.settings.usage.claudeSnapshot())
  ),

  // Claude accounts: the list crosses; a token goes in and never comes back.
  // Through the server the token is the one field of one command, redacted
  // in the contract, opened in the handler, and in no answer or event.
  claudeAccountsList: viaServer<[], unknown[]>({
    ipc: () => ipcRenderer.invoke('claude-accounts:list'),
    server: async ({ api }) => [...(await api.settings.claudeAccounts.list())]
  }),
  claudeAccountsMigrated: viaServer<[], string[]>({
    ipc: () => ipcRenderer.invoke('claude-accounts:migrated'),
    server: async ({ api }) => [...(await api.settings.claudeAccounts.migrated())]
  }),
  claudeAccountAdd: viaServer<[{ label: string }], unknown>({
    ipc: (input) => ipcRenderer.invoke('claude-accounts:add', input),
    server: ({ api }, input) => api.settings.claudeAccounts.add(input.label)
  }),
  claudeAccountUpdate: viaServer<[string, { label?: string }], unknown>({
    ipc: (id, updates) => ipcRenderer.invoke('claude-accounts:update', id, updates),
    server: ({ api }, id, updates) => api.settings.claudeAccounts.rename(id, updates)
  }),
  claudeAccountReorder: viaServer<[string[]], void>({
    ipc: (ids) => ipcRenderer.invoke('claude-accounts:reorder', ids),
    server: ({ api }, ids) => api.settings.claudeAccounts.reorder(ids)
  }),
  claudeAccountRemove: viaServer<[string], boolean>({
    ipc: (id) => ipcRenderer.invoke('claude-accounts:remove', id),
    server: ({ api }, id) => api.settings.claudeAccounts.remove(id)
  }),
  claudeAccountSetToken: viaServer<[string, string], UsageRead>({
    ipc: (id, token) => ipcRenderer.invoke('claude-accounts:set-token', id, token),
    server: ({ api }, id, token) =>
      api.settings.claudeAccounts.setToken(id, token).then(loose<UsageRead>)
  }),
  claudeAccountClearToken: viaServer<[string], void>({
    ipc: (id) => ipcRenderer.invoke('claude-accounts:clear-token', id),
    server: ({ api }, id) => api.settings.claudeAccounts.clearToken(id)
  }),
  onClaudeAccountsChanged: viaServerEvent(
    'claude-accounts:changed',
    'accounts.claude_changed',
    (event) => [...event.accounts] as unknown[],
    async (api) => [[...(await api.settings.claudeAccounts.list())] as unknown[]]
  ),
  // Codex accounts (ADR 0002): a home per account; no credential crosses.
  codexAccountsList: viaServer<[], unknown[]>({
    ipc: () => ipcRenderer.invoke('codex-accounts:list'),
    server: async ({ api }) => [...(await api.settings.codexAccounts.list())]
  }),
  codexAccountAdd: viaServer<[{ label: string; kind?: 'chatgpt' | 'apiKey' }], unknown>({
    ipc: (input) => ipcRenderer.invoke('codex-accounts:add', input),
    server: ({ api }, input) => api.settings.codexAccounts.add(input.label, input.kind)
  }),
  codexAccountUpdate: viaServer<[string, { label?: string }], unknown>({
    ipc: (id, updates) => ipcRenderer.invoke('codex-accounts:update', id, updates),
    server: ({ api }, id, updates) => api.settings.codexAccounts.rename(id, updates)
  }),
  codexAccountReorder: viaServer<[string[]], void>({
    ipc: (ids) => ipcRenderer.invoke('codex-accounts:reorder', ids),
    server: ({ api }, ids) => api.settings.codexAccounts.reorder(ids)
  }),
  codexAccountRemove: viaServer<[string], boolean>({
    ipc: (id) => ipcRenderer.invoke('codex-accounts:remove', id),
    server: ({ api }, id) => api.settings.codexAccounts.remove(id)
  }),
  codexAccountClearCredential: viaServer<[string], void>({
    ipc: (id) => ipcRenderer.invoke('codex-accounts:clear-credential', id),
    server: ({ api }, id) => api.settings.codexAccounts.clearCredential(id)
  }),
  onCodexAccountsChanged: viaServerEvent(
    'codex-accounts:changed',
    'accounts.codex_changed',
    (event) => [...event.accounts] as unknown[],
    async (api) => [[...(await api.settings.codexAccounts.list())] as unknown[]]
  ),
  // The login flows: a job's status, link and reason cross; nothing else.
  // The API key is the one field of one command, redacted in the contract.
  accountLoginStart: viaServer<['claude' | 'codex', string], unknown>({
    ipc: (provider, accountId) => ipcRenderer.invoke('accounts:login-start', provider, accountId),
    server: ({ api }, provider, accountId) => api.settings.logins.start(provider, accountId)
  }),
  accountLoginApiKey: viaServer<[string, string], unknown>({
    ipc: (accountId, apiKey) => ipcRenderer.invoke('accounts:login-api-key', accountId, apiKey),
    server: ({ api }, accountId, apiKey) => api.settings.logins.startApiKey(accountId, apiKey)
  }),
  accountLoginInput: viaServer<[string, string], void>({
    ipc: (jobId, text) => ipcRenderer.invoke('accounts:login-input', jobId, text),
    server: ({ api }, jobId, text) => api.settings.logins.input(jobId, text)
  }),
  accountLoginCancel: viaServer<[string], void>({
    ipc: (jobId) => ipcRenderer.invoke('accounts:login-cancel', jobId),
    server: ({ api }, jobId) => api.settings.logins.cancel(jobId)
  }),
  accountLoginList: viaServer<[], unknown[]>({
    ipc: () => ipcRenderer.invoke('accounts:login-list'),
    server: async ({ api }) => [...(await api.settings.logins.list())]
  }),
  onAccountLoginProgress: viaServerEvent(
    'accounts:login-progress',
    'accounts.login_progressed',
    (event) => event.job as unknown,
    // A standalone server carries no login job and refuses the list; nothing is delivered.
    async (api) => [...(await api.settings.logins.list())] as unknown[]
  ),
  // The Antasphere account (PRDCT-3259): the status crosses, in and out;
  // the login itself and its tokens stay on the server. A sign-in answers
  // this preload the browser handoff (the authorization URL, bound to the
  // login's generation), which goes to main to open and never to the page:
  // the page gets the status. A browser main refuses or cannot open is not
  // a failed sign-in: the login waits, and the status says so.
  antasphereAccountGet: viaServer<[], unknown>({
    ipc: () => ipcRenderer.invoke('antasphere-account:get'),
    server: ({ api }) => api.settings.antasphere.status()
  }),
  antasphereAccountSignIn: async (): Promise<unknown> => {
    const mine = nextAccountOp()
    const { status, handoff } = await antasphereSignIn()
    if (handoff && mine === accountOp) {
      // Confirmed with the login's own manager at the last moment, then
      // opened by main, which checks the target against its own issuer. A
      // confirmation that fails or cannot be had opens nothing; neither
      // outcome is a failed sign-in, since the login waits regardless.
      const current = await antasphereConfirmHandoff(handoff).catch(() => false)
      if (current === true && mine === accountOp) {
        await ipcRenderer.invoke('antasphere-account:open-browser', handoff).catch(() => undefined)
      }
    }
    return status
  },
  antasphereAccountCancel: (): Promise<unknown> => {
    nextAccountOp()
    return antasphereCancel()
  },
  antasphereAccountSignOut: (): Promise<unknown> => {
    nextAccountOp()
    return antasphereSignOut()
  },
  antasphereAccountDismiss: viaServer<[], unknown>({
    ipc: () => ipcRenderer.invoke('antasphere-account:dismiss'),
    server: ({ api }) => api.settings.antasphere.dismiss()
  }),
  onAntasphereAccountChanged: (callback: (status: unknown) => void): (() => void) =>
    antasphereChanged((status) => {
      onAccountStatus(status)
      callback(status)
    }),
  // Codex usage is per account like Claude's (the machine's home when omitted).
  getCodexUsageLimits: viaServer<[string?, { force?: boolean }?], UsageRead>({
    ipc: (accountId, options) => ipcRenderer.invoke('usage:get-codex-limits', accountId, options),
    server: ({ api }, accountId, options) =>
      api.settings.usage.readCodex(accountId, options).then(loose<UsageRead>)
  }),
  getAntigravityUsageLimits: viaServer<[{ force?: boolean }?], UsageRead>({
    ipc: (options) => ipcRenderer.invoke('usage:get-antigravity-limits', options),
    server: ({ api }, options) => api.settings.usage.readAntigravity(options).then(loose<UsageRead>)
  }),
  getVibeUsageLimits: viaServer<[{ force?: boolean }?], UsageRead>({
    ipc: (options) => ipcRenderer.invoke('usage:get-vibe-limits', options),
    server: ({ api }, options) => api.settings.usage.readVibe(options).then(loose<UsageRead>)
  }),
  getCodexUsageSnapshot: viaServer<[], Record<string, UsageRead>>({
    ipc: () => ipcRenderer.invoke('usage:codex-snapshot'),
    server: ({ api }) => api.settings.usage.codexSnapshot().then(loose<Record<string, UsageRead>>)
  }),
  onCodexAccountUsage: viaServerEvent(
    'usage:codex-account',
    'usage.codex_read',
    (event) => ({ accountId: event.accountId, result: event.result as unknown }),
    async (api) => usageCatchUp(await api.settings.usage.codexSnapshot())
  ),
  // A session moved to another account: the same tab, its process restarted
  // on the account with the conversation resumed (ADR 0002). Routed like
  // every other session call: the restart is the server's `RestartSession`
  // once the shell names an endpoint. Main's own PTY manager holds no spawn
  // for a tab the separate server owns, so over IPC alone every switch on a
  // packaged app (the Switch account menu, the automatic switch at a limit,
  // the Play button) answered "cannot be restarted from here" and did
  // nothing; the agent tools' `clave_switch_account` already went this way.
  // The server publishes `session.restarted` for the move too; the window
  // applies one or the other, never both (`lib/restart-ownership.ts`).
  restartSession: viaServer<
    [string, RestartOverridesInput, string | undefined],
    (SessionInfo & { resumed: boolean; requestId?: string }) | { error: string }
  >({
    ipc: (id, overrides) => ipcRenderer.invoke('pty:restart', id, overrides),
    server: (
      { api },
      id,
      {
        resendRejected,
        onlyIfStopped,
        adapterId,
        model,
        resume,
        firstMessage,
        continuedFrom,
        // Lane D (PRDCT-4427): the view a move onto the chat opens in.
        viewId,
        ...account
      },
      requestId
    ) =>
      // The provider switch (PRDCT-4300) rides the wire as its own object,
      // carrying a field only when it is set.
      (adapterId !== undefined
        ? api.sessions.restart(
            id,
            Object.fromEntries(Object.entries(account).filter(([, v]) => typeof v === 'string')),
            resendRejected === true,
            requestId,
            onlyIfStopped === true,
            {
              adapterId,
              ...(model !== undefined && { model }),
              ...(resume !== undefined && { resume }),
              ...(firstMessage !== undefined && { firstMessage }),
              ...(continuedFrom !== undefined && { continuedFrom }),
              // Lane D (PRDCT-4427).
              ...(viewId ? { viewId } : {})
            }
          )
        : onlyIfStopped === true
          ? api.sessions.restart(
              id,
              // The wire's account carries a field only when it is set.
              Object.fromEntries(Object.entries(account).filter(([, v]) => typeof v === 'string')),
              resendRejected === true,
              requestId,
              true
            )
          : api.sessions.restart(
              id,
              Object.fromEntries(Object.entries(account).filter(([, v]) => typeof v === 'string')),
              resendRejected === true,
              requestId
            )
      ).then(loose<SessionInfo & { resumed: boolean; requestId?: string }>)
  }),
  getPiUsage: viaServer<['today' | '7d' | '30d' | 'all'], PiUsageTotals>({
    ipc: (range) => ipcRenderer.invoke('usage:get-pi', range),
    server: ({ api }, range) => api.settings.usage.readPi(range).then(loose<PiUsageTotals>)
  }),

  // Git
  gitCheckIgnored: (cwd: string, paths: string[]) =>
    ipcRenderer.invoke('git:check-ignored', cwd, paths),
  getGitStatus: (cwd: string) => ipcRenderer.invoke('git:status', cwd),
  gitRemoteUrl: (cwd: string) => ipcRenderer.invoke('git:remote-url', cwd),
  getGitStatusBatch: (paths: string[]) => ipcRenderer.invoke('git:status-batch', paths),
  gitFetch: (cwd: string) => ipcRenderer.invoke('git:fetch', cwd),
  gitFetchBatch: (paths: string[]) => ipcRenderer.invoke('git:fetch-batch', paths),
  gitWatchRepos: (subscriberId: string, paths: string[]) =>
    ipcRenderer.invoke('git:watch-repos', subscriberId, paths),
  gitUnwatchRepos: (subscriberId: string) => ipcRenderer.invoke('git:unwatch-repos', subscriberId),
  onGitReposChanged: (callback: (repos: string[]) => void) =>
    createIpcListener<[string[]]>('git:repos-changed', callback),
  discoverGitRepos: (cwd: string, force?: boolean) =>
    ipcRenderer.invoke('git:discover-repos', cwd, force),
  gitStage: (cwd: string, files: string[]) => ipcRenderer.invoke('git:stage', cwd, files),
  gitUnstage: (cwd: string, files: string[]) => ipcRenderer.invoke('git:unstage', cwd, files),
  gitCommit: (cwd: string, message: string) => ipcRenderer.invoke('git:commit', cwd, message),
  gitPush: (cwd: string) => ipcRenderer.invoke('git:push', cwd),
  gitPublishBranch: (cwd: string) => ipcRenderer.invoke('git:publish-branch', cwd),
  gitPull: (cwd: string, strategy?: 'auto' | 'merge' | 'rebase' | 'ff-only') =>
    ipcRenderer.invoke('git:pull', cwd, strategy),
  gitDiscard: (cwd: string, files: Array<{ path: string; status: string; staged: boolean }>) =>
    ipcRenderer.invoke('git:discard', cwd, files),
  gitDiff: (cwd: string, filePath: string, staged: boolean, isUntracked: boolean) =>
    ipcRenderer.invoke('git:diff', cwd, filePath, staged, isUntracked),
  gitLog: (cwd: string, maxCount?: number) => ipcRenderer.invoke('git:log', cwd, maxCount),
  gitOutgoingCommits: (cwd: string) => ipcRenderer.invoke('git:outgoing-commits', cwd),
  gitIncomingCommits: (cwd: string) => ipcRenderer.invoke('git:incoming-commits', cwd),
  gitRangeFiles: (cwd: string, direction: GitRangeDirection) =>
    ipcRenderer.invoke('git:range-files', cwd, direction),
  gitRangeDiff: (cwd: string, direction: GitRangeDirection, filePath: string) =>
    ipcRenderer.invoke('git:range-diff', cwd, direction, filePath),
  gitCommitFiles: (cwd: string, hash: string) => ipcRenderer.invoke('git:commit-files', cwd, hash),
  gitCommitDiff: (cwd: string, hash: string, filePath: string) =>
    ipcRenderer.invoke('git:commit-diff', cwd, hash, filePath),
  // The git panel's two one-shots run where this Mac's helpers run
  // (PRDCT-4330): on the server behind the window when there is one (it owns
  // the helpers' preference and the accounts), in main when it runs in-process.
  gitGenerateCommitMessage: viaHelperHost<[string], string>({
    ipc: (cwd) => ipcRenderer.invoke('git:generate-commit-message', cwd),
    server: ({ api }, cwd) => api.git.generateCommitMessage(cwd)
  }),
  gitMagicSync: (repoPaths: string[]) => ipcRenderer.invoke('git:magic-sync', repoPaths),
  gitMagicPull: (repoPaths: string[]) => ipcRenderer.invoke('git:magic-pull', repoPaths),
  gitRefreshRemotes: (repoPaths: string[]) => ipcRenderer.invoke('git:refresh-remotes', repoPaths),
  // One channel for both batch ops — the payload's `op` says which.
  onGitBatchProgress: (callback: (progress: GitBatchProgress) => void) =>
    createIpcListener<[GitBatchProgress]>('git:batch-progress', callback),
  gitJourney: (cwd: string, maxCount?: number) => ipcRenderer.invoke('git:journey', cwd, maxCount),
  gitSummarizePush: viaHelperHost<
    [string, string[], string],
    { title: string; description: string }
  >({
    ipc: (cwd, commitMessages, diffStats) =>
      ipcRenderer.invoke('git:summarize-push', cwd, commitMessages, diffStats),
    server: async ({ api }, cwd, commitMessages, diffStats) => ({
      ...(await api.git.summarizePush(cwd, commitMessages, diffStats))
    })
  }),

  showNotification: (options: { title: string; body: string; sessionId: string }) =>
    ipcRenderer.invoke('notification:show', options),

  onNotificationClicked: (callback: (sessionId: string) => void) =>
    createIpcListener<[string]>('notification:clicked', callback),

  // ── Locations ──
  locationList: () => ipcRenderer.invoke('location:list'),
  locationAdd: (loc: unknown, password?: string) =>
    ipcRenderer.invoke('location:add', loc, password),
  locationUpdate: (id: string, updates: unknown) =>
    ipcRenderer.invoke('location:update', id, updates),
  locationRemove: (id: string) => ipcRenderer.invoke('location:remove', id),
  locationTestConnection: (id: string) => ipcRenderer.invoke('location:test-connection', id),
  locationInstallPlugin: (id: string) => ipcRenderer.invoke('location:install-plugin', id),

  // ── SSH / Remote Terminal ──
  sshConnect: (locationId: string) => ipcRenderer.invoke('ssh:connect', locationId),
  sshDisconnect: (locationId: string) => ipcRenderer.invoke('ssh:disconnect', locationId),
  sshOpenShell: (locationId: string, cwd?: string) =>
    ipcRenderer.invoke('ssh:open-shell', locationId, cwd),
  sshShellWrite: (shellId: string, data: string) =>
    ipcRenderer.send('ssh:shell-write', shellId, data),
  sshShellResize: (shellId: string, cols: number, rows: number) =>
    ipcRenderer.send('ssh:shell-resize', shellId, cols, rows),
  sshExec: (locationId: string, command: string) =>
    ipcRenderer.invoke('ssh:exec', locationId, command),
  sshShellClose: (shellId: string) => ipcRenderer.invoke('ssh:shell-close', shellId),
  onSshShellData: (shellId: string, callback: (data: string) => void) =>
    createIpcListener<[string]>(`ssh:shell-data:${shellId}`, callback),
  onSshShellExit: (shellId: string, callback: (exitCode: number) => void) =>
    createIpcListener<[number]>(`ssh:shell-exit:${shellId}`, callback),
  onSshConnectionClosed: (callback: (locationId: string) => void) =>
    createIpcListener<[string]>('ssh:connection-closed', callback),

  // ── Remote FS (SFTP) ──
  sftpReadDir: (locationId: string, dirPath: string) =>
    ipcRenderer.invoke('sftp:read-dir', locationId, dirPath),
  sftpReadFile: (locationId: string, filePath: string) =>
    ipcRenderer.invoke('sftp:read-file', locationId, filePath),
  sftpStat: (locationId: string, filePath: string) =>
    ipcRenderer.invoke('sftp:stat', locationId, filePath),

  // ── Agents ──
  agentList: (locationId: string) => ipcRenderer.invoke('agent:list', locationId),
  agentConnect: (locationId: string) => ipcRenderer.invoke('agent:connect', locationId),
  agentDisconnect: (locationId: string) => ipcRenderer.invoke('agent:disconnect', locationId),
  agentSessions: (locationId: string) => ipcRenderer.invoke('agent:sessions', locationId),
  agentChatHistory: (locationId: string, sessionKey: string) =>
    ipcRenderer.invoke('agent:chat-history', locationId, sessionKey),
  agentSend: (agentId: string, locationId: string, content: string) =>
    ipcRenderer.invoke('agent:send', agentId, locationId, content),
  onAgentMessage: (agentId: string, callback: (message: unknown) => void) =>
    createIpcListener<[unknown]>(`agent:on-message:${agentId}`, callback),
  onAgentsUpdated: (callback: (locationId: string, agents: unknown[]) => void) =>
    createIpcListener<[string, unknown[]]>('agent:agents-updated', callback),

  // ── The workspace files (wave 3, lane A): every call goes to the server
  // once main names it, over IPC before; the review dialog stays the shell's
  // either way (`workspaceFilesRelay` above and `clave:review-dialog`). ──
  readClaveFile: viaServer<[string, string?], ClaveFileReadResult | null>({
    ipc: (absolutePath, rootDir) => ipcRenderer.invoke('clave:read-file', absolutePath, rootDir),
    server: async (backing, absolutePath, rootDir) => {
      const { api, push } = backing
      // The review this read may need arrives on the push channel: the
      // listener is bound and the socket WELCOMED before the read goes out,
      // or the server could publish the review before this window hears
      // events and the read would wait for an answer nobody can give (wave
      // 2's lost-event shape).
      wireWorkspaceFiles(backing)
      await pushOpenOrFail(push)
      const read = workspaceFilesRelay.begin()
      try {
        return loose<ClaveFileReadResult | null>(
          await api.workspaceFiles.read(absolutePath, {
            requestId: read.requestId,
            ...(rootDir !== undefined && { rootDir })
          })
        )
      } finally {
        read.done()
      }
    }
  }),
  writeClaveFile: viaServer<[string, ClaveFileWriteData, string?], void>({
    ipc: (absolutePath, data, rootDir) =>
      ipcRenderer.invoke('clave:write-file', absolutePath, data, rootDir),
    // The preload's write type is the contract's shape with the renderer's
    // mutability (the contract was written from it); the cast is of that alone.
    server: ({ api }, absolutePath, data, rootDir) =>
      api.workspaceFiles.write(absolutePath, loose(data), rootDir)
  }),
  watchClaveFile: (absolutePath: string): Promise<void> => {
    watchWorkspaceFilesServer()
    return serverRouter.backing().then(
      (backing) => workspaceFileWatches.watch(absolutePath, backing ? 'server' : 'ipc'),
      () => workspaceFileWatches.watch(absolutePath, 'ipc')
    )
  },
  unwatchClaveFile: (absolutePath: string): Promise<void> =>
    workspaceFileWatches.unwatch(absolutePath),
  // The change listener binds its push side when the server IS there
  // (`viaServerEvent`, which every server-event listener goes through since
  // wave 4's lane B; wave 3's lane A met the one-shot ask here first, round 5
  // of its verifier on the real app, once the ledger had moved the watch to
  // the server and nothing came over IPC any more). No catch-up: a change is
  // a path, and the window re-reads the file on hearing it.
  onClaveFileChanged: viaServerEvent(
    'clave:file-changed',
    'workspace_files.changed',
    (event) => event.path
  ),
  saveFileDialog: (defaultName: string, filters: { name: string; extensions: string[] }[]) =>
    ipcRenderer.invoke('dialog:saveFile', defaultName, filters),
  getDownloadsPath: () => ipcRenderer.invoke('app:get-downloads-path') as Promise<string>,
  getUserDataPath: () => ipcRenderer.invoke('app:get-user-data-path') as Promise<string>,
  claveFileExists: viaServer<[string], boolean>({
    ipc: (absolutePath) => ipcRenderer.invoke('clave:file-exists', absolutePath),
    server: ({ api }, absolutePath) => api.workspaceFiles.exists(absolutePath)
  }),
  discoverClaveFiles: viaServer<[string], { name: string; path: string; rootDir: string | null }[]>(
    {
      ipc: (folderPath) => ipcRenderer.invoke('clave:discover-files', folderPath),
      server: async ({ api }, folderPath) =>
        loose([...(await api.workspaceFiles.discover(folderPath))])
    }
  ),
  discoverClaveFilesRecursive: viaServer<
    [string, { patterns?: string[]; exclude?: string[]; maxDepth?: number; workspaceId?: string }?],
    { name: string; path: string; rootDir: string }[]
  >({
    ipc: (rootDir, config) => ipcRenderer.invoke('clave:discover-files-recursive', rootDir, config),
    server: async ({ api }, rootDir, config) =>
      loose([...(await api.workspaceFiles.discoverRecursive(rootDir, config))])
  }),
  readAutoDiscoverConfig: viaServer<
    [string],
    { enabled: boolean; patterns?: string[]; exclude?: string[]; maxDepth?: number } | null
  >({
    ipc: (filePath) => ipcRenderer.invoke('clave:read-auto-discover', filePath),
    server: async ({ api }, filePath) => loose(await api.workspaceFiles.autoDiscover(filePath))
  }),
  readImageAsDataUrl: viaServer<[string], string | null>({
    ipc: (absolutePath) => ipcRenderer.invoke('clave:read-image', absolutePath),
    server: ({ api }, absolutePath) => api.workspaceFiles.image(absolutePath)
  }),
  skinsList: () => ipcRenderer.invoke('skins:list'),
  skinsActivate: (id: string) => ipcRenderer.invoke('skins:activate', id),
  skinsImport: (source?: string) => ipcRenderer.invoke('skins:import', source),
  skinsRemove: (id: string) => ipcRenderer.invoke('skins:remove', id),
  onSkinsChanged: (callback: (state: import('@clave/skins/types').SkinState) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      state: import('@clave/skins/types').SkinState
    ): void => callback(state)
    ipcRenderer.on('skins:changed', listener)
    return () => {
      ipcRenderer.removeListener('skins:changed', listener)
    }
  },
  preferencesGet: (key: string) => ipcRenderer.invoke('preferences:get', key),
  preferencesSet: (key: string, value: unknown) =>
    ipcRenderer.invoke('preferences:set', key, value),
  onRecommendedAccountChanged: (callback: (enabled: boolean) => void) =>
    createIpcListener<[boolean]>('accounts:recommended-launch-changed', callback),
  // ── Launch settings (src/main/launch-settings.ts): the interaction mode and
  // the per-harness preferred model and permission rung, one record ──
  launchSettingsGet: () =>
    ipcRenderer.invoke('launch-settings:get') as Promise<
      import('../shared/harness').LaunchSettings
    >,
  launchSettingsSet: (patch: import('../shared/harness').LaunchSettingsPatch) =>
    ipcRenderer.invoke('launch-settings:set', patch) as Promise<
      import('../shared/harness').LaunchSettings
    >,
  onLaunchSettingsChanged: (
    callback: (settings: import('../shared/harness').LaunchSettings) => void
  ) =>
    createIpcListener<[import('../shared/harness').LaunchSettings]>(
      'launch-settings:changed',
      callback
    ),
  /** The model a fresh chat on this adapter starts on, as main remembers it
   *  (PRDCT-4420): the one read, from the file it is written to. */
  launchRememberedModel: (adapterId: string) =>
    ipcRenderer.invoke('launch-settings:remembered-model', adapterId) as Promise<string | null>,
  // ── Microphone (the Audio settings page's OS surface) ──
  getMicAccess: () => ipcRenderer.invoke(MIC_GET_ACCESS_CHANNEL) as Promise<MicAccessState>,
  requestMicAccess: () => ipcRenderer.invoke(MIC_REQUEST_ACCESS_CHANNEL) as Promise<MicAccessState>,
  openMicPrivacySettings: () => ipcRenderer.invoke(MIC_OPEN_SETTINGS_CHANNEL) as Promise<void>,
  openSoundSettings: () => ipcRenderer.invoke(MIC_OPEN_SOUND_SETTINGS_CHANNEL) as Promise<void>,
  keymapsLoad: () => ipcRenderer.invoke('keymaps:load'),
  keymapsSave: (value: unknown) => ipcRenderer.invoke('keymaps:save', value),
  keymapsImport: () => ipcRenderer.invoke('keymaps:import') as Promise<string | null>,
  keymapsExport: (json: string) => ipcRenderer.invoke('keymaps:export', json) as Promise<boolean>,
  onKeymapsChanged: (callback: (value: unknown) => void) =>
    createIpcListener<[unknown]>('keymaps:changed', callback),
  // Folio's updates (PRDCT-4832): this window's status, the key's routing.
  updatesReport: (status: {
    active: boolean
    playing: boolean
    speaking: boolean
    oldestAt: number | null
  }) => ipcRenderer.send('updates:status', status),
  updatesToggle: () => ipcRenderer.invoke('updates:toggle') as Promise<boolean>,
  onUpdatesToggle: (callback: () => void) => createIpcListener<[]>('updates:toggle', callback),
  onUpdatesElsewhere: (callback: (speaking: boolean) => void) =>
    createIpcListener<[boolean]>('updates:elsewhere', callback),
  onUpdatesYield: (callback: () => void) => createIpcListener<[]>('updates:yield', callback),
  updatesKeyEverywhere: {
    get: () => ipcRenderer.invoke('updates:key-everywhere:get') as Promise<boolean>,
    set: (value: boolean) =>
      ipcRenderer.invoke('updates:key-everywhere:set', value) as Promise<boolean>
  },
  trustWorkspaceRoot: viaServer<[string], void>({
    ipc: (root) => ipcRenderer.invoke('clave:trust-root', root),
    server: ({ api }, root) => api.workspaceFiles.trustRoot(root)
  }),
  untrustWorkspaceRoot: viaServer<[string], void>({
    ipc: (root) => ipcRenderer.invoke('clave:untrust-root', root),
    server: ({ api }, root) => api.workspaceFiles.untrustRoot(root)
  }),
  listTrustedRoots: viaServer<[], string[]>({
    ipc: () => ipcRenderer.invoke('clave:list-trusted-roots'),
    server: async ({ api }) => [...(await api.workspaceFiles.trustedRoots())]
  }),

  // ── Extensions (inventory of installed plugins/skills/MCP + management) ──
  extensionsGetInventory: (configDir?: string) =>
    ipcRenderer.invoke('extensions:get-inventory', configDir),
  extensionsInstallPlugin: (pluginId: string, scope: string, configDir?: string) =>
    ipcRenderer.invoke('extensions:install-plugin', pluginId, scope, configDir),
  extensionsUninstallPlugin: (pluginId: string, scope: string, configDir?: string) =>
    ipcRenderer.invoke('extensions:uninstall-plugin', pluginId, scope, configDir),
  extensionsSetPluginEnabled: (
    pluginId: string,
    enabled: boolean,
    scope: string,
    configDir?: string
  ) => ipcRenderer.invoke('extensions:set-plugin-enabled', pluginId, enabled, scope, configDir),
  extensionsAddMarketplace: (source: string, configDir?: string) =>
    ipcRenderer.invoke('extensions:add-marketplace', source, configDir),
  extensionsRemoveMarketplace: (name: string, configDir?: string) =>
    ipcRenderer.invoke('extensions:remove-marketplace', name, configDir),

  // ── Telemetry ──
  telemetryGetState: () =>
    ipcRenderer.invoke('telemetry:get-state') as Promise<{
      enabled: boolean
      installId: string | null
      lastPingAt: string | null
      noticeShown: boolean
    }>,
  telemetrySetEnabled: (enabled: boolean) => ipcRenderer.invoke('telemetry:set-enabled', enabled),
  telemetrySetNoticeShown: () => ipcRenderer.invoke('telemetry:set-notice-shown'),

  // ── Feedback ──
  feedbackGetState: () =>
    ipcRenderer.invoke('feedback:get-state') as Promise<{ collapsed: boolean }>,
  feedbackSetCollapsed: () => ipcRenderer.invoke('feedback:set-collapsed'),
  feedbackSubmit: (submission: { email: string; message?: string }) =>
    ipcRenderer.invoke('feedback:submit', submission) as Promise<
      { ok: true } | { ok: false; error: string }
    >,

  // ── Triage (issue #227): over IPC only, never routed to the server, whose
  // failure is one of the things a triage must be able to describe ──
  triagePrepare: () => ipcRenderer.invoke(TRIAGE_IPC.prepare) as Promise<TriagePrepareResult>,
  triageSnapshot: () => ipcRenderer.invoke(TRIAGE_IPC.snapshot) as Promise<TriageSnapshot>,

  // ── Lane D: the settings are served (their methods sit in their sections above) ──

  // ── Lane F: the shell ──

  // ── Lane B (harness wave): provider connections ──
  // PRDCT-4426: the key goes in once, in `providerConnectionSetKey`, and comes
  // back in no answer and no event, on either road: a connection says `hasKey`.
  providerConnectionsList: viaServer<[], ProviderConnection[]>({
    ipc: () => ipcRenderer.invoke('provider-connections:list'),
    server: async ({ api }) =>
      loose<ProviderConnection[]>([...(await api.settings.providerConnections.list())])
  }),
  // PRDCT-4496: main reads the person's Pi default on the machine whose Pi runs,
  // over the connections the window lists (a separate server's own).
  providerPiStartModels: (
    connections?: readonly unknown[]
  ): Promise<Record<string, import('../shared/pi-start-model').PiStartModel>> =>
    ipcRenderer.invoke('provider-connections:pi-start-models', connections),
  providerConnectionAdd: viaServer<[ProviderConnectionAddInput], ProviderConnection>({
    ipc: (input) => ipcRenderer.invoke('provider-connections:add', input),
    server: async ({ api }, input) =>
      loose<ProviderConnection>(await api.settings.providerConnections.add(input))
  }),
  providerConnectionRename: viaServer<[string, string], ProviderConnection>({
    ipc: (id, label) => ipcRenderer.invoke('provider-connections:rename', id, label),
    server: async ({ api }, id, label) =>
      loose<ProviderConnection>(await api.settings.providerConnections.rename(id, label))
  }),
  providerConnectionRemove: viaServer<[string], boolean>({
    ipc: (id) => ipcRenderer.invoke('provider-connections:remove', id),
    server: ({ api }, id) => api.settings.providerConnections.remove(id)
  }),
  providerConnectionSetKey: viaServer<[string, string], ProviderConnection>({
    ipc: (id, apiKey) => ipcRenderer.invoke('provider-connections:set-key', id, apiKey),
    server: async ({ api }, id, apiKey) =>
      loose<ProviderConnection>(await api.settings.providerConnections.setKey(id, apiKey))
  }),
  onProviderConnectionsChanged: viaServerEvent(
    'provider-connections:changed',
    'accounts.providers_changed',
    (event) => [...event.connections] as unknown[],
    async (api) => [[...(await api.settings.providerConnections.list())] as unknown[]]
  ),
  // Lane C of the harness wave (PRDCT-4496): the models catalogue, the window's
  // server's when it has one, so a window on a server lists that server's models.
  modelsCatalogRead: viaServer<
    [input?: { providerIds?: string[]; force?: boolean }],
    ModelsCatalogView
  >({
    ipc: (input) => ipcRenderer.invoke('models-catalog:read', input ?? {}),
    server: async ({ api }, input) =>
      loose<ModelsCatalogView>(await api.settings.modelsCatalog.read(input ?? {}))
  }),

  // Lane C of the harness wave (PRDCT-4496): a connection's usage line, the
  // window's server's when it has one, where that server's connection lives.
  providerUsageRead: viaServer<
    [input: { connectionId: string; force?: boolean }],
    ProviderUsageLineView
  >({
    ipc: (input) => ipcRenderer.invoke('provider-usage:read', input),
    server: async ({ api }, input) =>
      loose<ProviderUsageLineView>(await api.settings.providerUsage.read(input))
  }),

  // PRDCT-4551: what Pi and OpenCode tabs used, per connection, the window's
  // server's when it has one, where its tabs run.
  harnessUsageRead: viaServer<[input: { range: HarnessUsageRange }], HarnessUsageView>({
    ipc: (input) => ipcRenderer.invoke('harness-usage:read', input),
    server: async ({ api }, input) =>
      loose<HarnessUsageView>(await api.settings.harnessUsage.read(input))
  })
}

contextBridge.exposeInMainWorld(
  'electronAPI',
  createFleetDesktop(electronAPI as unknown as ElectronAPI, {
    invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
    changed: (callback) => createIpcListener('server:fleet:changed', callback),
    versions: (callback) => createIpcListener('server:fleet:versions-changed', callback),
    connect: async (endpoint) => {
      const { connectThroughNode } = await loadNodeClient()
      return connectThroughNode(endpoint, { client: 'clave-fleet-preload' })
    }
  })
)

/**
 * `--test-no-activate` again, this time so the RENDERER can see it.
 *
 * The main process reads this flag off the app's own command line
 * (`src/main/test-mode.ts`) and, when it is set, repeats it into the window's
 * `additionalArguments` — which is what puts it on the argv read here. A
 * preload's own `process.argv` is the RENDERER process's command line and
 * carries Chromium's switches, not the app's, so without that repeat this
 * lookup finds nothing.
 *
 * What it gates: the E2E-only seams that must not exist in a shipped app, such
 * as the updater store handle a spec writes through. Never passed in a build a
 * user runs, so those seams are absent there.
 */
contextBridge.exposeInMainWorld('__claveTestMode', process.argv.includes('--test-no-activate'))
