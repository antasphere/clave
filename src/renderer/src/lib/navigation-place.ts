import {
  inActiveWorkspace,
  isFileTabId,
  useSessionStore,
  type ExtensionsSection,
  type SettingsSection
} from '../store/session-store'
import { findWorkspace, useWorkspaceStore } from '../store/workspace-store'
import { isShown, panelOf, useArtefactStore, type PanelFront } from '../store/artefact-store'
import { useLinkedDocumentStore } from '../store/linked-document-store'
import { pluginPanels, usePluginUIStore } from '../components/plugins/plugin-ui-store'
import type { PluginRecord } from '../../../main/plugins/plugin-store'
import type { LinkedDocument } from '../../../shared/linked-documents'
import { setActiveWorkspace } from './workspace-actions'
import { getRegisteredTerminal } from './terminal-registry'
import { EXTENSIONS_SECTION_LABELS, SETTINGS_SECTION_LABELS } from './view-sections'
import { besideAction, type BesideCard, type Place, type PlacePlugin } from './navigation-history'

/**
 * A place read off the stores and put back on them (PRDCT-5155): the
 * adapters between the pure history (`navigation-history.ts`) and the
 * window. What a place holds is decided here the way the content column
 * decides what it draws, so the history steps through what the person saw.
 */

type SessionState = ReturnType<typeof useSessionStore.getState>

/**
 * Whether a tab of a place is still there for it: the session or the file tab exists, and
 * the sidebar and the grid show it in the place's workspace (`inActiveWorkspace`, the rule
 * they use). A tab moved since into a group of another workspace is no longer this place's:
 * going back never draws it in a workspace where it has no row.
 */
export function tabOfPlace(
  s: Pick<SessionState, 'sessions' | 'fileTabs'>,
  id: string,
  workspaceId: string | null
): boolean {
  const tab = s.sessions.find((x) => x.id === id) ?? s.fileTabs.find((f) => f.id === id)
  return tab !== undefined && inActiveWorkspace(tab, workspaceId)
}

const groupHasView = (s: SessionState, id: string): boolean =>
  s.groups.some((group) => group.id === id && !!group.view)

const isSettingsSection = (section: string | null): section is SettingsSection =>
  section !== null && Object.hasOwn(SETTINGS_SECTION_LABELS, section)

const isExtensionsSection = (section: string | null): section is ExtensionsSection =>
  section !== null && Object.hasOwn(EXTENSIONS_SECTION_LABELS, section)

/** A plugin is running when it is switched on and active, as the plugin hosts judge it
 *  (`pluginPanels` in plugin-ui-store); a main panel also needs its panel registered. */
function pluginRunning(plugin: PlacePlugin, records: PluginRecord[]): boolean {
  if (plugin.kind === 'panel') {
    return pluginPanels(records, 'main').some(
      (entry) => entry.pluginId === plugin.pluginId && entry.panelId === plugin.panelId
    )
  }
  return records.some(
    (record) =>
      record.id === plugin.page.pluginId &&
      record.enabled &&
      record.status === 'active' &&
      !!record.manifest
  )
}

/** The plugin page or main panel covering the content column, as `PluginMainPanel` draws it:
 *  a page whenever one is open, a main panel only while its plugin runs. */
function coveringPlugin(): PlacePlugin | null {
  const { page, mainPanel, records } = usePluginUIStore.getState()
  if (page) return { kind: 'page', page }
  if (!mainPanel) return null
  const panel: PlacePlugin = {
    kind: 'panel',
    pluginId: mainPanel.pluginId,
    panelId: mainPanel.panelId
  }
  return pluginRunning(panel, records) ? panel : null
}

/** Which of a tab's page and its artefact the slot beside it shows, as TerminalGrid asks
 *  it (`panelOf`, PRDCT-6508), and the tab's page address. */
function panelBeside(sessionId: string): { panel: PanelFront | null; page: string | null } {
  const { artefacts, hidden, pageHidden, front } = useArtefactStore.getState()
  const artefact = artefacts[sessionId]
  const page =
    useSessionStore.getState().sessions.find((s) => s.id === sessionId)?.view?.url ?? null
  const panel = panelOf({
    page,
    artefact: !!artefact,
    artefactShown: !!artefact && isShown(artefact, hidden),
    pageHidden: pageHidden[sessionId],
    front: front[sessionId]
  })
  return { panel, page }
}

/** What the pane draws beside a session shown alone, in TerminalGrid's order: its visible
 *  linked document first, else the one of its artefact and its page the slot shows, else
 *  nothing. */
function cardBeside(sessionId: string): BesideCard | null {
  const doc = useLinkedDocumentStore
    .getState()
    .documents.find((d) => d.sessionId === sessionId && !d.hidden)
  if (doc) return { kind: 'document', id: doc.id }
  const { panel, page } = panelBeside(sessionId)
  if (panel === 'page' && page !== null) return { kind: 'page', id: page }
  const artefact = useArtefactStore.getState().artefacts[sessionId]
  if (panel === 'artefact' && artefact) {
    return { kind: 'artefact', id: artefact.target, openedAt: artefact.openedAt }
  }
  return null
}

/** The place on screen now. */
export function readPlace(): Place {
  const s = useSessionStore.getState()
  const workspaceId = useWorkspaceStore.getState().activeWorkspaceId
  const view = s.activeView
  // Re-validated as TerminalGrid does: a stale id (the group gone, the view detached, the
  // workspace switched) draws the mosaic, so it is no part of the place.
  const groupView =
    s.activeGroupViewId !== null &&
    s.groups.some(
      (g) => g.id === s.activeGroupViewId && g.view && inActiveWorkspace(g, workspaceId)
    )
      ? s.activeGroupViewId
      : null
  const plugin = coveringPlugin()
  const tabs = [...s.selectedSessionIds]
  // A card shows beside a tab shown alone in the uncovered mosaic, never beside the tiles
  // of a mosaic of several (`alone` in TerminalGrid). A file tab never has one.
  const alone = view === 'terminals' && plugin === null && groupView === null && tabs.length === 1
  return {
    workspaceId,
    view,
    section:
      view === 'settings' ? s.settingsSection : view === 'extensions' ? s.extensionsSection : null,
    tabs,
    focused: s.focusedSessionId,
    groupView,
    plugin,
    beside: !alone ? null : isFileTabId(tabs[0]) ? {} : { [tabs[0]]: cardBeside(tabs[0]) }
  }
}

/**
 * The place as going to it would show it now: its tabs that are gone (`tabOfPlace`) left
 * out, the focus on a tab still there, and, when one tab is left alone in the uncovered
 * mosaic, the card that shows beside it now (the restore leaves a card alone where the place
 * recorded none). A place with all its tabs comes back as it is. Back and Forward compare
 * with it, so a mosaic of B and A, B closed since, is not a step back onto A alone.
 */
export function placeAsShown(p: Place): Place {
  const s = useSessionStore.getState()
  const tabs = p.tabs.filter((id) => tabOfPlace(s, id, p.workspaceId))
  if (tabs.length === p.tabs.length) return p
  const focused = p.focused !== null && tabs.includes(p.focused) ? p.focused : (tabs[0] ?? null)
  const alone =
    p.view === 'terminals' && p.plugin === null && p.groupView === null && tabs.length === 1
  const beside = !alone ? null : isFileTabId(tabs[0]) ? {} : { [tabs[0]]: cardBeside(tabs[0]) }
  return { ...p, tabs, focused, beside }
}

/** Whether going to the place would still show something: its workspace exists, and for the
 *  mosaic, one of its tabs (`tabOfPlace`) or the page over them still does. A plugin that
 *  stopped does not kill a place that has more to show (the restore leaves the page out); a
 *  place that is nothing but a plugin's page lives while the plugin runs. */
export function placeAlive(p: Place): boolean {
  if (p.workspaceId !== null && !findWorkspace(useWorkspaceStore.getState(), p.workspaceId)) {
    return false
  }
  if (p.view !== 'terminals') return true
  const s = useSessionStore.getState()
  if (p.tabs.some((id) => tabOfPlace(s, id, p.workspaceId))) return true
  if (p.groupView !== null && groupHasView(s, p.groupView)) return true
  return p.plugin !== null && pluginRunning(p.plugin, usePluginUIStore.getState().records)
}

/** Put a plugin's page or panel back over the column when its plugin still runs; with none,
 *  or a plugin that stopped, close what covers the column. */
function applyPlugin(plugin: PlacePlugin | null): void {
  const ui = usePluginUIStore.getState()
  if (plugin && pluginRunning(plugin, ui.records)) {
    if (plugin.kind === 'page') ui.openPage(plugin.page)
    else ui.openMainPanel({ pluginId: plugin.pluginId, panelId: plugin.panelId })
    return
  }
  if (ui.page !== null) ui.openPage(null)
  if (ui.mainPanel !== null) ui.openMainPanel(null)
}

/** Put back what showed beside each tab still there. The pane draws one card at a time
 *  (`latest-opened-wins.ts`, left as it is): an artefact put back also hides the session's
 *  visible document here, at once, so the place read right after the restore is the settled
 *  one; a document put back is enough by itself, since the document is what the pane draws
 *  first. A card showing now that the person has not `seen` (an agent opened it while another
 *  place was on screen) is left as it is: no hide, no pick, no document update. */
async function applyBeside(
  beside: Record<string, BesideCard | null>,
  live: readonly string[],
  seen: (card: BesideCard) => boolean
): Promise<void> {
  const documents = useLinkedDocumentStore.getState().documents
  const updates: Array<Promise<LinkedDocument>> = []
  const setDocumentHidden = (id: string, revision: number, hidden: boolean): void => {
    updates.push(window.electronAPI.linkedDocuments.update(id, revision, { hidden }))
  }
  for (const sessionId of live) {
    if (!Object.hasOwn(beside, sessionId)) continue
    const card = beside[sessionId]
    // What shows now, read as `readPlace` reads it: the visible document first, then the
    // one of the artefact and the page the slot shows.
    if (besideAction(card, cardBeside(sessionId), seen) === 'leave') continue
    const visible = documents.filter((d) => d.sessionId === sessionId && !d.hidden)
    if (card === null) {
      // Nothing showed: both the artefact and the page are hidden, whichever is in front,
      // or hiding the one would only uncover the other.
      const { artefacts, hidden, setHidden, hidePage } = useArtefactStore.getState()
      const shown = artefacts[sessionId]
      if (shown && isShown(shown, hidden)) setHidden(sessionId, shown.openedAt)
      const { page } = panelBeside(sessionId)
      if (page !== null) hidePage(sessionId, page)
      for (const doc of visible) setDocumentHidden(doc.id, doc.revision, true)
    } else if (card.kind === 'artefact') {
      const store = useArtefactStore.getState()
      if (!(store.lists[sessionId] ?? []).some((a) => a.target === card.id)) continue
      if (store.artefacts[sessionId]?.target !== card.id) store.pick(sessionId, card.id)
      // Shown again and in front of the tab's page: `setHidden` gives it the front.
      if (panelBeside(sessionId).panel !== 'artefact') {
        useArtefactStore.getState().setHidden(sessionId, null)
      }
      for (const doc of visible) setDocumentHidden(doc.id, doc.revision, true)
    } else if (card.kind === 'page') {
      // The page the tab has now, when it is still the one of the place.
      if (panelBeside(sessionId).page !== card.id) continue
      useArtefactStore.getState().showPage(sessionId)
      for (const doc of visible) setDocumentHidden(doc.id, doc.revision, true)
    } else {
      const doc = documents.find((d) => d.id === card.id && d.sessionId === sessionId)
      if (doc?.hidden) setDocumentHidden(doc.id, doc.revision, false)
    }
  }
  if (updates.length === 0) return
  const answered = new Map<string, LinkedDocument>()
  for (const result of await Promise.allSettled(updates)) {
    if (result.status === 'fulfilled') answered.set(result.value.id, result.value)
    else console.warn('[navigation] a linked document was not changed:', result.reason)
  }
  // What main answered goes into the store at once. The refresh below may be overtaken by
  // one another change started (the pane's own rule hiding the same document), and the
  // store would then lag until that one answers: the place read right after the restore
  // would be the old one, and its late correction a move of its own.
  if (answered.size > 0) {
    useLinkedDocumentStore.setState((state) => ({
      documents: state.documents.map((d) => answered.get(d.id) ?? d)
    }))
  }
  await useLinkedDocumentStore
    .getState()
    .refresh()
    .catch((error) => console.warn('[navigation] the linked documents were not read:', error))
}

/**
 * Show the place again: its workspace first (the switch tells main before anything changes
 * in the window), then its tabs and the one focused, the group's page over them,
 * the view, the plugin covering the column, and what showed beside the tab, unless a card the
 * person has not `seen` shows there now. What is gone is left out; the caller reads back what
 * actually showed. False when the workspace could not be switched to: then nothing changed.
 */
export async function applyPlace(p: Place, seen: (card: BesideCard) => boolean): Promise<boolean> {
  const workspaces = useWorkspaceStore.getState()
  if (
    p.workspaceId !== null &&
    p.workspaceId !== workspaces.activeWorkspaceId &&
    findWorkspace(workspaces, p.workspaceId)
  ) {
    await setActiveWorkspace(p.workspaceId)
    if (useWorkspaceStore.getState().activeWorkspaceId !== p.workspaceId) return false
  }

  // `selectSessions` closes a plugin page and clears the group and tab pages: the steps
  // after it put back what the place had. A tab moved to another workspace is left out.
  const live = p.tabs.filter((id) => tabOfPlace(useSessionStore.getState(), id, p.workspaceId))
  if (live.length > 0) {
    useSessionStore.getState().selectSessions(live)
    useSessionStore
      .getState()
      .setFocusedSession(p.focused !== null && live.includes(p.focused) ? p.focused : live[0])
  }

  const s = useSessionStore.getState()
  if (p.groupView !== null && groupHasView(s, p.groupView)) s.setActiveGroupView(p.groupView)
  // With none of its tabs left, nothing above cleared the page of the place being left.
  else if (s.activeGroupViewId !== null) s.setActiveGroupView(null)

  if (p.view === 'settings') s.openSettings(isSettingsSection(p.section) ? p.section : undefined)
  else if (p.view === 'extensions') {
    s.openExtensions(isExtensionsSection(p.section) ? p.section : undefined)
  } else s.setActiveView(p.view)

  // Before the cards, which wait on main: the column never renders under a page the place
  // did not have. (A place with a card has no plugin: the card shows only uncovered.)
  applyPlugin(p.plugin)

  if (p.beside !== null) await applyBeside(p.beside, live, seen)
  return true
}

/** How long the keyboard waits after a restore: a tab the restore put on screen is inert
 *  until React has drawn it, and the terminal pane waits as long before it focuses. */
const FOCUS_DELAY_MS = 50

/**
 * Give the keyboard to the place shown, where a click on its tab's row sends it: the focused
 * tab's terminal, or for a tab whose pane is a view (a chat tab) its visible composer. Each
 * pane focuses itself only when its tab BECOMES the focused one (a chat view also when its pane
 * comes back on screen), so a restore that kept the focused tab on screen (Back from Settings,
 * a page or a plugin's page to the mosaic under it; from a mosaic to its focused chat tab
 * alone) left the keyboard on the button that moved, and typing reached nothing. A document
 * being edited beside the tab keeps the keyboard, as it does for the pane; a move made
 * meanwhile wins.
 */
export function focusPlace(p: Place): void {
  if (p.view !== 'terminals' || p.plugin || p.groupView || p.focused === null) return
  const id = p.focused
  setTimeout(() => {
    if (useSessionStore.getState().focusedSessionId !== id) return
    if (document.activeElement?.closest('[data-testid="linked-document-panel"]')) return
    const terminal = getRegisteredTerminal(id)
    if (terminal) {
      terminal.focus()
      return
    }
    // Every view of the session stays mounted, one on screen: its composer is the one laid
    // out (as the pane's own search gives the keyboard back, views/registry.tsx).
    const composers = document.querySelectorAll<HTMLTextAreaElement>(
      `.chat-host[data-session-id="${CSS.escape(id)}"] textarea`
    )
    ;[...composers].find((el) => el.offsetParent !== null)?.focus()
  }, FOCUS_DELAY_MS)
}

/**
 * Bring the sidebar row of the place shown into sight, as a click on it would have left it:
 * the focused tab's row (the first tab's when none is focused), or the group's row for a
 * group's page. A row folded away (a collapsed group, a folded nest) is out of sight, so the
 * row standing for it is revealed instead: the nest's root, the group's header. A row
 * already in sight does not move (`block: 'nearest'`); a move made meanwhile wins.
 */
export function revealPlace(p: Place): void {
  const groupId = p.groupView
  const tabId = p.focused ?? p.tabs[0] ?? null
  if (!groupId && !tabId) return
  setTimeout(() => {
    const now = useSessionStore.getState()
    if (groupId ? now.activeGroupViewId !== groupId : now.focusedSessionId !== p.focused) return
    const sidebar = document.querySelector('[data-sidebar-shell]')
    if (!sidebar) return
    const rowOf = (id: string, type: 'session' | 'group'): HTMLElement | null =>
      sidebar.querySelector<HTMLElement>(
        `[data-sidebar-item-type="${type}"][data-sidebar-item-id="${CSS.escape(id)}"]`
      )
    let row = groupId ? rowOf(groupId, 'group') : rowOf(tabId!, 'session')
    if (row?.closest('[data-nest-collapsed="true"]')) {
      const root = row.dataset.sidebarNestedRoot
      row = root ? rowOf(root, 'session') : null
    }
    if (row?.closest('[data-group-collapsed="true"]')) {
      // The group's header is the rail's sibling, not its ancestor: found through the store.
      const id = row.dataset.sidebarItemId!
      const group = now.groups.find((g) => g.sessionIds.includes(id))
      row = group ? rowOf(group.id, 'group') : null
    }
    row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, FOCUS_DELAY_MS)
}

// ── The label of a place, for the lists behind Back and Forward ──

/** What a place is, for its icon in the lists. */
export type PlaceKind =
  | 'tab'
  | 'tabs'
  | 'file'
  | 'group-page'
  | 'plugin'
  | 'settings'
  | 'agents'
  | 'extensions'
  | 'ongoing'
  | 'artefact'
  | 'document'
  | 'page'

const lastSegment = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path

function tabName(s: SessionState, id: string): string | null {
  const session = s.sessions.find((x) => x.id === id)
  if (session) return session.name
  const file = s.fileTabs.find((f) => f.id === id)
  return file ? file.name || lastSegment(file.filePath) : null
}

function pluginTitle(plugin: PlacePlugin): string {
  if (plugin.kind === 'page') return plugin.page.title
  const record = usePluginUIStore.getState().records.find((r) => r.id === plugin.pluginId)
  const panel = record?.manifest?.contributes.panels?.find((x) => x.id === plugin.panelId)
  return panel?.title ?? plugin.panelId
}

function cardTitle(sessionId: string, card: BesideCard): string {
  if (card.kind === 'document') {
    const doc = useLinkedDocumentStore.getState().documents.find((d) => d.id === card.id)
    return doc?.title ?? 'Document'
  }
  if (card.kind === 'page') {
    const session = useSessionStore.getState().sessions.find((s) => s.id === sessionId)
    return session?.view?.title || 'Page'
  }
  const artefact = useArtefactStore.getState().lists[sessionId]?.find((a) => a.target === card.id)
  return artefact?.title ?? lastSegment(card.id)
}

function describePlace(p: Place): { label: string; kind: PlaceKind } {
  // A plugin covers whatever else the column holds, Settings included (AppShell).
  if (p.plugin) return { label: pluginTitle(p.plugin), kind: 'plugin' }
  const s = useSessionStore.getState()
  switch (p.view) {
    case 'settings': {
      const section = isSettingsSection(p.section) ? SETTINGS_SECTION_LABELS[p.section] : null
      return { label: section ? `Settings · ${section}` : 'Settings', kind: 'settings' }
    }
    case 'extensions': {
      const section = isExtensionsSection(p.section) ? EXTENSIONS_SECTION_LABELS[p.section] : null
      return { label: section ? `Extensions · ${section}` : 'Extensions', kind: 'extensions' }
    }
    case 'agents': {
      // The view shows the focused agent tab's conversation: named for its agent.
      const agent =
        p.focused !== null && tabOfPlace(s, p.focused, p.workspaceId)
          ? s.sessions.find((x) => x.id === p.focused && x.sessionType === 'agent')
          : undefined
      return { label: agent ? `Agents · ${agent.name}` : 'Agents', kind: 'agents' }
    }
    case 'ongoing':
      return { label: 'Ongoing', kind: 'ongoing' }
  }
  if (p.groupView !== null) {
    const group = s.groups.find((g) => g.id === p.groupView)
    return { label: group?.name ?? 'Group page', kind: 'group-page' }
  }
  const named = p.tabs.flatMap((id) => {
    const name = tabOfPlace(s, id, p.workspaceId) ? tabName(s, id) : null
    return name === null ? [] : [{ id, name }]
  })
  const lead = named.find((tab) => tab.id === p.focused) ?? named[0]
  if (!lead) return { label: p.tabs.length > 1 ? 'Tabs' : 'Tab', kind: 'tab' }
  if (named.length > 1) return { label: `${lead.name} + ${named.length - 1}`, kind: 'tabs' }
  const card = p.beside?.[lead.id] ?? null
  if (card) return { label: `${lead.name} · ${cardTitle(lead.id, card)}`, kind: card.kind }
  return { label: lead.name, kind: isFileTabId(lead.id) ? 'file' : 'tab' }
}

/** How a place is named in the lists behind Back and Forward, from the stores as they are
 *  now, with the workspace's name when it is not the one on screen. */
export function placeLabel(p: Place): { label: string; kind: PlaceKind } {
  const { label, kind } = describePlace(p)
  const workspaces = useWorkspaceStore.getState()
  if (p.workspaceId === null || p.workspaceId === workspaces.activeWorkspaceId) {
    return { label, kind }
  }
  const name = findWorkspace(workspaces, p.workspaceId)?.name
  return { label: name ? `${label} · ${name}` : label, kind }
}
