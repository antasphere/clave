/**
 * `@clave/contract`: the wire between Clave's server and its clients.
 *
 * One module per domain, exported as a namespace here, plus the shared
 * pieces every domain uses (`errors.ts`, `events.ts`, `push.ts`, `api.ts`).
 * A lane adds its own module (or folder), one namespace line in its section
 * below, its members in `ServerEvent` and its group in `api.ts`, and never
 * edits a module that is not its own.
 */
export { CONTRACT_VERSION, ENV_SERVER_TOKEN, ENV_SERVER_URL, IPC_SERVER_ENDPOINT } from './env'
export { CapabilityUnavailable } from './errors'
export * as Events from './events'
export * as Push from './push'
export { ClaveApi, clientsGroup, sessionsGroup } from './api'

// ── Lane A: sessions, and the clients the shell registers as ──
export * as Sessions from './sessions'
export * as Clients from './clients'

// ── Lane C (wave 1): settings (packages/contract/src/settings/) ──
export * as Settings from './settings'

// ── Lane C (wave 2): the sidebar (packages/contract/src/sidebar/) ──
export * as Sidebar from './sidebar'

// ── Wave 3, lane A: the workspace files (packages/contract/src/workspace-files/) ──
export * as WorkspaceFiles from './workspace-files'
// ── Lane D (wave 3): the view requests ──
export * as Views from './views'
// ── Wave 4, lane C: the agent tools' address and tokens ──
export * as AgentTools from './agent-tools'
// ── Wave 5, lane C: the plugins ──
export * as Plugins from './plugins'
// ── Wave wcs1023, lane C: the git panel on a server's checkout ──
export * as Git from './git'
// ── Issue #266: the server's version and its self-upgrade ──
export * as ServerInfo from './server-info'
export * as History from './history'
// ── PRDCT-4123: which work a session does ──
export * as Work from './work'
// ── ADR 0004: the routines ──
export * as Routines from './routines'
// ── PRDCT-4327: the digests read by the server a tab runs on ──
export * as Digests from './digests'
// ── Mobile wave, lane A: the devices, a phone paired with this server ──
export * as Devices from './devices'
// ── PRDCT-4411: the speech of the server a tab runs on ──
export * as Speech from './speech'
// ── PRDCT-4472: the artefacts of the server a session runs on ──
export * as Artefacts from './artefacts'
// ── PRDCT-4500: a web page on the server's own loopback ──
export * as Loopback from './loopback'
// ── PRDCT-6246: the add-ons and the pages ──
export * as Addons from './addons'
// ── PRDCT-5179: the decisions the server a tab runs on asks Jev ──
export * as Decisions from './decisions'

// ── Lane B: terminals · Lane D: settings served ──
