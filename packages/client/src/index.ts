/**
 * `@clave/client`: the typed client of Clave's server. Requests through
 * `createApiClient` (over `@structure-ai/client`, from the shared API type),
 * subscriptions through `PushClient` (the push channel, reconnecting), and
 * `createMethodRouter` for a preload that moves methods to the server one at
 * a time. `createClaveClient` makes the pair from one endpoint.
 */
import { type ApiClientOptions, type ClaveApiClient, createApiClient } from './api'
import { PushClient, type PushClientOptions } from './push-client'

export {
  createApiClient,
  PATIENT_TIMEOUT_MS,
  HISTORY_TIMEOUT_MS,
  type ApiClientOptions,
  type ClaveApiClient
} from './api'
// ── Lane A ──
export { HandoverMissing, type SessionsClient, type StartSessionInput } from './sessions'
export { type ClientsClient, type RegisterClientInput } from './clients'
// ── Lane D: settings ──
export { settingsClient, type SettingsClient } from './settings'
// ── Lane C: the sidebar ──
export { sidebarClient, type SidebarClient } from './sidebar'
// ── Wave 3, lane A: the workspace files ──
export { workspaceFilesClient, type WorkspaceFilesClient } from './workspace-files'
// ── Lane D (wave 3): the view requests ──
export { viewsClient, type ViewsClient, type ViewRequestInput } from './views'
// ── Wave 4, lane C: the agent tools' address and tokens ──
export { agentToolsClient, type AgentToolsClient } from './agent-tools'
// ── Wave 5, lane C: the plugins ──
export { pluginsClient, type PluginsClient } from './plugins'
// ── Lane B: terminals ──
export {
  PushClient,
  pushUrlOf,
  type PushClientOptions,
  type PushSocketConstructor,
  type PushSocketLike,
  type PushStatus,
  type PushStatusDetail,
  type Unsubscribe
} from './push-client'
export { ServerRefused, ServerUnreachable } from './errors'
export {
  createMethodRouter,
  type Backing,
  type Endpoint,
  type MethodRoute,
  type MethodRouter,
  type MethodRouterOptions
} from './router'

export interface ClaveClientOptions extends ApiClientOptions {
  readonly WebSocket?: PushClientOptions['WebSocket']
  readonly client?: string
  readonly backoff?: PushClientOptions['backoff']
}

export interface ClaveClient {
  readonly api: ClaveApiClient
  readonly push: PushClient
  readonly close: () => Promise<void>
}

/** The request client and a connected push client on one endpoint. */
export function createClaveClient(options: ClaveClientOptions): ClaveClient {
  const api = createApiClient(options)
  const push = new PushClient({
    url: options.url,
    token: options.token,
    ...(options.WebSocket && { WebSocket: options.WebSocket }),
    ...(options.client && { client: options.client }),
    ...(options.backoff && { backoff: options.backoff })
  }).connect()
  return {
    api,
    push,
    close: async () => {
      push.close()
      await api.dispose()
    }
  }
}

export { filesClient, type FilesClient } from './files'
export { requestsClient, type RequestsClient } from './requests'
// ── Wave wcs1023, lane C: the git domain ──
export { gitClient, type GitClient } from './git'
// ── PRDCT-4327: the digests ──
export { digestsClient, type DigestsClient } from './digests'
// ── PRDCT-4411: the speech ──
export { speechClient, type SpeechClient } from './speech'
// ── PRDCT-5179: the decisions ──
export {
  decisionsClient,
  type DecisionsClient,
  DecisionsMissing,
  DECISIONS_OUTDATED
} from './decisions'
// ── PRDCT-4472: the artefacts ──
export { artefactsClient, type ArtefactsClient } from './artefacts'
// ── PRDCT-6246: the add-ons and the pages ──
export { addonsClient, type AddonsClient } from './addons'
// ── PRDCT-4500: a web page on the server's own loopback ──
export { loopbackClient, type LoopbackClient } from './loopback'
// ── Issue #266: the server's version and its self-upgrade ──
export { serverInfoClient, type ServerInfoClient, ServerInfoMissing } from './server-info'
export { devicesClient, type DevicesClient } from './devices'
// ── PRDCT-4321: the server's History ──
export { historyClient, type HistoryClient, HistoryMissing } from './history'
// ── ADR 0004: the routines ──
export { routinesClient, type RoutinesClient } from './routines'
