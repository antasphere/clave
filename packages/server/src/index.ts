/**
 * `@clave/server`: Clave's server on `@structure-ai`. The buses, the event
 * store, the HTTP API and the push channel, composed in `runtime.ts` for any
 * listener; `embedded.ts` is the in-process entry Electron main calls and
 * the standalone entry runs. One folder per domain (`sessions/`, `clients/`),
 * each with its port and its handler list; `ports.ts` gathers the ports an
 * entry provides.
 */
export { startEmbedded, type EmbeddedOptions, type EmbeddedServer } from './embedded'
export { PortsLive, type ServerPorts, type Unsubscribe } from './ports'
export { ServerEvents, type ServerEventsService } from './events'
export { PushHub, type PushSocket, type PushPeer } from './push/hub'
export { PushHubService, pushRoute } from './push/route'
export { bearerAuth, safeEqual, tokenMatches } from './auth'
export { corsForLoopback, isLoopbackOrigin, isOwnPageOrigin } from './cors'
export { ServerLive, ServicesLive, BusesLive, type ServerOptions } from './runtime'

// ── Lane A: sessions, and the clients the shell registers as ──
export {
  SessionHost,
  type SessionHostService,
  type SessionStreamSource,
  type StartInput,
  sessionHandlers
} from './sessions'
export { ClientRegistry, type ClientRegistryService, clientHandlers } from './clients'

// ── Lane D: settings ──
export {
  SettingsSource,
  unavailable,
  type SettingsSourceService,
  type Awaitable,
  settingsHandlers
} from './settings'

// ── Lane B: terminals, and the port over the wire to the terminal process ──
export {
  Terminals,
  type TerminalsService,
  type TerminalExit,
  type TerminalProcess,
  type TerminalSpawn,
  grpcTerminals,
  LOST_EXIT,
  type GrpcTerminals,
  type GrpcTerminalsOptions
} from './terminals'

// ── Lane C: the sidebar, one layout per window key ──
export * from './sidebar'

// ── Wave 3, lane A: the workspace files (`.clave`), their trust and their watchers ──
export {
  WorkspaceFiles,
  WorkspaceFilesPort,
  ReviewDesk,
  REVIEW_TIMEOUT_MS,
  fileWorkspaceFilesStorage,
  memoryWorkspaceFilesStorage,
  describeElevated,
  sanitizeElevated,
  workspaceFilesHandlers,
  type ReviewRequest,
  type Reviewer,
  type WorkspaceFilesStorage
} from './workspace-files'
// ── Lane D (wave 3): the view requests ──
export { ViewRequests, type ViewRequestsService, viewHandlers } from './views'
// ── Wave 4, lane C: the agent tools' address and tokens ──
export { AgentTokens, type AgentTokensService, agentToolsHandlers } from './agent-tools'
// ── Wave 5, lane C: the plugins ──
export {
  Plugins,
  type PluginsService,
  type PluginsEvent,
  pluginHandlers,
  PluginsEventsLive
} from './plugins'

export { createServerFiles, type ServerFilesOptions, FilesPort, type FilesService } from './files'
// ── PRDCT-4327: the digests read by the server a tab runs on ──
export { DigestsPort, type DigestsService, digestHandlers } from './digests'
// ── PRDCT-4411: the speech of the server a tab runs on ──
export { SpeechPort, type SpeechService, speechHandlers } from './speech'
// ── PRDCT-5179: the decisions the server a tab runs on asks Jev ──
export {
  DecisionsPort,
  type DecisionsService,
  type TabProjectsReadOnHost,
  decisionHandlers
} from './decisions'
// ── PRDCT-4472: the artefacts of the server a session runs on ──
export {
  ArtefactsPort,
  ArtefactRefusal,
  type ArtefactsService,
  type ArtefactEvent,
  type SlidelessSignInOptions,
  artefactHandlers,
  ArtefactsEventsLive
} from './artefacts'
// ── PRDCT-6246: the add-ons and the pages ──
export {
  PagesPort,
  PageRefusal,
  type PagesService,
  addonHandlers,
  PagesEventsLive,
  AddonStore,
  AddonFileRefused,
  PageRegistry,
  isPageKey,
  type PageDefinition,
  applyAddons,
  repositoryRootOf
} from './addons'
// ── PRDCT-4500: a web page on this server's own loopback ──
export {
  LoopbackForwardPort,
  type LoopbackForwardService,
  loopbackHandlers,
  LoopbackHolds,
  LoopbackForwardRefusal,
  type LoopbackHold,
  type LoopbackHoldsDeps,
  allowedLoopbackPorts,
  type PageLike,
  type GroupLike
} from './forward'
// ── Wave wcs1023, lane C: the git domain ──
export { GitPort, type GitService, type GitEvent, gitHandlers, GitEventsLive } from './git'
// ── Issue #266: the server's version and its self-upgrade ──
export {
  APP_RUN_REASON,
  ServerInfoPort,
  type ServerInfoService,
  serverInfoHandlers,
  ServerInfoEventsLive
} from './server-info'
// ── PRDCT-4321: the conversations a server's tabs ran ──
export { HistoryPort, type HistoryService, historyHandlers } from './history'
export { PendingRequests, type RequestInput, type RequestResult } from './requests/service'
export { RequestsPort, type RequestsService } from './requests/port'

export { FileTreeWatcher } from './files/watch'
// ── ADR 0004: the routines ──
export {
  Routines,
  RoutineReportRefusal,
  type RoutinesService,
  type RoutinesEvent,
  type RoutineReportInput,
  routineHandlers
} from './routines'

// ── Mobile wave, lane A: the devices, a phone paired with this server ──
export {
  DevicesPort,
  memoryDeviceStorage,
  type DevicesPortService,
  type DeviceDocumentStorage,
  type RelayAddressPreference,
  DeviceSessions,
  type DeviceSessionsService,
  deviceHandlers,
  DevicesEventsLive,
  deviceMayCall,
  deviceHearsEvent,
  resolveAntasphereIssuer,
  ANTASPHERE_ISSUER_ENV,
  devicesPushTargets,
  type PushTarget,
  type PushTargets
} from './devices'
// ── Issue #407: the relay client in the server (the relay itself lives in antasphere/relay) ──
export {
  insecureRelayAddress,
  startRelayClient,
  type RelayClient,
  type RelayClientOptions,
  type RelayClientState,
  type RelayClientStatus,
  type RelayCredential,
  type RelayCredentialStore
} from './relay/client'
// ── The mobile wave, lane B: the write ledger ──
export {
  SessionWrites,
  WriteLedger,
  fileWriteLedgerStorage,
  memoryWriteLedgerStorage,
  sanitizeReason,
  type LedgerEntry,
  type WriteLedgerStorage
} from './sessions/writes'
