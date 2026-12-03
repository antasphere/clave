import { LOCAL_SERVER_ID, resourceKey } from '@clave/contract/fleet'
import { ownerOf, isRemoteKey, partitionLayout } from '../lib/fleet-identity'
import { linkedEditorBlocksClose } from './linked-document-store'
import { adoptServerStartedTerminals, adoptServerStartedSessions } from '../lib/adopt-record'
import { emitTabClosed } from '../lib/exchange-capture'
import { clearSessionDraft } from '../views/draft-store'
import { subagentPresentation } from '../lib/subagent-presentation'
import { entryTarget, workPresentation } from '../lib/work-presentation'
import { finishesTurn } from '../lib/tab-status'
import { create } from 'zustand'
import { usePluginUIStore } from '../components/plugins/plugin-ui-store'
import type { GitRangeDirection } from '../../../shared/git-range'
import type { WorkAssignment } from '@clave/contract/work-rules'
import type { TabProjects } from '@clave/contract/tab-projects-rules'
import { nestedUnder, nestRefusal, withNested, type NestRecord } from '@clave/contract/nest-rules'
import { nestApi } from '../lib/nest-api'
import { NEST_SERVER_NOT_NAMED, NestRefused } from '../../../shared/nest-tools'
import { SERVER_SILENT } from '../../../shared/helper-preferences'
import type {
  Theme,
  AppIcon,
  Density,
  TextSize,
  TreeRuleIntensity,
  TreeIndent,
  PanelScope,
  ActivityStatus,
  GroupTerminalConfig,
  GroupTerminalColor,
  GroupTerminalIcon,
  GroupViewConfig,
  SessionViewConfig,
  Session,
  SessionGroup,
  FileTab,
  ActiveView,
  SettingsSection,
  ExtensionsSection,
  SessionType
} from './session-types'
import type { LimitProposal } from './session-types'
import { ladderKey } from '../lib/account-policy-rule'
import { sameReport, type LimitReport } from '../../../shared/limit-report'
import {
  PANEL_ROOTS,
  resolveDensity,
  resolveTextSize,
  DENSITY_STORAGE_KEY,
  LEGACY_DENSITY_STORAGE_KEY
} from './session-types'
import type { Agent, AgentStatus } from '../../../shared/remote-types'
import { useWorkspaceStore } from './workspace-store'
import { resolveUiFont, type UiFont } from '../lib/ui-font'
import { LOGO_MARK } from '../lib/marks'
import {
  mergeLayoutForKeys,
  pruneUnknownSessions,
  absorbLayout,
  placeAdopted,
  moveLayoutItems,
  mergeLayouts
} from '@clave/contract/sidebar/ops'
import { withDirToggled } from '../lib/panel-expansion'
import { createSavePipeline } from '../lib/sidebar-save-pipeline'
import { withoutGroup, withoutSession } from '../lib/sidebar-reflect'
import {
  restoreGroupPlace,
  restoreTabPlace,
  type GroupPlace,
  type TabPlace
} from '../lib/tab-place'

// Re-export types and constants so existing imports continue to work
export type {
  Theme,
  AppIcon,
  ActivityStatus,
  GroupTerminalConfig,
  GroupTerminalColor,
  GroupTerminalIcon,
  GroupViewConfig,
  SessionViewConfig,
  Session,
  SessionGroup,
  FileTab,
  ActiveView,
  SettingsSection,
  ExtensionsSection,
  SessionType,
  TreeRuleIntensity,
  TreeIndent,
  Density,
  TextSize,
  PanelScope
}
export {
  GROUP_TERMINAL_COLORS,
  GROUP_TERMINAL_ICONS,
  TERMINAL_COLOR_VALUES,
  TREE_RULE_INTENSITIES,
  TREE_INDENTS,
  treeIndentPx,
  PANEL_ROOTS,
  DENSITY_LEVELS,
  DEFAULT_DENSITY,
  resolveDensity,
  TEXT_SIZE_LEVELS,
  DEFAULT_TEXT_SIZE,
  resolveTextSize,
  textSizeOffset,
  resolveColorHex,
  treeRuleMultiplier,
  densityIndex,
  panelRootLadder
} from './session-types'

/** The server workspaces shown inside each local workspace (PRDCT-4151): a
 *  local workspace id → the remote keys of the server workspaces paired with
 *  it on a server whose switch is on. Set by the pairing store, read by
 *  `inActiveWorkspace` below so its thirty callers need no new argument.
 *  Empty until a pairing is confirmed, which is exactly the rule of #241. */
let combinedWorkspaces: ReadonlyMap<string, ReadonlySet<string>> = new Map()

/** Replace the pairing map. The sessions' identity is renewed on purpose:
 *  every list that memoised on them (the sidebar, the grid, the switcher)
 *  redraws against the new rule, with no store write of its own. */
export function setCombinedWorkspaces(next: ReadonlyMap<string, ReadonlySet<string>>): void {
  combinedWorkspaces = next
  useSessionStore.setState((state) => ({ sessions: [...state.sessions] }))
}

/** The server workspaces a local workspace shows beside its own, if any. */
export function combinedWith(localWorkspaceId: string | null): ReadonlySet<string> | undefined {
  return localWorkspaceId === null ? undefined : combinedWorkspaces.get(localWorkspaceId)
}

/** THE visibility predicate — single source of truth for workspace scoping.
 *  activeId null → no-workspace mode, everything visible (today's app).
 *
 *  A SERVER workspace is a workspace whose id is a remote key
 *  (`clave-owner:workspace:<serverId>:…`), so `activeId` can itself be remote.
 *  A remote tab belongs to exactly one server workspace and shows ONLY there —
 *  the inversion of the old rule, under which every remote tab appeared in
 *  every workspace (PRDCT #241). A remote record's `workspaceId` is already
 *  namespaced to its server (preload `scopeRecord`), so it matches `activeId`
 *  when that server workspace is the one shown; a remote tab the daemon left
 *  unstamped has no server workspace of its own, so it shows in any workspace
 *  of the same server (never in a local one).
 *
 *  A LOCAL item keeps the unstamped safety net: a null `workspaceId` predates
 *  the workspace model and must never disappear. */
export function inActiveWorkspace(
  x: { id?: string; workspaceId?: string | null },
  activeId: string | null
): boolean {
  if (activeId === null) return true
  // Stamped — the uniform rule for local and server workspaces alike: an item
  // shows only in the workspace it carries. A remote record's workspaceId is
  // namespaced to its server, so it matches its server workspace and nothing
  // else, with one exception the person confirmed (PRDCT-4151): a server
  // workspace paired with a LOCAL one shows its items there too. Never the
  // other way round: a server workspace shows only its own.
  if (x.workspaceId != null) {
    if (x.workspaceId === activeId) return true
    // Only an item that is itself the server's (its id a remote key: a tab, a
    // group) combines. A pin or a file viewer this window loaded while it
    // showed the server workspace carries that workspace's id under a local
    // id, and stays there: the same tree has the same pins on both machines,
    // and the Mac's own are the ones a Mac workspace shows (round 1).
    return (
      isRemoteKey(x.id) &&
      !isRemoteKey(activeId) &&
      (combinedWorkspaces.get(activeId)?.has(x.workspaceId) ?? false)
    )
  }
  // Unstamped. A local item keeps the safety net (it predates the model). A
  // remote tab the daemon left without a server workspace shows in any
  // workspace of its own server, so it is never lost and never leaks local.
  if (isRemoteKey(x.id)) return ownerOf(x.id) === ownerOf(activeId)
  return true
}

interface SessionState {
  sessions: Session[]
  fileTabs: FileTab[]
  focusedSessionId: string | null
  selectedSessionIds: string[]
  groups: SessionGroup[]
  displayOrder: string[]
  /** Group whose attached web view fills the main pane instead of the session
   *  mosaic (set by clicking a group that has a view). Cleared by any explicit
   *  tab selection. Stale ids are harmless — the grid re-validates. */
  activeGroupViewId: string | null
  activeSessionViewId: string | null
  sidebarOpen: boolean
  sidebarWidth: number
  theme: Theme
  appIcon: AppIcon
  /** How heavily every tree draws the hairlines between its rows. */
  treeRuleIntensity: TreeRuleIntensity
  /** How far each level of a side-panel tree steps in (TREE_INDENTS). */
  treeIndent: TreeIndent
  /** How tight the chrome is drawn — the preset written as `data-density`. */
  density: Density
  /** Px added to the chrome's labels on top of the preset (`--ui-text-offset`). */
  textSize: TextSize
  /** The face the chrome is set in (`data-ui-font`). */
  uiFont: UiFont
  /** Whether the chat views fold the agent's working notes into one card
   *  once a turn is over (PRDCT-4212). On unless the reader turned it off. */
  foldWorkNotes: boolean
  /** What stands for an agent in the chrome: `logo`, or a mark pack's `<pluginId>/<markId>`,
   *  saved raw and resolved at use against the packs this build can draw (`lib/marks.ts`). */
  agentMark: string
  /** Run new sessions inside persistent tmux sessions. On by default; falls
   *  back to a plain shell automatically when tmux isn't installed. */
  tmuxMode: boolean
  /** The message trail: the floating box over a tab's terminal that shows
   *  where the conversation is. One switch for every tab. */
  messageTrailEnabled: boolean
  searchQuery: string
  claudeMode: boolean
  antigravityMode: boolean
  codexMode: boolean
  claudeAgentsMode: boolean
  dangerousMode: boolean
  filePaletteOpen: boolean
  fileTreeOpen: boolean
  fileTreeWidth: number
  fileTreeWidthOverride: number | null
  previewFile: string | null
  previewCwd: string | null
  previewSource: 'palette' | 'tree' | null
  previewLocationId: string | null
  diffPreview: {
    file: string
    cwd: string
    type: 'working' | 'commit' | GitRangeDirection
    staged: boolean
    fileStatus: string
    hash: string | null
    siblings?: Array<{ file: string; staged: boolean; fileStatus: string }>
    clickY?: number
  } | null
  gitRefreshTrigger: number
  collapseAllTrigger: number
  /** The folders the side panel has open, shared by BOTH its tabs.
   *
   *  Files and Git draw the same folders, and used to remember them apart: you
   *  browsed to a folder in Git, switched to Files, and landed at the root with
   *  the whole path to walk again. One panel, two views, one set.
   *
   *  Paths are RELATIVE to the panel's folder (the Files tree's own language —
   *  see panel-expansion.ts, which converts at the Git tab's absolute-path
   *  edge), and the sense is EXPANDED, so a folder one tab draws and the other
   *  does not is simply ignored there rather than read as open.
   *
   *  Keyed by panel folder, so re-rooting the panel gets that folder's own
   *  state back instead of another's. Session-lifetime, like the caches it
   *  replaced. */
  panelExpandedDirs: Record<string, Set<string>>
  activeView: ActiveView
  settingsSection: SettingsSection
  extensionsSection: ExtensionsSection
  sidePanelTab: 'files' | 'git' | 'help'
  gitViewMode: 'list' | 'tree'
  gitPanelMode: 'changes' | 'log'
  /** Per-repo commit bar (message box, commit, push/pull). Hidden by default —
   *  agents commit and push; the panel is for reading state. */
  gitShowCommitBar: boolean
  /** Above this many repos, the multi-repo git panel stops auto-polling and
   *  switches to event-driven + manual refresh (see use-multi-repo-status). */
  gitLivePollLimit: number
  /** When true, never pause live updates regardless of repo count. */
  gitLivePollAlways: boolean
  /** Which folder the side panel (Files and Git) opens a tab on — see
   *  PANEL_ROOTS. A preference for which rung to try first, not a fixed one:
   *  a tab with no folder on the chosen rung falls to the next (see
   *  panelRootLadder), and the panel's root chip still overrides it per tab. */
  defaultPanelRoot: PanelScope
  journeyPanel: { cwd: string; repoName: string } | null
  commitMessages: Record<string, string>
  generatingCommitCwds: Set<string>
  hiddenAgentIds: Set<string>
  sidebarUndoStack: SidebarSnapshot[]
  /** Last selection/focus per workspace, restored when switching back so each
   *  workspace feels like the tab set you left. Session-lifetime only. */
  workspaceSelections: Record<
    string,
    { selectedSessionIds: string[]; focusedSessionId: string | null }
  >
  /** Save the outgoing workspace's selection and restore (or initialize) the
   *  incoming one's. Pure view/selection change — sessions are untouched. */
  applyWorkspaceSwitch: (fromId: string | null, toId: string | null) => void
  /** Add a session as the sidebar's FIRST top-level row. Never nested: a
   *  session joins a group by being launched into one, not by the launch
   *  happening to catch a selection. */
  addSession: (session: Session) => void
  /** Add a session and place it in ONE step — as the first row inside
   *  `groupId`, or the first row of the sidebar when null. One step because a
   *  resume from the history dialog must land where it is told and
   *  subscribers (the history ledger's diff) must never see a transient
   *  placement in between. */
  addSessionInGroup: (session: Session, groupId: string | null) => void
  /** Add an ADOPTED session — a survivor at boot, a tab handed over by
   *  another window — without any placement heuristic: never nested into the
   *  selected group, never at the top level when a group (or a terminal, or
   *  a view) already holds it, no selection or focus change. */
  adoptSessionInPlace: (session: Session, options?: { focus?: boolean }) => void
  /** Add a session that is the HIDDEN HALF of something else — a group's
   *  quick-launch terminal, a session view's serving process. Never enters
   *  the top-level order and never takes focus; the caller links it to its
   *  owner in the same breath. The spawn paths inline this; the boot restore
   *  needs it as an action (see lib/adopt-record.ts). */
  addHiddenSession: (session: Session) => void
  /** `keepServing` leaves the tab's session-view serving process running and
   *  in the store: a close that may still fail (PRDCT-5315) stops it only once
   *  the tab's own stop has gone through. */
  removeSession: (id: string, options?: { keepServing?: boolean }) => void
  /** Put back a tab whose close failed (PRDCT-5315) where it sat when the
   *  close began (`lib/tab-place.ts`). Takes no focus: the person has moved on. */
  restoreClosedTab: (place: TabPlace) => void
  /** Put back a deleted group holding the tabs whose close failed. */
  restoreClosedGroup: (place: GroupPlace, failed: Set<string>) => void
  /** Remove a tab because its session RE-HOMED to another window — drop it
   *  from this store WITHOUT killing the pty (it is alive, just moved). */
  removeSessionForRehome: (id: string) => void
  /** Drop a group because it MOVED whole to another window: its members that
   *  moved are already gone (removeSessionForRehome); any that stayed become
   *  plain tabs. Never touches a pty. */
  removeGroupForMove: (groupId: string) => void
  resetSessions: () => Promise<void>
  /** Replace the layout of the given workspaces (null = unscoped) with the
   *  one read from this window's file, pruned to `survivingSessionIds`
   *  (sessions that still exist — adopted here, or a record on disk), and
   *  leave every other workspace's groups untouched. The boot restore. */
  mergeLayoutForKeys: (
    keys: (string | null)[],
    persisted: { groups: SessionGroup[]; displayOrder: string[] },
    survivingSessionIds: string[]
  ) => void
  /** Settle the session ids the boot merge kept provisionally while the
   *  records listing was not complete (`bootSurvivors`, PRDCT-3432): every
   *  candidate that is no session, group or file tab of this store now is
   *  dropped from the groups and the order, its terminal link cleared. Run
   *  once the attached top-up has brought back what exists. */
  pruneRestoredShells: (candidates: string[]) => void
  /** Take in groups handed over by another window (a closing window's
   *  sidebar, a group moved here): unknown groups and order entries are
   *  appended, known ones left alone. The members arrive through adoption. */
  absorbLayout: (incoming: { groups: SessionGroup[]; displayOrder: string[] }) => void
  selectSession: (id: string, addToSelection: boolean) => void
  selectSessions: (ids: string[]) => void
  setFocusedSession: (id: string) => void
  /** A new group of these tabs, answered by its id (none when refused).
   *  `autoNamed` is a person's grouping (PRDCT-5179): the group starts as
   *  « Group N » and Clave may name it from its tabs' projects. */
  createGroup: (
    sessionIds: string[],
    name?: string,
    workspaceId?: string,
    options?: { autoNamed?: boolean }
  ) => string | undefined
  ungroupSessions: (groupId: string) => void
  deleteGroup: (groupId: string) => void
  /** A rename by anyone but Clave clears `autoNamed`: the name is theirs for
   *  good, even when they confirm the name Clave gave (no undo step then,
   *  since the name did not change). `auto` is Clave's own naming
   *  (PRDCT-5179): the flag stays, and no undo step is taken, so Cmd+Z after
   *  grouping still undoes the grouping. */
  renameGroup: (groupId: string, name: string, options?: { auto?: boolean }) => void
  toggleGroupCollapsed: (groupId: string) => void
  /** Attach (or clear, with null) a group's web view. */
  setGroupView: (groupId: string, view: GroupViewConfig | null) => void
  /** Show (or hide, with null) a group's web view in the main pane. */
  setActiveGroupView: (groupId: string | null) => void
  /** Attach (or clear, with null) a session's web view; persists to its record. */
  setSessionView: (sessionId: string, view: SessionViewConfig | null) => void
  /** Show (or hide, with null) a session's web view in the main pane. */
  setActiveSessionView: (sessionId: string | null) => void
  /** The dashboard-icon click: select the session AND show its view. */
  openSessionView: (sessionId: string) => void
  addGroupTerminal: (groupId: string, config: Omit<GroupTerminalConfig, 'sessionId'>) => void
  removeGroupTerminal: (groupId: string, terminalId: string) => void
  updateGroupTerminal: (
    groupId: string,
    terminalId: string,
    updates: Partial<
      Pick<
        GroupTerminalConfig,
        'command' | 'commandMode' | 'color' | 'icon' | 'serverUrl' | 'groupView'
      >
    >
  ) => void
  setGroupTerminalSessionId: (groupId: string, terminalId: string, sessionId: string | null) => void
  setGroupCwd: (groupId: string, cwd: string) => void
  setGroupColor: (groupId: string, color: GroupTerminalColor | null) => void
  /** Set (or clear, with null) the group's default prompt — what sessions
   *  launched from the group's own `+` start on. */
  setGroupPrompt: (groupId: string, prompt: string | null) => void
  /** Move rows or groups relative to `targetId`; `null` = the top level, at
   *  the end (the explicit ungroup). Rules in @clave/contract/sidebar/ops.
   *  `undo: false` leaves no undo step: for a placement the person did not
   *  make (an agent's nesting on the window's road, PRDCT-4997), whose undo
   *  would sit before their own last step. */
  moveItems: (
    itemIds: string[],
    targetId: string | null,
    position: 'before' | 'after' | 'inside',
    options?: { undo?: boolean }
  ) => void
  undoSidebar: () => void
  toggleSidebar: () => void
  setSidebarWidth: (width: number) => void
  setTheme: (theme: Theme) => void
  setAppIcon: (icon: AppIcon) => void
  setTreeRuleIntensity: (intensity: TreeRuleIntensity) => void
  setTreeIndent: (indent: TreeIndent) => void
  setDensity: (density: Density) => void
  setTextSize: (textSize: TextSize) => void
  setUiFont: (uiFont: UiFont) => void
  setFoldWorkNotes: (fold: boolean) => void
  setAgentMark: (agentMark: string) => void
  setTmuxMode: (enabled: boolean) => void
  setMessageTrailEnabled: (enabled: boolean) => void
  updateSessionAlive: (id: string, alive: boolean) => void
  /** An account switch in flight (ADR 0002): the exit that follows is a
   *  restart, not an end. */
  setSessionRestarting: (id: string, restarting: boolean) => void
  /** The session as it came back from `pty:restart`: alive again on the new
   *  account, the conversation id it resumed with, its epoch bumped so the
   *  pane remounts on the new process. */
  applySessionRestart: (
    id: string,
    patch: Pick<Session, 'claudeSessionId'> &
      Partial<
        Pick<
          Session,
          | 'claudeProfileId'
          | 'claudeProfileLabel'
          | 'claudeConfigDir'
          | 'codexAccountId'
          | 'codexAccountLabel'
          | 'launchProfileId'
          | 'model'
          // A restart onto another provider (PRDCT-4300) changes these too.
          | 'claudeMode'
          | 'codexMode'
          | 'claudeAgentsMode'
          | 'continuedFrom'
        >
      >
  ) => void
  /** The model the session runs on, as its provider said it (PRDCT-4256):
   *  written at launch and here, never derived in the window. */
  setSessionModel: (id: string, model: string) => void
  /** PRDCT-4540: the provider the tab's process went to off its connection,
   *  or null back on it, as its own report said. */
  setSessionConnectionLeft: (id: string, provider: string | null) => void
  /** The policy's knobs and its proposal on a session (ADR 0002). */
  setAccountPinned: (id: string, pinned: boolean) => void
  setModelPinned: (id: string, pinned: boolean) => void
  setAccountSwitchMode: (id: string, mode: 'propose' | 'automatic' | null) => void
  setAccountProposal: (id: string, proposal: LimitProposal | null) => void
  /** The ladder the user put away, by `ladderKey`; null clears it. */
  setAccountProposalDismissed: (id: string, ladder: string | null) => void
  /** The CLI's report, with the cap it hit; null when the report is answered. */
  setLimitReported: (id: string, report: LimitReport | null) => void
  setSessionActivity: (id: string, status: ActivityStatus) => void
  setAgentState: (id: string, state: import('./session-types').AgentRunState) => void
  setBackgroundTaskCount: (id: string, count: number, agents?: number) => void
  setSessionPromptWaiting: (id: string, promptType: string | null) => void
  setSessionDetectedUrl: (id: string, url: string | null) => void
  setSessionServerStatus: (id: string, status: import('./session-types').ServerStatus) => void
  setSessionServerCommand: (id: string, command: string | null) => void
  setSessionUnseenActivity: (id: string, unseen: boolean) => void
  setSessionInjectedFrom: (id: string, from: string | null) => void
  // ── Wave 4, lane D: what the server did to a tab through an agent tool ──
  /** The server renamed the tab (a served clave_rename): the name as the
   *  record keeps it, protected from the auto-title, written back nowhere. */
  applyServedRename: (id: string, name: string) => void
  /** PRDCT-5678: the tab a tab answers as its opener changed on its record
   *  (a handover re-pointed it; null: it answers nobody now). The record
   *  already holds it, nothing is written back. */
  applyServedOpener: (id: string, openedBy: string | null) => void
  /** The server put a page on the tab's row, or took it off (a served
   *  clave_set_session_view): the record already holds it, nothing is
   *  written back; the serving session the view had before leaves the store. */
  applyServedPage: (id: string, view: SessionViewConfig | null) => void
  /** PRDCT-4123: the server changed the tab's work assignment (null: it
   *  belongs to no wave or lane any more). The record already holds it,
   *  nothing is written back. */
  applyServedWork: (id: string, work: WorkAssignment | null) => void
  /** Which projects a tab works on, as its record now keeps it (PRDCT-5179):
   *  from `session.projects_read`, or a `readTabProjects` answer. */
  applyServedProjects: (id: string, projects: TabProjects | null) => void
  // ── Nested tabs (PRDCT-4997) ──
  /** The tabs whose nested rows are unfolded under them. In memory only:
   *  every nest starts folded. */
  expandedNests: Record<string, true>
  toggleNest: (id: string) => void
  setNestExpanded: (id: string, open: boolean) => void
  /** Nest the tab `id` under `underId`: the rule is asked first, the row and
   *  the tabs nested under it move right after the new parent, the parent's
   *  nest opens, and the server is told. A refusal by the server puts it all
   *  back and leaves no undo step. */
  nestSession: (id: string, underId: string) => Promise<NestOutcome>
  /** Take the tab out of the tab it is nested under, and with `move` place it
   *  (and the tabs nested under it) there. Reverted the same way on a refusal. */
  detachSession: (
    id: string,
    move?: { targetId: string; position: 'before' | 'after' | 'inside' }
  ) => Promise<NestOutcome>
  /** The server says a tab is nested under `under` now (null: it stands
   *  alone), whoever asked. The link alone: no move, no undo step. */
  applyServedNest: (id: string, under: string | null) => void
  /** What the server answered when it would not nest a tab or take it out:
   *  shown under that tab's row, which has just gone back to where it was,
   *  until the sidebar clears it. The rule's own refusals never reach here:
   *  the sidebar offers no such drop and no such menu entry. */
  nestNotice: { id: string; message: string } | null
  clearNestNotice: () => void
  renameSession: (id: string, name: string) => void
  autoRenameSession: (id: string, name: string) => void
  resetSessionName: (id: string) => void
  setSessionPlanFile: (id: string, path: string) => void
  setSearchQuery: (query: string) => void
  toggleClaudeMode: () => void
  toggleAntigravityMode: () => void
  toggleCodexMode: () => void
  toggleClaudeAgentsMode: () => void
  toggleDangerousMode: () => void
  toggleFilePalette: () => void
  setFilePaletteOpen: (open: boolean) => void
  toggleFileTree: () => void
  setFileTreeWidth: (width: number) => void
  setFileTreeWidthOverride: (width: number | null) => void
  setActiveView: (view: ActiveView) => void
  setSettingsSection: (section: SettingsSection) => void
  /** Switch to the settings view, optionally jumping to a specific section. */
  openSettings: (section?: SettingsSection) => void
  setExtensionsSection: (section: ExtensionsSection) => void
  /** Switch to the extensions view, optionally jumping to a specific section. */
  openExtensions: (section?: ExtensionsSection) => void
  setSidePanelTab: (tab: 'files' | 'git' | 'help') => void
  setGitViewMode: (mode: 'list' | 'tree') => void
  setGitPanelMode: (mode: 'changes' | 'log') => void
  setGitShowCommitBar: (show: boolean) => void
  setGitLivePollLimit: (limit: number) => void
  setGitLivePollAlways: (always: boolean) => void
  setDefaultPanelRoot: (root: PanelScope) => void
  openJourneyPanel: (cwd: string, repoName: string) => void
  closeJourneyPanel: () => void
  setCommitMessage: (cwd: string, message: string) => void
  setGeneratingCommit: (cwd: string, generating: boolean) => void
  setPreviewFile: (
    path: string | null,
    source?: 'palette' | 'tree',
    cwd?: string | null,
    locationId?: string | null
  ) => void
  setDiffPreview: (preview: SessionState['diffPreview'], opts?: { fromJourney?: boolean }) => void
  triggerGitRefresh: () => void
  triggerCollapseAll: () => void
  /** Open or fold ONE folder of the panel's shared set, for the given panel
   *  folder. Expanding opens every folder on the way in and collapsing takes
   *  the subtree with it — both tabs draw compacted rows that stand for several
   *  segments at once (see withDirToggled). */
  setPanelDirExpanded: (
    basePath: string,
    relPath: string,
    expanded: boolean,
    /** How many folders the clicked row stood for: a Git row's compacted label
     *  counts its segments, a plain one-folder row counts 1. Folding clears
     *  that many from the leaf upwards, never the parents a user opened on
     *  their own. */
    segments?: number
  ) => void
  /** Replace the whole set for one panel folder — the Files tree's bulk paths
   *  (its own restore and refresh) come through here. */
  setPanelExpandedDirs: (basePath: string, dirs: Set<string>) => void
  addFileTab: (tab: FileTab) => void
  removeFileTab: (id: string) => void
  renameFileTab: (id: string, name: string) => void
  setFileTabDiffStaged: (id: string, staged: boolean) => void
  setClaudeSessionId: (id: string, claudeSessionId: string) => void
  addAgentSession: (agent: Agent, locationId: string) => void
  removeAgentSessions: (locationId: string) => void
  updateAgentSessionStatus: (agentId: string, locationId: string, status: AgentStatus) => void
  isAgentInSidebar: (agentId: string, locationId: string) => boolean
  hideAgentSession: (sessionId: string) => void
}

/** The words this window said or heard itself on a tab (PRDCT-5399): its
 *  limit report (a live report or clear, the window's own close at a move),
 *  its work, its projects, each with when, on this window's clock. A read of
 *  the tab's server begun before that moment can only tell an older word, so
 *  it does not overwrite this one (`applyFleetSnapshot`); the read the same
 *  change queued, begun after it, brings the server's word just behind. */
export type LiveWord = 'limit' | 'work' | 'projects'
const liveWords = new Map<string, number>()
const liveWordKey = (id: string, word: LiveWord): string => `${word}:${id}`
export function liveWordAt(id: string, word: LiveWord): number | undefined {
  return liveWords.get(liveWordKey(id, word))
}
function heardLive(id: string, word: LiveWord): void {
  liveWords.set(liveWordKey(id, word), Date.now())
}
/** A tab gone from the store takes its words with it. */
export function forgetLiveWords(id: string): void {
  for (const word of ['limit', 'work', 'projects'] as const) liveWords.delete(liveWordKey(id, word))
}

/** What the server said about a tab this window has not taken in yet
 *  (PRDCT-5000). A tab the server opened joins the store from a record read a
 *  moment earlier (`adoptServerStartedSessions`). A fact published in between,
 *  its work or the tab it is nested under, found no such tab in the store and
 *  was dropped, so the tab joined as its older record described it and stayed
 *  so until a restart. The fact is kept here instead, the newest of each kind,
 *  and applied as the tab enters the store (`normalizeSession`). It is kept
 *  for the time a tab takes to join and no longer: a word about a tab that
 *  never comes here (another window's) is forgotten.
 *  The name a rename gave and the opener a handover re-pointed are kept the
 *  same way (PRDCT-5678): a handover renames its successor a few
 *  milliseconds after it started, before most windows hold it. */
type EarlyFacts = {
  at: number
  work?: WorkAssignment | null
  under?: string | null
  projects?: TabProjects | null
  name?: string
  openedBy?: string | null
}
const EARLY_FACT_MS = 30_000
const earlyFacts = new Map<string, EarlyFacts>()

function keepEarlyFact(id: string, fact: Omit<EarlyFacts, 'at'>): void {
  const now = Date.now()
  for (const [key, kept] of earlyFacts) if (now - kept.at > EARLY_FACT_MS) earlyFacts.delete(key)
  earlyFacts.set(id, { ...earlyFacts.get(id), ...fact, at: now })
}

function takeEarlyFacts(
  id: string
): Partial<Pick<Session, 'work' | 'spawnedBy' | 'projects' | 'name' | 'userRenamed' | 'openedBy'>> {
  const kept = earlyFacts.get(id)
  if (!kept) return {}
  earlyFacts.delete(id)
  if (Date.now() - kept.at > EARLY_FACT_MS) return {}
  return {
    ...('work' in kept ? { work: kept.work ?? undefined } : {}),
    ...('under' in kept ? { spawnedBy: kept.under ?? undefined } : {}),
    ...('projects' in kept ? { projects: kept.projects ?? undefined } : {}),
    ...(kept.name !== undefined ? { name: kept.name, userRenamed: true } : {}),
    ...('openedBy' in kept ? { openedBy: kept.openedBy ?? undefined } : {})
  }
}

/** The defaults every session entering the store gets; the workspace stamp
 *  falls back to this window's active workspace (mirrors pty:spawn). What the
 *  server said about the tab while it was on its way in is applied last. */
function normalizeSession(session: Session): Session {
  const workspaceId =
    session.workspaceId ??
    (isRemoteKey(session.id)
      ? undefined
      : (useWorkspaceStore.getState().activeWorkspaceId ?? undefined))
  return {
    ...session,
    workspaceId,
    spawnedAt: Date.now(),
    antigravityMode: session.antigravityMode ?? false,
    codexMode: session.codexMode ?? false,
    piMode: session.piMode ?? false,
    opencodeMode: session.opencodeMode ?? false,
    claudeAgentsMode: session.claudeAgentsMode ?? false,
    detectedUrl: session.detectedUrl ?? null,
    serverStatus: session.serverStatus ?? null,
    serverCommand: session.serverCommand ?? null,
    hasUnseenActivity: session.hasUnseenActivity ?? false,
    userRenamed: session.userRenamed ?? false,
    planFilePath: session.planFilePath ?? null,
    ...takeEarlyFacts(session.id)
  }
}

let groupCounter = 0

// Groups (and the sidebar ordering that nests them) are the SERVER's since
// PRDCT-3241: one layout per window key, with a revision. This store holds
// the window's working copy: it edits it as the user drags and types, hands
// the whole layout back with the revision it last saw (persistSidebarLayout),
// and applies what the server pushes (applyServerLayout) when somebody else
// changed it, an agent command, a move between windows, a window closing.
// A save on a stale revision is REFUSED with the current snapshot, never
// merged last-writer-wins: the store applies that snapshot and, if its own
// state still differs, the subscription below saves again on the new base.
//
// Persistence stays disabled until `enableSidebarPersistence()` runs on
// launch, AFTER the saved layout has been read and the groups restored. This
// prevents the empty initial state, written as sessions re-adopt, from
// clobbering the server's copy before it was loaded.
let sidebarPersistEnabled = false
let lastPersistedGroups: SessionGroup[] | null = null
let lastPersistedOrder: string[] | null = null
/** The JSON last accepted by the server, or last applied from it; re-sent
 *  only on change. */
let lastPersistedJson: string | null = null

export interface SidebarLayoutSnapshot {
  windowKey: string
  revision: number
  groups: SessionGroup[]
  displayOrder: string[]
}

type SaveItem = { data: { groups: SessionGroup[]; displayOrder: string[] }; json: string }

/** The save pipeline (lib/sidebar-save-pipeline.ts): one save in flight,
 *  the next edit on the revision the answer names, a push held while a save
 *  is out, a refusal applying the server's snapshot. */
const savePipeline = createSavePipeline<SaveItem, SidebarLayoutSnapshot>({
  current: () => {
    // Do not echo a displaced tab back while its process inventory is unresolved.
    if (pendingLayout) return null
    const { groups, displayOrder } = useSessionStore.getState()
    const data = partitionLayout({ groups, displayOrder }, LOCAL_SERVER_ID)
    const json = JSON.stringify(data)
    return json === lastPersistedJson ? null : { data, json }
  },
  send: async (item, baseRevision) => {
    const api = window.electronAPI
    if (!api?.sidebarLayoutSave) return { ok: false, reason: 'no-api' }
    const res = await api.sidebarLayoutSave(item.data, baseRevision)
    if (res.ok) return { ok: true, revision: res.layout.revision }
    if (res.reason === 'conflict') {
      return { ok: false, reason: 'conflict', current: res.current as SidebarLayoutSnapshot }
    }
    return { ok: false, reason: res.reason }
  },
  apply: (snapshot) => applyServerLayoutToStore(snapshot),
  accepted: (item) => {
    lastPersistedJson = item.json
  }
})

/** The boot read: the revision it came back with, and the layout as the
 *  base the first merge reasons from. Without a base, the first refused
 *  save read every server group the window lacked as the window's removal
 *  and wrote the layout back without them (verifier round 2, Major 1). */
export function setSidebarBase(snapshot: SidebarLayoutSnapshot): void {
  pendingLayout = null
  savePipeline.setRevision(snapshot.revision)
  lastPersistedJson = JSON.stringify({
    groups: snapshot.groups,
    displayOrder: snapshot.displayOrder
  })
}

/** Resolves once every edit of this Mac's sidebar made so far is saved (or
 *  refused) on the server (PRDCT-5678): a road that places rows answers
 *  only once they are stored. */
export function localSidebarSaved(): Promise<void> {
  return savePipeline.settled()
}

/** Tests only. */
export function sidebarRevisionForTests(): number {
  return savePipeline.revision()
}

/** This window's whole sidebar to the server, through the pipeline. Every
 *  group carries its workspace stamp inside, so the window comes back
 *  showing the right ones. */
function persistSidebarLayout(state: { groups: SessionGroup[]; displayOrder: string[] }): void {
  const { groups, displayOrder } = state
  if (groups === lastPersistedGroups && displayOrder === lastPersistedOrder) return
  lastPersistedGroups = groups
  lastPersistedOrder = displayOrder
  // An ordinary edit retries a failed read once. Mark it in flight before
  // dispatch so further edits coalesce; rejection itself never retries.
  if (pendingLayout?.failed) readPendingLayout(pendingLayout)
  savePipeline.save()
}

/** Who made the change a push carries (`sidebar.layout_changed`'s cause):
 *  an agent's command, a window's save, a move between windows, a closing
 *  window's hand-over, the primary taking orphans. A snapshot with no cause
 *  (a refused save's current layout) is read as nobody's in particular. */
export type SidebarChangeCause = 'save' | 'command' | 'move' | 'window-closed' | 'orphans'
type PushedSnapshot = SidebarLayoutSnapshot & { cause?: SidebarChangeCause }

/** What the server pushed for this window: applied through the pipeline,
 *  which holds it while a save is out and drops what is already known. The
 *  cause rides on the snapshot so the apply knows whose change it is. */
export function applyServerLayout(
  snapshot: SidebarLayoutSnapshot,
  cause?: SidebarChangeCause
): void {
  savePipeline.incoming(cause ? ({ ...snapshot, cause } as PushedSnapshot) : snapshot)
}

/**
 * The server's snapshot over the working copy, the window's pending change
 * kept (PRDCT-3241, the wave's ruling of 7 October): what this window
 * changed since it last knew the server's layout (the base, `lastPersisted
 * Json`) is re-applied over the snapshot with the shared rule
 * (`mergeLayouts` in @clave/contract/sidebar/ops), so a refused save loses
 * nothing the person did here; what the server changed meanwhile is kept;
 * an edit on a group the server removed cannot be re-applied, and the
 * person is told. Then every session this window holds that the layout
 * does not place (a tab spawned since, whose save has not landed) is
 * appended at the top level so no tab disappears, and the file tabs
 * likewise. When the result differs from the snapshot, the window saves it
 * again on the revision it now knows: the refs below are left as they were
 * so the store's subscription fires. The pipeline decides WHEN this runs.
 */
type Layout = Pick<SidebarLayoutSnapshot, 'groups' | 'displayOrder'>
type DisplacedSession = { identity: string; placement: string; keep: boolean }
type PendingLayout = {
  snapshot: SidebarLayoutSnapshot
  sessions: Map<string, DisplacedSession>
  failed: boolean
}
let pendingLayout: PendingLayout | null = null

function placementOf(layout: Layout, id: string): string {
  return JSON.stringify([
    layout.displayOrder.includes(id),
    layout.groups
      .flatMap((g) => [
        ...(g.sessionIds.includes(id) ? [`member:${g.id}`] : []),
        ...g.terminals.filter((t) => t.sessionId === id).map((t) => `terminal:${g.id}:${t.id}`)
      ])
      .sort()
  ])
}

function layoutPlaces(layout: Layout, id: string): boolean {
  return (
    layout.displayOrder.includes(id) ||
    layout.groups.some(
      (g) => g.sessionIds.includes(id) || g.terminals.some((t) => t.sessionId === id)
    )
  )
}

function sessionIdentity(session: Session): string {
  return JSON.stringify([
    session.cwd,
    session.sessionType,
    session.spawnedAt,
    session.restartEpoch,
    session.claudeSessionId,
    session.launchProfileId,
    session.view
  ])
}

/** Whether a restart's patch moves the session off what its limit report
 *  was about (PRDCT-5399): another account, or another launch profile, which
 *  is another provider or the same harness's other view. The server's rule
 *  for the tab's record is the same (`restartMovesTab`). */
function restartMoves(
  session: Session,
  patch: Partial<Pick<Session, 'claudeProfileId' | 'codexAccountId' | 'launchProfileId'>>
): boolean {
  if (accountMoved(session, patch)) return true
  return (
    patch.launchProfileId !== undefined &&
    session.launchProfileId !== undefined &&
    patch.launchProfileId !== session.launchProfileId
  )
}

/** Whether a restart's patch puts the session on another account. */
function accountMoved(
  session: Session,
  patch: Partial<Pick<Session, 'claudeProfileId' | 'codexAccountId'>>
): boolean {
  return (
    ('claudeProfileId' in patch && patch.claudeProfileId !== session.claudeProfileId) ||
    ('codexAccountId' in patch && patch.codexAccountId !== session.codexAccountId)
  )
}

// Lifecycle actions invalidate reads taken before a restart, including a
// true/false cycle that ends before the inventory promise settles.
function preservePendingSession(id: string): void {
  const candidate = pendingLayout?.sessions.get(id)
  if (candidate) candidate.keep = true
}

function settlePendingLayout(
  pending: PendingLayout,
  inventory: Awaited<ReturnType<typeof window.electronAPI.sessionsList>> | null
): void {
  if (pendingLayout !== pending) return
  const state = useSessionStore.getState()
  const closed = new Set<string>()
  const retained = new Set<string>()
  for (const [id, candidate] of pending.sessions) {
    const session = state.sessions.find((s) => s.id === id)
    if (!session) continue
    if (
      candidate.keep ||
      sessionIdentity(session) !== candidate.identity ||
      placementOf(state, id) !== candidate.placement ||
      session.restarting ||
      linkedEditorBlocksClose(id)
    ) {
      retained.add(id)
    } else if (
      !session.alive ||
      (inventory && !inventory.some((s) => s.id === id && s.state !== 'ended'))
    ) {
      closed.add(id)
    } else if (inventory) {
      retained.add(id)
    } else {
      // A failed read is not an empty inventory. Keep the working copy and
      // suspend saves until an edit retries, a newer layout, or a lifecycle event.
      return
    }
  }
  pendingLayout = null
  applyResolvedServerLayout(pending.snapshot, closed, retained)
}

function applyServerLayoutToStore(snapshot: SidebarLayoutSnapshot): void {
  pendingLayout = null // A newer snapshot supersedes every older inventory read.
  const state = useSessionStore.getState()
  const base: Layout = lastPersistedJson
    ? JSON.parse(lastPersistedJson)
    : { groups: [], displayOrder: [] }
  const sessions = new Map<string, DisplacedSession>()
  for (const session of state.sessions) {
    if (
      isRemoteKey(session.id) ||
      !session.alive ||
      session.restarting ||
      linkedEditorBlocksClose(session.id) ||
      !layoutPlaces(base, session.id) ||
      layoutPlaces(snapshot, session.id)
    )
      continue
    const placement = placementOf(state, session.id)
    sessions.set(session.id, {
      identity: sessionIdentity(session),
      placement,
      keep: placement !== placementOf(base, session.id)
    })
  }
  if (sessions.size === 0) {
    applyResolvedServerLayout(snapshot)
    return
  }
  const pending: PendingLayout = { snapshot, sessions, failed: false }
  pendingLayout = pending
  // Hold the incoming layout, rather than appending a potentially closed tab
  // and saving that provisional placement. Merge current local edits only
  // after the existing public inventory has resolved the displaced tabs.
  readPendingLayout(pending)
}

function readPendingLayout(pending: PendingLayout): void {
  if (pendingLayout !== pending) return
  pending.failed = false
  void Promise.resolve()
    .then(() => window.electronAPI.sessionsList())
    .then(
      (inventory) => settlePendingLayout(pending, inventory),
      () => {
        if (pendingLayout !== pending) return
        pending.failed = true
        void window.electronAPI
          ?.showNotification?.({
            title: 'Sidebar changes are waiting',
            body: 'Could not check displaced sessions. Your changes remain in this window; the next sidebar edit will try again.',
            sessionId: ''
          })
          .catch(() => {})
        settlePendingLayout(pending, null)
      }
    )
}

function applyResolvedServerLayout(
  snapshot: SidebarLayoutSnapshot,
  confirmedClosed = new Set<string>(),
  retained = new Set<string>()
): void {
  let dropped: { id: string; name: string }[] = []
  const closed = new Set<string>()
  const unknownTerminals: string[] = []
  const unknownSessions: string[] = []
  const cause = (snapshot as PushedSnapshot).cause
  // A session that arrives with a move or a closing window's hand-over is
  // the RE-HOME's to take in: main hands the layouts over first and detaches
  // the processes after, so at this push their records still read as running
  // and a take-in from the record here would adopt the tab before the
  // re-home reattaches it, and take the focus a close must not take
  // (plugin-context-windows, 12 October). An agent's command, a save or a
  // refused save's current layout may name a tab this window never saw.
  const rehoming = cause === 'move' || cause === 'window-closed'
  // Only an agent's own placement selects the tab, or the terminal, as the
  // window's launch would (PRDCT-3428 closed the terminal's road).
  const focusTakenIn = cause === 'command'
  useSessionStore.setState((allState) => {
    const state = {
      ...partitionLayout(allState, LOCAL_SERVER_ID),
      sessions: allState.sessions.filter((s) => !isRemoteKey(s.id)),
      fileTabs: allState.fileTabs.filter((f) => !isRemoteKey(f.id))
    }
    const remoteGroups = allState.groups.filter((g) => isRemoteKey(g.id))
    const remoteOrder = allState.displayOrder.filter((id) => isRemoteKey(id))
    const remoteSessions = allState.sessions.filter((s) => isRemoteKey(s.id))
    const server = {
      groups: cloneGroupsForSnapshot(snapshot.groups),
      displayOrder: [...snapshot.displayOrder]
    }
    // No base known: the merge knows nothing of either side's past, so
    // nothing reads as a removal and both sides' groups are kept. Unreachable
    // once the boot read has seeded the base (setSidebarBase); kept as belt
    // and braces for a push before the restore ever read.
    const base: { groups: SessionGroup[]; displayOrder: string[] } = lastPersistedJson
      ? (JSON.parse(lastPersistedJson) as { groups: SessionGroup[]; displayOrder: string[] })
      : { groups: [], displayOrder: [] }
    const local = { groups: state.groups, displayOrder: getDisplayOrder(state) }
    const merged = mergeLayouts(base, local, server)
    dropped = merged.dropped
    const groups = merged.groups
    const nested = new Set<string>()
    for (const g of groups) {
      for (const sid of g.sessionIds) nested.add(sid)
      for (const t of g.terminals) if (t.sessionId) nested.add(t.sessionId)
    }
    for (const s of state.sessions) if (s.view?.serverSessionId) nested.add(s.view.serverSessionId)
    const displayOrder = [...merged.displayOrder]
    const placed = new Set(displayOrder)
    // A tab the server's layout no longer places and whose process has ended
    // was closed elsewhere (an agent's close served by the server, wave 3): it
    // leaves this store, with the serving session of its view, instead of
    // being appended and saved back into the layout. A side panel with
    // unsaved edits keeps its tab, as a close made from this window would.
    for (const s of state.sessions) {
      if (nested.has(s.id) || placed.has(s.id)) continue
      if (
        !retained.has(s.id) &&
        !s.restarting &&
        (confirmedClosed.has(s.id) || !s.alive) &&
        !linkedEditorBlocksClose(s.id)
      ) {
        closed.add(s.id)
        if (s.view?.serverSessionId) closed.add(s.view.serverSessionId)
        continue
      }
      placed.add(s.id)
      displayOrder.push(s.id)
    }
    for (const f of state.fileTabs) {
      if (!placed.has(f.id)) {
        placed.add(f.id)
        displayOrder.push(f.id)
      }
    }
    // A quick-launch terminal the server started (clave_add_group_terminal
    // served by the server, wave 3) runs a session this window has never
    // seen: it is taken in from its record once the state is set, below.
    for (const g of groups)
      for (const t of g.terminals)
        if (!rehoming && t.sessionId && !state.sessions.some((s) => s.id === t.sessionId))
          unknownTerminals.push(t.sessionId)
    // A TAB the server opened (clave_open_session or clave_launch_group
    // served by the server, wave 4) is placed by the layout before this
    // window ever saw it: a member or a top-level row naming no session, no
    // group and no file tab here is taken in from its record the same way,
    // visible, and the first one takes the selection as a launch does.
    const knownIds = new Set<string>([
      ...state.sessions.map((s) => s.id),
      ...state.fileTabs.map((f) => f.id),
      ...groups.map((g) => g.id)
    ])
    if (!rehoming) {
      for (const g of groups)
        for (const sid of g.sessionIds) if (!knownIds.has(sid)) unknownSessions.push(sid)
      for (const id of displayOrder) if (!knownIds.has(id)) unknownSessions.push(id)
    }
    groupCounter = Math.max(groupCounter, groups.length)
    const serverJson = JSON.stringify(server)
    const mergedJson = JSON.stringify({ groups, displayOrder })
    // The base for the next merge is what the server holds now. When the
    // merge adds nothing, the refs say so and the subscription stays quiet;
    // when it does, the refs are left stale and the subscription saves the
    // merged layout on the revision the pipeline now knows.
    lastPersistedJson = serverJson
    if (mergedJson === serverJson) {
      lastPersistedGroups = groups
      lastPersistedOrder = displayOrder
    }
    if (closed.size === 0)
      return {
        groups: [...groups, ...remoteGroups],
        displayOrder: [...displayOrder, ...remoteOrder]
      }
    return {
      groups: [...groups, ...remoteGroups],
      displayOrder: [...displayOrder, ...remoteOrder],
      sessions: [...state.sessions.filter((s) => !closed.has(s.id)), ...remoteSessions],
      selectedSessionIds: state.selectedSessionIds.filter((sid) => !closed.has(sid)),
      focusedSessionId:
        state.focusedSessionId && closed.has(state.focusedSessionId) ? null : state.focusedSessionId
    }
  })
  if (unknownTerminals.length > 0)
    void adoptServerStartedTerminals(unknownTerminals, { focus: focusTakenIn })
  if (unknownSessions.length > 0)
    void adoptServerStartedSessions([...new Set(unknownSessions)], { focus: focusTakenIn })
  if (dropped.length > 0) {
    const names = dropped.map((d) => `"${d.name}"`).join(', ')
    void window.electronAPI
      ?.showNotification?.({
        title: 'A change could not be kept',
        body: `${names}: the group was removed elsewhere while you changed it, so your change was dropped.`,
        sessionId: ''
      })
      .catch(() => {})
  }
}

/**
 * A change the SERVER made and this window merely reflects (a tab or a
 * group that moved away, told over IPC by the shell) is no edit of the
 * person's. The same change is applied to the BASE the next merge reasons
 * from (lib/sidebar-reflect.ts), never the whole current state: a pending
 * edit (a rename not yet saved) stays a difference between the state and
 * the base and is saved on the next pass, while the reflected change itself
 * is not. Marking the current state as the base folded such an edit into it
 * and lost it without a word (verifier round 2, the fold race, 8 of 8).
 */
function reflectOnBase(
  transform: (layout: { groups: SessionGroup[]; displayOrder: string[] }) => {
    groups: SessionGroup[]
    displayOrder: string[]
  }
): void {
  if (!lastPersistedJson) return
  const base = JSON.parse(lastPersistedJson) as { groups: SessionGroup[]; displayOrder: string[] }
  lastPersistedJson = JSON.stringify(transform(base))
  // The refs stay as they were, so the subscription fires once and the
  // pipeline compares the state with the transformed base: equal when the
  // window had nothing pending, a save of the pending edit otherwise.
}

/** Mirror a session's tab name into its tmux sidecar (main process), so the
 *  rename survives a restart, a crash, or a reboot. The store itself lives in
 *  the renderer and dies with the window, which is why a renamed tab used to
 *  come back as its folder name. A name equal to the folder name is stored as
 *  "no name", so the tab tracks the folder if nothing was ever set. */
function persistSessionName(
  id: string,
  name: string,
  folderName: string,
  userRenamed: boolean
): void {
  window.electronAPI
    ?.setSessionDisplayName?.(id, name === folderName ? null : name, userRenamed)
    .catch(() => {
      // Non-fatal: the name still applies for this run, it just won't survive.
    })
}

/** Turn on sidebar-layout persistence. Call once on launch after the previous
 *  layout has been loaded (and groups restored), so re-adoption writes can't
 *  overwrite the saved file before we read it. */
export function enableSidebarPersistence(): void {
  sidebarPersistEnabled = true
  persistSidebarLayout(useSessionStore.getState())
  // The restore ignored every push that landed while it ran, and a window
  // whose restore changed nothing sends no save and so meets no conflict:
  // a group created on the server meanwhile would sit there undrawn until
  // the next push. One read now, handed to the pipeline as a change: at or
  // below the revision the window knows it is dropped, newer it is merged.
  void window.electronAPI
    ?.sidebarLayoutLoad?.()
    .then((snapshot) => {
      if (snapshot && typeof snapshot.revision === 'number')
        applyServerLayout(snapshot as SidebarLayoutSnapshot)
    })
    .catch(() => {})
}

export function isSidebarPersistenceEnabled(): boolean {
  return sidebarPersistEnabled
}

type SidebarSnapshot = {
  groups: SessionGroup[]
  displayOrder: string[]
  selectedSessionIds: string[]
  focusedSessionId: string | null
  /** The link a nesting or a taking-out changed, as it was before that step
   *  (PRDCT-4997): an undo of the step puts it back through the server.
   *  Absent on every other step, which restores the layout alone: undoing a
   *  plain move must never touch a nesting made since, by an agent's tool or
   *  from another window. */
  nests?: Array<[string, string | undefined]>
}

/** What a nesting answered: done, or refused with the sentence to show. */
export type NestOutcome = { ok: true } | { ok: false; error: string }

/** What a nesting that did not happen comes down to (PRDCT-4997). A refusal
 *  (`NestRefused`, the server's answer) says the server's own sentence under
 *  the row, as it is: nothing is guessed from its words, which quote names a
 *  person chose. Anything else is a call that was never answered. The app's
 *  own two sentences for a server that is silent or not named yet are kept;
 *  whatever else came back (an address, a path, a system's code) is not a
 *  row's business, and one plain sentence stands for it. Only a call that
 *  was never answered is worth making again: `refused` is what an undo reads
 *  to know whether its step is spent. */
const NEST_NOT_ASKED = 'The server could not be asked: the tab stays where it was'
export function nestFailureOf(err: unknown): { refused: boolean; message: string; says: string } {
  const message = (err instanceof Error ? err.message : String(err)).trim()
  if (err instanceof NestRefused) {
    const says = message.length > 400 ? `${message.slice(0, 399)}…` : message
    return { refused: true, message, says: says || NEST_NOT_ASKED }
  }
  return {
    refused: false,
    message,
    says: message === SERVER_SILENT || message === NEST_SERVER_NOT_NAMED ? message : NEST_NOT_ASKED
  }
}

const MAX_SIDEBAR_UNDO = 50

function cloneGroupsForSnapshot(groups: SessionGroup[]): SessionGroup[] {
  return groups.map((g) => ({
    ...g,
    sessionIds: [...g.sessionIds],
    terminals: g.terminals.map((t) => ({ ...t }))
  }))
}

function snapshotSidebar(
  state: {
    groups: SessionGroup[]
    sessions: Session[]
    displayOrder: string[]
    selectedSessionIds: string[]
    focusedSessionId: string | null
  },
  /** The links the step is about to change, as they are now: given by a
   *  nesting and a taking-out, by nothing else. */
  nests?: Array<[string, string | undefined]>
): SidebarSnapshot {
  return {
    groups: cloneGroupsForSnapshot(state.groups),
    displayOrder: [...getDisplayOrder(state)],
    selectedSessionIds: [...state.selectedSessionIds],
    focusedSessionId: state.focusedSessionId,
    ...(nests ? { nests } : {})
  }
}

function pushSidebarSnapshot(stack: SidebarSnapshot[], snap: SidebarSnapshot): SidebarSnapshot[] {
  const next =
    stack.length >= MAX_SIDEBAR_UNDO
      ? stack.slice(stack.length - MAX_SIDEBAR_UNDO + 1)
      : stack.slice()
  next.push(snap)
  return next
}

/** Session cycling retains every real session, including folded descendants. */
export function getSessionCycleOrder(
  state: { sessions: Session[]; groups: SessionGroup[]; displayOrder: string[] },
  activeId: string | null
): string[] {
  const flatIds: string[] = []
  for (const id of getDisplayOrder(state)) {
    const group = state.groups.find((g) => g.id === id)
    if (group) {
      if (!inActiveWorkspace(group, activeId)) continue
      flatIds.push(...group.sessionIds)
      continue
    }
    const session = state.sessions.find((s) => s.id === id)
    if (session && inActiveWorkspace(session, activeId)) flatIds.push(id)
  }
  return flatIds
}

/** The sessions the sidebar never draws as a tab: a group terminal's session
 *  and the server behind a tab's page. One set for the digit shortcuts and
 *  for the nesting rule, which refuses to nest such a session (PRDCT-4997). */
export function sidebarHiddenIds(state: {
  sessions: Session[]
  groups: SessionGroup[]
}): Set<string> {
  const hiddenIds = new Set<string>()
  for (const group of state.groups) {
    for (const terminal of group.terminals)
      if (terminal.sessionId) hiddenIds.add(terminal.sessionId)
  }
  for (const session of state.sessions) {
    if (session.view?.serverSessionId) hiddenIds.add(session.view.serverSessionId)
  }
  return hiddenIds
}

/** The store's local sessions as the nesting rule reads them (PRDCT-4997):
 *  the store and the sidebar's drag ask `nestRefusal` with these same
 *  records, so a row the drag offers is a nesting the store accepts. */
export function nestRecordsOf(state: {
  sessions: Session[]
  groups: SessionGroup[]
}): NestRecord[] {
  const hidden = sidebarHiddenIds(state)
  return state.sessions
    .filter((s) => s.sessionType === 'local')
    .map((s) => ({
      id: s.id,
      under: s.spawnedBy,
      workspaceId: s.workspaceId,
      hidden: hidden.has(s.id),
      work: s.work ? { label: s.work.label, kind: s.work.kind } : null
    }))
}

/** The tab a nested tab is drawn under: climb the links from `id` the way
 *  `subagentPresentation` does, stopping at a tab with a work assignment, a
 *  remote one, a link to nothing, another workspace or a loop. */
function presentedRootOf(sessions: Session[], id: string): string {
  const byId = new Map(sessions.map((s) => [s.id, s]))
  let current = byId.get(id)
  if (!current) return id
  const seen = new Set([current.id])
  while (!current.work && current.sessionType === 'local' && current.spawnedBy) {
    const parent: Session | undefined = byId.get(current.spawnedBy)
    if (
      !parent ||
      parent.sessionType !== 'local' ||
      parent.workspaceId !== current.workspaceId ||
      seen.has(parent.id)
    )
      break
    seen.add(parent.id)
    current = parent
  }
  return current.id
}

/** The rows of a layout, in order: what a refusal compares to know whether
 *  the person moved anything while the server was answering. */
type NestLayout = { groups: SessionGroup[]; displayOrder: string[] }
function sameRows(a: NestLayout, b: NestLayout): boolean {
  if (a.groups === b.groups && a.displayOrder === b.displayOrder) return true
  const rows = (l: NestLayout): string =>
    JSON.stringify([l.displayOrder, l.groups.map((g) => [g.id, g.sessionIds])])
  return rows(a) === rows(b)
}

/** What a refusal puts back (PRDCT-4997). The link, always: the server still
 *  holds the old one, and the window never says what the server does not. The
 *  layout too (`before`), but only while it still is as the refused step left
 *  it (`after`): a row the person moved while the server was answering stays
 *  where they put it. The refused step's own undo snapshot, when it left one,
 *  goes with it. */
function revertNest(
  id: string,
  previous: string | undefined,
  before: NestLayout & { selectedSessionIds?: string[]; focusedSessionId?: string | null },
  after: NestLayout,
  snapshot: SidebarSnapshot | null
): void {
  useSessionStore.setState((state) => ({
    ...(sameRows(state, after)
      ? {
          groups: before.groups,
          displayOrder: before.displayOrder,
          ...(before.selectedSessionIds ? { selectedSessionIds: before.selectedSessionIds } : {}),
          ...(before.focusedSessionId !== undefined
            ? { focusedSessionId: before.focusedSessionId }
            : {})
        }
      : {}),
    sessions: state.sessions.map((s) => (s.id === id ? { ...s, spawnedBy: previous } : s)),
    sidebarUndoStack: snapshot
      ? state.sidebarUndoStack.filter((snap) => snap !== snapshot)
      : state.sidebarUndoStack
  }))
}

/** Digit shortcuts count represented rows. A mounted sidebar supplies its
 * temporary search/filter order; a closed sidebar derives the default view. */
export function getVisibleFlatOrder(
  state: { sessions: Session[]; groups: SessionGroup[]; displayOrder: string[] },
  activeId: string | null,
  sidebarRowIds?: readonly string[]
): string[] {
  const hiddenIds = sidebarHiddenIds(state)
  const sessions = state.sessions.filter(
    (s) => inActiveWorkspace(s, activeId) && !hiddenIds.has(s.id)
  )
  const ids = new Set(sessions.map((s) => s.id))
  const order = (
    sidebarRowIds ??
    getSessionCycleOrder(state, activeId).filter(
      (id) => !state.groups.some((g) => g.collapsed && g.sessionIds.includes(id))
    )
  ).filter((id) => ids.has(id))
  // Rendered search results are already presented, including direct child rows.
  if (sidebarRowIds) return order
  const reachable = new Set(order)
  const presentation = subagentPresentation(sessions, reachable)
  // A wave or lane entry is one row (PRDCT-4123), counted where its anchor
  // sits and answering with the session that holds it.
  const work = workPresentation(sessions, reachable, presentation.descendants)
  return order
    .filter((id) => !presentation.rootById.has(id) && !work.folded.has(id))
    .map((id) => {
      const entry = work.entryByAnchor.get(id)
      return entry ? entryTarget(entry) : id
    })
}

export function getDisplayOrder(state: {
  sessions: Session[]
  groups: SessionGroup[]
  displayOrder: string[]
}): string[] {
  if (state.displayOrder.length > 0) return [...state.displayOrder]
  const order: string[] = []
  const placedGroups = new Set<string>()
  for (const session of state.sessions) {
    const group = state.groups.find((g) => g.sessionIds.includes(session.id))
    if (group) {
      if (!placedGroups.has(group.id)) {
        placedGroups.add(group.id)
        order.push(group.id)
      }
    } else {
      order.push(session.id)
    }
  }
  return order
}

export function isFileTabId(id: string): boolean {
  return id.startsWith('file-') || (id.startsWith('clave-owner:file:') && isRemoteKey(id))
}

export function fileTabDedupKey(tab: FileTab): string {
  if (tab.kind === 'diff' && tab.diff) {
    const suffix =
      tab.diff.type === 'working'
        ? `working-${tab.diff.staged ? 's' : 'u'}`
        : `commit-${tab.diff.hash ?? ''}`
    return `diff:${tab.diff.cwd}:${tab.diff.file}:${suffix}`
  }
  return `file:${tab.filePath}`
}

/** Close a plugin's page in the content column, if one is open (see selectSession). */
function closePluginPage(): void {
  const plugins = usePluginUIStore.getState()
  if (plugins.page) plugins.openPage(null)
}

/** Where the reader's choice to fold the agent's working notes is kept. */
export const FOLD_WORK_NOTES_KEY = 'clave-fold-work-notes'

export const useSessionStore = create<SessionState>((set) => ({
  sessions: [],
  fileTabs: [],
  focusedSessionId: null,
  selectedSessionIds: [],
  groups: [],
  displayOrder: [],
  activeGroupViewId: null,
  activeSessionViewId: null,
  sidebarOpen: true,
  sidebarWidth: 260,
  theme: (localStorage.getItem('clave-theme') as Theme) || 'light',
  appIcon: (localStorage.getItem('clave-app-icon') as AppIcon) || 'dark',
  treeRuleIntensity:
    (localStorage.getItem('clave-tree-rule-intensity') as TreeRuleIntensity) || 'normal',
  treeIndent: (localStorage.getItem('clave-tree-indent') as TreeIndent) || 'normal',
  density: resolveDensity(
    localStorage.getItem(DENSITY_STORAGE_KEY),
    localStorage.getItem(LEGACY_DENSITY_STORAGE_KEY)
  ),
  textSize: resolveTextSize(localStorage.getItem('clave-text-size')),
  uiFont: resolveUiFont(localStorage.getItem('clave-ui-font')),
  foldWorkNotes: localStorage.getItem(FOLD_WORK_NOTES_KEY) !== 'off',
  agentMark: localStorage.getItem('clave-agent-mark') ?? LOGO_MARK,
  tmuxMode: localStorage.getItem('clave-tmux-mode') !== 'false',
  messageTrailEnabled: localStorage.getItem('clave-message-trail') !== 'false',
  searchQuery: '',
  claudeMode: true,
  antigravityMode: false,
  codexMode: false,
  claudeAgentsMode: false,
  dangerousMode: false,
  filePaletteOpen: false,
  fileTreeOpen: false,
  fileTreeWidth: 240,
  fileTreeWidthOverride: null,
  previewFile: null,
  previewCwd: null,
  previewSource: null,
  previewLocationId: null,
  diffPreview: null,
  gitRefreshTrigger: 0,
  collapseAllTrigger: 0,
  panelExpandedDirs: {} as Record<string, Set<string>>,
  activeView: 'terminals' as ActiveView,
  settingsSection: 'general' as SettingsSection,
  extensionsSection: 'marketplaces' as ExtensionsSection,
  sidePanelTab: 'files' as const,
  gitViewMode: (localStorage.getItem('clave-git-view-mode') === 'tree' ? 'tree' : 'list') as
    | 'list'
    | 'tree',
  gitPanelMode: 'changes' as const,
  gitShowCommitBar: localStorage.getItem('clave-git-commit-bar') === 'show',
  gitLivePollLimit: (() => {
    const raw = Number(localStorage.getItem('clave-git-live-poll-limit'))
    return Number.isFinite(raw) && raw > 0 ? raw : 50
  })(),
  gitLivePollAlways: localStorage.getItem('clave-git-live-poll-always') === 'true',
  defaultPanelRoot: (() => {
    const raw = localStorage.getItem('clave-panel-root-default')
    return PANEL_ROOTS.some((r) => r.id === raw) ? (raw as PanelScope) : 'group'
  })(),
  journeyPanel: null,
  commitMessages: {} as Record<string, string>,
  generatingCommitCwds: new Set<string>(),
  hiddenAgentIds: new Set<string>(
    JSON.parse(localStorage.getItem('clave-hidden-agent-ids') || '[]')
  ),
  sidebarUndoStack: [] as SidebarSnapshot[],
  workspaceSelections: {},
  applyWorkspaceSwitch: (fromId, toId) =>
    set((state) => {
      const workspaceSelections = { ...state.workspaceSelections }
      if (fromId) {
        workspaceSelections[fromId] = {
          selectedSessionIds: state.selectedSessionIds,
          focusedSessionId: state.focusedSessionId
        }
      }
      // Restore the target's saved selection, validated against live sessions;
      // fall back to the first visible session; else an empty selection.
      const visibleIds = new Set(
        state.sessions.filter((s) => inActiveWorkspace(s, toId)).map((s) => s.id)
      )
      const saved = toId ? workspaceSelections[toId] : undefined
      let selectedSessionIds = (saved?.selectedSessionIds ?? []).filter((id) => visibleIds.has(id))
      if (selectedSessionIds.length === 0) {
        const first = state.sessions.find((s) => inActiveWorkspace(s, toId))
        selectedSessionIds = first ? [first.id] : []
      }
      const focusedSessionId =
        saved?.focusedSessionId && visibleIds.has(saved.focusedSessionId)
          ? saved.focusedSessionId
          : (selectedSessionIds[0] ?? null)
      return { workspaceSelections, selectedSessionIds, focusedSessionId }
    }),
  addSession: (session) =>
    set((state) => {
      // Central workspace stamp: callers with a specific home pass it (pin
      // launches, MCP caller inheritance, adoption, duplicate/resume); everyone
      // else inherits the active workspace. Mirrors the pty:spawn-side default.
      const newSession = normalizeSession(session)

      // A spawn into a HIDDEN workspace (MCP background work) must not steal
      // the user's view: the sidebar already filters the tab out, so grabbing
      // selection/focus here would show its terminal pane over the active
      // workspace's world. Only visible spawns take focus.
      const visible = inActiveWorkspace(newSession, useWorkspaceStore.getState().activeWorkspaceId)
      const focusPatch = visible
        ? {
            selectedSessionIds: [session.id],
            focusedSessionId: session.id,
            activeView: 'terminals' as const
          }
        : {}

      // Discovery can place a hosted chat while the launch reply is still
      // on its way. The explicit launch still selects it, but adds no row.
      if (state.sessions.some((s) => s.id === session.id))
        return {
          ...focusPatch,
          // Keep a group the person already chose. A top-level row follows
          // the same newest-first rule whether discovery or launch wins.
          ...(state.groups.some((g) => g.sessionIds.includes(session.id))
            ? {}
            : {
                displayOrder: [
                  session.id,
                  ...getDisplayOrder(state).filter((id) => id !== session.id)
                ]
              })
        }

      // FIRST ROW, top level, always. A new tab used to be appended at the
      // bottom and, when the whole selection sat in one group, nested into
      // that group — so where a launch landed depended on where you happened
      // to be standing, and the thing you just asked for was the thing you
      // then had to go and find. It is the newest row now, at the top, where
      // the eye already is; a session that belongs in a group gets there by
      // being launched from that group's own `+` (addSessionInGroup), which
      // is a request rather than a guess.
      return {
        sessions: [...state.sessions, newSession],
        ...focusPatch,
        displayOrder: [session.id, ...getDisplayOrder(state)]
      }
    }),

  addSessionInGroup: (session, groupId) =>
    set((state) => {
      const newSession = normalizeSession(session)
      const existing = state.sessions.some((s) => s.id === session.id)
      const visible = inActiveWorkspace(newSession, useWorkspaceStore.getState().activeWorkspaceId)
      const focusPatch = visible
        ? {
            selectedSessionIds: [session.id],
            focusedSessionId: session.id,
            activeView: 'terminals' as const
          }
        : {}
      const target = groupId
        ? state.groups.find((g) => g.id === groupId && ownerOf(g.id) === ownerOf(session.id))
        : undefined
      if (existing && target?.sessionIds.includes(session.id)) return { ...focusPatch }
      // Top of wherever it lands — the group's first row, or the sidebar's,
      // the same rule addSession follows. A drag DROP onto a group still
      // appends (moveLayoutItems, position 'inside'): a hand aiming at a
      // group is placing the row, and it lands under what is already there.
      if (target) {
        return {
          sessions: existing ? state.sessions : [...state.sessions, newSession],
          ...focusPatch,
          groups: state.groups.map((g) => ({
            ...g,
            sessionIds:
              g.id === target.id
                ? [session.id, ...g.sessionIds.filter((id) => id !== session.id)]
                : g.sessionIds.filter((id) => id !== session.id)
          })),
          displayOrder: getDisplayOrder(state).filter((id) => id !== session.id)
        }
      }
      if (existing) return { ...focusPatch }
      return {
        sessions: [...state.sessions, newSession],
        ...focusPatch,
        displayOrder: [session.id, ...getDisplayOrder(state)]
      }
    }),

  adoptSessionInPlace: (session, options) =>
    set((state) => {
      if (state.sessions.some((s) => s.id === session.id)) return state
      const newSession = normalizeSession(session)
      const withOrder = { ...state, displayOrder: getDisplayOrder(state) }
      // A deliberate move takes focus like a spawn — only when the tab is
      // visible here (its workspace shown); a hidden one never steals the view.
      const visible = inActiveWorkspace(newSession, useWorkspaceStore.getState().activeWorkspaceId)
      const focusPatch =
        options?.focus && visible
          ? {
              selectedSessionIds: [session.id],
              focusedSessionId: session.id,
              activeView: 'terminals' as const
            }
          : {}
      return {
        sessions: [...state.sessions, newSession],
        displayOrder: placeAdopted(withOrder, session.id),
        ...focusPatch
      }
    }),

  addHiddenSession: (session) =>
    set((state) =>
      state.sessions.some((s) => s.id === session.id)
        ? state
        : { sessions: [...state.sessions, normalizeSession(session)] }
    ),

  resetSessions: async () => {
    const { sessions, groups } = useSessionStore.getState()

    const results = await Promise.allSettled(
      sessions.map((s) => window.electronAPI?.killSession(s.id))
    )
    const refused = new Set<string>(
      sessions
        .filter((s, i) => isRemoteKey(s.id) && results[i].status === 'rejected')
        .map((s) => s.id)
    )
    const attempted = new Set(sessions.map((s) => s.id))
    // An offline server still owns its tabs. Only accepted remote closes
    // remove drafts and placement; the existing local reset stays unchanged.
    for (const s of sessions) {
      if (refused.has(s.id)) continue
      emitTabClosed(s, groups, 'app', null)
      clearSessionDraft(s.id)
    }

    set((state) => {
      const survivingSessions = state.sessions.filter(
        (s) => !attempted.has(s.id) || refused.has(s.id)
      )
      const surviving = new Set(survivingSessions.map((s) => s.id))
      const owners = new Set(
        survivingSessions.filter((s) => isRemoteKey(s.id)).map((s) => ownerOf(s.id))
      )
      const retained = state.groups
        .filter((g) => owners.has(ownerOf(g.id)))
        .map((g) => ({
          ...g,
          sessionIds: g.sessionIds.filter((id) => surviving.has(id)),
          terminals: g.terminals.map((t) => ({
            ...t,
            sessionId: t.sessionId && surviving.has(t.sessionId) ? t.sessionId : null
          }))
        }))
      const ids = new Set([...surviving, ...retained.map((g) => g.id)])
      return {
        sessions: survivingSessions,
        groups: retained,
        displayOrder: state.displayOrder.filter((id) => ids.has(id)),
        focusedSessionId:
          state.focusedSessionId && surviving.has(state.focusedSessionId)
            ? state.focusedSessionId
            : null,
        selectedSessionIds: state.selectedSessionIds.filter((id) => surviving.has(id)),
        searchQuery: ''
      }
    })
  },

  mergeLayoutForKeys: (keys, persisted, survivingSessionIds) =>
    set((state) => {
      const merged = mergeLayoutForKeys(state, keys, persisted, survivingSessionIds)
      groupCounter = Math.max(groupCounter, merged.groups.length)
      return { ...state, groups: merged.groups, displayOrder: merged.displayOrder }
    }),

  pruneRestoredShells: (candidates) =>
    set((state) => {
      const known = [
        ...state.sessions.map((s) => s.id),
        ...state.groups.map((g) => g.id),
        ...state.fileTabs.map((f) => f.id)
      ]
      const out = pruneUnknownSessions(state, candidates, known)
      if (out.pruned.length === 0) return state
      return { groups: out.groups, displayOrder: out.displayOrder }
    }),

  absorbLayout: (incoming) =>
    set((state) => {
      const merged = absorbLayout(
        { groups: state.groups, displayOrder: getDisplayOrder(state) },
        incoming
      )
      groupCounter = Math.max(groupCounter, merged.groups.length)
      return { ...state, groups: merged.groups, displayOrder: merged.displayOrder }
    }),

  removeSessionForRehome: (id) => {
    const reflect = (state: SessionState): Partial<SessionState> => {
      // The session lives on in another window now; only detach it from THIS
      // store's tab list, groups, order and selection. Never touch the pty.
      const sessions = state.sessions.filter((s) => s.id !== id)
      const groups = state.groups.map((g) => ({
        ...g,
        sessionIds: g.sessionIds.filter((sid) => sid !== id),
        terminals: g.terminals.map((t) => (t.sessionId === id ? { ...t, sessionId: null } : t))
      }))
      return {
        sessions,
        groups,
        displayOrder: getDisplayOrder(state).filter((did) => did !== id),
        selectedSessionIds: state.selectedSessionIds.filter((sid) => sid !== id),
        focusedSessionId: state.focusedSessionId === id ? null : state.focusedSessionId
      }
    }
    reflectOnBase((base) => withoutSession(base, id))
    set(reflect)
  },

  removeGroupForMove: (groupId) => {
    const reflect = (state: SessionState): Partial<SessionState> => {
      const group = state.groups.find((g) => g.id === groupId)
      if (!group) return state
      // Members and quick-launch terminals that could not move (not live,
      // not tmux-backed) stay here as plain tabs — never orphaned hidden.
      const linked = [
        ...group.sessionIds,
        ...group.terminals.map((t) => t.sessionId).filter((id): id is string => id !== null)
      ]
      const stayed = linked.filter((sid) => state.sessions.some((s) => s.id === sid))
      const order = getDisplayOrder(state).filter((did) => did !== groupId)
      return {
        groups: state.groups.filter((g) => g.id !== groupId),
        displayOrder: [...order, ...stayed.filter((sid) => !order.includes(sid))]
      }
    }
    const state = useSessionStore.getState()
    const group = state.groups.find((g) => g.id === groupId)
    // A group this window does not hold: nothing to reflect.
    if (!group) return
    const linked = [
      ...group.sessionIds,
      ...group.terminals.map((t) => t.sessionId).filter((id): id is string => id !== null)
    ]
    const stayed = linked.filter((sid) => state.sessions.some((s) => s.id === sid))
    reflectOnBase((base) => withoutGroup(base, groupId, stayed))
    set(reflect)
  },

  restoreClosedGroup: (place, failed) =>
    set((state) =>
      restoreGroupPlace(
        { sessions: state.sessions, groups: state.groups, displayOrder: getDisplayOrder(state) },
        place,
        failed
      )
    ),

  restoreClosedTab: (place) =>
    set((state) => {
      const next = restoreTabPlace(
        { sessions: state.sessions, groups: state.groups, displayOrder: getDisplayOrder(state) },
        place
      )
      return next
    }),

  removeSession: (id, options) =>
    set((state) => {
      if (linkedEditorBlocksClose(id)) return state
      // A closed tab's unsent prompt goes with it, from storage too: the draft
      // store persists drafts across quits, so a stale one would otherwise
      // linger until it ages out. (A move to another window is
      // `removeSessionForRehome`, which keeps it.)
      clearSessionDraft(id)
      // A closed session takes its hidden serving session (session.view) with
      // it: nothing else owns that process, and an orphan would idle invisibly.
      const owner = state.sessions.find((s) => s.id === id)
      const servingId = options?.keepServing ? null : (owner?.view?.serverSessionId ?? null)
      if (servingId) {
        window.electronAPI?.killSession?.(servingId).catch(() => {})
      }
      const sessions = state.sessions.filter((s) => s.id !== id && s.id !== servingId)
      const selectedSessionIds = state.selectedSessionIds.filter((sid) => sid !== id)
      const groups = state.groups.map((g) => ({
        ...g,
        sessionIds: g.sessionIds.filter((sid) => sid !== id),
        terminals: g.terminals.map((t) => (t.sessionId === id ? { ...t, sessionId: null } : t))
      }))
      const displayOrder = getDisplayOrder(state).filter((did) => did !== id)

      // Fallback focus stays inside the active workspace — closing the last
      // visible tab must never silently focus a hidden workspace's session.
      const activeId = useWorkspaceStore.getState().activeWorkspaceId
      const visibleSessions = sessions.filter((s) => inActiveWorkspace(s, activeId))

      let focusedSessionId = state.focusedSessionId
      if (focusedSessionId === id) {
        focusedSessionId =
          selectedSessionIds[0] ?? visibleSessions[visibleSessions.length - 1]?.id ?? null
      }
      const viewPatch = state.activeSessionViewId === id ? { activeSessionViewId: null } : {}
      if (selectedSessionIds.length === 0 && visibleSessions.length > 0) {
        const lastId = visibleSessions[visibleSessions.length - 1].id
        return {
          sessions,
          selectedSessionIds: [lastId],
          focusedSessionId: lastId,
          groups,
          displayOrder,
          ...viewPatch
        }
      }

      return { sessions, selectedSessionIds, focusedSessionId, groups, displayOrder, ...viewPatch }
    }),

  // Picking a tab or a group is leaving whatever page a plugin opened in the
  // content column (the Analytics home, a tab's analytics): the page stood in
  // for the session you were on, and choosing a session, even the same one,
  // puts that session back. Before, the page stayed over the mosaic and only
  // its own back or close button removed it.
  selectSession: (id, addToSelection) => {
    closePluginPage()
    set((state) => {
      const session = state.sessions.find((s) => s.id === id)
      const targetView: ActiveView = session?.sessionType === 'agent' ? 'agents' : 'terminals'
      // Clear unseen activity + the cross-tab injected marker when viewed
      const sessions =
        session?.hasUnseenActivity || session?.injectedFrom
          ? state.sessions.map((s) =>
              s.id === id ? { ...s, hasUnseenActivity: false, injectedFrom: null } : s
            )
          : state.sessions
      if (addToSelection) {
        const isSelected = state.selectedSessionIds.includes(id)
        const newSelected = isSelected
          ? state.selectedSessionIds.filter((sid) => sid !== id)
          : [...state.selectedSessionIds, id]
        const focusedSessionId = isSelected ? (newSelected[0] ?? null) : id
        return {
          sessions,
          selectedSessionIds: newSelected,
          focusedSessionId,
          activeView: targetView,
          activeGroupViewId: null,
          activeSessionViewId: null
        }
      }
      return {
        sessions,
        selectedSessionIds: [id],
        focusedSessionId: id,
        activeView: targetView,
        activeGroupViewId: null,
        activeSessionViewId: null
      }
    })
  },

  selectSessions: (ids) => {
    closePluginPage()
    set(() => ({
      selectedSessionIds: ids,
      focusedSessionId: ids[0] ?? null,
      activeView: 'terminals' as ActiveView,
      activeGroupViewId: null,
      activeSessionViewId: null
    }))
  },

  setFocusedSession: (id) => set(() => ({ focusedSessionId: id })),

  createGroup: (requestedIds, name?, workspaceId?, options?) => {
    let created: string | undefined
    set((state) => {
      // A tab goes into the group with the tabs nested under it, as a move
      // takes them along (PRDCT-4997): left where they were, they would come
      // out of the group as rows of their own each time it folds (PRDCT-5484).
      const sessionIds = withNested(nestRecordsOf(state), requestedIds)
      const sidebarUndoStack = pushSidebarSnapshot(state.sidebarUndoStack, snapshotSidebar(state))
      groupCounter++
      const groupName = name || `Group ${groupCounter}`
      // The group's folder and home are read from a tab the caller named.
      const firstSession = state.sessions.find((s) => requestedIds.includes(s.id))
      if (sessionIds.some((id) => ownerOf(id) !== ownerOf(firstSession?.id))) return {}
      const newGroup: SessionGroup = {
        id: resourceKey('group', ownerOf(firstSession?.id), `group-${Date.now()}-${groupCounter}`),
        name: groupName,
        sessionIds: [...sessionIds],
        collapsed: false,
        cwd: firstSession?.cwd ?? null,
        terminals: [],
        // Explicit stamp > first member's home > the active workspace.
        workspaceId: isRemoteKey(firstSession?.id)
          ? firstSession?.workspaceId
          : (workspaceId ??
            firstSession?.workspaceId ??
            useWorkspaceStore.getState().activeWorkspaceId ??
            undefined),
        ...(options?.autoNamed && !name ? { autoNamed: true } : {})
      }
      created = newGroup.id
      // Remove these sessions from any existing groups
      const groups = state.groups.map((g) => ({
        ...g,
        sessionIds: g.sessionIds.filter((sid) => !sessionIds.includes(sid))
      }))

      // Update displayOrder: replace first session with group ID, remove rest
      let displayOrder = getDisplayOrder(state)
      let inserted = false
      displayOrder = displayOrder.reduce<string[]>((acc, id) => {
        if (sessionIds.includes(id)) {
          if (!inserted) {
            inserted = true
            acc.push(newGroup.id)
          }
        } else {
          acc.push(id)
        }
        return acc
      }, [])
      if (!inserted) displayOrder.push(newGroup.id)

      return { groups: [...groups, newGroup], displayOrder, sidebarUndoStack }
    })
    return created
  },

  ungroupSessions: (groupId) =>
    set((state) => {
      const group = state.groups.find((g) => g.id === groupId)
      if (!group) return {}
      const sidebarUndoStack = pushSidebarSnapshot(state.sidebarUndoStack, snapshotSidebar(state))

      // The members become tabs; the quick-launch terminals do not — a
      // terminal belongs to its group and is stopped with it (the caller,
      // lib/group-dissolve.ts, kills the processes; this drops the sessions
      // so they cannot linger invisibly outside any order, PRDCT-2038).
      const terminalSessionIds = new Set(
        group.terminals.map((t) => t.sessionId).filter((id): id is string => id !== null)
      )
      const sessions = state.sessions.filter((s) => !terminalSessionIds.has(s.id))
      const selectedSessionIds = state.selectedSessionIds.filter(
        (sid) => !terminalSessionIds.has(sid)
      )
      const focusedSessionId =
        state.focusedSessionId && terminalSessionIds.has(state.focusedSessionId)
          ? (selectedSessionIds[0] ?? null)
          : state.focusedSessionId

      // Replace group ID in displayOrder with its session IDs
      const displayOrder = getDisplayOrder(state).filter((did) => !terminalSessionIds.has(did))
      const idx = displayOrder.indexOf(groupId)
      if (idx !== -1) {
        // A member that is also a terminal was killed above: never back in the order.
        displayOrder.splice(idx, 1, ...group.sessionIds.filter((id) => !terminalSessionIds.has(id)))
      }

      return {
        sessions,
        selectedSessionIds,
        focusedSessionId,
        groups: state.groups.filter((g) => g.id !== groupId),
        displayOrder,
        sidebarUndoStack
      }
    }),

  deleteGroup: (groupId) =>
    set((state) => {
      const group = state.groups.find((g) => g.id === groupId)
      if (!group) return {}

      const terminalSessionIds = group.terminals
        .map((t) => t.sessionId)
        .filter((id): id is string => id !== null)
      const sessionIdsToRemove = new Set([...group.sessionIds, ...terminalSessionIds])
      const sessions = state.sessions.filter((s) => !sessionIdsToRemove.has(s.id))
      const selectedSessionIds = state.selectedSessionIds.filter(
        (sid) => !sessionIdsToRemove.has(sid)
      )
      const displayOrder = getDisplayOrder(state).filter(
        (did) => did !== groupId && !sessionIdsToRemove.has(did)
      )
      const groups = state.groups.filter((g) => g.id !== groupId)

      let focusedSessionId = state.focusedSessionId
      if (focusedSessionId && sessionIdsToRemove.has(focusedSessionId)) {
        focusedSessionId = selectedSessionIds[0] ?? sessions[sessions.length - 1]?.id ?? null
      }
      if (selectedSessionIds.length === 0 && sessions.length > 0) {
        const lastId = sessions[sessions.length - 1].id
        return {
          sessions,
          selectedSessionIds: [lastId],
          focusedSessionId: lastId,
          groups,
          displayOrder
        }
      }

      return { sessions, selectedSessionIds, focusedSessionId, groups, displayOrder }
    }),

  renameGroup: (groupId, name, options?) =>
    set((state) => {
      const target = state.groups.find((g) => g.id === groupId)
      const nextName = name.trim() || 'Group'
      if (!target) return {}
      // Clave names only a group still waiting for its name.
      if (options?.auto) {
        if (!target.autoNamed || target.name === nextName) return {}
        return {
          groups: state.groups.map((g) => (g.id === groupId ? { ...g, name: nextName } : g))
        }
      }
      const taken = (g: SessionGroup): SessionGroup => {
        const { autoNamed: _given, ...named } = g
        void _given
        return { ...named, name: nextName }
      }
      if (target.name === nextName) {
        // Someone confirms the name Clave gave: the group is theirs all the
        // same (PRDCT-5179), with no undo step, since the name did not change.
        if (!target.autoNamed) return {}
        return { groups: state.groups.map((g) => (g.id === groupId ? taken(g) : g)) }
      }
      const sidebarUndoStack = pushSidebarSnapshot(state.sidebarUndoStack, snapshotSidebar(state))
      return {
        groups: state.groups.map((g) => (g.id === groupId ? taken(g) : g)),
        sidebarUndoStack
      }
    }),

  toggleGroupCollapsed: (groupId) =>
    set((state) => ({
      groups: state.groups.map((g) => (g.id === groupId ? { ...g, collapsed: !g.collapsed } : g))
    })),

  setGroupView: (groupId, view) =>
    set((state) => ({
      groups: state.groups.map((g) => (g.id === groupId ? { ...g, view } : g)),
      // Clearing a view that is currently showing drops back to the mosaic.
      ...(view === null && state.activeGroupViewId === groupId ? { activeGroupViewId: null } : {})
    })),

  setActiveGroupView: (groupId) =>
    set(() => ({
      activeGroupViewId: groupId,
      ...(groupId !== null ? { activeSessionViewId: null } : {})
    })),

  setSessionView: (sessionId, view) => {
    // The record (main process) is what survives a restart — renderer state
    // dies with the window, same rationale as persistSessionName. The serving
    // session id is deliberately not persisted: it never survives a restart,
    // and the start action respawns from `command`.
    window.electronAPI
      ?.setSessionViewRecord?.(
        sessionId,
        view ? { url: view.url, title: view.title, command: view.command, cwd: view.cwd } : null
      )
      .catch(() => {})
    set((state) => ({
      sessions: state.sessions.map((s) => (s.id === sessionId ? { ...s, view } : s)),
      // Clearing the view that is currently showing drops back to the terminal.
      ...(view === null && state.activeSessionViewId === sessionId
        ? { activeSessionViewId: null }
        : {})
    }))
  },

  setActiveSessionView: (sessionId) =>
    set(() => ({
      activeSessionViewId: sessionId,
      ...(sessionId !== null ? { activeGroupViewId: null } : {})
    })),

  openSessionView: (sessionId) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === sessionId)
      if (!session?.view) return state
      return {
        selectedSessionIds: [sessionId],
        focusedSessionId: sessionId,
        activeView: 'terminals' as ActiveView,
        activeGroupViewId: null,
        activeSessionViewId: sessionId
      }
    }),

  addGroupTerminal: (groupId, config) =>
    set((state) => ({
      groups: state.groups.map((g) =>
        g.id === groupId ? { ...g, terminals: [...g.terminals, { ...config, sessionId: null }] } : g
      )
    })),

  removeGroupTerminal: (groupId, terminalId) =>
    set((state) => ({
      groups: state.groups.map((g) =>
        g.id === groupId ? { ...g, terminals: g.terminals.filter((t) => t.id !== terminalId) } : g
      )
    })),

  updateGroupTerminal: (groupId, terminalId, updates) =>
    set((state) => ({
      groups: state.groups.map((g) =>
        g.id === groupId
          ? {
              ...g,
              terminals: g.terminals.map((t) => (t.id === terminalId ? { ...t, ...updates } : t))
            }
          : g
      )
    })),

  setGroupTerminalSessionId: (groupId, terminalId, sessionId) =>
    set((state) => ({
      groups: state.groups.map((g) =>
        g.id === groupId
          ? {
              ...g,
              terminals: g.terminals.map((t) => (t.id === terminalId ? { ...t, sessionId } : t))
            }
          : g
      )
    })),

  setGroupCwd: (groupId, cwd) =>
    set((state) => ({
      groups: state.groups.map((g) => (g.id === groupId ? { ...g, cwd } : g))
    })),

  setGroupPrompt: (groupId, prompt) =>
    set((state) => {
      const target = state.groups.find((g) => g.id === groupId)
      const next = prompt && prompt.trim() ? prompt : null
      if (!target || (target.prompt ?? null) === next) return {}
      const sidebarUndoStack = pushSidebarSnapshot(state.sidebarUndoStack, snapshotSidebar(state))
      return {
        groups: state.groups.map((g) => (g.id === groupId ? { ...g, prompt: next } : g)),
        sidebarUndoStack
      }
    }),

  setGroupColor: (groupId, color) =>
    set((state) => {
      const target = state.groups.find((g) => g.id === groupId)
      if (!target || target.color === color) return {}
      const sidebarUndoStack = pushSidebarSnapshot(state.sidebarUndoStack, snapshotSidebar(state))
      return {
        groups: state.groups.map((g) => (g.id === groupId ? { ...g, color } : g)),
        sidebarUndoStack
      }
    }),

  moveItems: (itemIds, targetId, position, options) =>
    set((state) => {
      const owner = ownerOf(itemIds[0])
      if (itemIds.some((id) => ownerOf(id) !== owner) || (targetId && ownerOf(targetId) !== owner))
        return {}
      // The structural rules live in moveLayoutItems (pure, unit-tested):
      // one place per id, no group inside a group, only a group emptied by
      // this move is dropped. A no-op drop records no undo step.
      // A tab moves with the tabs nested under it (PRDCT-4997), so they stay
      // right behind it wherever it lands; groups and file tabs move alone,
      // nothing being nested under them. The rule every road follows.
      const ids = withNested(nestRecordsOf(state), itemIds)
      const next = moveLayoutItems(
        { groups: state.groups, displayOrder: getDisplayOrder(state) },
        ids,
        targetId,
        position
      )
      if (!next) return {}
      const sidebarUndoStack =
        options?.undo === false
          ? state.sidebarUndoStack
          : pushSidebarSnapshot(state.sidebarUndoStack, snapshotSidebar(state))
      return { displayOrder: next.displayOrder, groups: next.groups, sidebarUndoStack }
    }),

  undoSidebar: () => {
    const now = useSessionStore.getState()
    const top = now.sidebarUndoStack[now.sidebarUndoStack.length - 1]
    if (!top) return
    // A link an undo would put back (PRDCT-4997) is checked against the tabs
    // as they stand, by the rule the server applies: an agent may have nested
    // or closed a tab since the step was made. A step that cannot be put back
    // is spent, nothing moves, and the row says why.
    const records = nestRecordsOf(now)
    for (const [id, link] of top.nests ?? []) {
      const subject = now.sessions.find((s) => s.id === id)
      if (!subject || link === undefined || subject.spawnedBy === link) continue
      const refusal = now.sessions.some((s) => s.id === link)
        ? nestRefusal(records, id, link)
        : 'The tab it was nested under is gone'
      if (!refusal) continue
      set({
        sidebarUndoStack: now.sidebarUndoStack.slice(0, -1),
        nestNotice: { id, message: refusal }
      })
      return
    }
    // The links the undo puts back are told to the server once the layout is
    // restored. Each is kept with the link the tab had: a refusal puts that
    // one back, and the layout with it (`revertNest`).
    const before = {
      groups: now.groups,
      displayOrder: now.displayOrder,
      selectedSessionIds: now.selectedSessionIds,
      focusedSessionId: now.focusedSessionId
    }
    const relinked: Array<[id: string, link: string | undefined, had: string | undefined]> = []
    set((state) => {
      if (state.sidebarUndoStack.length === 0) return {}
      const snap = state.sidebarUndoStack[state.sidebarUndoStack.length - 1]
      const sidebarUndoStack = state.sidebarUndoStack.slice(0, -1)
      const validSessionIds = new Set(state.sessions.map((s) => s.id))
      const restoredGroups = snap.groups.map((g) => ({
        ...g,
        sessionIds: g.sessionIds.filter((sid) => validSessionIds.has(sid)),
        terminals: g.terminals.map((t) => ({
          ...t,
          sessionId: t.sessionId && validSessionIds.has(t.sessionId) ? t.sessionId : null
        }))
      }))
      // A restored group whose members have since closed comes back empty —
      // an empty group is a normal state, exactly as closing its last tab
      // leaves it (see mergeLayoutForKeys).
      const restoredGroupIds = new Set(restoredGroups.map((g) => g.id))
      const displayOrder = snap.displayOrder.filter(
        (id) => validSessionIds.has(id) || restoredGroupIds.has(id)
      )
      const focusedSessionId =
        snap.focusedSessionId && validSessionIds.has(snap.focusedSessionId)
          ? snap.focusedSessionId
          : state.focusedSessionId
      const selectedSessionIds = snap.selectedSessionIds.filter((sid) => validSessionIds.has(sid))
      const nests = new Map(snap.nests ?? [])
      const sessions = snap.nests
        ? state.sessions.map((s) => {
            if (!nests.has(s.id)) return s
            const link = nests.get(s.id)
            if (s.spawnedBy === link) return s
            relinked.push([s.id, link, s.spawnedBy])
            return { ...s, spawnedBy: link }
          })
        : state.sessions
      return {
        groups: restoredGroups,
        displayOrder,
        focusedSessionId,
        selectedSessionIds:
          selectedSessionIds.length > 0 ? selectedSessionIds : state.selectedSessionIds,
        sidebarUndoStack,
        ...(relinked.length ? { sessions, nestNotice: null } : {})
      }
    })
    const after = useSessionStore.getState()
    for (const [id, link, had] of relinked) {
      nestApi.nest(id, link ?? null).catch((err: unknown) => {
        const failure = nestFailureOf(err)
        revertNest(id, had, before, after, null)
        console.error('[clave] nesting refused:', failure.message)
        set((state) => ({
          nestNotice: { id, message: failure.says },
          // Refused, the step is spent: asking again would be refused again.
          // Not answered at all, it is the person's to try again, so their
          // next Undo takes this step and never the older one behind it,
          // unless they did something else meanwhile, which then comes first.
          ...(!failure.refused && state.sidebarUndoStack === after.sidebarUndoStack
            ? { sidebarUndoStack: [...state.sidebarUndoStack, top] }
            : {})
        }))
      })
    }
  },

  toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),

  setSidebarWidth: (width) => set({ sidebarWidth: Math.max(180, Math.min(480, width)) }),

  setTheme: (theme) => {
    localStorage.setItem('clave-theme', theme)
    set({ theme })
  },

  setTreeRuleIntensity: (treeRuleIntensity) => {
    localStorage.setItem('clave-tree-rule-intensity', treeRuleIntensity)
    set({ treeRuleIntensity })
  },

  setTreeIndent: (treeIndent) => {
    localStorage.setItem('clave-tree-indent', treeIndent)
    set({ treeIndent })
  },

  setDensity: (density) => {
    localStorage.setItem(DENSITY_STORAGE_KEY, density)
    set({ density })
  },

  setTextSize: (textSize) => {
    localStorage.setItem('clave-text-size', textSize)
    set({ textSize })
  },

  setFoldWorkNotes: (fold) => {
    localStorage.setItem(FOLD_WORK_NOTES_KEY, fold ? 'on' : 'off')
    set({ foldWorkNotes: fold })
  },

  setUiFont: (uiFont) => {
    localStorage.setItem('clave-ui-font', uiFont)
    set({ uiFont })
  },

  setAgentMark: (agentMark) => {
    localStorage.setItem('clave-agent-mark', agentMark)
    set({ agentMark })
  },

  setAppIcon: (appIcon) => {
    localStorage.setItem('clave-app-icon', appIcon)
    set({ appIcon })
    window.electronAPI?.setAppIcon(appIcon)
  },

  setTmuxMode: (tmuxMode) => {
    localStorage.setItem('clave-tmux-mode', String(tmuxMode))
    set({ tmuxMode })
    // Persist to the main process too: pty:spawn reads this as the default.
    window.electronAPI?.preferencesSet('tmuxMode', tmuxMode)
  },

  setMessageTrailEnabled: (messageTrailEnabled) => {
    localStorage.setItem('clave-message-trail', String(messageTrailEnabled))
    set({ messageTrailEnabled })
  },

  updateSessionAlive: (id, alive) => {
    if (alive) preservePendingSession(id)
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, alive, ...(!alive && { activityStatus: 'ended' as const }) } : s
      )
    }))

    if (pendingLayout?.failed) settlePendingLayout(pendingLayout, null)
  },

  setSessionRestarting: (id, restarting) => {
    if (restarting) preservePendingSession(id)
    set((state) => ({
      sessions: state.sessions.map((s) => (s.id === id ? { ...s, restarting } : s))
    }))

    if (pendingLayout?.failed) settlePendingLayout(pendingLayout, null)
  },

  applySessionRestart: (id, patch) => {
    preservePendingSession(id)
    // The window closes the report itself at a move (below): its word.
    const moving = useSessionStore.getState().sessions.find((s) => s.id === id)
    if (moving && restartMoves(moving, patch)) heardLive(id, 'limit')
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id
          ? {
              ...s,
              ...patch,
              // The CLI's limit report is the old account's: a restart onto
              // another account, by hand or by the policy, closes it, or the
              // chip reads "Out" on an account with headroom left. So does a
              // move to another provider or to the tab's other view
              // (PRDCT-5399), as the server closes it on the tab's record.
              limitReported: restartMoves(s, patch) ? null : s.limitReported,
              alive: true,
              restarting: false,
              activityStatus: 'idle' as const,
              agentState: undefined,
              promptWaiting: null,
              restartEpoch: (s.restartEpoch ?? 0) + 1,
              spawnedAt: Date.now()
            }
          : s
      )
    }))

    if (pendingLayout?.failed) settlePendingLayout(pendingLayout, null)
  },

  setSessionModel: (id, model) =>
    set((state) =>
      state.sessions.some((s) => s.id === id && s.model !== model)
        ? { sessions: state.sessions.map((s) => (s.id === id ? { ...s, model } : s)) }
        : state
    ),

  setSessionConnectionLeft: (id, provider) =>
    set((state) =>
      state.sessions.some((s) => s.id === id && (s.connectionLeftFor ?? null) !== provider)
        ? {
            sessions: state.sessions.map((s) => {
              if (s.id !== id) return s
              const next = { ...s }
              if (provider === null) delete next.connectionLeftFor
              else next.connectionLeftFor = provider
              return next
            })
          }
        : state
    ),

  setAccountPinned: (id, pinned) =>
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id
          ? { ...s, accountPinned: pinned, ...(pinned ? { accountProposal: null } : {}) }
          : s
      )
    })),

  // The proposal is taken down with the pin and raised again by the policy
  // without the model rung, the same way the account pin does.
  setModelPinned: (id, pinned) =>
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id
          ? { ...s, modelPinned: pinned, ...(pinned ? { accountProposal: null } : {}) }
          : s
      )
    })),

  setAccountSwitchMode: (id, mode) =>
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, accountSwitchMode: mode ?? undefined } : s
      )
    })),

  setAccountProposal: (id, proposal) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === id)
      if (!session) return state
      const held = session.accountProposal ?? null
      const same =
        held === proposal ||
        (held !== null &&
          proposal !== null &&
          held.reason === proposal.reason &&
          ladderKey(held.rungs) === ladderKey(proposal.rungs) &&
          held.rungs.every((rung, i) => rung.label === proposal.rungs[i]?.label))
      if (same) return state
      return {
        sessions: state.sessions.map((s) => (s.id === id ? { ...s, accountProposal: proposal } : s))
      }
    }),

  setAccountProposalDismissed: (id, ladder) =>
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, accountProposalDismissed: ladder } : s
      )
    })),

  setLimitReported: (id, report) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === id)
      if (!session) return state
      heardLive(id, 'limit')
      if (sameReport(session.limitReported ?? null, report)) return state
      return {
        sessions: state.sessions.map((s) => (s.id === id ? { ...s, limitReported: report } : s))
      }
    }),

  setSessionActivity: (id, status) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === id)
      if (!session || session.activityStatus === status) return state
      return {
        sessions: state.sessions.map((s) => (s.id === id ? { ...s, activityStatus: status } : s))
      }
    }),

  setAgentState: (id, agentState) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === id)
      if (!session || session.agentState === agentState) return state
      // A turn that comes to rest while its tab is out of view leaves something
      // to read — for every transport, since this is the one place a state lands.
      const unread =
        finishesTurn(session.agentState, agentState) && !state.selectedSessionIds.includes(id)
      return {
        sessions: state.sessions.map((s) =>
          s.id === id ? { ...s, agentState, ...(unread ? { hasUnseenActivity: true } : {}) } : s
        )
      }
    }),

  setBackgroundTaskCount: (id, count, agents = 0) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === id)
      if (
        !session ||
        ((session.backgroundTasks ?? 0) === count && (session.backgroundAgents ?? 0) === agents)
      )
        return state
      return {
        sessions: state.sessions.map((s) =>
          s.id === id
            ? { ...s, backgroundTasks: count || undefined, backgroundAgents: agents || undefined }
            : s
        )
      }
    }),

  setSessionPromptWaiting: (id, promptType) =>
    set((state) => {
      // Called on every PTY data chunk; bail when unchanged so we don't allocate
      // a new sessions array (and re-render every subscriber) tens of times/sec.
      const session = state.sessions.find((s) => s.id === id)
      if (!session || session.promptWaiting === promptType) return state
      return {
        sessions: state.sessions.map((s) => (s.id === id ? { ...s, promptWaiting: promptType } : s))
      }
    }),

  setSessionDetectedUrl: (id, url) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === id)
      if (!session) return state
      // Skip if URL unchanged AND already running (avoid unnecessary re-renders)
      if (session.detectedUrl === url && (!url || session.serverStatus === 'running')) return state

      // Auto-launch localhost if the session's terminal config has the flag
      if (url && window.electronAPI?.openExternal) {
        const group = state.groups.find((g) => g.terminals.some((t) => t.sessionId === id))
        const terminal = group?.terminals.find((t) => t.sessionId === id)
        if (terminal?.autoLaunchLocalhost) {
          window.electronAPI.openExternal(url)
        }
      }

      return {
        sessions: state.sessions.map((s) =>
          s.id === id
            ? { ...s, detectedUrl: url, serverStatus: url ? 'running' : s.serverStatus }
            : s
        )
      }
    }),

  setSessionServerStatus: (id, status) =>
    set((state) => ({
      sessions: state.sessions.map((s) => (s.id === id ? { ...s, serverStatus: status } : s))
    })),

  setSessionServerCommand: (id, command) =>
    set((state) => ({
      sessions: state.sessions.map((s) => (s.id === id ? { ...s, serverCommand: command } : s))
    })),

  setSessionUnseenActivity: (id, unseen) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === id)
      if (!session || session.hasUnseenActivity === unseen) return state
      return {
        sessions: state.sessions.map((s) => (s.id === id ? { ...s, hasUnseenActivity: unseen } : s))
      }
    }),

  setSessionInjectedFrom: (id, from) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === id)
      if (!session || (session.injectedFrom ?? null) === from) return state
      return {
        sessions: state.sessions.map((s) => (s.id === id ? { ...s, injectedFrom: from } : s))
      }
    }),

  applyServedRename: (id, name) =>
    set((state) => {
      if (!state.sessions.some((s) => s.id === id)) {
        // Not in this window yet: kept for the moment it joins (PRDCT-5678),
        // an empty name being no name to keep.
        if (name.trim()) keepEarlyFact(id, { name: name.trim() })
        return state
      }
      return {
        sessions: state.sessions.map((s) =>
          s.id === id ? { ...s, name: name.trim() || s.folderName, userRenamed: true } : s
        )
      }
    }),

  applyServedOpener: (id, openedBy) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === id)
      if (!session) {
        // Not in this window yet: kept for the moment it joins, as a rename is.
        keepEarlyFact(id, { openedBy })
        return state
      }
      if ((session.openedBy ?? null) === openedBy) return state
      return {
        sessions: state.sessions.map((s) =>
          s.id === id ? { ...s, openedBy: openedBy ?? undefined } : s
        )
      }
    }),

  applyServedPage: (id, view) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === id)
      if (!session) return state
      const previous = session.view?.serverSessionId
      const gone = previous && previous !== view?.serverSessionId ? previous : null
      return {
        sessions: state.sessions
          .filter((s) => s.id !== gone)
          .map((s) => (s.id === id ? { ...s, view } : s)),
        ...(view === null && state.activeSessionViewId === id ? { activeSessionViewId: null } : {})
      }
    }),

  applyServedWork: (id, work) =>
    set((state) => {
      if (!state.sessions.some((s) => s.id === id)) {
        // Not in this window yet: kept for the moment it joins (PRDCT-5000).
        keepEarlyFact(id, { work })
        return state
      }
      heardLive(id, 'work')
      return {
        sessions: state.sessions.map((s) => (s.id === id ? { ...s, work: work ?? undefined } : s))
      }
    }),

  applyServedProjects: (id, projects) =>
    set((state) => {
      if (!state.sessions.some((s) => s.id === id)) {
        // Not in this window yet: kept for the moment it joins, as work is.
        keepEarlyFact(id, { projects })
        return state
      }
      heardLive(id, 'projects')
      return {
        sessions: state.sessions.map((s) =>
          s.id === id ? { ...s, projects: projects ?? undefined } : s
        )
      }
    }),

  expandedNests: {},

  toggleNest: (id) =>
    set((state) => {
      const expandedNests = { ...state.expandedNests }
      if (expandedNests[id]) delete expandedNests[id]
      else expandedNests[id] = true
      return { expandedNests }
    }),

  setNestExpanded: (id, open) =>
    set((state) => {
      if (!!state.expandedNests[id] === open) return state
      const expandedNests = { ...state.expandedNests }
      if (open) expandedNests[id] = true
      else delete expandedNests[id]
      return { expandedNests }
    }),

  nestSession: async (id, underId) => {
    const state = useSessionStore.getState()
    const subject = state.sessions.find((s) => s.id === id)
    const target = state.sessions.find((s) => s.id === underId)
    if (!subject || !target) return { ok: false, error: 'That tab is gone' }
    if (subject.sessionType !== 'local' || target.sessionType !== 'local')
      return { ok: false, error: 'Only a tab of a Clave machine can be nested, under another' }
    if (ownerOf(id) !== ownerOf(underId))
      return {
        ok: false,
        error:
          'The two tabs are on different machines: a tab is nested under a tab of its own machine'
      }
    const records = nestRecordsOf(state)
    const refusal = nestRefusal(records, id, underId)
    if (refusal) return { ok: false, error: refusal }

    const previous = subject.spawnedBy
    // Already nested under that tab: nothing to move, to undo or to tell.
    if (previous === underId) return { ok: true }
    const before = { groups: state.groups, displayOrder: state.displayOrder }
    let snapshot: SidebarSnapshot | null = null
    set((current) => {
      snapshot = snapshotSidebar(current, [[id, previous]])
      // The row and every tab nested under it land right after the new
      // parent, inside the parent's group when it has one. A null answer
      // means the layout already is so.
      const moved = moveLayoutItems(
        { groups: current.groups, displayOrder: getDisplayOrder(current) },
        [id, ...nestedUnder(records, id)],
        underId,
        'after'
      )
      const sessions = current.sessions.map((s) => (s.id === id ? { ...s, spawnedBy: underId } : s))
      const root = presentedRootOf(sessions, underId)
      return {
        ...(moved ? { groups: moved.groups, displayOrder: moved.displayOrder } : {}),
        sessions,
        expandedNests: { ...current.expandedNests, [root]: true },
        sidebarUndoStack: pushSidebarSnapshot(current.sidebarUndoStack, snapshot),
        nestNotice: null
      }
    })
    const after = useSessionStore.getState()
    try {
      await nestApi.nest(id, underId)
      return { ok: true }
    } catch (err) {
      const failure = nestFailureOf(err)
      revertNest(id, previous, before, after, snapshot)
      console.error('[clave] nesting refused:', failure.message)
      set({ nestNotice: { id, message: failure.says } })
      return { ok: false, error: failure.message }
    }
  },

  detachSession: async (id, move) => {
    const state = useSessionStore.getState()
    const subject = state.sessions.find((s) => s.id === id)
    if (!subject) return { ok: false, error: 'That tab is gone' }
    const previous = subject.spawnedBy
    // A tab that stands alone, with nowhere to go: nothing to do.
    if (previous === undefined && !move) return { ok: true }
    const records = nestRecordsOf(state)
    const before = { groups: state.groups, displayOrder: state.displayOrder }
    let snapshot: SidebarSnapshot | null = null
    set((current) => {
      snapshot = snapshotSidebar(current, [[id, previous]])
      const moved = move
        ? moveLayoutItems(
            { groups: current.groups, displayOrder: getDisplayOrder(current) },
            [id, ...nestedUnder(records, id)],
            move.targetId,
            move.position
          )
        : null
      return {
        ...(moved ? { groups: moved.groups, displayOrder: moved.displayOrder } : {}),
        sessions: current.sessions.map((s) => (s.id === id ? { ...s, spawnedBy: undefined } : s)),
        sidebarUndoStack: pushSidebarSnapshot(current.sidebarUndoStack, snapshot),
        nestNotice: null
      }
    })
    const after = useSessionStore.getState()
    try {
      await nestApi.nest(id, null)
      return { ok: true }
    } catch (err) {
      const failure = nestFailureOf(err)
      revertNest(id, previous, before, after, snapshot)
      console.error('[clave] nesting refused:', failure.message)
      set({ nestNotice: { id, message: failure.says } })
      return { ok: false, error: failure.message }
    }
  },

  nestNotice: null,

  clearNestNotice: () => set((state) => (state.nestNotice ? { nestNotice: null } : state)),

  applyServedNest: (id, under) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === id)
      if (!session) {
        // Not in this window yet: kept for the moment it joins (PRDCT-5000).
        keepEarlyFact(id, { under })
        return state
      }
      if ((session.spawnedBy ?? null) === under) return state
      return {
        sessions: state.sessions.map((s) =>
          s.id === id ? { ...s, spawnedBy: under ?? undefined } : s
        )
      }
    }),

  renameSession: (id, name) => {
    const session = useSessionStore.getState().sessions.find((s) => s.id === id)
    if (!session) return
    const next = name.trim() || session.folderName
    persistSessionName(id, next, session.folderName, true)
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, name: next, userRenamed: true } : s
      )
    }))
  },

  autoRenameSession: (id, name) => {
    const session = useSessionStore.getState().sessions.find((s) => s.id === id)
    if (!session || session.userRenamed) return
    const next = name.trim() || session.name
    // An automatic title never sends a reset (PRDCT-5678): « no name » with
    // `userRenamed: false` is what a person's reset sends, and the record
    // would clear a name a rename or a handover gave, which this window may
    // not have heard of yet. The folder's name is shown, nothing is kept.
    if (next !== session.folderName) persistSessionName(id, next, session.folderName, false)
    set((state) => ({
      sessions: state.sessions.map((s) => (s.id === id ? { ...s, name: next } : s))
    }))
  },

  resetSessionName: (id) => {
    const session = useSessionStore.getState().sessions.find((s) => s.id === id)
    if (session) persistSessionName(id, session.folderName, session.folderName, false)
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, name: s.folderName, userRenamed: false } : s
      )
    }))
  },

  setSessionPlanFile: (id, path) =>
    set((state) => ({
      sessions: state.sessions.map((s) => (s.id === id ? { ...s, planFilePath: path } : s))
    })),

  setSearchQuery: (query) => set({ searchQuery: query }),

  toggleClaudeMode: () => set((state) => ({ claudeMode: !state.claudeMode })),

  toggleAntigravityMode: () => set((state) => ({ antigravityMode: !state.antigravityMode })),

  toggleCodexMode: () => set((state) => ({ codexMode: !state.codexMode })),

  toggleClaudeAgentsMode: () => set((state) => ({ claudeAgentsMode: !state.claudeAgentsMode })),

  toggleDangerousMode: () => set((state) => ({ dangerousMode: !state.dangerousMode })),

  toggleFilePalette: () => set((state) => ({ filePaletteOpen: !state.filePaletteOpen })),

  setFilePaletteOpen: (open) => set({ filePaletteOpen: open }),

  toggleFileTree: () => set((state) => ({ fileTreeOpen: !state.fileTreeOpen })),

  setFileTreeWidth: (width) => set({ fileTreeWidth: Math.max(180, Math.min(400, width)) }),

  setFileTreeWidthOverride: (width) => set({ fileTreeWidthOverride: width }),

  setActiveView: (view) => set({ activeView: view }),

  setSettingsSection: (section) => set({ settingsSection: section }),

  openSettings: (section) =>
    set((state) => ({
      activeView: 'settings',
      settingsSection: section ?? state.settingsSection
    })),

  setExtensionsSection: (section) => set({ extensionsSection: section }),

  openExtensions: (section) =>
    set((state) => ({
      activeView: 'extensions',
      extensionsSection: section ?? state.extensionsSection
    })),

  setSidePanelTab: (tab) => set({ sidePanelTab: tab }),

  setGitViewMode: (mode) => {
    localStorage.setItem('clave-git-view-mode', mode)
    set({ gitViewMode: mode })
  },

  setGitPanelMode: (mode) => set({ gitPanelMode: mode }),

  setGitShowCommitBar: (show) => {
    localStorage.setItem('clave-git-commit-bar', show ? 'show' : 'hide')
    set({ gitShowCommitBar: show })
  },

  setGitLivePollLimit: (limit) => {
    const clamped = Math.max(1, Math.round(limit))
    localStorage.setItem('clave-git-live-poll-limit', String(clamped))
    set({ gitLivePollLimit: clamped })
  },

  setGitLivePollAlways: (always) => {
    localStorage.setItem('clave-git-live-poll-always', String(always))
    set({ gitLivePollAlways: always })
  },

  setDefaultPanelRoot: (root) => {
    localStorage.setItem('clave-panel-root-default', root)
    set({ defaultPanelRoot: root })
  },

  openJourneyPanel: (cwd, repoName) =>
    set({
      journeyPanel: { cwd, repoName },
      diffPreview: null,
      previewFile: null,
      previewCwd: null,
      previewSource: null,
      previewLocationId: null
    }),

  closeJourneyPanel: () => set({ journeyPanel: null, diffPreview: null }),

  setCommitMessage: (cwd, message) =>
    set((state) => ({
      commitMessages: { ...state.commitMessages, [cwd]: message }
    })),

  setGeneratingCommit: (cwd, generating) =>
    set((state) => {
      const next = new Set(state.generatingCommitCwds)
      if (generating) next.add(cwd)
      else next.delete(cwd)
      return { generatingCommitCwds: next }
    }),

  setPreviewFile: (path, source, cwd, locationId) =>
    set((state) => ({
      previewFile: path,
      previewCwd: cwd ?? null,
      previewSource: source ?? null,
      previewLocationId: locationId ?? null,
      diffPreview: path ? null : state.diffPreview
    })),

  setDiffPreview: (preview, opts) =>
    set({
      diffPreview: preview,
      ...(preview
        ? { previewFile: null, previewCwd: null, previewSource: null, previewLocationId: null }
        : {}),
      ...(preview && !opts?.fromJourney ? { journeyPanel: null } : {})
    }),

  triggerGitRefresh: () => set((state) => ({ gitRefreshTrigger: state.gitRefreshTrigger + 1 })),

  triggerCollapseAll: () =>
    set((state) => ({
      collapseAllTrigger: state.collapseAllTrigger + 1,
      // Collapse-all empties the shared set as well as bumping the trigger.
      // The trigger alone told each tree to fold its own state; with one set
      // behind both, the set IS the state, and a tree that re-derived from a
      // stale set would unfold again on the next render.
      panelExpandedDirs: {}
    })),

  setPanelDirExpanded: (basePath, relPath, expanded, segments = 1) =>
    set((state) => ({
      panelExpandedDirs: {
        ...state.panelExpandedDirs,
        [basePath]: withDirToggled(
          state.panelExpandedDirs[basePath] ?? new Set<string>(),
          relPath,
          expanded,
          segments
        )
      }
    })),

  setPanelExpandedDirs: (basePath, dirs) =>
    set((state) => ({
      panelExpandedDirs: { ...state.panelExpandedDirs, [basePath]: dirs }
    })),

  addFileTab: (tab) =>
    set((state) => {
      const activeWorkspaceId = useWorkspaceStore.getState().activeWorkspaceId
      tab = {
        ...tab,
        workspaceId: tab.workspaceId ?? activeWorkspaceId ?? undefined
      }
      const key = fileTabDedupKey(tab)
      const existing = state.fileTabs.find(
        (f) => f.workspaceId === tab.workspaceId && fileTabDedupKey(f) === key
      )
      // A background caller may create or retarget its own viewer without
      // taking the selection away from the workspace the person is using.
      const selection = inActiveWorkspace(tab, activeWorkspaceId)
        ? {
            selectedSessionIds: [existing?.id ?? tab.id],
            focusedSessionId: existing?.id ?? tab.id,
            activeView: 'terminals' as ActiveView,
            activeGroupViewId: null,
            activeSessionViewId: null
          }
        : {}
      if (existing) {
        return {
          // A re-open with an explicit view mode retargets the existing tab.
          ...(tab.view && tab.view !== existing.view
            ? {
                fileTabs: state.fileTabs.map((f) =>
                  f.id === existing.id ? { ...f, view: tab.view } : f
                )
              }
            : {}),
          ...selection
        }
      }
      return {
        fileTabs: [...state.fileTabs, tab],
        displayOrder: [...getDisplayOrder(state), tab.id],
        ...selection
      }
    }),

  removeFileTab: (id) =>
    set((state) => {
      const fileTabs = state.fileTabs.filter((f) => f.id !== id)
      const selectedSessionIds = state.selectedSessionIds.filter((sid) => sid !== id)
      const displayOrder = getDisplayOrder(state).filter((did) => did !== id)
      const groups = state.groups.map((g) => ({
        ...g,
        sessionIds: g.sessionIds.filter((sid) => sid !== id)
      }))

      let focusedSessionId = state.focusedSessionId
      if (focusedSessionId === id) {
        focusedSessionId =
          selectedSessionIds[0] ?? state.sessions[state.sessions.length - 1]?.id ?? null
      }
      if (selectedSessionIds.length === 0 && state.sessions.length > 0) {
        const lastId = state.sessions[state.sessions.length - 1].id
        return {
          fileTabs,
          selectedSessionIds: [lastId],
          focusedSessionId: lastId,
          groups,
          displayOrder
        }
      }

      return { fileTabs, selectedSessionIds, focusedSessionId, groups, displayOrder }
    }),

  renameFileTab: (id, name) =>
    set((state) => ({
      fileTabs: state.fileTabs.map((f) =>
        f.id === id ? { ...f, name: name.trim() || f.filePath.split(/[\\/]/).pop() || 'file' } : f
      )
    })),

  setFileTabDiffStaged: (id, staged) =>
    set((state) => ({
      fileTabs: state.fileTabs.map((f) =>
        f.id === id && f.diff ? { ...f, diff: { ...f.diff, staged } } : f
      )
    })),

  setClaudeSessionId: (id, claudeSessionId) =>
    set((state) => ({
      sessions: state.sessions.map((s) => (s.id === id ? { ...s, claudeSessionId } : s))
    })),

  addAgentSession: (agent, locationId) =>
    set((state) => {
      const sessionId = `agent-${locationId}-${agent.id}`
      if (state.sessions.some((s) => s.id === sessionId)) return {}
      const session: Session = {
        id: sessionId,
        cwd: agent.cwd ?? '',
        folderName: agent.name,
        name: agent.name,
        alive: agent.status !== 'offline',
        activityStatus:
          agent.status === 'busy' ? 'active' : agent.status === 'offline' ? 'ended' : 'idle',
        promptWaiting: null,
        claudeMode: false,
        antigravityMode: false,
        codexMode: false,
        claudeAgentsMode: false,
        dangerousMode: false,
        claudeSessionId: null,
        locationId,
        sessionType: 'agent',
        agentId: agent.id,
        detectedUrl: null,
        serverStatus: null,
        serverCommand: null,
        hasUnseenActivity: false,
        userRenamed: false,
        planFilePath: null
      }
      return {
        sessions: [...state.sessions, session],
        displayOrder: [...getDisplayOrder(state), sessionId]
      }
    }),

  removeAgentSessions: (locationId) =>
    set((state) => {
      const agentSessionIds = new Set(
        state.sessions
          .filter((s) => s.sessionType === 'agent' && s.locationId === locationId)
          .map((s) => s.id)
      )
      if (agentSessionIds.size === 0) return {}
      return {
        sessions: state.sessions.filter((s) => !agentSessionIds.has(s.id)),
        displayOrder: getDisplayOrder(state).filter((id) => !agentSessionIds.has(id)),
        selectedSessionIds: state.selectedSessionIds.filter((id) => !agentSessionIds.has(id)),
        focusedSessionId: agentSessionIds.has(state.focusedSessionId ?? '')
          ? null
          : state.focusedSessionId
      }
    }),

  updateAgentSessionStatus: (agentId, locationId, status) =>
    set((state) => {
      const sessionId = `agent-${locationId}-${agentId}`
      const alive = status !== 'offline'
      const activityStatus: import('./session-types').ActivityStatus =
        status === 'busy' ? 'active' : status === 'offline' ? 'ended' : 'idle'
      return {
        sessions: state.sessions.map((s) =>
          s.id === sessionId ? { ...s, alive, activityStatus } : s
        )
      }
    }),

  isAgentInSidebar: (agentId, locationId) => {
    const state = useSessionStore.getState()
    return state.sessions.some((s) => s.id === `agent-${locationId}-${agentId}`)
  },

  hideAgentSession: (sessionId) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === sessionId)
      if (!session?.agentId || !session.locationId) return {}
      const compositeId = `${session.locationId}-${session.agentId}`
      const newHidden = new Set(state.hiddenAgentIds)
      newHidden.add(compositeId)
      localStorage.setItem('clave-hidden-agent-ids', JSON.stringify([...newHidden]))
      return {
        hiddenAgentIds: newHidden,
        sessions: state.sessions.filter((s) => s.id !== sessionId),
        displayOrder: getDisplayOrder(state).filter((id) => id !== sessionId),
        selectedSessionIds: state.selectedSessionIds.filter((id) => id !== sessionId),
        focusedSessionId: state.focusedSessionId === sessionId ? null : state.focusedSessionId
      }
    })
}))

// Persist groups + sidebar ordering (via the main process) whenever either
// changes, so they survive an app restart. Sessions come back via tmux
// adoption; the saved layout is read on launch to rebuild the groups around the
// re-adopted sessions. Disabled until `enableSidebarPersistence()` runs so the
// empty initial state can't clobber the saved file before it's loaded.
useSessionStore.subscribe((state) => {
  if (pendingLayout) {
    for (const [id, candidate] of pendingLayout.sessions) {
      const session = state.sessions.find((s) => s.id === id)
      if (
        session &&
        (sessionIdentity(session) !== candidate.identity ||
          placementOf(state, id) !== candidate.placement)
      )
        candidate.keep = true
    }
  }
  if (!sidebarPersistEnabled) return
  if (state.groups !== lastPersistedGroups || state.displayOrder !== lastPersistedOrder) {
    persistSidebarLayout(state)
  }
})

declare global {
  interface Window {
    /**
     * E2E seam (PRDCT-4256): the session store, so a spec can read what the
     * sidebar judges a session by (its `model` after a switch from the chip)
     * instead of inferring it from a rendering. Gated on the test flag, so
     * this handle does not exist in a user's app.
     */
    __claveSessionStoreForTests?: typeof useSessionStore
  }
}

if (typeof window !== 'undefined' && window.__claveTestMode) {
  window.__claveSessionStoreForTests = useSessionStore
}
