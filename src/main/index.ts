// MUST stay the first import: applies --user-data-dir before any manager
// captures app.getPath('userData') at module-import time.
import './user-data-override'
// SECOND, before any manager: a pre-release's first run on a stable data
// directory snapshots the state files before anything can rewrite them.
import { prereleaseSnapshotOutcome } from './prerelease-snapshot-boot'
import {
  app,
  BrowserWindow,
  shell,
  nativeImage,
  nativeTheme,
  Notification,
  safeStorage,
  session
} from 'electron'
import { flushRendererStorage } from './flush-storage'
import { TEST_NO_ACTIVATE } from './test-mode'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { registerIpcHandlers } from './ipc-handlers'
import { registerUpdatesKey, releaseUpdatesKey, updatesKeyBindingsChanged } from './updates-key'
import { PRESENTATION_PARTITION } from './presentation/presentation-windows'
import { applyPersistedIcon } from './ipc-handlers/app-handlers'
import { cleanupDroppedFiles } from './ipc-handlers/dropped-file-handlers'
import {
  registerWindowHandlers,
  broadcastIdentities,
  rehomeSessions
} from './ipc-handlers/window-handlers'
import { ptyManager, preloadLoginShellEnv } from './pty-manager'
import { initAutoUpdater, cleanupAutoUpdater } from './auto-updater'
import { agentUpdateManager } from './agent-updates'
import { REGISTRY_ENV } from './artefacts/service'
import { buildAppMenu } from './app-menu'
import { initTelemetry, cleanupTelemetry } from './telemetry'
import { initNotificationManager } from './notification-manager'
import { sshManager } from './ssh-manager'
import { locationManager } from './location-manager'
import { openclawClient, buildOpenclawWsUrl } from './openclaw-client'
import { preferencesManager } from './preferences-manager'
import { workspaceManager } from './workspace-manager'
import { windowWorkspaces } from './window-workspaces'
import { windowRegistry } from './window-registry'
import { bringForward } from './window-routing'
import { windowState } from './window-state'
import { sidebarLayoutManager } from './sidebar-layout-manager'
import {
  sidebarLayouts,
  shellSidebarOverview,
  setSidebarTransport,
  isAttachedServer,
  sessionIdsInWindow
} from './sidebar-layouts'
import { serverClient, preloadServerClientModules } from './mcp/server-client'
import { sessionWorkspaceResolver } from './session-records-index'
import { isServerWorkspaceId, type PersistedWindow } from '../shared/workspace-types'
import {
  initMissionControl,
  cleanupMissionControl,
  attachMissionControlWindow
} from './mission-control-manager'
import { cleanupClaveWatchers } from './ipc-handlers/clave-file-handlers'
import {
  startMcpServer,
  stopMcpServer,
  registerMcpWindowOpener,
  announceAgentToolsToServer
} from './mcp/mcp-server'
import { usageManager } from './usage-manager'
import { codexUsageManager } from './codex-usage'
import { accountLoginManager } from './account-login'
import { sweepSessionMcpConfigs } from './mcp/mcp-runtime'
import { registerPreviewScheme, installPreviewProtocol } from './preview-protocol'
import { loopbackForwards } from './forwards'
import { installWindowGate } from './forwards/window-gate'
import { closeServerPages } from './forwards/server-profiles'
import { VIEW_PARTITION, hardenViewHost, installViewGuestPolicy } from './view-guests'
import { startServer, markServerGone, ServerBootError, type ServerHandle } from './server-boot'
import { serverLaunch } from './server-launch'
import { flagsForServerChild, startSeparateServer } from './server-child'
import { migrateAppDataToServer } from './server-migration'
import { safeStorageSecrets } from './ports/electron'
import { keychainSecrets } from './ports/secrets'
import { KEYCHAIN_SERVICE, keychainFileFromEnv } from './ports/standalone'
import { QUIT_CEILING_MS, QUIT_HAMMER_MS, runQuitCleanup } from './quit-cleanup'
import { startClaveServer, stopClaveServer } from './server/clave-server'
import { quitActivityRecord } from './activity/service'
import { markClaveServerBootSettled } from './server/endpoint'
import { fleetConnectionsChanged, serverConnectionRegistry } from './ipc-handlers/server-handlers'
import { startServerInbox } from './server-connections/inbox'
import { setClaveServerEndpoint, setServerExternal, isServerExternal } from './server/endpoint'
import { getSessionHost, setSessionHost } from './sessions/host'
import { sessionManager } from './sessions/session-manager'
import { installE2eHooks } from './sessions/e2e-hooks'
import { shellSettingsSource, shellAntasphereAccount } from './settings/shell-source'
import { terminalPorts } from './ports/terminals'
import { workspaceFiles } from './workspace-files'
// ── Wave 5, lane C: the plugins, the shell's own service (plugins/shell-plugins.ts) ──
import { shellPlugins } from './plugins/shell-plugins'
// ── ADR 0004: the routines, the shell's own service in-process (routines/shell-routines.ts) ──
import { installRoutinesIpc, shellRoutines } from './routines/shell-routines'
import { waitForMcpRuntime } from './mcp/mcp-runtime'
// Lane C of the harness wave (PRDCT-4496): the stored connections reach the spawn
import { wireProviderConnections } from './provider-injection-wiring'
import { installCliLauncher, launcherSupported } from './cli-launcher'

// The server to attach to, if any: ONE decision for the whole shell, taken
// off the environment and the command line in `server-launch.ts` (the
// variables taken out of the environment there, before anything in this
// process spawns, ADR 0003), and read by the settings source too, so the
// shell's Antasphere account manager exists exactly when this process is
// the server (the packaged default is the separate server, server-boot.ts).
// ── Wave 6, lane B: a launch's restore waits on nothing it can start sooner (PRDCT-3527) ──
// Where this shell's sessions live, for the boot's records listing, and the
// login shell's environment read from here rather than from app ready: tmux
// and the agents are found on its PATH, and the read takes as long as the
// person's shell profile (two seconds on Valentin's machine).
setServerExternal(serverLaunch.mode !== 'in-process')
preloadLoginShellEnv()

// Scheme privileges must be declared before app ready.
registerPreviewScheme()

// `--test-no-activate` (see test-mode.ts): become an accessory app BEFORE ready,
// so the instance never activates even once. Off-flag this block does nothing.
if (TEST_NO_ACTIVATE && process.platform === 'darwin') {
  app.setActivationPolicy('accessory')
}

/**
 * The teardown ladder (PRDCT-1703). A window is the whole app once more, and
 * closing one must not disturb another:
 *
 *  - a NON-LAST window closing hands what it holds to the PRIMARY (the lowest
 *    live id, re-elected if the closing one was it): its tmux-backed sessions
 *    move there (detach + re-adopt, id preserved, scrollback intact) together
 *    with its groups; a plain-pty session dies exactly as it did on close
 *    before, its record re-stamped to the primary so the next boot offers it
 *    there. The window is forgotten by windows.json — a window the user closed
 *    does not come back. Sessions hosted by OTHER windows are never touched;
 *    ssh and OpenClaw stay up.
 *  - the LAST window closing is the app's shutdown as before; it stays in
 *    windows.json so the next launch (or the Dock's activate) brings it back.
 *  - windows closing one after another inside a QUIT hand nothing over: every
 *    one of them comes back at the next launch, with its own content.
 */
let quitting = false

/**
 * The server the shell runs on (ADR 0003). In-process by default; attached to
 * one started elsewhere under `CLAVE_SERVER_URL` + `CLAVE_SERVER_TOKEN`; or,
 * under `--server=separate` (wave 5), started by the shell as a child of its
 * own from the bundles it carries, under its own binary as Node
 * (server-child.ts), and attached to the same way. A failure is never
 * silent: an attach or a child start that fails is logged, written to
 * `clave-server.json` as `ok: false`, and shown as a notification, and the
 * app does NOT start an in-process server in its place (server-boot.ts says
 * why). The url and the token live in `clave-server.json` (owner-only) and in
 * the handle, and NOWHERE in this process's environment: an export there
 * would reach every helper main spawns off `process.env` (git, gh, the Codex
 * app-server, the plugin runner) and none of the sessions, which get their
 * environment from the cached login shell and from tmux's own list. What
 * needs the server is handed the pair deliberately, when it moves (wave 2).
 *
 * `serverBoot` is the boot's promise: a quit waits on it before stopping, so
 * a registration still in flight is deregistered rather than left as a
 * ghost on an attached server.
 */
let serverHandle: ServerHandle | null = null
let serverBoot: Promise<void> = Promise.resolve()

async function bootServer(): Promise<void> {
  // A test seam, under --test-no-activate only: the suite makes the server
  // come up late (`CLAVE_E2E_SERVER_BOOT_DELAY_MS`) to prove a window that
  // booted before it still hears the sidebar once it answers.
  const bootDelay = TEST_NO_ACTIVATE ? Number(process.env.CLAVE_E2E_SERVER_BOOT_DELAY_MS ?? 0) : 0
  if (bootDelay > 0) await new Promise((resolve) => setTimeout(resolve, bootDelay))
  try {
    serverHandle = await startServer({
      launch: serverLaunch,
      userData: app.getPath('userData'),
      identity: { kind: 'shell', name: `clave-shell ${app.getVersion()}`, pid: process.pid },
      // The in-process server: `@clave/server` over the session manager
      // (server/clave-server.ts), which publishes its address to the windows.
      startInProcess: async () => {
        // ── PRDCT-4157: the pending requests, in-process as on the daemon ──
        // The host is wrapped so a request an agent tool puts to the person
        // rides the native question road into the chat and its answer comes
        // back to the tool; the wrapped host IS the host from here on
        // (`setSessionHost`), for the server, the IPC arm and the test seam
        // alike. Loaded here, with the server, so main's boot stays free of
        // Effect (`server/lazy-load.test.ts`).
        const [
          { PendingRequests },
          { requestAwareSessionHost },
          { explainingSessionHost },
          { explainerPorts }
        ] = await Promise.all([
          import('@clave/server'),
          import('./sessions/request-aware-host'),
          import('./sessions/permission-explanations'),
          import('./sessions/explain-permission')
        ])
        const requests = new PendingRequests()
        const aware = requestAwareSessionHost({
          host: getSessionHost(),
          requests,
          subscribeAll: (listener) => sessionManager.subscribeAll(listener),
          subscribeRemoved: (listener) => sessionManager.subscribeRemoved(listener),
          publish: (id, event) => sessionManager.publishHostEvent(id, event),
          setState: (id, state) => sessionManager.setState(id, state)
        })
        // ── PRDCT-4331: every tool permission read in plain words, here where the session runs ──
        const explained = explainingSessionHost({
          host: aware.host,
          subscribeAll: (listener) => sessionManager.subscribeAll(listener),
          subscribeRemoved: (listener) => sessionManager.subscribeRemoved(listener),
          publish: (id, event) => sessionManager.publishHostEvent(id, event),
          ...explainerPorts(requests)
        })
        setSessionHost(explained.host)
        installE2eHooks({ sessionHost: explained.host })
        const endpoint = await startClaveServer({
          ports: {
            // ── Lane A: sessions ──
            sessions: explained.host,
            // ── PRDCT-4157: the pending requests, the hosted create through the wrapper ──
            requests: aware.port,
            // ── Lane D: settings, the shell's managers (settings/shell-source.ts) ──
            settings: shellSettingsSource,
            // ── Lane B: terminals (node-pty in this process, src/main/ports/terminal.ts) ──
            terminals: terminalPorts().terminals,
            // ── Lane C: the sidebar, the shell's own instance (sidebar-layouts.ts) ──
            sidebar: sidebarLayouts(),
            // ── The phone's overview of it, each window with its workspace ──
            sidebarOverview: shellSidebarOverview(),
            // ── Wave 3, lane A: the workspace files, the shell's own instance (workspace-files.ts) ──
            workspaceFiles: workspaceFiles(),
            // ── Wave 5, lane C: the plugins, the shell's own service (plugins/shell-plugins.ts) ──
            plugins: shellPlugins(),
            // ── ADR 0004: the routines, the shell's own scheduler (routines/shell-routines.ts) ──
            routines: shellRoutines()
          },
          // ── Lane C of wave 3: the end-to-end fixture route, test mode only ──
          testFixtures: TEST_NO_ACTIVATE,
          // ── Issue #266: the version it reports, the one its child gets too ──
          appVersion: app.getVersion(),
          // ── PRDCT-4241: where this Mac keeps the name it answers to as a server ──
          dataDir: app.getPath('userData'),
          // ── PRDCT-4472: the artefacts of this server's sessions, over user data,
          // where a development app already installed its Slideless; a test
          // instance installs only from the fixture registry it was given ──
          artefacts: {
            dataDir: app.getPath('userData'),
            autoInstall: !TEST_NO_ACTIVATE || Boolean(process.env[REGISTRY_ENV])
          }
        })
        // The scheduler reads its routines and arms its tick once the
        // server is up and the agent tools listen: a run it starts reaches
        // `clave_routine_report` through them, so the first tick waits for
        // the MCP server (bounded; a run on an app without it fails with
        // "without a report" rather than never starting).
        void waitForMcpRuntime()
          .catch(() => undefined)
          .then(() => shellRoutines().start())
          .catch((error) => console.error('[routines] could not start', error))
        return {
          url: endpoint.url,
          token: endpoint.token,
          stop: async () => {
            await shellRoutines().close()
            await stopClaveServer()
          }
        }
      },
      // The separate server (wave 5): the standalone entry as a child of this
      // process, from the bundles beside this one, on a data directory of
      // its own under the app's, told this shell's test flags and pid. The
      // first time, the app's own documents are carried into that directory
      // (server-migration.ts): the plain ones copied, the Claude tokens and
      // the Antasphere session opened with this process's safeStorage and
      // sealed again in the Keychain the server reads, in memory only.
      startSeparate: async () => {
        // The client main reaches that server with, loaded while it starts
        // rather than once it has answered, when the first window has shown
        // (PRDCT-3527): half a second of synchronous requires, which held the
        // windows' first calls to the server behind it when paid after the
        // announcement, and the window's first paint when paid before.
        const preload = (): void => void preloadServerClientModules()
        const [first] = BrowserWindow.getAllWindows()
        const afterLoad = (win: BrowserWindow): void => {
          win.webContents.once('did-finish-load', () => setTimeout(preload, 0))
        }
        if (first && first.webContents.getURL() && !first.webContents.isLoading())
          setTimeout(preload, 0)
        else if (first) afterLoad(first)
        else app.once('browser-window-created', (_event, win) => afterLoad(win))
        const dataDir = join(app.getPath('userData'), 'server')
        const migration = await migrateAppDataToServer({
          appDir: app.getPath('userData'),
          serverDir: dataDir,
          from: safeStorageSecrets(safeStorage),
          to: keychainSecrets({
            service: KEYCHAIN_SERVICE,
            keychainFile: keychainFileFromEnv(process.env)
          }),
          log: (line) => console.log(`[server] migration: ${line}`)
        })
        if (migration.outcome === 'migrated')
          console.log(
            `[server] migrated the app's data into ${dataDir}: ${migration.copied.length} copied, ${migration.kept.length} kept, ${migration.unopened.length} secret(s) not opened`
          )
        return startSeparateServer({
          execPath: process.execPath,
          bundleDir: __dirname,
          dataDir,
          parent: process.pid,
          // The plugins the app ships and its version, for the plugin host
          // on the server (lane C of wave 5): where plugin-ipc.ts finds them.
          pluginsBundled: join(
            app.isPackaged ? process.resourcesPath : app.getAppPath(),
            'plugins'
          ),
          appVersion: app.getVersion(),
          // `--shell-data-dir`: where this app keeps its windows' sidebars,
          // which the child reads (never writes) for the overview a phone
          // reads, since the layouts stay in this process.
          flags: [
            ...flagsForServerChild(process.argv),
            '--shell-data-dir',
            app.getPath('userData')
          ],
          log: (line) => console.error(`[server] ${line}`),
          onExit: (code) => {
            // Nothing runs in its place and the windows keep its address:
            // their calls say the server is gone, which is the truth; the
            // discovery file says it too, so no reader finds a live-looking
            // server that is not there.
            console.error(`[server] the separate server is gone (${code}); the app runs without it`)
            // Guarded: a write that fails (a full disk) must not stop the
            // notification below from saying what happened.
            try {
              markServerGone(
                app.getPath('userData'),
                `the separate server exited (${code}) while the app was running`
              )
            } catch (error) {
              console.error(`[server] could not mark the discovery file: ${String(error)}`)
            }
            if (!TEST_NO_ACTIVATE && Notification.isSupported())
              new Notification({
                title: "Clave's server stopped",
                body: `It exited (${code}). Restart Clave to get it back.`,
                silent: false
              }).show()
          }
        })
      }
    })
    console.log(
      `[server] ${serverHandle.mode} at ${serverHandle.url}` +
        (serverHandle.serverPid ? ` (pid ${serverHandle.serverPid})` : '')
    )
    // The sidebar's transport follows the boot: through the server's client
    // when the server runs in this process (the same instance main holds),
    // over IPC when the server is another process, which hosts no windows.
    const external = serverHandle.mode !== 'in-process'
    setSidebarTransport(external ? 'shell' : 'server')
    // A server in another process, attached or the shell's own child, is
    // published to the windows too (wave 2): the sessions domain lives on
    // the server, so a window asks that server. The windows read the mode
    // as `attached` either way: what it decides for them (the terminal
    // pane's road, the sidebar's) is the same whoever started the process.
    // The in-process start publishes its own address in server/clave-server.ts.
    if (external) {
      setClaveServerEndpoint({ url: serverHandle.url, token: serverHandle.token, mode: 'attached' })
      // Tell the server where this shell's agent tools answer, so a Claude
      // session it starts reaches them (wave 4, lane C). It waits for the MCP
      // server inside its own call, so the order of the two boots is safe.
      void announceAgentToolsToServer()
    }
  } catch (err) {
    const message = err instanceof ServerBootError ? err.message : String(err)
    console.error(`[server] not available: ${message}`)
    setSidebarTransport('shell')
    if (
      err instanceof ServerBootError &&
      err.mode !== 'in-process' &&
      !TEST_NO_ACTIVATE &&
      Notification.isSupported()
    ) {
      new Notification({
        title:
          err.mode === 'separate'
            ? 'Clave could not start its server'
            : 'Clave could not reach its server',
        body: `${message}. The app runs without it.`,
        silent: false
      }).show()
    }
  }
}

async function onWindowClosed(windowId: number, windowKey: string): Promise<void> {
  // Only CLAVE windows count (the registry's), never a stray BrowserWindow a
  // dialog or a picker might own — or the final close would skip the app's
  // shutdown.
  const remaining = windowRegistry.listWindows().filter((w) => w.id !== windowId)
  if (remaining.length === 0) {
    ptyManager.killAll()
    sshManager.disconnectAll()
    openclawClient.disconnectAll()
    windowRegistry.unregisterWindow(windowId)
    return
  }
  if (quitting) {
    windowRegistry.unregisterWindow(windowId)
    return
  }
  const hosted = windowRegistry.getSessionsForWindow(windowId)
  // Attached, the sessions are the server's and main keeps no process
  // binding for them: the closing window's sessions come from the SERVER's
  // own list for this window (its hidden sessions — a toolbar server, a
  // view's serving process — are not in the layout), with the layout as a
  // fallback when the server cannot be reached.
  const attached = isAttachedServer()
  let attachedIds: string[] = []
  if (attached) {
    const fromServer = await serverClient
      .api()
      .then((api) => api.sessions.list(windowKey))
      .then((sessions) => sessions.map((session) => session.id))
      .catch(() => [] as string[])
    attachedIds = [...new Set([...fromServer, ...sessionIdsInWindow(windowKey)])]
  }
  windowRegistry.unregisterWindow(windowId)
  windowState.remove(windowKey)
  const primary = windowRegistry.getPrimaryWindow()
  if (!primary) return
  const primaryKey = windowRegistry.getKeyForWindow(primary.id)
  // The closing window's groups go to the primary through the sidebar
  // domain (its layout absorbed, its file removed), and its live sessions
  // follow them in the same hand-over.
  const layout = sidebarLayouts().windowClosed(windowKey, primaryKey)
  if (attached) {
    // Release the closing window's sessions on the server, each re-stamped
    // to the primary (the plain ones the way an in-process close re-stamps
    // and drops them), then hand the primary the layout to take them into.
    if (primaryKey && attachedIds.length > 0) {
      const outcome = await serverClient
        .api()
        .then((api) => api.sessions.release(attachedIds, primaryKey))
        .catch(() => ({ released: [] as string[], refused: [] }))
      if (!primary.isDestroyed())
        primary.webContents.send('session:rehome', {
          sessionIds: outcome.released,
          layout,
          focus: false
        })
    }
    broadcastIdentities()
    return
  }
  // Plain-pty sessions die with their renderer (as on close before); their
  // records follow the primary so the next boot offers them there.
  const tmuxBacked: string[] = []
  for (const id of hosted) {
    if (ptyManager.getSession(id)?.tmuxName) tmuxBacked.push(id)
    else {
      if (primaryKey) ptyManager.setSessionWindowKey(id, primaryKey)
      ptyManager.kill(id, false)
    }
  }
  if (primaryKey) rehomeSessions(tmuxBacked, primaryKey, { layout, focus: false })
  broadcastIdentities()
}

/** Persist a window's frame after it settles, so it comes back on the same
 *  screen at the same size. */
function trackBounds(win: BrowserWindow, key: string): void {
  let timer: NodeJS.Timeout | null = null
  const save = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (win.isDestroyed() || !windowState.has(key)) return
      const { x, y, width, height } = win.getNormalBounds()
      windowState.upsert(key, { bounds: { x, y, width, height } })
    }, 500)
  }
  win.on('resize', save)
  win.on('move', save)
}

function createWindow(entry: PersistedWindow, resolvedWorkspaceId?: string | null): BrowserWindow {
  const savedIcon = preferencesManager.get('appIcon')
  const icon = nativeImage.createFromPath(join(__dirname, `../../resources/icon-${savedIcon}.png`))
  const workspaceId =
    resolvedWorkspaceId !== undefined
      ? resolvedWorkspaceId
      : isServerExternal() || isServerWorkspaceId(entry.workspaceId)
        ? entry.workspaceId
        : entry.workspaceId && workspaceManager.isRegistered(entry.workspaceId)
          ? entry.workspaceId
          : workspaceManager.resolveInitialWorkspaceId()

  const win = new BrowserWindow({
    width: entry.bounds?.width ?? 1400,
    height: entry.bounds?.height ?? 900,
    ...(entry.bounds ? { x: entry.bounds.x, y: entry.bounds.y } : {}),
    minWidth: 800,
    minHeight: 600,
    show: false,
    icon,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0e0d0c' : '#ffffff',
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 16, y: 18 }
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      // The attached pages (group and session views) are <webview> guests —
      // hardened and navigation-policed in view-guests.ts, never here.
      webviewTag: true,
      // The native macOS rubber-band at the ends of every scroll area — the
      // sidebar, a transcript, a side panel. Electron turns it OFF by default
      // (its `scroll_bounce_flag.patch` makes Chromium's elastic overscroll
      // follow this one switch), and this is the whole of turning it back on.
      // Nothing in CSS or JavaScript imitates it: Chromium stretches the
      // scroller on the compositor exactly as a browser tab does. Two things
      // the bounce also needs, so a regression is read here first: Chromium
      // 144+ (Electron 40+) is the first to bounce NON-root scrollers, which
      // every one of ours is, and the feature is on by default only from
      // Chromium 152 (Electron 44+); and no `overscroll-behavior: none` on the
      // document or on the scroller — `contain` keeps the bounce and only cuts
      // the chaining. A window with this flag never takes Electron's spare
      // renderer, which is the one cost. Mirrored for the view guests in
      // view-guests.ts.
      scrollBounce: true,
      // A test window is never put on screen (see below); without this
      // Chromium would treat the hidden page as background and stop its
      // timers and animation frames — the driver needs them running.
      //
      // `additionalArguments` is how the flag reaches the PRELOAD. A preload's
      // own `process.argv` is the renderer process's command line, which
      // carries Chromium's switches and none of the app's, so reading
      // `--test-no-activate` there finds nothing. This is the supported way to
      // put a value on it, and it is the seam the renderer's E2E-only hooks
      // are gated on — so in a shipped app, where this flag is never passed,
      // those hooks do not exist.
      ...(TEST_NO_ACTIVATE
        ? { backgroundThrottling: false, additionalArguments: ['--test-no-activate'] }
        : {})
    }
  })

  // Registered before load so the renderer's very first `window:identity`
  // finds it. The registry, not the state file, is what the window shows.
  windowRegistry.registerWindow(win, entry.key, workspaceId)
  windowState.upsert(entry.key, { workspaceId })
  trackBounds(win, entry.key)

  // In dev mode, set dock icon from PNG. In packaged mode, let macOS
  // render from the .icon bundle (which supports Tahoe glass effect).
  // applyPersistedIcon() handles copying the right .icon bundle on startup.
  // Skipped under --test-no-activate: there is no Dock tile to set under the
  // accessory policy, and setIcon throws on a hidden dock.
  if (process.platform === 'darwin' && !app.isPackaged && !TEST_NO_ACTIVATE) {
    app.dock?.setIcon(icon)
  }

  win.on('ready-to-show', () => {
    // Under --test-no-activate the window is NEVER put on screen: even
    // showInactive() places a new window at the front of the desktop, over
    // whatever the human is working on. The driver (Playwright over the
    // debugger protocol) does not need the window shown; the renderer keeps
    // running thanks to backgroundThrottling: false above.
    if (!TEST_NO_ACTIVATE) win.show()
  })

  attachMissionControlWindow(win)

  // The traffic lights are gone in fullscreen and the chrome keeping clear of
  // them should close the gap. Sent to this window only — fullscreen is a
  // window's state, not the app's.
  const sendFullScreen = (value: boolean) => (): void => {
    if (!win.isDestroyed()) win.webContents.send('window:fullscreen-changed', value)
  }
  win.on('enter-full-screen', sendFullScreen(true))
  win.on('leave-full-screen', sendFullScreen(false))

  const windowId = win.id
  win.on('closed', () => void onWindowClosed(windowId, entry.key))

  win.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('clave://')) {
      event.preventDefault()
      return
    }
    // In dev, allow navigating to the dev server URL
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (is.dev && devUrl && url.startsWith(devUrl)) {
      return
    }
    // Block all other navigation — links should be handled by the renderer
    event.preventDefault()
  })

  hardenViewHost(win)

  win.webContents.setWindowOpenHandler((details) => {
    if (details.url.startsWith('clave://')) {
      return { action: 'deny' }
    }
    const allowed = ['https:', 'http:']
    if (allowed.some((s) => details.url.startsWith(s))) {
      shell.openExternal(details.url).catch(() => {})
    }
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

/** A new window, the app once more, on `workspaceId` (null = the
 *  no-workspace state). Persisted at once so it comes back at the next boot. */
export async function openWindow(workspaceId: string | null): Promise<{ windowId: number }> {
  // A server workspace (#241) is held by its server, not this registry.
  if (!isServerWorkspaceId(workspaceId)) {
    const state = await windowWorkspaces.load()
    if (workspaceId !== null && !state.workspaces.some((w) => w.id === workspaceId)) {
      throw new Error(`No registered workspace with id "${workspaceId}"`)
    }
    await windowWorkspaces.setLastActive(workspaceId)
  }
  const key = windowState.mintKey()
  // The runtime command validated against the authoritative registry. The
  // boot fallback in createWindow must not replace it with a local default.
  const win = createWindow({ key, workspaceId }, workspaceId)
  broadcastIdentities()
  return { windowId: win.id }
}

/**
 * Bring back every persisted window. The first boot of the multi-window
 * build (no windows.json yet) mints the first window's key and migrates the
 * older sidebar-layout files into it — the one place that migration runs.
 */
function openPersistedWindows(): void {
  const persisted = windowState.list()
  if (persisted.length === 0) {
    const key = windowState.mintKey()
    const workspaceIds = workspaceManager.getWorkspaces().map((w) => w.id)
    try {
      sidebarLayoutManager.migrateIntoWindow(
        key,
        workspaceIds.length > 0
          ? {
              workspaceIds,
              fallbackWorkspaceId: workspaceManager.resolveInitialWorkspaceId() ?? workspaceIds[0],
              resolveWorkspaceForCwd: (cwd) => workspaceManager.resolveWorkspaceForCwd(cwd),
              resolveWorkspaceForSession: sessionWorkspaceResolver()
            }
          : null
      )
    } catch (err) {
      console.error('[sidebar-layout] migration into the first window failed:', err)
    }
    createWindow({ key, workspaceId: workspaceManager.resolveInitialWorkspaceId() })
    return
  }
  for (const entry of persisted) createWindow(entry)
}

/**
 * The `clave` command on the PATH (PRDCT-5824, `cli-launcher.ts`): a packaged
 * app writes `~/.local/bin/clave`, pointing at its own binary and bundled
 * script, at each start. Never in dev (the binary is a checkout's Electron)
 * nor under the test harness (its home is the person's). A failure only logs.
 */
function writeCliLauncher(): void {
  if (!app.isPackaged || TEST_NO_ACTIVATE) return
  if (!launcherSupported(process.platform, process.env)) return
  try {
    const { target, outcome } = installCliLauncher({
      home: app.getPath('home'),
      execPath: process.execPath,
      resourcesPath: process.resourcesPath
    })
    if (outcome === 'foreign')
      console.warn(`[cli-launcher] ${target} is not Clave's launcher: left as it is`)
  } catch (err) {
    console.error('[cli-launcher] could not write the clave launcher:', err)
  }
}

app.whenReady().then(() => {
  // First, before any manager writes its file: whether this is a first
  // install is read from what the data directory holds (preferences-manager.ts),
  // so it must be read while that is still the truth.
  try {
    preferencesManager.get('onboarding')
  } catch (err) {
    console.error('[onboarding] could not read the first-run state:', err)
  }
  electronApp.setAppUserModelId('com.clave.app')

  // The Dock tile is created at ready; hide it here so the test instance shows
  // none. Paired with the accessory policy set above.
  if (TEST_NO_ACTIVATE && process.platform === 'darwin') {
    app.dock?.hide()
  }

  // Pre-cache login shell env asynchronously so PTY spawns don't block the main thread
  preloadLoginShellEnv()

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  registerIpcHandlers({
    onChanged: () => {
      buildAppMenu({ openWindow })
      updatesKeyBindingsChanged()
    }
  })
  // PRDCT-6217: `clave server add|rm` from a shell, taken through the inbox of
  // saved servers; after the IPC handlers, so the windows hear the change, and
  // at ready, so the OS encryption the tokens are sealed with is there.
  try {
    const serverInbox = startServerInbox({
      dir: join(app.getPath('userData'), 'server-inbox'),
      registry: serverConnectionRegistry,
      changed: fleetConnectionsChanged,
      log: (line) => console.log(line)
    })
    app.on('will-quit', () => serverInbox.stop())
  } catch (err) {
    console.error('[server-inbox] could not start:', err)
  }
  // PRDCT-4832: the update key, held system-wide only while an update waits or plays.
  registerUpdatesKey()
  app.on('will-quit', () => releaseUpdatesKey())
  // Lane C of the harness wave (PRDCT-4496): the stored connections reach the spawn
  wireProviderConnections()
  registerWindowHandlers({ openWindow })
  // ── ADR 0004: the routines' IPC arm, the shell's own service in-process only ──
  installRoutinesIpc(serverLaunch.mode === 'in-process' ? shellRoutines() : null)
  registerMcpWindowOpener(openWindow)
  installPreviewProtocol()
  installViewGuestPolicy()
  // PRDCT-4473: the forward listeners answer only Clave's own windows and the
  // view guests inside them, the same two sessions the preview serves.
  installWindowGate(loopbackForwards, () => [
    session.defaultSession,
    session.fromPartition(VIEW_PARTITION),
    // PRDCT-4980: a presentation window shows a server's preview too.
    session.fromPartition(PRESENTATION_PARTITION)
  ])
  // Their listeners close with the app; the handlers themselves are wired
  // with the saved servers (`ipc-handlers/server-handlers.ts`).
  app.on('will-quit', () => void loopbackForwards.closeAll())
  // PRDCT-4500: the proxies of the servers' pages, wired with the saved servers too.
  app.on('will-quit', () => void closeServerPages())
  // MCP failure must not break the app — spawns just omit the --mcp-config flag.
  void startMcpServer().catch((err) => console.error('[mcp] failed to start', err))
  // The endpoint reaches the renderer over IPC and nowhere else (ADR 0003):
  // the preload asks `ipc-handlers/server-handlers.ts`, registered above.
  // The end-to-end seam into the sessions, under --test-no-activate only
  // (sessions/e2e-hooks.ts): installed at boot, before the server, so an
  // app attached to a standalone server has it too.
  installE2eHooks({ sessionHost: getSessionHost() })
  // The agent tools wait for the boot to decide (server/endpoint.ts): a
  // tool call before the decision waits, one after a failed boot fails at once.
  serverBoot = bootServer().finally(() => markClaveServerBootSettled())
  sweepSessionMcpConfigs()
  cleanupDroppedFiles()
  writeCliLauncher()
  initNotificationManager()
  applyPersistedIcon()
  openPersistedWindows()
  buildAppMenu({ openWindow })
  initAutoUpdater({
    prereleaseUpdates: {
      get: () => preferencesManager.get('prereleaseUpdates') === true,
      set: (value) => preferencesManager.set('prereleaseUpdates', value)
    },
    snapshot: prereleaseSnapshotOutcome()
  })
  agentUpdateManager.start()
  initTelemetry()
  initMissionControl()

  // Auto-connect locations with autoConnect enabled
  const locations = locationManager.getLocations()
  for (const loc of locations) {
    if (loc.type === 'remote' && loc.autoConnect) {
      void (async () => {
        const config = await locationManager.getCredentials(loc.id)
        if (!config) return
        try {
          await sshManager.connect(loc.id, config)
          locationManager.setLocationStatus(loc.id, 'connected')
          // Connect OpenClaw if detected
          if (loc.openclawPort && loc.host) {
            const token = await locationManager.getOpenclawToken(loc.id)
            openclawClient.connect(loc.id, buildOpenclawWsUrl(loc), token).catch(() => {})
          }
        } catch {
          locationManager.setLocationStatus(loc.id, 'error')
        }
      })()
    }
  }

  // A click on the Dock icon (or any reopen: Spotlight, a launcher) lands on
  // the app window the person used last, restored if minimized (PRDCT-5165).
  // Left to macOS, it brings back the app's last key window, and when that
  // was a presentation's deck (then full screen, a Space of its own) every click
  // went to the deck. A presentation window is not in the registry, so its
  // focus is never noted.
  app.on('browser-window-focus', (_event, win) => windowRegistry.noteFocused(win.id))
  app.on('activate', () => {
    const win = windowRegistry.getLastFocusedWindow()
    if (win) bringForward(win)
    else if (BrowserWindow.getAllWindows().length === 0) openPersistedWindows()
  })
})

let quitReady = false
let quitCleanup: Promise<void> | undefined
app.on('before-quit', (event) => {
  if (quitReady) return
  event.preventDefault()
  if (quitCleanup) return
  quitting = true
  // The unsent composer drafts live in localStorage: commit them to disk
  // before anything else of the quit runs.
  flushRendererStorage()
  cleanupClaveWatchers()
  cleanupAutoUpdater()
  agentUpdateManager.stop()
  cleanupTelemetry()
  cleanupMissionControl()
  // The activity record's quit row, before the shutdown forgets the sessions:
  // written now, nothing that follows reads as a close (activity/service.ts).
  quitActivityRecord()
  usageManager.stopPolling()
  codexUsageManager.stopPolling()
  accountLoginManager.cancelAll()
  // The Antasphere login, while this process is its server: nothing stays
  // listening, nothing fires later (attached, the server elsewhere owns it).
  shellAntasphereAccount?.shutdown()
  stopMcpServer()
  // Keep the event loop alive until owned event children finish their escalation.
  // The server goes with them: the boot awaited first (a registration still
  // in flight must land before it is undone), then deregistered, and stopped
  // when it is ours. Both waits are bounded (quit-cleanup.ts, PRDCT-3375,
  // PRDCT-3290): past the ceiling the log names the wait still pending and
  // the quit goes on; a quit that then still does not end is exited by the
  // hammer. A quit with nothing wrong takes well under a second.
  quitCleanup = runQuitCleanup(
    [
      // `quit: true`: the title door shuts too (a window's close runs the
      // same shutdown and is not a quit; pty-manager.ts says why).
      { name: "the sessions' shutdown", promise: ptyManager.killAll({ quit: true }) },
      { name: "the server's stop", promise: serverBoot.then(() => serverHandle?.stop()) }
    ],
    {
      ceilingMs: QUIT_CEILING_MS,
      hammerMs: QUIT_HAMMER_MS,
      quit: () => {
        quitReady = true
        app.quit()
      },
      exit: (code) => app.exit(code),
      log: (line) => console.error(line),
      info: (line) => console.log(line)
    }
  ).then(() => undefined)
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
