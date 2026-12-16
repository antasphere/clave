import { ipcMain, BrowserWindow } from 'electron'
import {
  ptyManager,
  isTmuxAvailable,
  whenTmuxResolvable,
  scrollTmuxSessionToText,
  type PtySpawnOptions
} from '../pty-manager'
import { installTerminalPorts } from '../ports/terminals'
import { resourcesDir } from '../routines/shell-routines'
import {
  getMcpRuntime,
  writeSessionMcpConfig,
  deleteSessionMcpConfig,
  waitForMcpRuntime
} from '../mcp/mcp-runtime'
import { registerSessionIpc } from '../sessions/ipc'
import { windowRegistry } from '../window-registry'
import { windowState } from '../window-state'
import { startWatching as startAgentStateWatching } from '../agent-state-manager'
import {
  hasServerEventPublisher,
  sessionLimitCleared,
  sessionLimitReported
} from '../server/session-events'
import { isServerExternal } from '../server/endpoint'
import { adoptableRecordsFor, serverHoldsRecordsFor, tmuxAvailableFor } from './boot-reads'
import { serverClient } from '../mcp/server-client'
import {
  type SessionInfoResult,
  restartSession,
  setTmuxPreferenceReader,
  spawnSession,
  stopSession,
  trackInput
} from '../sessions/lifecycle'
import { getPreference } from './clave-file-handlers'
import { installSessionWindows } from '../sessions/windows'
import { electronSessionWindows } from '../sessions/electron-windows'
import { getSessionHost } from '../sessions/host'
import { restartOverridesFromWire } from './restart-overrides-wire'
import { NO_CONVERSATION_TO_CARRY } from '../sessions/provider-switch'
import { type AdoptionScope, selectAdoptableRecords } from '../../shared/adoption-scope'
import { adoptRunningChats } from './adopt-running-chats'
import { windowSpawnOptions } from './window-spawn-options'
import { sanitizePagePorts } from '../sessions/page-ports'

export function registerPtyHandlers(): void {
  // The shell wires the terminal layer's MCP config port to its own MCP
  // server: a Claude session's `--mcp-config` file is the MCP runtime's
  // (`mcp-runtime.ts`), written when the server is up and omitted before.
  // The storage and the terminal process keep the layer's defaults here (the
  // app's data folder, node-pty in this process). The resources folder is
  // the app's own (`resourcesDir()`: the checkout's, or the asar's when
  // packaged), where a Pi session's Clave extension is read from (PRDCT-4496).
  installTerminalPorts({
    mcpConfig: {
      ready: waitForMcpRuntime,
      write: (sessionId) => (getMcpRuntime() ? writeSessionMcpConfig(sessionId) : null),
      remove: deleteSessionMcpConfig
    },
    resourcesDir: resourcesDir()
  })
  // What the session host still needs from the windows, by key: the shell's
  // registry and IPC sends (sessions/windows.ts, PRDCT-3293).
  installSessionWindows(electronSessionWindows)
  // The tmux switch comes from the app's own preferences file.
  setTmuxPreferenceReader(() => getPreference('tmuxMode'))
  // The session stream's IPC, registered once with the terminal handlers (the
  // agent state manager used to do it from the watch below and owns no IPC).
  registerSessionIpc()
  // Deterministic Claude session state (from CC lifecycle hooks) → renderer.
  // With the server running the same state travels as `session.state_changed`
  // on the push channel (the manager publishes it, server/clave-server.ts):
  // the per-window send is for an app without one, never beside it (the
  // verifier's round 1 saw a terminal's state arrive twice).
  startAgentStateWatching((claveSessionId, state) => {
    if (hasServerEventPublisher()) return
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(`agent:state:${claveSessionId}`, state)
    }
  })

  /** Starting a session is `sessions/lifecycle.ts`'s: the server's
   *  `StartSession` and these handlers share one wiring, and the window is
   *  its key. */
  const spawnForWindow = (
    win: BrowserWindow | null,
    cwd: string,
    options?: PtySpawnOptions
  ): Promise<SessionInfoResult> =>
    spawnSession(win ? windowRegistry.getKeyForWindow(win.id) : null, cwd, options)

  // The CLI's own word on its account's limit, and which cap it hit, reaches
  // the window holding the tab (ADR 0002, PRDCT-4302) on both transports: the
  // policy there offers a model of the same account, another account, or a
  // provider, and makes the move in automatic mode.
  ptyManager.onLimitReported((sessionId, report) => sessionLimitReported(sessionId, report))
  // The account served a turn again (PRDCT-4415): the report closes there too.
  ptyManager.onLimitCleared((sessionId) => sessionLimitCleared(sessionId))

  // `initialInput` is main's own (a restart's resend, pty-manager.ts): a
  // renderer's spawn never carries one. Nor `work` (PRDCT-4123): a session's
  // work changes only through the server's ChangeSessionWork. Nor a limit
  // report (PRDCT-5399): only the tab's CLI makes one, a restart carries it.
  ipcMain.handle('pty:spawn', (_event, cwd: string, options?: PtySpawnOptions) =>
    spawnForWindow(
      BrowserWindow.fromWebContents(_event.sender),
      cwd,
      // A carried definition crosses to a server; a Mac-local start resolves its own ids.
      windowSpawnOptions(options)
    )
  )

  // A session moved to another account (ADR 0002): the process is stopped,
  // its record's name and view read first, and the same spawn made again
  // under the same id with the conversation resumed. The renderer remounts
  // the tab on the answer. `resumed` false means nothing was found to
  // resume — a Codex terminal whose thread is not in the store yet — and
  // the tab starts a fresh conversation on the new account.
  ipcMain.handle(
    'pty:restart',
    async (
      _event,
      id: string,
      overrides: {
        claudeProfileId?: unknown
        claudeProfileLabel?: unknown
        codexAccountId?: unknown
        codexAccountLabel?: unknown
        resendRejected?: unknown
        onlyIfStopped?: unknown
        adapterId?: unknown
        model?: unknown
        resume?: unknown
        firstMessage?: unknown
        continuedFrom?: unknown
        /** Lane D (PRDCT-4427): the view a move onto the chat opens in. */
        viewId?: unknown
      }
    ): Promise<(SessionInfoResult & { resumed: boolean }) | { error: string }> => {
      if (typeof id !== 'string') return { error: 'No session' }
      const win = BrowserWindow.fromWebContents(_event.sender)
      // The restart itself is the lifecycle's (wave 4): the server's
      // `RestartSession` and this handler make the same one.
      try {
        return await restartSession(
          id,
          restartOverridesFromWire(overrides),
          win ? windowRegistry.getKeyForWindow(win.id) : null
        )
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (
          message === 'This session cannot be restarted from here.' ||
          message === 'This session is running; there is nothing to resume.' ||
          // Lane D (PRDCT-4427): a terminal with no conversation to carry
          // into a chat is refused in a sentence the menu shows.
          message === NO_CONVERSATION_TO_CARRY
        )
          return { error: message }
        throw error
      }
    }
  )

  // Renderer calls this once xterm has been fit, so claude/agy are spawned
  // at the real cols/rows instead of the default 80×24.
  ipcMain.on('pty:start', (_event, id: string, cols: number, rows: number) => {
    ptyManager.start(id, cols, rows)
  })

  ipcMain.on('pty:write', (_event, id: string, data: string) => {
    trackInput(id, data)
    ptyManager.write(id, data)
  })

  ipcMain.on('pty:resize', (_event, id: string, cols: number, rows: number) => {
    ptyManager.resize(id, cols, rows)
  })

  ipcMain.handle('pty:kill', (_event, id: string) => stopSession(id))

  ipcMain.handle('pty:list', () => {
    return ptyManager.getAllSessions()
  })

  // A rename only lives in the renderer store, which dies with the window.
  // Mirror it into the tmux sidecar so the tab keeps its name across a
  // restart, a crash, or a reboot instead of reverting to the folder name.
  ipcMain.handle(
    'session:set-display-name',
    (_event, id: string, displayName: string | null, userRenamed: boolean) => {
      ptyManager.setSessionDisplayName(id, displayName, userRenamed === true)
    }
  )

  // A `/clear` rotated the transcript: the record follows the new id (see
  // PtyManager.setSessionClaudeSessionId).
  ipcMain.handle('session:set-claude-session-id', (_event, id: string, claudeSessionId: string) => {
    if (typeof id !== 'string' || typeof claudeSessionId !== 'string') return
    ptyManager.setSessionClaudeSessionId(id, claudeSessionId)
  })

  // The message trail's click-to-scroll. Who owns the tab's scrollback decides
  // the path: a tmux-backed session is driven here (copy-mode + text search);
  // a plain one answers `tmux: false` and the renderer scans xterm's buffer.
  ipcMain.handle(
    'session:scroll-to-text',
    (_event, id: string, needle: string, fromBottom: number): { tmux: boolean } => {
      if (typeof id !== 'string' || typeof needle !== 'string') return { tmux: false }
      const tmuxName = ptyManager.tmuxNameOf(id)
      if (!tmuxName) return { tmux: false }
      const issued = scrollTmuxSessionToText(
        tmuxName,
        needle,
        typeof fromBottom === 'number' ? fromBottom : 1
      )
      return { tmux: issued }
    }
  )

  // A session's attached web view, persisted like its display name. The shape
  // is re-picked field by field: the renderer object crosses the IPC boundary
  // and must not smuggle extra keys into the record file.
  ipcMain.handle(
    'session:set-view',
    (
      _event,
      id: string,
      view: {
        url?: unknown
        title?: unknown
        command?: unknown
        cwd?: unknown
        ports?: unknown
      } | null
    ) => {
      // PRDCT-4500: a page's extra loopback ports are kept, as the contract allows them.
      const ports = view ? sanitizePagePorts(view.ports) : undefined
      const clean =
        view && typeof view.url === 'string' && view.url.length > 0
          ? {
              url: view.url,
              ...(typeof view.title === 'string' ? { title: view.title } : {}),
              ...(typeof view.command === 'string' ? { command: view.command } : {}),
              ...(typeof view.cwd === 'string' ? { cwd: view.cwd } : {}),
              ...(ports ? { ports } : {})
            }
          : null
      ptyManager.setSessionViewRecord(id, clean)
    }
  )

  // Workspace reassignment (workspace removal, future "move to workspace") —
  // mirrored into the session record so the stamp survives restarts.
  ipcMain.handle('session:set-workspace', (_event, id: string, workspaceId: string | null) => {
    ptyManager.setSessionWorkspace(id, workspaceId)
  })

  // Lets the settings UI enable/disable the "persistent sessions" toggle.
  // Answered without the synchronous login-shell read: tmux is looked up on
  // that PATH, and the read froze main for two seconds at every launch,
  // every window's first calls with it (PRDCT-3527).
  ipcMain.handle('tmux:available', () =>
    tmuxAvailableFor({ tmuxResolvable: whenTmuxResolvable, available: isTmuxAvailable })
  )

  // On launch the renderer asks which sessions survived a previous run — live
  // tmux survivors to reattach silently, dead records (plain or post-reboot
  // tmux) to offer behind the restore prompt. Also prunes stale records.
  // With a workspaceId only that workspace's records come back: a secondary
  // window adopts and prompts for its own workspace, never for everyone's.
  // Unfiltered (the primary at boot) is today's behavior.
  // The records a window may bring back: its OWN (stamped with its key) —
  // plus, for the primary, the orphans (no stamp, or a window that no longer
  // exists). `ids` overrides the filter: the re-home path hands a window the
  // ids of sessions another window just released, whatever their stamp.
  // The listing is the host's (`sessions/records.ts`, the same the server
  // answers for an attached window); which records THIS window takes is the
  // shell's rule (`shared/adoption-scope.ts`), applied here over main's
  // listing and in the preload over the server's, from the scope below.
  // A shell whose sessions live on a server of their own answers its boot
  // read with nothing, and the listing waits for tmux without the
  // synchronous login-shell read (`boot-reads.ts`, PRDCT-3527).
  ipcMain.handle('records:list-adoptable', (event, filter?: { ids?: unknown }) =>
    adoptableRecordsFor(filter, {
      external: isServerExternal,
      tmuxResolvable: whenTmuxResolvable,
      list: (ids) => [...getSessionHost().listAdoptableRecords(ids)],
      scoped: (all) => {
        const scope = adoptionScopeOf(event.sender)
        return scope ? selectAdoptableRecords(all, scope) : []
      }
    })
  )
  // Whether the server holds a record this window would bring back, asked by
  // main so a window with nothing to restore never connects for it
  // (`serverHoldsRecordsFor`, PRDCT-3527).
  ipcMain.handle('records:server-has-any', (event) =>
    serverHoldsRecordsFor({
      list: async () => (await serverClient.api()).sessions.listAdoptable(),
      scoped: (all) => {
        const scope = adoptionScopeOf(event.sender)
        return scope ? selectAdoptableRecords(all, scope) : []
      }
    })
  )
  // What the asking window is, for the selection rule: its key, whether it is
  // the primary, and every window that exists (live or persisted). Null for
  // a sender that is not a Clave window.
  ipcMain.handle('records:adoption-scope', (event) => adoptionScopeOf(event.sender))
  ipcMain.handle('records:adopt-running-chats', async (event) => {
    const scope = adoptionScopeOf(event.sender)
    if (!scope) return []
    const api = isServerExternal() ? (await serverClient.api()).sessions : null
    return adoptRunningChats(scope, {
      list: async (ids) =>
        api ? api.listAdoptable(ids) : getSessionHost().listAdoptableRecords(ids),
      keep: async (id, fields) => {
        if (api) await api.keepOnRecord(id, fields)
        else getSessionHost().keepOnRecord(id, fields)
      },
      bind: (id, key) => {
        const win = windowRegistry.getWindowByKey(key)
        if (win) windowRegistry.bindSession(id, win.id)
      }
    })
  })

  // User declined to bring a survivor back → destroy it (record + tmux session).
  ipcMain.handle('records:discard', (_event, key: string) => {
    if (typeof key === 'string' && key.length > 0) getSessionHost().discardRecord(key)
  })
}

function adoptionScopeOf(sender: Electron.WebContents): AdoptionScope | null {
  const win = BrowserWindow.fromWebContents(sender)
  const key = win ? windowRegistry.getKeyForWindow(win.id) : null
  if (!win || !key) return null
  return {
    windowKey: key,
    primary: windowRegistry.isPrimary(win.id),
    knownWindowKeys: [...new Set([...windowState.keys(), ...windowRegistry.liveKeys()])]
  }
}
