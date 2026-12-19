import { startDesktopFleet } from '../../store/fleet-store'
import { initializeSkins } from '../../lib/skin'
import { closeTab } from '../../lib/close-tab'
import { useEffect, useCallback, useMemo, useRef, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  useSessionStore,
  isFileTabId,
  getVisibleFlatOrder,
  getSessionCycleOrder,
  inActiveWorkspace,
  enableSidebarPersistence,
  setSidebarBase,
  applyServerLayout,
  isSidebarPersistenceEnabled,
  type SidebarLayoutSnapshot
} from '../../store/session-store'
import type { SessionGroup, SettingsSection } from '../../store/session-store'
import { treeRuleMultiplier, textSizeOffset } from '../../store/session-types'
import { loadUiFont } from '../../lib/ui-font'
import { useAgentStore } from '../../store/agent-store'
import { Sidebar } from './Sidebar'
import { ServerNotice } from './ServerNotice'
import { LaunchNotice } from './LaunchNotice'
import { ServerFolderPickerHost } from '../fleet/ServerFolderPickerHost'
import { WorkspacePairingNotice } from '../fleet/WorkspacePairingNotice'
import { useTrafficLights } from '../../hooks/use-traffic-lights'
import { launchSession } from '../../lib/launch-session'
import { loadLaunchPrefs } from '../../store/launch-prefs'
import { loadLaunchProfiles } from '../../store/launch-profile-store'
import { useLaunchSettingsStore } from '../../store/launch-settings-store'
import { TerminalGrid } from './TerminalGrid'
import { SettingsPanel } from '../settings/SettingsPanel'
import { SettingsSidebar } from '../settings/SettingsSidebar'
import { ExtensionsPanel } from '../extensions/ExtensionsPanel'
import { ExtensionsSidebar } from '../extensions/ExtensionsSidebar'
import { UpdateOverlay } from '../ui/UpdateOverlay'
import { connectUpdaterStore } from '../../store/updater-store'
import { connectAgentUpdatesStore } from '../../store/agent-updates-store'
import { MissionControlOverlay } from '../ui/MissionControlOverlay'
import { SessionHistoryDialog } from '../session/SessionHistoryDialog'
import { TriageDialog } from '../help/TriageDialog'
import { useTriageStore } from '../../store/triage-store'
import { useHistoryStore } from '../../store/history-store'
import { startSessionHistoryStamping } from '../../lib/session-history'
import { AgentChatPanel } from '../agents/AgentChatPanel'
import { useWorkTracker } from '../../store/work-tracker-store'
import { FilePalette } from '../files/FilePalette'
import { SidePanel } from '../git/SidePanel'
import { FilePreview } from '../files/FilePreview'
import { GitDiffPreview } from '../git/GitDiffPreview'
import { GitJourneyPanel } from '../git/GitJourneyPanel'
import { Bars3BottomLeftIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import { cn } from '@clave/ui/components'
import {
  usePinnedStore,
  initClaveFileWatchers,
  livePagesOf,
  toGroupPages
} from '../../store/pinned-store'
import { listenToPages, toolbarOwner } from '../../store/page-store'
import { toolbarPagesOf, toolbarPinShown } from '../../lib/page-placement'
import { darken } from '../../lib/darken'
import { PageButtons } from '../session/PageButtons'
import {
  allWorkspaces,
  findWorkspace,
  useWorkspaceStore,
  workspaceServer
} from '../../store/workspace-store'
import { LOCAL_SERVER_ID } from '@clave/contract/fleet'
import { canOpenRemotePage } from '../../lib/fleet-identity'
import {
  bootWorkspaces,
  refreshActiveWorkspacePins,
  cycleWorkspace
} from '../../lib/workspace-actions'
import { promptRestore } from '../../store/restore-prompt-store'
import { RestorePromptDialog } from '../ui/RestorePromptDialog'
import { initMcpDispatcher } from '../../lib/mcp-dispatcher'
import { initServedToolsEvents } from '../../lib/served-events'
import { groupTabsByPerson, startGroupNaming } from '../../lib/group-projects'
import { installProviderSwitchRoad } from '../../lib/switch-provider'
import { placeRecords, adoptRehomed, adoptHiddenRecord } from '../../lib/adopt-record'
import { startServerChatSync } from '../../lib/server-chat-sync'
import { requestGroupDissolve, useDissolveStore } from '../../lib/group-dissolve'
import { planBootAdoption, bootSurvivors } from '../../lib/boot-adoption'
import { splitOngoingDead } from '../../lib/ongoing'
import { dropEndedTab, keepRestingLaunch, startOngoingFollow } from '../../lib/ongoing-actions'
import { useOngoingStore, startOngoingSync } from '../../store/ongoing-store'
import { OngoingPage } from '../ongoing/OngoingPage'
import { savedLayoutSessionIds } from '../../../../shared/adoption-scope'
import { parkToolbarSurvivor, serverToolbarKey } from '../../lib/toolbar-terminal-registry'
import { initSecretStore } from '../../store/secret-store'
import { initCopyOfferStore } from '../../store/copy-offer-store'
// ── ADR 0004: the routines in the toolbar ──
import { initRoutinesStore } from '../../store/routines-store'
import { RoutineToolbar } from '../routines/RoutineToolbar'
import { UpdateChip } from '../updates/UpdateChip'
import { useUpdatesStore } from '../../store/updates-store'
import { startUpdatesVoice } from '../../lib/updates-voice'
import { ToolbarSecretPopover } from './ToolbarSecretPopover'
import { ToolbarWorkspacePopover } from './ToolbarWorkspacePopover'
import { resolveColorHex } from '../../store/session-types'
import { getTerminalIconComponent } from '../ui/terminal-icons'
import { ToolbarTerminalPopover } from './ToolbarTerminalPopover'
import { PluginToolbar } from '../plugins/PluginToolbar'
import { PluginMainPanel } from '../plugins/PluginMainPanel'
import { searchableScroller, usePaneSearchStore } from '../../views/pane-search'
import { usePluginMainPanelOpen, initPluginUI } from '../plugins/plugin-ui-store'
import { ConfirmDialog } from '@clave/ui/components'
import { requestArchiveAndKill } from '../../lib/archive-session'
import { useKeymapManager, type KeymapActionHandlers } from '../../hooks/use-keymap-manager'
import type { KeymapActionId } from '../../../../shared/keymaps'
import { KeymapCommandHud } from '../ui/KeymapCommandHud'
import { connectKeymapStore, useShortcutLabel } from '../../store/keymap-store'
import { initNavigationHistory, useNavigationStore } from '../../store/navigation-store'
import { NavigationButtons } from './NavigationButtons'
import { WordmarkStrip } from './Wordmark'
import { useSidebarPrefsStore } from '../../store/sidebar-prefs-store'

const sidebarTransition = {
  duration: 0.2,
  ease: [0.2, 0, 0, 1] as const
}

/** Process-wide latch so tmux-session adoption runs exactly once per launch,
 *  even across React StrictMode's mount→unmount→mount in development. */
let tmuxAdoptionStarted = false

/** Same latch pattern for the MCP command dispatcher: exactly one subscriber
 *  per process, or concurrent tool calls would get duplicate responses. */
let mcpDispatcherStarted = false

export function AppShell(): React.JSX.Element {
  const sidebarOpen = useSessionStore((s) => s.sidebarOpen)
  // No traffic lights in fullscreen, so no clearance to hold for them.
  const trafficLights = useTrafficLights()
  const sidebarWidth = useSessionStore((s) => s.sidebarWidth)
  const toggleSidebar = useSessionStore((s) => s.toggleSidebar)
  const setSidebarWidth = useSessionStore((s) => s.setSidebarWidth)
  const treeRuleIntensity = useSessionStore((s) => s.treeRuleIntensity)
  const density = useSessionStore((s) => s.density)
  const textSize = useSessionStore((s) => s.textSize)
  const uiFont = useSessionStore((s) => s.uiFont)
  const toggleFilePalette = useSessionStore((s) => s.toggleFilePalette)
  const fileTreeOpen = useSessionStore((s) => s.fileTreeOpen)
  const fileTreeWidth = useSessionStore((s) => s.fileTreeWidth)
  const fileTreeWidthOverride = useSessionStore((s) => s.fileTreeWidthOverride)
  const toggleFileTree = useSessionStore((s) => s.toggleFileTree)
  const setFileTreeWidth = useSessionStore((s) => s.setFileTreeWidth)
  const activeView = useSessionStore((s) => s.activeView)
  const previewFile = useSessionStore((s) => s.previewFile)
  const previewSource = useSessionStore((s) => s.previewSource)
  const filePaletteShortcut = useShortcutLabel('openFilePalette')
  const sidePanelShortcut = useShortcutLabel('toggleSidePanel')
  const pluginMainPanelOpen = usePluginMainPanelOpen()
  const terminalsShown = activeView === 'terminals' && !pluginMainPanelOpen

  // Which session the user is looking at is a renderer fact; the plugin host needs it to
  // push `context.changed` to plugins holding sessions.read, so this window reports its own
  // focus on every change and clears the report when it goes away. A window that never
  // reports leaves the plugins with the last report from whichever window did.
  const focusedSessionId = useSessionStore((s) => s.focusedSessionId)
  // The ongoing conversations (PRDCT-4190) follow their tabs (a rename, the
  // provider's id) and are read again when the window comes back to the front.
  useEffect(() => {
    const stopFollow = startOngoingFollow()
    const stopSync = startOngoingSync(dropEndedTab)
    if (!useOngoingStore.getState().hydrated) void useOngoingStore.getState().hydrate()
    return () => {
      stopFollow()
      stopSync()
    }
  }, [])
  useEffect(() => {
    void window.electronAPI.pluginsContext(focusedSessionId ?? null).catch(() => {
      /* The plugin registry reports its own failures in Settings. */
    })
  }, [focusedSessionId])
  useEffect(
    () => () => {
      void window.electronAPI.pluginsContext(null).catch(() => {})
    },
    []
  )

  const addSession = useSessionStore((s) => s.addSession)
  const removeFileTab = useSessionStore((s) => s.removeFileTab)
  const resetSessions = useSessionStore((s) => s.resetSessions)
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false)

  useWorkTracker()

  // The window's title names its workspace — what tells windows apart in
  // Mission Control and the Window menu (the title bar itself is hidden).
  const activeWorkspaceName = useWorkspaceStore(
    (s) => findWorkspace(s, s.activeWorkspaceId)?.name ?? null
  )
  useEffect(() => {
    document.title = activeWorkspaceName ? `${activeWorkspaceName} — Clave` : 'Clave'
  }, [activeWorkspaceName])

  // Wire the in-app MCP command dispatcher and the secret-request store to
  // their main-process push channels. The module-level latch makes this run
  // exactly once per process even under React StrictMode's mount/remount, so
  // neither channel is double-subscribed. Both live for the process lifetime.
  useEffect(() => {
    if (mcpDispatcherStarted) return
    mcpDispatcherStarted = true
    initMcpDispatcher()
    // What the server did to a tab through an agent tool (wave 4): the
    // window follows the push channel's facts.
    initServedToolsEvents()
    // The limit policy's third rung, a move to another provider (PRDCT-4300).
    installProviderSwitchRoad()
    initSecretStore()
    initCopyOfferStore()
    initRoutinesStore()
    initPluginUI()
    // Re-homing: take in what another window hands over — a closing window's
    // sessions with its groups, a tab or a group moved here — and drop a tab
    // whose session moved AWAY (moved, not died — never kill the pty). The
    // groups land first so the adopted members find their group.
    window.electronAPI?.onSessionRehome?.(({ sessionIds, layout, focus }) => {
      if (layout) {
        useSessionStore
          .getState()
          .absorbLayout(layout as { groups: SessionGroup[]; displayOrder: string[] })
      }
      void adoptRehomed(sessionIds, useWorkspaceStore.getState().activeWorkspaceId, focus === true)
    })
    window.electronAPI?.onSessionRemovedForRehome?.((id) => {
      useSessionStore.getState().removeSessionForRehome(id)
    })
    window.electronAPI?.onGroupRemovedForMove?.((groupId) => {
      useSessionStore.getState().removeGroupForMove(groupId)
    })
    // The server's word on this window's sidebar whenever somebody else
    // changed it (an agent's command, a move, a closing window's hand-over):
    // applied over the working copy once the boot restore is done, so a
    // push that lands mid-restore cannot write over what is being rebuilt.
    window.electronAPI?.onSidebarLayoutChanged?.((event) => {
      if (!isSidebarPersistenceEnabled()) return
      const mine = useWorkspaceStore.getState().windowKey
      if (mine && event.layout.windowKey !== mine) return
      applyServerLayout(event.layout as SidebarLayoutSnapshot, event.cause)
    })
    // What the agent button relaunches, per workspace. Deliberately NOT in the
    // session-adoption effect below: that one awaits the "restore sessions?"
    // prompt, so anything after it waits on the user answering a dialog — and
    // the launcher would show the wrong remembered agent until they did. The
    // map is keyed by workspace id and read at render time, so it does not care
    // whether it lands before or after the workspace registry.
    void loadLaunchPrefs()
    void loadLaunchProfiles()
    void useLaunchSettingsStore.getState().load()
  }, [])

  useEffect(() => {
    if (tmuxAdoptionStarted) return
    tmuxAdoptionStarted = true
    let hadSavedSessions = false
    // Whether the boot's read held every record (inside the app) or the
    // server's come through the top-up (attached, separate, or not known yet).
    let bootListingComplete = true
    // The session ids the saved layout names: the attached top-up's gate, and
    // the shells the merge keeps for it until it has run (PRDCT-3432).
    let savedIds: string[] = []
    void (async () => {
      try {
        // Workspace registry + pins hydrate FIRST: adoption stamps each
        // surviving session against it, and unstamped survivors fall back to
        // the active workspace. (This is the single sequential boot owner —
        // the old lazy loadWorkspaces() in Sidebar raced this effect.)
        await bootWorkspaces()
        const activeWorkspaceId = useWorkspaceStore.getState().activeWorkspaceId

        // Read this window's saved groups BEFORE any session is adopted
        // (re-adoption mutates the layout). Then rebuild groups around the
        // survivors and only then turn persistence on, so the file is never
        // overwritten before we've loaded it. One file per window; the
        // primary's load also brings in the orphans of windows that no
        // longer exist.
        const savedLayout = await window.electronAPI?.sidebarLayoutLoad?.().catch(() => null)
        const persisted = {
          groups: (savedLayout?.groups ?? []) as SessionGroup[],
          displayOrder: savedLayout?.displayOrder ?? []
        }
        // Did this window HAVE sessions to bring back? (its saved layout names
        // at least one.) Read here where the saved layout is in scope; the
        // attached restore top-up in the boot tail gates on it (PRDCT-3376).
        savedIds = savedLayoutSessionIds(persisted)
        hadSavedSessions = savedIds.length > 0
        // The revision the server handed this layout out at (every save
        // names it, and a stale one is refused rather than merged) and the
        // layout itself as the base the first merge reasons from.
        setSidebarBase({
          windowKey: savedLayout?.windowKey ?? '',
          revision: savedLayout?.revision ?? 0,
          groups: persisted.groups,
          displayOrder: persisted.displayOrder
        })

        // This window's own records (plus the orphans, for the primary):
        // live tmux survivors re-attach silently, whatever their workspace
        // (hidden where not the shown one, so cross-workspace messaging and
        // clave_list never regress); dead records are offered once, all
        // together, as they always were.
        //
        // Not every record is a TAB, though — a group's quick-launch
        // terminal, a session view's server and a toolbar button's dev
        // server all leave one behind. planBootAdoption sorts them by what
        // the record says the session IS, so the hidden halves come back
        // where they belong instead of as rows beside the groups.
        const survivors = (await window.electronAPI?.listSessionRecords?.()) ?? []
        const plan = planBootAdoption(survivors)
        // An ongoing conversation whose process is gone is not work to
        // restore (PRDCT-4190): never behind the prompt, never spawned at
        // launch. Its record goes; the entry resumes it when it is opened.
        await useOngoingStore.getState().hydrate()
        const ongoingDead = splitOngoingDead(plan.deadTabs, useOngoingStore.getState().entries)
        keepRestingLaunch(ongoingDead.entries)
        for (const s of ongoingDead.resting) {
          void window.electronAPI?.discardSessionRecord?.(s.tmuxName ?? s.id)
        }
        plan.deadTabs = ongoingDead.restore
        // Whether that read was EVERY adoptable record (inside the app) or
        // the server's come after the boot (attached, or no server named
        // yet): the merge below prunes a saved id with no record only when
        // the listing is complete, else keeps it as a shell for the top-up.
        const listingComplete =
          (await window.electronAPI?.bootRecordsComplete?.().catch(() => true)) ?? true
        bootListingComplete = listingComplete

        // A dead hidden half has nothing worth restoring: relaunching it
        // gives a bare shell in the same cwd, not the dev server that died,
        // and its owner's start action is the way back. Drop the record so
        // it can never surface as a tab.
        for (const s of plan.discard) {
          void window.electronAPI?.discardSessionRecord?.(s.tmuxName ?? s.id)
        }
        // Toolbar terminals are not sidebar citizens at all: park each live
        // one for its button, which reattaches when next opened instead of
        // starting a second server on the same port. Before the restore, so
        // a click while it runs finds it (PRDCT-3527).
        for (const s of plan.toolbar) {
          if (s.link?.kind === 'toolbar') parkToolbarSurvivor(s.link.key, s)
        }

        // The rows first, from the records, then the processes a few at a
        // time (PRDCT-3527): a launch bringing back a hundred tabs used to
        // wait on a hundred round trips, one after the other, before the
        // last row showed. The boot is complete once they have answered.
        const live = placeRecords(plan.liveTabs, activeWorkspaceId)
        const adoptedIds = [...live.placed]
        const attaching = [live.attached]
        if (plan.deadTabs.length > 0) {
          // The boot now waits on the person: the mark says so (below), so a
          // driver waiting for the boot can answer the prompt.
          document.documentElement.dataset.boot = 'restore-prompt'
          if (await promptRestore(plan.deadTabs)) {
            const dead = placeRecords(plan.deadTabs, activeWorkspaceId)
            adoptedIds.push(...dead.placed)
            attaching.push(dead.attached)
          } else {
            for (const s of plan.deadTabs) {
              void window.electronAPI?.discardSessionRecord?.(s.tmuxName ?? s.id)
            }
          }
        }
        // Rebuild the layout around what survives: a group is kept if a
        // member — or a running quick-launch terminal — came back. The
        // hidden halves count as surviving here even though they are adopted
        // just below: leaving them out is what detached a group terminal
        // from its row and then pruned the group for looking empty. Every
        // workspace's groups live in this one file, so every key is merged
        // (null = the unscoped ones). Attached, the saved layout's own ids
        // survive too, as shells the top-up fills or prunes (PRDCT-3432): an
        // attached quit used to flatten every group whose members the
        // server runs, and persistence wrote that back before the tabs came.
        const keys: (string | null)[] = [
          null,
          ...allWorkspaces(useWorkspaceStore.getState()).map((w) => w.id)
        ]
        // A tab placed by the restore survives unless its spawn has already
        // failed and taken it out (round 1 of the verifier, F3): a failure
        // while the prompt was up must not leave its id in the saved group.
        const inStore = new Set(useSessionStore.getState().sessions.map((s) => s.id))
        useSessionStore.getState().mergeLayoutForKeys(
          keys,
          persisted,
          bootSurvivors(
            plan,
            adoptedIds.filter((id) => inStore.has(id)),
            persisted,
            listingComplete
          )
        )

        // Owners are in place now (groups from the merge, owning tabs from
        // the adoption above), so the hidden halves can hang themselves back
        // off them.
        for (const s of plan.hidden) {
          await adoptHiddenRecord(s, activeWorkspaceId)
        }
        await Promise.all(attaching)
      } catch (err) {
        console.error('Failed to restore sessions/groups on launch:', err)
      } finally {
        // Turn persistence on only now — after the saved layout was loaded
        // and groups restored — so adoption writes can't clobber the file.
        enableSidebarPersistence()
        // And the history ledger's diff: the restored tabs are stamped where
        // they actually sit, not mid-restore (PRDCT-1738).
        startSessionHistoryStamping()
      }

      // Boot tail: land the initial selection in the active workspace, start
      // watching every file-backed pin (all workspaces — hidden ones stay
      // fresh), and refresh the active workspace's pins from its files.
      useSessionStore
        .getState()
        .applyWorkspaceSwitch(null, useWorkspaceStore.getState().activeWorkspaceId)
      initClaveFileWatchers()
      // PRDCT-6246: every page change of every server, for the dots on the buttons.
      listenToPages()
      void refreshActiveWorkspacePins()
      // The boot is complete: the saved layout is merged, the survivors are
      // back, persistence is on. The end-to-end harness waits for this mark
      // instead of a fixed delay (PRDCT-1762): a group created before the
      // merge above was replaced by the saved layout and never drawn.
      document.documentElement.dataset.boot = 'complete'
      startDesktopFleet()
      // The groups a person made read their tabs again when they change; the
      // state the boot left is the baseline, so nothing is read now (PRDCT-5179).
      startGroupNaming()
      startServerChatSync(window.electronAPI)

      // Attached, the records are the SERVER's: the boot read above went over
      // IPC (main's own, empty attached) so the boot stayed fast and an early
      // action is never clobbered by a late restore (PRDCT-3376). Now that
      // persistence is on, bring the window's surviving sessions back from the
      // server, additively — never touching a tab opened meanwhile — with the
      // whole plan the boot above runs on main's records: live tabs into the
      // groups the merge kept for them, dead records offered once through the
      // restore prompt, dead hidden halves discarded, toolbar survivors parked
      // for their button, hidden halves hung back off their owners
      // (PRDCT-3432). A no-op in-process (the server read answers empty there).
      //
      // Gate on the window having HAD sessions (its saved layout names at
      // least one): a window that reopens with nothing to bring back must not
      // reach for the server here, because that first connect would fire every
      // server-event listener's catch-up over the state the window just loaded
      // — the pins the switcher reads, the usage the footer shows (PRDCT-3405).
      // A window with sessions to restore connects anyway, and warrants it.
      // A window whose sessions live on a server process of their own reads
      // them nowhere else (main answers its boot read with nothing,
      // PRDCT-3527): records its saved layout does not name (orphans the
      // primary adopts, a fresh window's own) come only from here. Such a
      // window asks main first whether the server holds any for it, so a
      // window with nothing to restore still never connects for it.
      if (!hadSavedSessions && bootListingComplete) return
      void (async () => {
        if (
          !hadSavedSessions &&
          !(await window.electronAPI?.serverHasRestoreRecords?.().catch(() => true))
        )
          return
        try {
          const serverRecords = (await window.electronAPI?.listServerRestoreRecords?.()) ?? []
          const here = new Set(useSessionStore.getState().sessions.map((s) => s.id))
          const fresh = serverRecords.filter((r) => !here.has(r.id))
          if (fresh.length === 0) return
          const ws = useWorkspaceStore.getState().activeWorkspaceId
          const serverPlan = planBootAdoption(fresh)
          if (!useOngoingStore.getState().hydrated) await useOngoingStore.getState().hydrate()
          const serverOngoing = splitOngoingDead(
            serverPlan.deadTabs,
            useOngoingStore.getState().entries
          )
          keepRestingLaunch(serverOngoing.entries)
          for (const s of serverOngoing.resting)
            void window.electronAPI?.discardSessionRecord?.(s.tmuxName ?? s.id)
          serverPlan.deadTabs = serverOngoing.restore
          // What needs no process first, so nothing waits on a reattach: the
          // dead hidden halves discarded, the toolbar survivors parked for
          // their button (a click before the restore had settled started a
          // second server, PRDCT-3527).
          for (const s of serverPlan.discard)
            void window.electronAPI?.discardSessionRecord?.(s.tmuxName ?? s.id)
          for (const s of serverPlan.toolbar) {
            if (s.link?.kind === 'toolbar') parkToolbarSurvivor(s.link.key, s)
          }
          // The rows from the records at once, the processes behind them, a
          // few at a time (as above). Focus the first restored tab only when
          // nothing is selected yet, so its pane mounts and the tmux session
          // reattaches (the repaint and the keystroke road need a mounted
          // pane) — but never steal focus from a tab the user opened during
          // boot.
          const attaching: Promise<string[]>[] = []
          const adopt = (records: typeof fresh): void => {
            const focusFirst = useSessionStore.getState().selectedSessionIds.length === 0
            attaching.push(placeRecords(records, ws, { focusFirst }).attached)
          }
          adopt(serverPlan.liveTabs)
          if (serverPlan.deadTabs.length > 0) {
            // The boot waits on the person again, after its mark: a driver
            // reads 'restore-prompt' while the dialog is up, 'complete' after.
            document.documentElement.dataset.boot = 'restore-prompt'
            try {
              if (await promptRestore(serverPlan.deadTabs)) {
                adopt(serverPlan.deadTabs)
              } else {
                for (const s of serverPlan.deadTabs)
                  void window.electronAPI?.discardSessionRecord?.(s.tmuxName ?? s.id)
              }
            } finally {
              document.documentElement.dataset.boot = 'complete'
            }
          }
          // The owners are placed (the groups from the merge, the owning tabs
          // above), so the hidden halves hang themselves back off them.
          for (const s of serverPlan.hidden) await adoptHiddenRecord(s, ws)
          await Promise.all(attaching)
        } finally {
          // The shells the merge kept for the server's records: whatever
          // nothing holds now is gone for good, and the layout says so.
          useSessionStore.getState().pruneRestoredShells(savedIds)
        }
      })().catch((err) => console.error('Attached restore top-up failed:', err))
    })()
  }, [addSession])

  const sidebarRef = useRef<HTMLDivElement>(null)
  const fileTreeRef = useRef<HTMLDivElement>(null)
  const skipTransition = useRef(false)
  const [draggingLeft, setDraggingLeft] = useState(false)
  const [draggingRight, setDraggingRight] = useState(false)

  const handleResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      setDraggingLeft(true)
      skipTransition.current = true
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'

      const onMouseMove = (ev: MouseEvent): void => {
        const w = Math.max(180, Math.min(480, ev.clientX))
        if (sidebarRef.current) {
          sidebarRef.current.style.width = `${w}px`
        }
      }

      const onMouseUp = (ev: MouseEvent): void => {
        const w = Math.max(180, Math.min(480, ev.clientX))
        setSidebarWidth(w)
        // Keep skipTransition true briefly so Framer doesn't animate to the committed value
        requestAnimationFrame(() => {
          skipTransition.current = false
        })
        setDraggingLeft(false)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
        window.removeEventListener('mousemove', onMouseMove)
        window.removeEventListener('mouseup', onMouseUp)
      }

      window.addEventListener('mousemove', onMouseMove)
      window.addEventListener('mouseup', onMouseUp)
    },
    [setSidebarWidth]
  )

  const handleTreeResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      setDraggingRight(true)
      skipTransition.current = true
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'

      const onMouseMove = (ev: MouseEvent): void => {
        const w = Math.max(180, Math.min(400, window.innerWidth - ev.clientX))
        if (fileTreeRef.current) {
          fileTreeRef.current.style.width = `${w}px`
        }
      }

      const onMouseUp = (ev: MouseEvent): void => {
        const w = Math.max(180, Math.min(400, window.innerWidth - ev.clientX))
        setFileTreeWidth(w)
        requestAnimationFrame(() => {
          skipTransition.current = false
        })
        setDraggingRight(false)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
        window.removeEventListener('mousemove', onMouseMove)
        window.removeEventListener('mouseup', onMouseUp)
      }

      window.addEventListener('mousemove', onMouseMove)
      window.addEventListener('mouseup', onMouseUp)
    },
    [setFileTreeWidth]
  )

  const keymapActions = useMemo<KeymapActionHandlers>(() => {
    const launch = (
      setup: Parameters<typeof launchSession>[0]['setup'],
      cwd: 'workspace-root' | 'ask',
      remember = setup !== null
    ): void => {
      void launchSession({ setup, cwd: { kind: cwd }, remember })
    }
    const selectByIndex = (index: number): void => {
      const state = useSessionStore.getState()
      // The sidebar's narrowing is view-local. Read its rendered rows at the
      // keypress instead of persisting search/group-filter state for shortcuts.
      // A folded nest keeps its rows in the DOM, as a collapsed group does
      // (PRDCT-4998): they are out of sight, so they are not counted.
      const sidebar = state.sidebarOpen ? document.querySelector('[data-sidebar-shell]') : null
      const rowIds = sidebar
        ? [...sidebar.querySelectorAll<HTMLElement>('[data-sidebar-item-type="session"]')]
            .filter(
              (row) =>
                !row.closest('[data-group-collapsed="true"]') &&
                !row.closest('[data-nest-collapsed="true"]')
            )
            .map((row) => row.dataset.sidebarItemId!)
        : undefined
      const ids = getVisibleFlatOrder(state, useWorkspaceStore.getState().activeWorkspaceId, rowIds)
      if (index < ids.length) state.selectSession(ids[index], false)
    }
    const cycleSession = (direction: 1 | -1): void => {
      const state = useSessionStore.getState()
      const ids = getSessionCycleOrder(state, useWorkspaceStore.getState().activeWorkspaceId)
      if (ids.length === 0) return
      const current = ids.indexOf(state.focusedSessionId ?? '')
      const next =
        current < 0
          ? direction === 1
            ? 0
            : ids.length - 1
          : (current + direction + ids.length) % ids.length
      state.selectSession(ids[next], false)
    }
    const togglePanel = (tab: 'git' | 'help'): void => {
      const state = useSessionStore.getState()
      if (state.fileTreeOpen && state.sidePanelTab === tab) state.toggleFileTree()
      else {
        if (!state.fileTreeOpen) state.toggleFileTree()
        useSessionStore.getState().setSidePanelTab(tab)
      }
    }
    const actions = {
      newTerminal: () => launch(null, 'workspace-root', false),
      newTerminalAtFolder: () => launch(null, 'ask', false),
      newClaude: () => launch({ kind: 'claude', dangerousMode: false }, 'workspace-root'),
      newClaudeAtFolder: () => launch({ kind: 'claude', dangerousMode: false }, 'ask'),
      newDangerousClaude: () => launch({ kind: 'claude', dangerousMode: true }, 'workspace-root'),
      newDangerousClaudeAtFolder: () => launch({ kind: 'claude', dangerousMode: true }, 'ask'),
      newClaudeAgents: () =>
        launch({ kind: 'claude-agents', dangerousMode: false }, 'workspace-root'),
      newClaudeAgentsAtFolder: () => launch({ kind: 'claude-agents', dangerousMode: false }, 'ask'),
      newAntigravity: () => launch({ kind: 'antigravity', dangerousMode: false }, 'workspace-root'),
      newAntigravityAtFolder: () => launch({ kind: 'antigravity', dangerousMode: false }, 'ask'),
      newCodex: () => launch({ kind: 'codex', dangerousMode: false }, 'workspace-root'),
      newCodexAtFolder: () => launch({ kind: 'codex', dangerousMode: false }, 'ask'),
      newYoloCodex: () => launch({ kind: 'codex', dangerousMode: true }, 'workspace-root'),
      newYoloCodexAtFolder: () => launch({ kind: 'codex', dangerousMode: true }, 'ask'),
      newPi: () => launch({ kind: 'pi', dangerousMode: false }, 'workspace-root'),
      newPiAtFolder: () => launch({ kind: 'pi', dangerousMode: false }, 'ask'),
      newOpencode: () => launch({ kind: 'opencode', dangerousMode: false }, 'workspace-root'),
      newOpencodeAtFolder: () => launch({ kind: 'opencode', dangerousMode: false }, 'ask'),
      newVibe: () => launch({ kind: 'vibe', dangerousMode: false }, 'workspace-root'),
      newVibeAtFolder: () => launch({ kind: 'vibe', dangerousMode: false }, 'ask'),
      toggleSidebar: () => toggleSidebar(),
      toggleSidePanel: () => toggleFileTree(),
      openFilePalette: () => toggleFilePalette(),
      openGitPanel: () => togglePanel('git'),
      openHistory: () => {
        const history = useHistoryStore.getState()
        if (history.open) history.closeHistory()
        else history.openHistory(null)
      },
      openHelp: () => togglePanel('help'),
      openSettings: () => useSessionStore.getState().setActiveView('settings'),
      focusSidebarSearch: () => {
        const state = useSessionStore.getState()
        // A chat pane in view takes Cmd+F as find-in-this-session; the
        // sidebar's search keeps it everywhere else.
        const focused = state.focusedSessionId
        if (state.activeView === 'terminals' && focused && searchableScroller(focused)) {
          usePaneSearchStore.getState().open(focused)
          return
        }
        if (!state.sidebarOpen) state.toggleSidebar()
        // The switcher holding the field may be off (Appearance): shown for this search.
        useSidebarPrefsStore.getState().setSearchRevealed(true)
        setTimeout(
          () => document.querySelector<HTMLInputElement>('[data-sidebar-search]')?.focus(),
          50
        )
      },
      closeFocused: () => {
        const sid = useSessionStore.getState().focusedSessionId
        if (sid && isFileTabId(sid)) removeFileTab(sid)
        else window.close()
      },
      // Session actions: the row a mouse binding was clicked on, else the
      // focused session (see `targetsSession` in shared/keymaps.ts).
      killFocusedSession: (_event, target) => {
        const sid = target.sessionId ?? useSessionStore.getState().focusedSessionId
        if (!sid) return
        if (isFileTabId(sid)) removeFileTab(sid)
        else void closeTab(sid)
      },
      archiveAndKillSession: (_event, target) => {
        const sid = target.sessionId ?? useSessionStore.getState().focusedSessionId
        if (!sid || isFileTabId(sid)) return
        void requestArchiveAndKill(sid).catch((error) =>
          console.error('[keymaps] archive and kill failed', error)
        )
      },
      previousWorkspace: () => cycleWorkspace(-1),
      nextWorkspace: () => cycleWorkspace(1),
      // Back and Forward through the places the content area showed (PRDCT-5155).
      navigateBack: () => void useNavigationStore.getState().back(),
      navigateForward: () => void useNavigationStore.getState().forward(),
      previousSession: () => cycleSession(-1),
      nextSession: () => cycleSession(1),
      selectSession1: () => selectByIndex(0),
      selectSession2: () => selectByIndex(1),
      selectSession3: () => selectByIndex(2),
      selectSession4: () => selectByIndex(3),
      selectSession5: () => selectByIndex(4),
      selectSession6: () => selectByIndex(5),
      selectSession7: () => selectByIndex(6),
      selectSession8: () => selectByIndex(7),
      selectSession9: () => selectByIndex(8),
      groupSelectedSessions: () => {
        const state = useSessionStore.getState()
        // A person's grouping: Clave may name it from its tabs (PRDCT-5179).
        if (state.selectedSessionIds.length > 0) groupTabsByPerson(state.selectedSessionIds)
      },
      ungroupSelectedSessions: () => {
        const state = useSessionStore.getState()
        const group = state.groups.find(
          (candidate) =>
            state.selectedSessionIds.length > 0 &&
            state.selectedSessionIds.every((id) => candidate.sessionIds.includes(id))
        )
        if (group) void requestGroupDissolve(group.id, 'ungroup')
      },
      resetSessions: () => {
        if (useSessionStore.getState().sessions.length > 0) setResetConfirmOpen(true)
      },
      undoSidebar: () => {
        const state = useSessionStore.getState()
        if (state.sidebarUndoStack.length > 0) state.undoSidebar()
      },
      newWindow: () => void window.electronAPI.windowOpen(),
      // Folio's update key (PRDCT-4832): main routes it to the window it
      // concerns, which may be another one.
      playUpdate: () => {
        if (window.electronAPI?.updatesToggle) void window.electronAPI.updatesToggle()
        else useUpdatesStore.getState().toggle()
      }
    } satisfies KeymapActionHandlers
    return actions
  }, [removeFileTab, toggleFilePalette, toggleFileTree, toggleSidebar])
  // Folio's update key has something to do only while an update waits or a
  // reading plays (PRDCT-4832); otherwise the chord reaches what is under it.
  // ⌘[ and ⌘] outdent and indent in the code editor (CodeMirror's own keymap):
  // while it has the focus, Back and Forward leave them to it (PRDCT-5155). The
  // mouse's side buttons are not asked: the keymap manager reads a click on its
  // own, and leaves one over a text field alone whatever its action.
  const keymapAvailable = useCallback((actionId: KeymapActionId): boolean => {
    if (actionId === 'navigateBack' || actionId === 'navigateForward') {
      return !document.activeElement?.closest('.cm-editor')
    }
    if (actionId !== 'playUpdate') return true
    const { updates, current } = useUpdatesStore.getState()
    return updates.length > 0 || current !== null
  }, [])
  const commandHud = useKeymapManager(keymapActions, keymapAvailable)

  useEffect(() => initializeSkins(), [])

  // Folio's updates (PRDCT-4832): the announcer, and the key main routes here.
  useEffect(() => startUpdatesVoice(), [])
  useEffect(
    () => window.electronAPI?.onUpdatesToggle?.(() => void useUpdatesStore.getState().toggle()),
    []
  )
  // One voice at a time across windows: main says whether another window is
  // speaking, and asks this one to yield when the person starts a reading
  // in another.
  useEffect(
    () =>
      window.electronAPI?.onUpdatesElsewhere?.((speaking) =>
        useUpdatesStore.getState().setElsewhere(speaking)
      ),
    []
  )
  useEffect(() => window.electronAPI?.onUpdatesYield?.(() => useUpdatesStore.getState().stop()), [])

  // The weight of every tree's row rules, as a multiplier on the theme's own
  // --rule-alpha. One property on the root element is the whole mechanism: the
  // Files tab, the git repo tree and the changed files inside a repo all draw
  // .tree-rule, so they move together and nothing has to be told about it.
  useEffect(() => {
    document.documentElement.style.setProperty(
      '--rule-intensity',
      String(treeRuleMultiplier(treeRuleIntensity))
    )
  }, [treeRuleIntensity])

  // How tight the chrome is drawn, and how large its labels are. The density
  // preset is an attribute packages/ui/src/density.css matches on; the text
  // size is a px offset tokens.css adds to the label sizes. Both are the USER's
  // settings, not the skin's, which is why they are written here rather than
  // in applySkin(): a skin change never resets them.
  useEffect(() => {
    document.documentElement.dataset.density = density
  }, [density])
  useEffect(() => {
    document.documentElement.style.setProperty('--ui-text-offset', `${textSizeOffset(textSize)}px`)
  }, [textSize])
  // The face goes on once it has loaded, so the chrome never flashes the
  // fallback: until then the attribute keeps the previous font.
  useEffect(() => {
    let cancelled = false
    void loadUiFont(uiFont).then(() => {
      if (!cancelled) document.documentElement.dataset.uiFont = uiFont
    })
    return () => {
      cancelled = true
    }
  }, [uiFont])

  // Updater: subscribe to main's state and pull the current truth on mount.
  // The pull is the point — a push-only updater loses the "an update exists"
  // fact for 30 minutes if the renderer was not listening when it fired.
  useEffect(() => connectUpdaterStore(), [])
  useEffect(() => connectAgentUpdatesStore(), [])
  useEffect(() => connectKeymapStore(), [])
  // The window's history of places, for Back and Forward (PRDCT-5155): in
  // memory, empty at launch, recording from here on.
  useEffect(() => initNavigationHistory(), [])

  // One dialog for both the native Help menu and the in-app Help action.
  useEffect(
    () =>
      window.electronAPI?.onOpenTriage(() => {
        void useTriageStore.getState().openDialog()
      }),
    []
  )

  // Open Settings → Updates when asked from the native menu.
  useEffect(() => {
    if (!window.electronAPI?.onOpenSettingsSection) return
    return window.electronAPI.onOpenSettingsSection((section) => {
      useSessionStore.getState().openSettings(section as SettingsSection)
    })
  }, [])

  // Handle notification click → switch to session
  useEffect(() => {
    if (!window.electronAPI?.onNotificationClicked) return
    return window.electronAPI.onNotificationClicked((sessionId) => {
      useSessionStore.getState().selectSession(sessionId, false)
    })
  }, [])

  // Handle SSH connection closed → mark remote sessions as ended
  useEffect(() => {
    if (!window.electronAPI?.onSshConnectionClosed) return
    return window.electronAPI.onSshConnectionClosed((locationId) => {
      useSessionStore.setState((state) => {
        const remoteSessions = state.sessions.filter(
          (s) =>
            s.locationId === locationId &&
            (s.sessionType === 'remote-terminal' || s.sessionType === 'remote-claude')
        )
        if (remoteSessions.length === 0) return {}
        return {
          sessions: state.sessions.map((s) =>
            s.locationId === locationId &&
            (s.sessionType === 'remote-terminal' || s.sessionType === 'remote-claude')
              ? { ...s, alive: false, activityStatus: 'ended' as const }
              : s
          )
        }
      })
    })
  }, [])

  // Sync agent STATUS updates to existing agent sessions in the sidebar.
  // Does NOT auto-add agents — only the picker adds agents to the sidebar.
  // Only updates sessions array when status actually changed to avoid unnecessary re-renders.
  const syncAgentStatus = useCallback(
    (locationId: string, typedAgents: import('../../../../shared/remote-types').Agent[]) => {
      useSessionStore.setState((state) => {
        const currentAgentSessions = state.sessions.filter(
          (s) => s.sessionType === 'agent' && s.locationId === locationId
        )
        if (currentAgentSessions.length === 0) return {}

        const incomingMap = new Map(typedAgents.map((a) => [a.id, a]))
        const updates: Array<{
          sessionId: string
          alive: boolean
          activityStatus: import('../../store/session-types').ActivityStatus
          cwd?: string
        }> = []

        for (const session of currentAgentSessions) {
          if (!session.agentId) continue
          const agent = incomingMap.get(session.agentId)
          if (agent) {
            const alive = agent.status !== 'offline'
            const activityStatus: import('../../store/session-types').ActivityStatus =
              agent.status === 'busy' ? 'active' : agent.status === 'offline' ? 'ended' : 'idle'
            const cwd = agent.cwd
            if (
              session.alive !== alive ||
              session.activityStatus !== activityStatus ||
              (cwd && session.cwd !== cwd)
            ) {
              updates.push({ sessionId: session.id, alive, activityStatus, cwd })
            }
          } else {
            // Agent disappeared — mark offline if not already
            if (session.alive || session.activityStatus !== 'ended') {
              updates.push({ sessionId: session.id, alive: false, activityStatus: 'ended' })
            }
          }
        }

        if (updates.length === 0) return {}

        const updateMap = new Map(updates.map((u) => [u.sessionId, u]))
        return {
          sessions: state.sessions.map((s) => {
            const update = updateMap.get(s.id)
            return update
              ? {
                  ...s,
                  alive: update.alive,
                  activityStatus: update.activityStatus,
                  ...(update.cwd ? { cwd: update.cwd } : {})
                }
              : s
          })
        }
      })
    },
    []
  )

  // Subscribe to agent updates from OpenClaw connections
  useEffect(() => {
    if (!window.electronAPI?.onAgentsUpdated) return
    return window.electronAPI.onAgentsUpdated((locationId, agents) => {
      const typedAgents = agents as import('../../../../shared/remote-types').Agent[]
      useAgentStore.getState().setAgents(locationId, typedAgents)
      // Load conversation history for newly discovered agents
      const agentIds = typedAgents.map((a) => a.id)
      if (agentIds.length > 0) {
        useAgentStore.getState().loadHistory(locationId, agentIds)
      }
      syncAgentStatus(locationId, typedAgents)
    })
  }, [syncAgentStatus])

  // One-time status sync: if agent sessions already exist and agents are loaded,
  // update their status (e.g., after HMR or window reload)
  useEffect(() => {
    const agentState = useAgentStore.getState()
    if (agentState.agents.length > 0) {
      const byLocation = new Map<string, import('../../../../shared/remote-types').Agent[]>()
      for (const agent of agentState.agents) {
        const list = byLocation.get(agent.locationId) || []
        list.push(agent)
        byLocation.set(agent.locationId, list)
      }
      for (const [locationId, agents] of byLocation) {
        syncAgentStatus(locationId, agents)
      }
    }
  }, [syncAgentStatus])

  const effectiveFileTreeWidth = fileTreeWidthOverride ?? fileTreeWidth

  return (
    <div className="flex h-screen w-screen bg-surface-50 overflow-hidden transition-colors duration-200">
      {/* Title bar drag region — covers the full background area */}
      <div className="window-drag absolute inset-x-0 top-0 h-12 z-0" />

      {/* Left sidebar */}
      <AnimatePresence initial={false}>
        {sidebarOpen && (
          <motion.div
            ref={sidebarRef}
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: sidebarWidth, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={skipTransition.current ? { duration: 0 } : sidebarTransition}
            // Named so a popover anchored inside the sidebar can measure the
            // edge it has to clear (the group terminals panel).
            data-sidebar-shell
            className="flex-shrink-0 overflow-hidden relative z-10 flex flex-col bg-surface-50"
          >
            {/* The top band with the mark: the traffic-light clearance, Clave, and the offset
                the first panel starts at. Above the swap, not inside each sidebar: the
                sessions, Settings and Extensions sidebars replace one another whole, and a
                band remounted with each of them made the mark jump on every step into
                Settings. It is the same band whatever is under it, so it stays put. */}
            <WordmarkStrip />
            {/* Settings and Extensions swap in their own navigation under it, fading in. */}
            <div
              key={
                activeView === 'settings' || activeView === 'extensions' ? activeView : 'sessions'
              }
              className="flex-1 min-h-0 flex flex-col view-fade-in"
            >
              {activeView === 'settings' ? (
                <SettingsSidebar />
              ) : activeView === 'extensions' ? (
                <ExtensionsSidebar />
              ) : (
                <Sidebar />
              )}
            </div>
            {/* Resize handle — wide invisible hit area, thin visible line */}
            <div
              onMouseDown={handleResizeStart}
              className="absolute top-0 right-0 w-2.5 h-full cursor-col-resize z-10 group/resize"
            >
              <div
                className={cn(
                  'absolute top-0 right-0 h-full w-px transition-colors',
                  draggingLeft ? 'bg-accent' : 'bg-border/20 group-hover/resize:bg-accent/50'
                )}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Inset main content — transparent flex container for floating boxes */}
      {/* The resize line sits exactly in the middle of the gap between a side
          panel and the content. A panel pads its content 8px, and its 1px line
          is the last pixel of that padding, so 7px of air are left inside it;
          the content keeps the same 7px outside it (8px less the line). With
          no panel open, the content keeps a plain 8px from the window edge.
          Measured, not eyeballed: 6.5px against 8px read as visibly uneven. */}
      <div
        className={cn(
          'flex-1 flex flex-col min-w-0 my-2 gap-2 z-10',
          sidebarOpen ? 'ml-[calc(0.5rem-1px)]' : 'ml-2',
          fileTreeOpen ? 'mr-[calc(0.5rem-1px)]' : 'mr-2'
        )}
      >
        {/* Toolbar — its own floating card. Its row height is a token because
            the sidebar derives from it: --content-top-offset, and with it the
            launcher panel's top edge, is measured off this bar. */}
        <div className="frame flex-shrink-0">
          <div
            data-toolbar-row
            className={cn(
              'window-drag h-[var(--toolbar-row-h)] flex items-center justify-between px-[var(--frame-inset)] flex-shrink-0',
              // With the sidebar closed the toolbar is what runs under the
              // traffic lights, so it holds their width open. Whenever they are
              // not there — macOS fullscreen, or any Windows or Linux window,
              // which keeps a native frame and its controls above our content —
              // that padding is a hole with the sidebar button parked to the
              // right of it, so it goes and the button sits where every other
              // toolbar control does.
              !sidebarOpen && trafficLights && 'pl-[4.75rem]'
            )}
          >
            {/* Left — sidebar toggle, then Back and Forward, spaced like every
                other toolbar button (PRDCT-5372) */}
            <div
              className="flex items-center gap-0.5"
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
            >
              <button
                onClick={toggleSidebar}
                className="btn-icon btn-icon-md"
                title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
              >
                <Bars3BottomLeftIcon className="w-4 h-4" />
              </button>
              {/* Back and Forward through the places the content area showed (PRDCT-5155). */}
              <NavigationButtons />
            </div>

            {/* Center — active workspace, and the switcher behind it */}
            <ToolbarWorkspacePopover />

            {/* Right — quick actions + divider + search + file tree */}
            <div
              data-toolbar-cluster="right"
              className="flex items-center gap-0.5 min-w-0"
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
            >
              {/* Folio's updates (PRDCT-4832): present only while an update
                  waits or a reading plays off screen. FIRST in the cluster,
                  which is laid out from the right: the chip arrives, grows
                  and leaves at the cluster's left end, so no other control
                  of the toolbar moves under the pointer. */}
              <UpdateChip />
              <ToolbarQuickActions />
              {/* The routines of the active workspace (ADR 0004): one button per
                  routine with its badge, the floating report panel on a click. */}
              <RoutineToolbar />
              <ToolbarSecretPopover />
              {/* Plugin contributions sit with the app's own toolbar controls, left of the
                  search and file-tree pair: a plugin configures this bar, it does not get
                  a bar of its own. */}
              <PluginToolbar />
              {/* File palette button */}
              <button
                onClick={toggleFilePalette}
                className="btn-icon btn-icon-md flex-shrink-0"
                title={`Search files${filePaletteShortcut ? ` (${filePaletteShortcut})` : ''}`}
              >
                <MagnifyingGlassIcon className="w-4 h-4" />
              </button>
              {/* File tree button */}
              <button
                onClick={toggleFileTree}
                className={cn('btn-icon btn-icon-md flex-shrink-0', fileTreeOpen && '!text-accent')}
                title={`File tree${sidePanelShortcut ? ` (${sidePanelShortcut})` : ''}`}
              >
                <Bars3BottomLeftIcon className="w-4 h-4 scale-x-[-1]" />
              </button>
            </div>
          </div>
        </div>

        {/* The stage: the terminal grid is ALWAYS laid out here, at its real size,
            and every other view the column shows (a main-placement plugin panel,
            Settings, Agents, Extensions) is laid OVER it. Collapsing the grid
            with `display: none` while one of those views was open gave every
            terminal a zero width, and xterm's DOM renderer cannot cache a glyph
            width of zero: each repaint of a terminal nobody could see forced a
            full layout of the window per glyph, and agents starting behind
            Settings froze the window for minutes (the tile loop in TerminalGrid
            has the whole story). Covered rather than collapsed, the grid keeps
            its box, so coming back also resizes no terminal and no PTY. */}
        <div className="relative flex-1 min-h-0 flex">
          <ServerNotice />
          <LaunchNotice />
          <WorkspacePairingNotice />
          <ServerFolderPickerHost />
          {/* Terminal grid — each terminal is its own floating card */}
          <div
            className="flex-1 flex min-h-0"
            style={terminalsShown ? undefined : { visibility: 'hidden', pointerEvents: 'none' }}
            inert={!terminalsShown}
            aria-hidden={terminalsShown ? undefined : true}
          >
            <TerminalGrid />
          </div>

          {/* A main-placement plugin panel takes the content column while it is
              open: it is one of the places this column shows, like Settings or
              the mosaic. */}
          {pluginMainPanelOpen && (
            <div className="absolute inset-0 flex flex-col">
              <PluginMainPanel />
            </div>
          )}

          {/* Non-terminal views — single floating card */}
          <div
            className={cn(
              'absolute inset-0 min-h-0 floating-card',
              activeView === 'terminals' || pluginMainPanelOpen ? 'hidden' : 'flex'
            )}
          >
            {/* view-fade-in re-fires each time a hidden panel is shown (display:none
                kills the animation, re-display restarts it). Terminals stay instant. */}
            <div
              className={
                activeView === 'settings' ? 'flex-1 flex min-h-0 min-w-0 view-fade-in' : 'hidden'
              }
            >
              <SettingsPanel />
            </div>
            <div
              className={
                activeView === 'agents' ? 'flex-1 flex min-h-0 min-w-0 view-fade-in' : 'hidden'
              }
            >
              <AgentChatPanel />
            </div>
            <div
              className={
                activeView === 'extensions' ? 'flex-1 flex min-h-0 min-w-0 view-fade-in' : 'hidden'
              }
            >
              <ExtensionsPanel />
            </div>
            {activeView === 'ongoing' && (
              <div className="flex-1 flex min-h-0 min-w-0 view-fade-in">
                <OngoingPage />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Right sidebar (file tree / git panel) — outside the card, mirrors left sidebar */}
      <AnimatePresence initial={false}>
        {fileTreeOpen && (
          <motion.div
            ref={fileTreeRef}
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: effectiveFileTreeWidth, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={skipTransition.current ? { duration: 0 } : sidebarTransition}
            className="flex-shrink-0 overflow-hidden relative z-[45]"
          >
            {/* Resize handle */}
            {/* Resize handle — wide invisible hit area, thin visible line */}
            <div
              onMouseDown={handleTreeResizeStart}
              className="absolute top-0 left-0 w-2.5 h-full cursor-col-resize z-10 group/resize"
            >
              <div
                className={cn(
                  'absolute top-0 left-0 h-full w-px transition-colors',
                  draggingRight ? 'bg-accent' : 'bg-border/20 group-hover/resize:bg-accent/50'
                )}
              />
            </div>
            <SidePanel />
          </motion.div>
        )}
      </AnimatePresence>

      <FilePalette />
      {previewFile && previewSource === 'tree' && <FilePreview />}
      <GitDiffPreview />
      <GitJourneyPanel />
      <UpdateOverlay />
      <MissionControlOverlay />
      <SessionHistoryDialog />
      <TriageDialog />
      <RestorePromptDialog />
      <KeymapCommandHud hud={commandHud} />
      <ConfirmDialog
        isOpen={resetConfirmOpen}
        title="Reset sessions"
        message="Close all sessions and start fresh?"
        onConfirm={() => {
          setResetConfirmOpen(false)
          void resetSessions()
        }}
        onCancel={() => setResetConfirmOpen(false)}
      />
      {/* Delete / Ungroup a group whose quick-launch terminals are running.
          Rendered HERE, not in the Sidebar: the ungroup keybinding is global
          and fires with the sidebar closed or Settings open, when the
          Sidebar is unmounted — a dialog living there would never show and
          the pending answer would pop up as a ghost the next time the
          sidebar opened. */}
      <DissolveConfirmDialog />
    </div>
  )
}

function DissolveConfirmDialog(): React.JSX.Element {
  const pending = useDissolveStore((s) => s.pending)
  const confirm = useDissolveStore((s) => s.confirm)
  const cancel = useDissolveStore((s) => s.cancel)
  return (
    <ConfirmDialog
      isOpen={pending !== null}
      title={pending?.confirmation.title ?? ''}
      message={pending?.confirmation.message ?? ''}
      confirmLabel={pending?.confirmation.confirmLabel}
      onConfirm={() => void confirm()}
      onCancel={cancel}
    />
  )
}

function ToolbarQuickActions(): React.JSX.Element | null {
  const pinnedGroups = usePinnedStore((s) => s.pinnedGroups)
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  // The key of the workspace on screen (PRDCT-6340): an add-on naming it puts
  // its toolbar pages here, and a discovered project's toolbar group too.
  const workspaceKey = useWorkspaceStore((s) => findWorkspace(s, s.activeWorkspaceId)?.key)
  const [openId, setOpenId] = useState<string | null>(null)

  // Toolbar buttons of the ACTIVE workspace only — hidden workspaces' dev
  // servers keep running (their sessions live in the registry), the buttons
  // just come back when switching back.
  const workspacePins = pinnedGroups.filter((pg) => inActiveWorkspace(pg, activeWorkspaceId))
  // A discovered project's toolbar group shows on the toolbar of the
  // workspace that IS that project, not of every workspace holding it.
  const toolbarPins = workspacePins.filter((pg) => pg.toolbar && toolbarPinShown(pg, workspaceKey))
  // The add-ons' toolbar pages of this workspace, once each (PRDCT-6340).
  const toolbarPages = toGroupPages(toolbarPagesOf(workspacePins, workspaceKey), activeWorkspaceId)
  if (toolbarPins.length === 0 && toolbarPages.length === 0) return null
  // Every page drawn on the toolbar is shown under the toolbar's owner.
  const owner = toolbarOwner(activeWorkspaceId)

  return (
    <>
      {toolbarPins.map((pg, pgIdx) => (
        <div key={pg.id} className="flex items-center gap-0.5 flex-shrink-0">
          {pgIdx > 0 && <div className="w-px h-3.5 bg-border-subtle mx-0.5" />}
          {pg.terminals.map((t, i) => {
            const key = `${pg.id}-${i}`
            const IconComp = getTerminalIconComponent(t.icon)
            const colorHex = darken(resolveColorHex(t.color))
            // The button runs on the server of the workspace it comes from
            // (PRDCT-5370). A page that server serves on its own loopback is
            // no page of this Mac (a server group's view says so too): there
            // the button is its terminal alone, the server kept running.
            const serverId = workspaceServer(pg.workspaceId) ?? LOCAL_SERVER_ID
            const serverUrl =
              t.serverUrl && (serverId === LOCAL_SERVER_ID || canOpenRemotePage(t.serverUrl))
                ? t.serverUrl
                : undefined
            // What finds the button's terminal again: a pin of this Mac by its
            // id, a server's by its place in the server's file.
            const registryKey =
              serverId === LOCAL_SERVER_ID || !pg.filePath
                ? `${pg.id}:${i}`
                : serverToolbarKey(pg.filePath, pg.groupIndex ?? 0, i)
            return (
              <ToolbarTerminalPopover
                key={key}
                serverId={serverId}
                cwd={t.cwd || pg.cwd || '.'}
                registryKey={registryKey}
                command={t.command}
                // A declared serverUrl implies persistent: closing the popover
                // must never kill the server the click just asked to exist.
                persistent={t.persistent || !!t.serverUrl}
                serverUrl={serverUrl}
                open={openId === key}
                onOpenChange={(open) => setOpenId(open ? key : null)}
                header={<IconComp className="w-3.5 h-3.5 shrink-0" style={{ color: colorHex }} />}
              >
                {serverUrl ? (
                  (api) => (
                    <button
                      onClick={(e) => {
                        if (e.altKey) api.openTerminalOnly()
                        else api.handleClick()
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        api.openTerminalOnly()
                      }}
                      className="btn-icon btn-icon-md relative"
                      style={{ color: colorHex }}
                      title={api.title}
                    >
                      <IconComp className="w-4 h-4" />
                      {api.state !== 'unknown' && (
                        <span
                          className={cn(
                            'absolute right-0.5 bottom-0.5 w-1.5 h-1.5 rounded-full',
                            api.state === 'up' && 'bg-emerald-500',
                            api.state === 'starting' && 'bg-amber-400 animate-pulse',
                            api.state === 'down' && 'bg-text-tertiary'
                          )}
                        />
                      )}
                    </button>
                  )
                ) : (
                  <button
                    className="btn-icon btn-icon-md"
                    style={{ color: colorHex }}
                    title={t.command || 'Shell'}
                  >
                    <IconComp className="w-4 h-4" />
                  </button>
                )}
              </ToolbarTerminalPopover>
            )
          })}
          {/* The group's pages (PRDCT-6246), shown under the toolbar's owner
              like every page drawn here (PRDCT-6340). */}
          <PageButtons
            groupId={owner}
            pages={livePagesOf(pg).filter((p) => !toolbarPages.some((t) => t.key === p.key))}
            variant="toolbar"
          />
        </div>
      ))}
      {toolbarPages.length > 0 && (
        <div className="flex items-center gap-0.5 flex-shrink-0" data-toolbar-pages>
          {toolbarPins.length > 0 && <div className="w-px h-3.5 bg-border-subtle mx-0.5" />}
          <PageButtons groupId={owner} pages={toolbarPages} variant="toolbar" />
        </div>
      )}
      <div className="w-px h-3.5 bg-border-subtle mx-0.5 flex-shrink-0" />
    </>
  )
}
