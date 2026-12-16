/**
 * The HTTP API, one group per domain, declared once and shared: the server
 * implements it with `HttpApiBuilder`, the client derives its calls from the
 * type, and a drift between the two is a type error, not a runtime surprise.
 * Commands are POST endpoints and queries GET endpoints through the
 * framework's CQRS bridge, so the bus validates, authorizes and traces every
 * call the same way whatever transport brought it.
 *
 * The pattern, per domain: one `<domain>Group` built from that domain's
 * module and nothing else, added to `ClaveApi` as one line. A lane adds its
 * group and its line; nobody edits another lane's group.
 */
import { GetSessionTimeline } from './timeline'
import { Api, ApiGroup, Health, HttpCqrs, annotate } from '@structure-ai/http'
import { Schema } from 'effect'
import {
  ListClients,
  RegisterClient,
  UnregisterClient,
  ReserveClientRegistration,
  ConfirmClientRegistration,
  ReleaseClientRegistration
} from './clients'
import {
  GetSession,
  GetSessionCapabilities,
  GetSessionCommands,
  ControlSession,
  GetSessionHistory,
  GetSessionModels,
  ListSessions,
  SetSessionView,
  StartSession,
  StopSession,
  WriteSession,
  ResizeSession,
  // ── Wave 4, lane C: the session records and a session's release ──
  DiscardSessionRecord,
  ListAdoptableRecords,
  ReleaseSessions,
  // ── Wave 4, lane D: the last agent tools ──
  ReadSessionScreen,
  RenameSession,
  KeepOnSessionRecord,
  RestartSession,
  SetSessionPage,
  TypeIntoSession,
  // ── PRDCT-4123: which work a session does ──
  ChangeSessionWork,
  // ── PRDCT-4997: which tab a tab is nested under ──
  NestSession,
  // ── PRDCT-5678: a tab hands over to a successor ──
  HandOverSession,
  PreviewHandOver,
  // ── The mobile wave, lane B: whether a client's message landed ──
  GetSessionWriteStatus
} from './sessions'
import { agentToolsGroup } from './agent-tools'
import { settingsGroup } from './settings/api'
import { sidebarGroup } from './sidebar/api'
import { workspaceFilesGroup } from './workspace-files/api'
import { viewsGroup } from './views'
import { pluginsGroup } from './plugins'
import { filesGroup } from './files'
import { requestsGroup } from './requests'
// ── Wave wcs1023, lane C: the git panel on a server's checkout (`git.ts`) ──
import { gitGroup } from './git'
// ── Issue #266: the server's version and its self-upgrade (`server-info.ts`) ──
import { serverInfoGroup } from './server-info'
// ── PRDCT-4321: the conversations a server's tabs ran (`history.ts`) ──
import { historyGroup } from './history'
// ── ADR 0004: the routines (`routines.ts`) ──
import { routinesGroup } from './routines/api'
// ── PRDCT-4327: the digests read by the server a tab runs on (`digests.ts`) ──
import { digestsGroup } from './digests'
// ── Mobile wave, lane A: the devices, a phone paired with this server (`devices.ts`) ──
import { devicesGroup } from './devices'
// ── PRDCT-4411: the speech of the server a tab runs on (`speech.ts`) ──
import { speechGroup } from './speech'
// ── PRDCT-4472: the artefacts of the server a session runs on (`artefacts.ts`) ──
import { artefactsGroup } from './artefacts'
// ── PRDCT-5179: the decisions the server a tab runs on asks Jev (`decisions.ts`) ──
import { decisionsGroup } from './decisions'
// ── PRDCT-6246: the add-ons and the pages (`addons/`) ──
import { addonsGroup } from './addons/api'
// ── PRDCT-4500: a web page on the server's own loopback (`loopback.ts`) ──
import { loopbackGroup } from './loopback'

// ── Sessions (lane A) ──
export const sessionsGroup = ApiGroup.make('sessions')
  .add(HttpCqrs.queryEndpoint('list', '/sessions', ListSessions))
  .add(HttpCqrs.queryEndpoint('get', '/sessions/by-id', GetSession))
  .add(HttpCqrs.commandEndpoint('start', '/sessions/start', StartSession))
  .add(HttpCqrs.commandEndpoint('stop', '/sessions/stop', StopSession))
  .add(
    HttpCqrs.commandEndpoint('write', '/sessions/write', WriteSession).setPayload(
      // encodedSchema drops annotations while rebuilding nested transforms.
      // Apply privacy at the final HTTP boundary, before any host is invoked.
      Schema.encodedSchema(WriteSession.payload).annotations({
        message: () => ({ message: 'Invalid session input.', override: true })
      })
    )
  )
  .add(HttpCqrs.commandEndpoint('resize', '/sessions/resize', ResizeSession))
  .add(HttpCqrs.commandEndpoint('setView', '/sessions/view', SetSessionView))
  .add(HttpCqrs.queryEndpoint('models', '/sessions/models', GetSessionModels))
  .add(HttpCqrs.queryEndpoint('commands', '/sessions/commands', GetSessionCommands))
  .add(HttpCqrs.commandEndpoint('control', '/sessions/control', ControlSession))
  .add(HttpCqrs.queryEndpoint('capabilities', '/sessions/capabilities', GetSessionCapabilities))
  .add(HttpCqrs.queryEndpoint('history', '/sessions/history', GetSessionHistory))
  // ── Wave 4, lane C: the records a window brings back, their discard, a release for a move ──
  .add(HttpCqrs.queryEndpoint('listAdoptable', '/sessions/records', ListAdoptableRecords))
  .add(HttpCqrs.commandEndpoint('discardRecord', '/sessions/records/discard', DiscardSessionRecord))
  .add(HttpCqrs.commandEndpoint('release', '/sessions/release', ReleaseSessions))
  // ── Wave 4, lane D: the last agent tools ──
  .add(HttpCqrs.commandEndpoint('rename', '/sessions/rename', RenameSession))
  .add(HttpCqrs.commandEndpoint('keepOnRecord', '/sessions/keep-on-record', KeepOnSessionRecord))
  .add(HttpCqrs.commandEndpoint('setPage', '/sessions/page', SetSessionPage))
  .add(HttpCqrs.queryEndpoint('screen', '/sessions/screen', ReadSessionScreen))
  .add(HttpCqrs.commandEndpoint('type', '/sessions/type', TypeIntoSession))
  .add(HttpCqrs.commandEndpoint('restart', '/sessions/restart', RestartSession))
  // ── PRDCT-4123: which work a session does ──
  .add(HttpCqrs.commandEndpoint('changeWork', '/sessions/work', ChangeSessionWork))
  // ── PRDCT-4997: which tab a tab is nested under ──
  .add(HttpCqrs.commandEndpoint('nest', '/sessions/nest', NestSession))
  // ── PRDCT-5678: a tab hands over to a successor ──
  .add(HttpCqrs.commandEndpoint('handOver', '/sessions/hand-over', HandOverSession))
  .add(HttpCqrs.queryEndpoint('previewHandOver', '/sessions/hand-over/preview', PreviewHandOver))
  // ── The mobile wave, lane B: whether a message a client minted an id for landed ──
  .add(HttpCqrs.queryEndpoint('writeStatus', '/sessions/writes', GetSessionWriteStatus))
  // Mobile history ordering: the legacy history route keeps its semantics.
  .add(HttpCqrs.queryEndpoint('timeline', '/sessions/timeline', GetSessionTimeline))

// ── Clients (lane A, for the shell) ──
export const clientsGroup = ApiGroup.make('clients')
  .add(HttpCqrs.commandEndpoint('register', '/clients', RegisterClient))
  .add(HttpCqrs.queryEndpoint('list', '/clients', ListClients))
  .add(HttpCqrs.commandEndpoint('unregister', '/clients/unregister', UnregisterClient))
  .add(
    HttpCqrs.commandEndpoint(
      'reserveRegistration',
      '/clients/registrations/v1/reserve',
      ReserveClientRegistration
    )
  )
  .add(
    HttpCqrs.commandEndpoint(
      'confirmRegistration',
      '/clients/registrations/v1/confirm',
      ConfirmClientRegistration
    )
  )
  .add(
    HttpCqrs.commandEndpoint(
      'releaseRegistration',
      '/clients/registrations/v1/release',
      ReleaseClientRegistration
    )
  )

// ── Lane D: settings (`settings/api.ts`, built from the settings modules) ──
export { settingsGroup }

// ── Lane C: the sidebar (`sidebar/api.ts`) ──
export { sidebarGroup }

// ── Wave 3, lane A: the workspace files (`workspace-files/api.ts`) ──
export { workspaceFilesGroup }
// ── Lane D (wave 3): the view requests ──
export { viewsGroup }
// ── Wave 4, lane C: the agent tools' address and tokens (`agent-tools.ts`) ──
export { agentToolsGroup }
// ── Wave 5, lane C: the plugins (`plugins.ts`) ──
export { pluginsGroup }

// ── Wave wcs1023, lane C: the git domain (`git.ts`) ──
export { gitGroup }

// ── Issue #266: the server domain (`server-info.ts`) ──
export { serverInfoGroup }
// ── PRDCT-4321: the server's History (`history.ts`) ──
export { historyGroup }
// ── ADR 0004: the routines ──
export { routinesGroup }
// ── PRDCT-4327: the digests ──
export { digestsGroup }
// ── Mobile wave, lane A: the devices (`devices.ts`) ──
export { devicesGroup }
// ── PRDCT-4411: the speech ──
export { speechGroup }
// ── PRDCT-4472: the artefacts ──
export { artefactsGroup }
// ── PRDCT-5179: the decisions ──
export { decisionsGroup }
// ── PRDCT-6246: the add-ons and the pages ──
export { addonsGroup }
// ── PRDCT-4500: a web page on the server's own loopback ──
export { loopbackGroup }

// ── Lane B: terminals ──

export const ClaveApi = Api.make('clave')
  .add(sessionsGroup)
  .add(clientsGroup)
  .add(settingsGroup)
  .add(sidebarGroup)
  .add(workspaceFilesGroup)
  // ── Lane D (wave 3): the view requests ──
  .add(viewsGroup)
  // ── Wave 4, lane C: the agent tools ──
  .add(agentToolsGroup)
  // ── Wave 5, lane C: the plugins (`plugins.ts`) ──
  .add(pluginsGroup)
  .add(filesGroup)
  .add(requestsGroup)
  // ── Wave wcs1023, lane C: the git domain ──
  .add(gitGroup)
  // ── Issue #266: the server domain ──
  .add(serverInfoGroup)
  // ── PRDCT-4321: the server's History ──
  .add(historyGroup)
  // ── ADR 0004: the routines ──
  .add(routinesGroup)
  // ── PRDCT-4327: the digests ──
  .add(digestsGroup)
  // ── Mobile wave, lane A: the devices ──
  .add(devicesGroup)
  // ── PRDCT-4411: the speech ──
  .add(speechGroup)
  // ── PRDCT-4472: the artefacts ──
  .add(artefactsGroup)
  // ── PRDCT-5179: the decisions ──
  .add(decisionsGroup)
  // ── PRDCT-6246: the add-ons and the pages ──
  .add(addonsGroup)
  // ── PRDCT-4500: a web page on the server's own loopback ──
  .add(loopbackGroup)
  .add(Health.group)
  .pipe(annotate({ title: 'Clave', version: '1', description: "Clave's server API" }))
export type ClaveApi = typeof ClaveApi
