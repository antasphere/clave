import { useViewRegistry } from '../../views/store'
import { initLinkedDocuments, useLinkedDocumentStore } from '../../store/linked-document-store'
import { LinkedDocumentPanel } from '../files/LinkedDocumentPanel'
import { ArtefactPanel } from '../files/ArtefactPanel'
import { initArtefacts, isShown, SPLIT_DEFAULT, useArtefactStore } from '../../store/artefact-store'
import { initPresenter } from '../../lib/artefact-presenter'
import { latestOpenedWins, type PaneLook } from './latest-opened-wins'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  useSessionStore,
  getDisplayOrder,
  isFileTabId,
  inActiveWorkspace
} from '../../store/session-store'
import { useWorkspaceStore, workspaceServer } from '../../store/workspace-store'
import { LOCAL_SERVER_ID } from '@clave/contract/fleet'
import { RegisteredSessionView } from '../../views/registry'
import { useViewPaneIds } from '../../views/pane-kind'
import { RemoteTerminalPanel } from '../terminal/RemoteTerminalPanel'
import { TerminalErrorBoundary } from '../terminal/TerminalErrorBoundary'
import { FileViewer } from '../files/FileViewer'
import { DiffViewer } from '../files/DiffViewer'
import { NewSessionButton } from '../session/NewSessionButton'
import { PaneEmpty } from './PaneEmpty'
import { GroupViewPanel } from './GroupViewPanel'
import { PageViewPanel } from './PageViewPanel'
import { isToolbarOwner, pageId, toolbarOwner, usePageStore } from '../../store/page-store'
import { usePinnedStore } from '../../store/pinned-store'
import { SessionViewPanel } from './SessionViewPanel'
import { usePluginMainPanelOpen } from '../plugins/plugin-ui-store'
import { settleOnReveal } from '../../lib/settle-on-reveal'
import { nextKept, sameList, type KeptArtefacts } from '../../lib/kept-artefacts'

/**
 * The ids this pane has shown at least once, in order of first appearance.
 *
 * A web view is kept MOUNTED after you look away so its page survives — the
 * scroll offset and the in-page state of a rendered page live in a guest
 * process the app does not read back, so the only way to keep them is never to
 * destroy the document. Mounting is still earned by being opened: a view can
 * point at a dev server, and mounting every attached one at boot would fire
 * those requests for panes nobody asked for.
 */
function useEverShown(activeId: string | null, valid: (id: string) => boolean): string[] {
  // State, not a ref: this is derived during render, and a render can be thrown
  // away. Mutating a ref here would keep the id of a pane that was never
  // committed. Zustand's own "derive, don't effect" pattern, as elsewhere in
  // this codebase (see useFileViewMode).
  const [shown, setShown] = useState<string[]>([])
  const next = activeId && !shown.includes(activeId) ? [...shown, activeId] : shown
  // Drop what is no longer real (group deleted, view detached, workspace
  // switched) so a stale pane cannot linger invisibly holding a frame open.
  const live = next.filter(valid)
  if (live.length !== shown.length || live.some((id, i) => id !== shown[i])) setShown(live)
  return live
}

/**
 * The artefacts this pane keeps mounted, the last `limit` shown, most recent
 * first (PRDCT-4474, Romain's amendment of 13 November 2026). An artefact's
 * frame unmounted on a change of tab lost its scroll and its page's state, and
 * loaded again on the way back; the last few now stay mounted, hidden while
 * their session is not on screen. Each still holds its preview on the server
 * it runs on, which is why the count is bounded, and why a session closed,
 * hidden or of another workspace lets its frame go at once.
 */
function useRecentlyShown(
  activeId: string | null,
  valid: (id: string) => boolean,
  limit: number
): string[] {
  // Derived during render, as useEverShown above, for the same reason. The
  // order drawn is the order first shown (kept-artefacts.ts): a frame moved in
  // the page loads again.
  const [state, setState] = useState<KeptArtefacts>({ kept: [], recent: [] })
  const next = nextKept(state, activeId, valid, limit)
  if (!sameList(next.kept, state.kept) || !sameList(next.recent, state.recent)) setState(next)
  return next.kept
}

/** How many artefacts stay mounted while their sessions are not on screen. */
const KEPT_ARTEFACTS = 4

function computeGridLayout(count: number): { cols: number; rows: number } {
  if (count <= 1) return { cols: 1, rows: 1 }
  if (count === 2) return { cols: 2, rows: 1 }
  const cols = Math.ceil(Math.sqrt(count))
  const rows = Math.ceil(count / cols)
  return { cols, rows }
}

/** How an unselected terminal tile hides: a real box over the pane, out of the
 *  grid's flow, pushed past the pane's clipped edge. Never `display: none`;
 *  the comment on the tile loop says why. */
const HIDDEN_TERMINAL_TILE: React.CSSProperties = {
  visibility: 'hidden',
  pointerEvents: 'none',
  position: 'absolute',
  inset: 0,
  transform: 'translateX(-200%)'
}
const HIDDEN_VIEW_TILE: React.CSSProperties = { display: 'none' }

export function TerminalGrid(): React.JSX.Element {
  useViewRegistry()
  const viewPaneIds = useViewPaneIds()
  const linked = useLinkedDocumentStore((s) => s.documents)
  useEffect(() => initLinkedDocuments(), [])
  // PRDCT-4474: a session's artefact takes the same slot as its linked
  // document, one or the other, the latest opened (latest-opened-wins.ts).
  const artefacts = useArtefactStore((s) => s.artefacts)
  const artefactHidden = useArtefactStore((s) => s.hidden)
  const artefactSplit = useArtefactStore((s) => s.split)
  useEffect(() => {
    initArtefacts()
    // PRDCT-4980: an agent's ask to present its deck is this window's when it holds the tab.
    initPresenter()
  }, [])
  const shownArtefacts = useMemo(
    () =>
      new Set(
        Object.values(artefacts)
          .filter((a) => isShown(a, artefactHidden))
          .map((a) => a.sessionId)
      ),
    [artefacts, artefactHidden]
  )
  const lastLook = useRef<PaneLook>({ documents: [], shownArtefacts: new Set() })
  useEffect(() => {
    const next: PaneLook = { documents: linked, shownArtefacts }
    const change = latestOpenedWins(lastLook.current, next)
    lastLook.current = next
    for (const doc of change.hideDocuments)
      void window.electronAPI.linkedDocuments
        .update(doc.id, doc.revision, { hidden: true })
        .catch(console.error)
    for (const sessionId of change.hideArtefacts) {
      const artefact = useArtefactStore.getState().artefacts[sessionId]
      if (artefact) useArtefactStore.getState().setHidden(sessionId, artefact.openedAt)
    }
  }, [linked, shownArtefacts])
  const selectedSessionIds = useSessionStore((s) => s.selectedSessionIds)
  const sessions = useSessionStore((s) => s.sessions)
  // Asked again when a tab arrives, and when a restored tab's process is back
  // (`Session.restoring` cleared, PRDCT-3527): the documents are listed for
  // the sessions the host runs, and a restore places its tabs before that.
  const settledSessions = sessions.reduce((n, s) => n + (s.restoring ? 0 : 1), 0)
  useEffect(() => {
    void useLinkedDocumentStore.getState().refresh().catch(console.error)
  }, [sessions.length, settledSessions])
  const fileTabs = useSessionStore((s) => s.fileTabs)
  const groups = useSessionStore((s) => s.groups)
  const displayOrder = useSessionStore((s) => s.displayOrder)
  const activeGroupViewId = useSessionStore((s) => s.activeGroupViewId)
  const activeSessionViewId = useSessionStore((s) => s.activeSessionViewId)
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  const activeView = useSessionStore((s) => s.activeView)
  const pluginMainPanelOpen = usePluginMainPanelOpen()
  const gridVisible = activeView === 'terminals' && !pluginMainPanelOpen

  // Re-validate the active group view — the id may be stale (group deleted,
  // view detached, workspace switched); a stale id silently falls back to the grid.
  // A page (PRDCT-6246) takes the group-view layer when it is the page the
  // window shows and its owner's layer is up: a live group of the workspace
  // on screen, or that workspace's toolbar (PRDCT-6340).
  const shownPage = usePageStore((s) => s.shown)
  const keptPages = usePageStore((s) => s.kept)
  const pinnedGroups = usePinnedStore((s) => s.pinnedGroups)
  const pageGroup =
    shownPage &&
    shownPage.groupId === activeGroupViewId &&
    // Drawn only from the kept pages: one dropped by `prune` is gone.
    !!keptPages.pages[pageId(shownPage.page.serverId, shownPage.page.key)] &&
    (shownPage.groupId === toolbarOwner(activeWorkspaceId) ||
      (!isToolbarOwner(shownPage.groupId) &&
        groups.some((g) => g.id === shownPage.groupId && inActiveWorkspace(g, activeWorkspaceId))))
      ? shownPage
      : null
  // A kept page lives while some pin still carries a page with its key for
  // its server (its add-on removed, its file or its server's workspace gone
  // drops it). A change of workspace drops none: page-store.ts says why.
  useEffect(() => {
    const carried = new Set(
      pinnedGroups.flatMap((pg) => {
        const serverId = workspaceServer(pg.workspaceId) ?? LOCAL_SERVER_ID
        return (pg.pages ?? []).flatMap((p) => (p.key ? [pageId(serverId, p.key)] : []))
      })
    )
    usePageStore.getState().prune(({ page }) => carried.has(pageId(page.serverId, page.key)))
  }, [pinnedGroups])
  const shownPageId = pageGroup ? pageId(pageGroup.page.serverId, pageGroup.page.key) : null
  const viewGroup =
    (!pageGroup &&
      activeGroupViewId &&
      groups.find(
        (g) => g.id === activeGroupViewId && g.view && inActiveWorkspace(g, activeWorkspaceId)
      )) ||
    null
  /** Something over the mosaic in the group-view layer: a view or a page. */
  const layerUp = Boolean(viewGroup || pageGroup)

  // Same re-validation for a session's view — the id may be stale (session
  // closed, view detached, workspace switched); stale falls back to the grid.
  const viewSession =
    (activeSessionViewId &&
      sessions.find(
        (s) => s.id === activeSessionViewId && s.view && inActiveWorkspace(s, activeWorkspaceId)
      )) ||
    null

  // Every view this pane has opened stays mounted; only the active one is
  // visible. Validity is re-checked on each render against the same conditions
  // that gate the active one, so a pane whose group or session went away, lost
  // its view, or left the workspace is unmounted rather than kept alive hidden.
  const mountedViewGroups = useEverShown(activeGroupViewId, (id) =>
    groups.some((g) => g.id === id && g.view && inActiveWorkspace(g, activeWorkspaceId))
  ).map((id) => groups.find((g) => g.id === id)!)
  const mountedViewSessions = useEverShown(activeSessionViewId, (id) =>
    sessions.some((s) => s.id === id && s.view && inActiveWorkspace(s, activeWorkspaceId))
  ).map((id) => sessions.find((s) => s.id === id)!)

  const orderedSessions = useMemo(() => {
    const order = getDisplayOrder({ sessions, groups, displayOrder })
    const sessionMap = new Map(sessions.map((s) => [s.id, s]))
    const placed = new Set<string>()
    const result: typeof sessions = []
    for (const id of order) {
      const group = groups.find((g) => g.id === id)
      if (group) {
        for (const sid of group.sessionIds) {
          const session = sessionMap.get(sid)
          if (session) {
            result.push(session)
            placed.add(sid)
          }
        }
      } else {
        const session = sessionMap.get(id)
        if (session) {
          result.push(session)
          placed.add(id)
        }
      }
    }
    // Include hidden terminal sessions (not in displayOrder or group.sessionIds)
    for (const s of sessions) {
      if (!placed.has(s.id)) result.push(s)
    }
    return result
  }, [sessions, groups, displayOrder])

  // Separate selected items into sessions, file tabs, and agent sessions
  const agentSessionIds = new Set(
    sessions.filter((s) => s.sessionType === 'agent').map((s) => s.id)
  )
  const selectedFileTabIds = selectedSessionIds.filter(
    (id) =>
      isFileTabId(id) &&
      fileTabs.some((f) => f.id === id && inActiveWorkspace(f, activeWorkspaceId))
  )
  // A dormant chat wakes the first time it is shown, and stays mounted after.
  useEffect(() => {
    const woken = sessions.filter(
      (s) => s.dormant && !s.restoring && selectedSessionIds.includes(s.id)
    )
    if (woken.length === 0) return
    const ids = new Set(woken.map((s) => s.id))
    useSessionStore.setState((state) => ({
      sessions: state.sessions.map((s) => (ids.has(s.id) ? { ...s, dormant: false } : s))
    }))
  }, [sessions, selectedSessionIds])
  const selectedTerminalIds = selectedSessionIds.filter(
    (id) => !isFileTabId(id) && !agentSessionIds.has(id)
  )

  const alone =
    selectedSessionIds.length === 1 && !layerUp && !viewSession ? selectedSessionIds[0] : undefined
  const linkedActive = alone ? linked.find((d) => d.sessionId === alone && !d.hidden) : undefined
  const artefactActive =
    alone && !linkedActive && shownArtefacts.has(alone) ? artefacts[alone] : undefined
  // The share of the pane the session keeps beside its card, and whether one shows.
  const cardSplit = linkedActive
    ? linkedActive.split
    : artefactActive
      ? (artefactSplit[artefactActive.sessionId] ?? SPLIT_DEFAULT)
      : undefined
  const cardActive = cardSplit !== undefined
  const keptArtefacts = useRecentlyShown(
    artefactActive?.sessionId ?? null,
    (id) => {
      const session = sessions.find((s) => s.id === id)
      return (
        !!session &&
        !!artefacts[id] &&
        shownArtefacts.has(id) &&
        inActiveWorkspace(session, activeWorkspaceId)
      )
    },
    KEPT_ARTEFACTS
  )

  // The pages (PRDCT-6246) in the group-view layer, every one kept mounted
  // (PRDCT-6340, page-store `kept`): the one on screen shows, the others hide
  // as the views do, so leaving a page and coming back loads nothing again.
  // Drawn in the order first shown, never reordered: a moved iframe reloads.
  const pagesLayer = keptPages.kept.map((id) => {
    const kept = keptPages.pages[id]
    if (!kept) return null
    const showing = id === shownPageId
    return (
      <div
        key={id}
        className="absolute inset-0"
        style={showing ? undefined : { visibility: 'hidden', pointerEvents: 'none' }}
        aria-hidden={showing ? undefined : true}
        data-kept-page={kept.page.key}
      >
        <PageViewPanel page={kept.page} active={showing} />
      </div>
    )
  })

  // No tab and no file: the pane's empty state. The pages stay mounted in it,
  // in the same place of the tree as below (the third child), so a toolbar
  // page shows in a workspace with no session open, and a kept one lives on
  // when the last tab closes.
  if (sessions.length === 0 && fileTabs.length === 0) {
    return (
      <div className="flex-1 relative overflow-hidden">
        {!pageGroup && (
          <div className="absolute inset-0 flex items-center justify-center overflow-hidden">
            <PaneEmpty kind="none" action={<NewSessionButton />} />
          </div>
        )}
        {/* No group view without a tab. */}
        {null}
        {pagesLayer}
      </div>
    )
  }

  // Don't count agent sessions in the grid layout
  const hasSelection = selectedSessionIds.length > 0
  const visibleCount = selectedTerminalIds.length + selectedFileTabIds.length
  const { cols, rows } = computeGridLayout(visibleCount)

  // A linked document turns the pane into ONE frame: the session fills its left
  // side without a card of its own, and the document is a card inset in the
  // rest (.linked-document-frame / .linked-document-slot) — the conversation
  // and its document read as one surface, not as two windows side by side.
  return (
    <div
      className={
        cardActive
          ? 'flex-1 relative overflow-hidden floating-card linked-document-frame'
          : 'flex-1 relative overflow-hidden'
      }
    >
      {/* Nothing selected: the pane's empty state, over the mosaic that
          stays mounted beneath it. */}
      {!hasSelection && !layerUp && !viewSession && (
        <div className="absolute inset-0 flex items-center justify-center z-10">
          <PaneEmpty kind="select" />
        </div>
      )}

      {/* A group's attached web view replaces the mosaic; the grid below stays
          mounted (hidden) so every terminal keeps running.

          Every view opened this session stays mounted and the inactive ones are
          hidden, for the reason the file tabs below are: unmounting a pane
          destroys its page, and a rendered .html loses its scroll and its
          in-page state with it. `pointerEvents: none` keeps a hidden pane from
          swallowing clicks meant for what is actually on top, and the pane it
          covers is `aria-hidden` so a screen reader is not offered two copies
          of the same page. */}
      {mountedViewGroups.map((g) => (
        <div
          key={g.id}
          className="absolute inset-0"
          style={
            g.id === viewGroup?.id ? undefined : { visibility: 'hidden', pointerEvents: 'none' }
          }
          aria-hidden={g.id === viewGroup?.id ? undefined : true}
        >
          <GroupViewPanel group={g} active={g.id === viewGroup?.id} />
        </div>
      ))}

      {pagesLayer}

      {/* A session's attached web view replaces its terminal the same way;
          the grid below stays mounted (hidden) so the terminal keeps running.
          The two are mutually exclusive: setting either active id clears the
          other (see session-store) — so a session pane is visible only when no
          group view is showing. */}
      {mountedViewSessions.map((s) => (
        <div
          key={s.id}
          className="absolute inset-0"
          style={
            !layerUp && s.id === viewSession?.id
              ? undefined
              : { visibility: 'hidden', pointerEvents: 'none' }
          }
          aria-hidden={!layerUp && s.id === viewSession?.id ? undefined : true}
        >
          <SessionViewPanel session={s} active={!layerUp && s.id === viewSession?.id} />
        </div>
      ))}

      {linked.map((doc) => (
        <div
          key={doc.id}
          className="linked-document-slot"
          style={{
            left: `${doc.split * 100}%`,
            display: linkedActive?.id === doc.id ? undefined : 'none'
          }}
        >
          <div
            className="linked-document-divider"
            role="separator"
            aria-label="Resize linked document"
            aria-orientation="vertical"
            tabIndex={0}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                event.preventDefault()
                void window.electronAPI.linkedDocuments.update(doc.id, doc.revision, {
                  split: Math.max(
                    0.25,
                    Math.min(0.75, doc.split + (event.key === 'ArrowLeft' ? -0.05 : 0.05))
                  )
                })
              }
            }}
            onPointerDown={(event) => {
              event.preventDefault()
              const parent = event.currentTarget.parentElement?.parentElement
              if (!parent) return
              const bounds = parent.getBoundingClientRect()
              const move = (e: PointerEvent): void => {
                void window.electronAPI.linkedDocuments
                  .update(doc.id, doc.revision, {
                    split: Math.max(0.25, Math.min(0.75, (e.clientX - bounds.left) / bounds.width))
                  })
                  .catch(console.error)
              }
              const up = (): void => {
                window.removeEventListener('pointermove', move)
                window.removeEventListener('pointerup', up)
              }
              window.addEventListener('pointermove', move)
              window.addEventListener('pointerup', up)
            }}
          />
          <LinkedDocumentPanel document={doc} />
        </div>
      ))}
      {/* The artefacts of the last sessions shown alone in the pane
          (useRecentlyShown): the one of the session on screen shows, the others
          stay mounted and hidden, so a change of tab keeps each page where it
          was. A frame holds its server's preview for as long as it is mounted,
          and one hidden by its button or past the bound holds nothing. */}
      {keptArtefacts.map((id) => {
        const artefact = artefacts[id]
        const showing = artefactActive?.sessionId === id
        const split = artefactSplit[id] ?? SPLIT_DEFAULT
        return (
          <div
            key={`artefact:${id}`}
            className="linked-document-slot"
            style={{
              left: `${split * 100}%`,
              ...(showing ? {} : { visibility: 'hidden', pointerEvents: 'none' })
            }}
            aria-hidden={showing ? undefined : true}
            data-artefact-session={id}
          >
            <div
              className="linked-document-divider"
              role="separator"
              aria-label="Resize artefact"
              aria-orientation="vertical"
              tabIndex={showing ? 0 : -1}
              onKeyDown={(event) => {
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                  event.preventDefault()
                  useArtefactStore
                    .getState()
                    .setSplit(id, split + (event.key === 'ArrowLeft' ? -0.05 : 0.05))
                }
              }}
              onPointerDown={(event) => {
                event.preventDefault()
                const parent = event.currentTarget.parentElement?.parentElement
                if (!parent) return
                const bounds = parent.getBoundingClientRect()
                const move = (e: PointerEvent): void => {
                  useArtefactStore.getState().setSplit(id, (e.clientX - bounds.left) / bounds.width)
                }
                const up = (): void => {
                  window.removeEventListener('pointermove', move)
                  window.removeEventListener('pointerup', up)
                }
                window.addEventListener('pointermove', move)
                window.addEventListener('pointerup', up)
              }}
            />
            <ArtefactPanel sessionId={id} artefact={artefact} />
          </div>
        )
      })}
      {/* A hidden document or artefact is reopened from the session's own
          header (LinkedDocumentReopen), not from a chip floating over its content. */}

      {/* Grid renders ALL terminals and ALL file tabs to keep them alive; the
          unselected ones are hidden (see each loop below). */}
      <div
        className="h-full grid gap-2"
        style={{
          width: cardSplit !== undefined ? `${cardSplit * 100}%` : '100%',
          gridTemplateColumns: `repeat(${cols}, 1fr)`,
          gridTemplateRows: `repeat(${rows}, 1fr)`,
          // EITHER view hides the mosaic, and `visibility` (not `display`) is
          // what keeps every terminal mounted and sized behind it.
          //
          // A session view without this looked broken in a way the DOM denied:
          // the panel rendered, its header showed, and the terminal still
          // covered the page. The panel is `absolute` with z-index auto, so it
          // paints in the positioned layer — but so does xterm, whose own
          // wrappers are `position: relative`, and among z-index-auto siblings
          // DOM order wins. The grid comes second, so the terminal painted over
          // the view's body while leaving its header visible. The group-view
          // path never showed it because it has always hidden the grid.
          ...(layerUp || viewSession ? { visibility: 'hidden' as const } : {})
        }}
      >
        {orderedSessions.map((session) => {
          // Agent sessions use AgentChatPanel via activeView, skip entirely
          if (session.sessionType === 'agent') return null
          const isSelected = selectedTerminalIds.includes(session.id)
          // A restored chat nobody has opened yet keeps its tile and no pane
          // (`Session.dormant`, PRDCT-3527): mounting the view starts the agent.
          // Nor does a tab whose process the restore is still reattaching
          // (`Session.restoring`): its pane would reach a session not there yet.
          const paneless = session.restoring === true || (session.dormant === true && !isSelected)
          // An unselected terminal is hidden WITHOUT `display: none`, and that
          // is what keeps the window from freezing. xterm's DOM renderer
          // measures each glyph once and caches the width, but only a width
          // above zero: under `display: none` every glyph measures 0, nothing
          // is cached, and each glyph of a repaint forces a layout of the whole
          // window. A hidden terminal still repaints every row whenever its
          // selection is cleared (an agent starting switches to the alternate
          // screen and turns mouse reporting on), so 24 rows of glyphs cost
          // seconds, and several agents starting at once froze the window for
          // over a minute (profiled 2026-09-28: 98% of the freeze in that
          // measure).
          //
          // So the tile keeps a real box, stretched over the pane and out of
          // grid flow like a hidden file tab below, and is moved off screen:
          // xterm's IntersectionObserver then sees it leave and pauses its
          // rendering, as `display: none` did. `inert` keeps keystrokes and
          // focus out of a terminal nobody is looking at.
          //
          // Only a TERMINAL pane pays for that box. A chat view holds no
          // xterm, and a long conversation is thousands of elements: kept in
          // layout it would be laid out again at every message it receives
          // while hidden, so it keeps `display: none`.
          const hiddenStyle = viewPaneIds.has(session.id) ? HIDDEN_VIEW_TILE : HIDDEN_TERMINAL_TILE
          return (
            <div
              key={session.id}
              // A chat tab chosen again leaves `display: none`, which starts
              // every entering transition in it over (PRDCT-4419).
              ref={settleOnReveal}
              data-terminal-tile={session.id}
              className={
                cardActive
                  ? 'min-h-0 min-w-0 h-full overflow-hidden'
                  : 'min-h-0 min-w-0 h-full floating-card'
              }
              style={isSelected ? undefined : hiddenStyle}
              inert={!isSelected}
              aria-hidden={isSelected ? undefined : true}
            >
              <TerminalErrorBoundary sessionId={session.id}>
                {paneless ? null : (session.sessionType === 'remote-terminal' ||
                    session.sessionType === 'remote-claude') &&
                  session.locationId &&
                  session.shellId ? (
                  <RemoteTerminalPanel
                    sessionId={session.id}
                    shellId={session.shellId}
                    locationId={session.locationId}
                  />
                ) : session.locationId && session.locationId !== 'local' && session.shellId ? (
                  <RemoteTerminalPanel
                    sessionId={session.id}
                    shellId={session.shellId}
                    locationId={session.locationId}
                  />
                ) : (
                  // Keyed on the restart epoch: a switch to another account
                  // (ADR 0002) brings a new process under the same id, and
                  // the pane reconnects to it by mounting afresh.
                  <RegisteredSessionView
                    key={`${session.id}:${session.restartEpoch ?? 0}`}
                    sessionId={session.id}
                    visible={
                      gridVisible &&
                      isSelected &&
                      !layerUp &&
                      !viewSession &&
                      inActiveWorkspace(session, activeWorkspaceId)
                    }
                  />
                )}
              </TerminalErrorBoundary>
            </div>
          )
        })}
        {/* Like the terminals above, EVERY file tab renders and the unselected
            ones are hidden — a file tab that unmounts loses its live state, and
            for a rendered .html page that state is the whole point: the scroll
            offset, the open in-page tab, the chart's zoom. The page lives in a
            guest process the app does not read back, so none of it can be read
            out and restored; the only way to keep it is to never destroy the
            document.

            What saves the page is staying MOUNTED — measured, not assumed:
            hiding with `display: none` preserves the document and its scroll
            just as well, and the spec's identity and load-count assertions stay
            green under it. `visibility` is chosen for the lesser reason, that
            `display: none` drops the layout box, so the frame comes back at a
            fresh size and any page that lays itself out on resize (a chart, a
            virtualized list) redoes that work on every switch. Keeping the box
            means returning to the tab costs nothing.

            The hidden tile is taken out of grid flow so it cannot claim a cell
            (`visibleCount` counts the selected ones only) and is stretched over
            the pane rather than left to collapse to zero, which would give away
            the box the `visibility` choice is there to keep. */}
        {fileTabs.map((fileTab) => {
          const isSelected =
            selectedFileTabIds.includes(fileTab.id) && inActiveWorkspace(fileTab, activeWorkspaceId)
          return (
            <div
              key={fileTab.id}
              className="min-h-0 min-w-0 h-full floating-card"
              style={
                isSelected
                  ? undefined
                  : {
                      visibility: 'hidden' as const,
                      pointerEvents: 'none' as const,
                      position: 'absolute' as const,
                      inset: 0
                    }
              }
              aria-hidden={isSelected ? undefined : true}
            >
              {fileTab.kind === 'diff' ? (
                <DiffViewer fileTab={fileTab} />
              ) : (
                <FileViewer fileTab={fileTab} />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
