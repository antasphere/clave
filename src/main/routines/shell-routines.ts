/**
 * The routines in Electron main (ADR 0004): the service built over the
 * shell's own managers when the shell runs its server in-process, handed to
 * `startClaveServer` as the `routines` port, started once the server is up
 * and closed at quit. The IPC arm (`installRoutinesIpc`) answers a window's
 * calls before the preload has routed them to the server, and pushes every
 * change to every window; attached to a server elsewhere, the routines are
 * that server's and the IPC arm says so.
 */
import { app, ipcMain } from 'electron'
import { join } from 'node:path'
import type { RoutinesService } from '@clave/server'
import { claudeAccountsManager } from '../claude-accounts'
import { codexAccountsManager } from '../codex-accounts'
import { providerConnectionsManager } from '../provider-connections'
import { usageManager } from '../usage-manager'
import { codexUsageManager } from '../codex-usage'
import { launchProfileManager } from '../launch-profile-manager'
import { rememberedSpawnModel } from '../sessions/spawn-model'
import { preferencesManager, type Preferences } from '../preferences-manager'
import { workspaceManager } from '../workspace-manager'
import { ptyManager } from '../pty-manager'
import { getSessionHost } from '../sessions/host'
import { sessionWindows } from '../sessions/windows'
import { installE2eHooks } from '../sessions/e2e-hooks'
import { shellSettingsSource } from '../settings/shell-source'
import { fileStorage } from '../ports/storage'
import { workspaceFiles } from '../workspace-files'
import { broadcastToAllWindows } from '../window-routing'
import { TEST_NO_ACTIVATE } from '../test-mode'
import { waitForMcpRuntime } from '../mcp/mcp-runtime'
import { viewerCommand } from '../artefacts/slideless-viewer-command'
import { launchFactsFromManagers } from './facts'
import { ownSlideless } from './own-slideless'
import { SlidelessPublisher } from './publisher'
import { createRoutineService, type RoutineService } from './service'
import { contractPluginDir, defaultReportDir } from './skill'
import {
  claveServerId,
  onOwnServerNameChanged,
  ownServerName,
  setOwnServerName
} from '../server/clave-server'

let service: RoutineService | null = null

/** The resources folder: beside the app's code in a checkout, in the asar when packaged. */
export function resourcesDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'app.asar', 'resources')
    : join(app.getAppPath(), 'resources')
}

export function shellRoutines(): RoutineService {
  if (service) return service
  const userData = app.getPath('userData')
  service = createRoutineService({
    sessions: getSessionHost(),
    files: workspaceFiles(),
    workspaces: async () => workspaceManager.load().workspaces,
    onWorkspacesChanged: (listener) =>
      shellSettingsSource.subscribe((event) => {
        if (event._tag === 'workspaces.state_changed') listener()
      }),
    facts: launchFactsFromManagers({
      claudeAccounts: claudeAccountsManager,
      codexAccounts: codexAccountsManager,
      claudeUsage: usageManager,
      codexUsage: codexUsageManager,
      launchProfiles: launchProfileManager,
      preference: (key) => preferencesManager.get(key as keyof Preferences),
      launchModel: rememberedSpawnModel,
      // An account on Pi or OpenCode names a stored connection (PRDCT-4496).
      providerConnections: providerConnectionsManager,
      // The Claude account a workspace names for its sessions (PRDCT-6183).
      workspaceClaudeAccount: (id) => workspaceManager.claudeAccountOf(id),
      workspaceName: (id) => workspaceManager.nameOf(id)
    }),
    storage: fileStorage(userData),
    dataDir: userData,
    // The e2e suite's claims stay under its own user-data directory: two
    // specs at once must never take each other's occurrences, and a run of
    // the suite must never claim one of the installed app's.
    ...(TEST_NO_ACTIVATE ? { claimsDir: join(userData, 'routine-claims') } : {}),
    holder: `clave-shell:${process.pid}`,
    pluginDir: contractPluginDir(resourcesDir()),
    defaultTemplate: defaultReportDir(resourcesDir()),
    // This Mac, as a routine's `server` field may name it (PRDCT-4149): the
    // in-process server's id once it listens, and the machine's own name
    // unless the environment gives one (the e2e harness does).
    identity: () => ({ id: claveServerId() ?? '', name: ownServerName() }),
    // The copy the in-process artefact service installs under user data, run by
    // this process's own binary as Node, on the sites of this Mac (PRDCT-4266).
    publisher: TEST_NO_ACTIVATE
      ? false
      : new SlidelessPublisher({
          ...ownSlideless({ dataDir: userData, execPath: process.execPath, env: process.env }),
          log: (level, message) =>
            (level === 'warn' ? console.warn : console.log)(`[routines] ${message}`)
        }),
    // The copy the in-process artefact service installs under user data, run by
    // this process's own binary as Node (PRDCT-4499).
    viewer: TEST_NO_ACTIVATE
      ? false
      : {
          command: () =>
            viewerCommand({ dataDir: userData, execPath: process.execPath, env: process.env })
        },
    rehome: (sessionId, windowKey) => {
      ptyManager.setSessionWindowKey(sessionId, windowKey)
      sessionWindows().bind(sessionId, windowKey)
    },
    providerSessionIdOf: (sessionId) => {
      const record = ptyManager.getSessionRecord(sessionId)
      return record?.claudeSessionId ?? record?.codexThreadId ?? null
    },
    // A run reports through the shell's MCP server: a run starts once it listens.
    agentToolsReady: () => waitForMcpRuntime(),
    log: (level, message) =>
      (level === 'warn' ? console.warn : console.log)(`[routines] ${message}`)
  })
  installE2eHooks({ routines: service })
  // A rename re-reads the placements: a routine placed on the new name runs
  // here from now on, a created one carries it (verifier round 1, F2).
  const built = service
  onOwnServerNameChanged(() => void built.refresh())
  return service
}

/** The IPC arm: the window's road before the preload reaches the server.
 *  `routines` is the shell's own service in-process, null when the server
 *  runs elsewhere (its routines answer over the server road alone). */
export function installRoutinesIpc(routines: RoutinesService | null): void {
  const elsewhere = (): never => {
    throw new Error("The routines are the server's: this window has not reached it yet")
  }
  ipcMain.handle('routines:list', async () => (routines ? await routines.list() : elsewhere()))
  ipcMain.handle('routines:run-now', async (_event, key: string) =>
    routines ? await routines.runNow(key) : elsewhere()
  )
  ipcMain.handle('routines:dismiss', (_event, runId: string) =>
    routines ? routines.dismiss(runId) : elsewhere()
  )
  ipcMain.handle(
    'routines:discussion',
    async (_event, runId: string, windowKey: string, mode: 'panel' | 'tab') =>
      routines ? await routines.openDiscussion(runId, windowKey, mode) : elsewhere()
  )
  // PRDCT-4242: the routines this Mac's own server keeps in its store.
  ipcMain.handle(
    'routines:create',
    async (_event, input: Parameters<RoutinesService['create']>[0]) =>
      routines ? await routines.create(input) : elsewhere()
  )
  ipcMain.handle(
    'routines:update',
    async (_event, key: string, patch: Parameters<RoutinesService['update']>[1]) =>
      routines ? await routines.update(key, patch) : elsewhere()
  )
  ipcMain.handle('routines:delete', async (_event, key: string) =>
    routines ? await routines.delete(key) : elsewhere()
  )
  ipcMain.handle('routines:pause', async (_event, key: string, paused: boolean) =>
    routines ? await routines.pause(key, paused) : elsewhere()
  )
  // PRDCT-4241: this Mac's own name as a server, read and set from Settings.
  ipcMain.handle('routines:own-name', () => ownServerName())
  ipcMain.handle('routines:set-own-name', (_event, name: string) => {
    const next = setOwnServerName(name)
    broadcastToAllWindows('routines:changed', { _tag: 'routines.changed' })
    return next
  })
  routines?.subscribe((event) => broadcastToAllWindows('routines:changed', event))
}
