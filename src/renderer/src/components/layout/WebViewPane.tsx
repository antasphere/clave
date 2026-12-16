import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeftIcon,
  ArrowPathIcon,
  ArrowRightIcon,
  ArrowTopRightOnSquareIcon,
  ClipboardDocumentIcon,
  DocumentTextIcon,
  GlobeAltIcon,
  HomeIcon,
  XMarkIcon
} from '@heroicons/react/24/outline'
import { AnimatePresence, motion } from 'framer-motion'
import { IconButton } from '@clave/ui/components'
import { FileMenu, type FileMenuAction } from '../files/FileMenu'
import { PageGuest, type PageGuestHandle, type PageTrail } from './PageGuest'
import { ViewNotice } from './ViewNotice'
import { usePreviewUrl } from '../../hooks/use-preview-url'
import { useFileChanged } from '../../hooks/use-file-changed'
import { isAtHome, PREVIEW_PROTOCOL } from '../../../../shared/view-navigation'

const PROBE_TIMEOUT_MS = 500
/** A server's page is probed through the server: a lease asked, then the
 *  page, over the network. */
const SERVER_PROBE_TIMEOUT_MS = 3_000
/** A server that answered and has no road for its own pages. */
const NOT_CARRIED =
  "This server's Clave is older than this window's and cannot show its own localhost here yet. Update Clave on the server."
const PROBE_INTERVAL_MS = 10_000
const STARTING_PROBE_INTERVAL_MS = 2_000
/** How long a start runs before the pane offers a way in (the terminal) and a
 *  way out (a restart). It never gives up on its own: the serving command is
 *  still running, and a board's `exos board refresh` alone is forty seconds
 *  on a good day and two minutes behind the worker's timeout. Giving up at
 *  60 s used to hand the user the same Start button, whose click sent ^C
 *  into the refresh in flight — a slow board never came up at all. */
const STARTING_PATIENCE_MS = 45_000
const ELAPSED_TICK_MS = 1_000

type ProbeState = 'unknown' | 'up' | 'down' | 'starting'

/** The action that serves a view's page when the probe says nobody does. */
export interface WebViewPaneStart {
  /** The serving command, named on the button ("Start <command>"). */
  command: string
  run: () => Promise<void>
  /** Run it unasked the first time the probe finds the server down — the
   *  declaration said auto-run, and a group opened on its board wants the
   *  board, not a dead page and a button. Once per page: a server that dies
   *  later is a click, never a loop. */
  auto?: boolean
  /** Bring the serving terminal on screen: the only honest progress report
   *  for a start that takes its time. Absent when there is no terminal to
   *  show (nothing spawned yet, or a hidden serving session). */
  show?: () => void
}

export interface WebViewPaneProps {
  /** http(s) URL (probed) or an absolute .html path (served from disk, no probe). */
  url: string
  title: string
  /** What the bar's close button says (« Hide page », « Back to sessions »). */
  closeLabel: string
  onClose: () => void
  /** `card` fills the pane in a card of its own (a group's view); `panel` is the
   *  artefact panel's shape, for the slot beside a tab's chat (PRDCT-6508). */
  frame?: 'card' | 'panel'
  /** The bar's title, given the title of the page the reader is on: the picker
   *  of a tab that also has artefacts (PRDCT-6508). Plain text when absent. */
  renderTitle?: (shownTitle: string) => React.ReactNode
  /** The start action shown when the probe says down; null = no way to start. */
  start: WebViewPaneStart | null
  /** False while the pane is mounted but hidden behind whatever the user is
   *  actually looking at. The frame stays alive (that is the whole point of
   *  keeping it mounted), but a pane nobody can see stops polling its server. */
  active?: boolean
  /** The server whose own loopback the page is on (PRDCT-4500): the page is
   *  probed through that server and shown in a profile of it, at its own
   *  address. Absent for a page this Mac reaches itself. */
  serverId?: string
}

const homePath = (p: string): string => p.replace(/^\/Users\/[^/]+/, '~')

/**
 * The rendered page a view carries — fills the main pane in place of what the
 * sidebar item normally shows (a group's session mosaic, a session's terminal).
 * An http(s) url (a dev server, a workstream dashboard) embeds live; an
 * absolute .html path is served from disk through the clave-preview protocol.
 * Both render in the same web-view guest (PageGuest). For servers, an HTTP
 * probe keeps the pane honest: a dead server shows a start action wired to
 * whatever serves it, not a broken frame.
 *
 * A start is patient. The pane stays "starting" for as long as the command
 * runs, counting the seconds, polling fast, and mounting the frame the moment
 * the server answers; past STARTING_PATIENCE_MS it adds the terminal and a
 * restart to the notice rather than pretending the server died. A start that
 * fails to spawn says why. An `auto` start runs once, unasked, on the first
 * probe that finds the server down.
 *
 * The declared url is the view's HOME, and the page is free to link away from
 * it: an exos wave page links its lanes, a board links its cycles, a report on
 * disk links its siblings. The guest keeps that trail as a history of its own,
 * so the bar carries what a page that links needs (back and forward, home in
 * its menu) and names the page the reader is actually on rather than the one
 * the sidebar declared. Which links stay in the pane and which leave for the browser is
 * the main process's rule (view-guests.ts). The trail is the reader's and is
 * never persisted; the guest's cookies and storage are (one shared browser
 * profile for every view, so a dashboard's sign-in survives a restart).
 * Extracted from the group view panel so session views share one
 * probe/header/frame implementation.
 *
 * Its bar is the artefact panel's (PRDCT-6508), the one bar every page has:
 * the page's icon, title and address on the left; Back, Forward, Reload, the
 * page menu (Home, Open in browser, Copy address) and the close on the right.
 * The pane's own toolbar it replaced (a status dot, a « View | Terminal »
 * switch, Home beside the arrows) read as a second app inside the window.
 */
export function WebViewPane({
  url,
  title,
  closeLabel,
  onClose,
  frame = 'card',
  renderTitle,
  start,
  active = true,
  serverId
}: WebViewPaneProps): React.JSX.Element {
  const isFile = !serverId && url.startsWith('/')
  // A server's page mounts only in that server's profile, once main has made
  // it: until then the pane is checking, and a failure says why.
  const [profile, setProfile] = useState<{
    serverId: string
    partition?: string
    error?: string
  } | null>(null)
  useEffect(() => {
    if (!serverId) return
    let live = true
    window.electronAPI.serverViewProfile(serverId).then(
      ({ partition }) => live && setProfile({ serverId, partition }),
      (err: unknown) =>
        live && setProfile({ serverId, error: err instanceof Error ? err.message : String(err) })
    )
    return () => {
      live = false
    }
  }, [serverId])
  const ownProfile = serverId && profile?.serverId === serverId ? profile : null
  const partition = ownProfile?.partition
  const profileError = ownProfile?.error ?? null
  const [probe, setProbe] = useState<ProbeState>(isFile ? 'up' : 'unknown')
  // A server whose Clave is older than this window's cannot carry its own
  // pages: said in the notice, in place of "down".
  const [notCarried, setNotCarried] = useState(false)
  const [nonce, setNonce] = useState(0)
  // The frame whose page has painted: a served page keeps the notice over it
  // until its first load ends, and a remount (a new nonce) is a new wait.
  const [loadedNonce, setLoadedNonce] = useState(-1)
  const loaded = loadedNonce === nonce
  const probeRef = useRef(probe)
  useEffect(() => {
    probeRef.current = probe
  }, [probe])
  // The start in progress: when it began (the notice counts from it), how
  // many were asked for (the button reads Restart after the first), and why
  // the last one could not even spawn.
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [attempts, setAttempts] = useState(0)
  const [startError, setStartError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  // The start action and its trigger, reachable from the probe without
  // re-creating it: the start object is rebuilt by every render of the panel.
  const startRef = useRef(start)
  useEffect(() => {
    startRef.current = start
  }, [start])
  const handleStartRef = useRef<() => void>(() => {})
  // The auto start: once per page, on the first probe that finds it down. A
  // server that dies later, or a start that fails, is back to a click — the
  // guard is what keeps a permanently failing command from spawning in a loop.
  const autoStartedFor = useRef<string | null>(null)

  const probeNow = useCallback(async () => {
    if (isFile || !url) return
    let ok: boolean
    if (serverId) {
      const state = await window.electronAPI.probeServerViewUrl(
        serverId,
        url,
        SERVER_PROBE_TIMEOUT_MS
      )
      ok = state === 'up'
      setNotCarried(state === 'not-carried')
      if (state === 'not-carried') {
        // The server has no road for its own pages: the page may well be up
        // there, so nothing is started; the notice says what to do.
        setStartedAt(null)
        setProbe('down')
        return
      }
    } else ok = await window.electronAPI.probeServerUrl(url, PROBE_TIMEOUT_MS)
    if (probeRef.current === 'starting') {
      // A start ends when the server answers — never on a clock. The command
      // is still running; the notice says for how long.
      if (ok) {
        setStartedAt(null)
        setProbe('up')
        setNonce((n) => n + 1)
      }
      return
    }
    setProbe((prev) => {
      if (ok && prev !== 'up') setNonce((n) => n + 1)
      return ok ? 'up' : 'down'
    })
    if (!ok && startRef.current?.auto && autoStartedFor.current !== url) {
      autoStartedFor.current = url
      handleStartRef.current()
    }
  }, [isFile, url, serverId])

  // Probe on mount and keep the notice honest while the app is focused; the
  // starting window polls faster so a booting server appears promptly. A hidden
  // pane polls nothing and picks it up again on the probe this effect runs when
  // it comes back — the frame it is holding open costs nothing to leave alone.
  useEffect(() => {
    if (isFile || !active) return
    const initialProbe = setTimeout(() => void probeNow(), 0)
    const interval = setInterval(() => {
      if (probeRef.current !== 'starting' && !document.hasFocus()) return
      void probeNow()
    }, PROBE_INTERVAL_MS)
    const fastInterval = setInterval(() => {
      if (probeRef.current === 'starting') void probeNow()
    }, STARTING_PROBE_INTERVAL_MS)
    const onFocus = (): void => void probeNow()
    window.addEventListener('focus', onFocus)
    return () => {
      clearTimeout(initialProbe)
      clearInterval(interval)
      clearInterval(fastInterval)
      window.removeEventListener('focus', onFocus)
    }
  }, [isFile, active, probeNow])

  // The elapsed on the starting notice, ticking once a second while a start
  // runs (handleStart sets the first reading, with the start's own moment).
  useEffect(() => {
    if (probe !== 'starting') return
    const tick = setInterval(() => setNow(Date.now()), ELAPSED_TICK_MS)
    return () => clearInterval(tick)
  }, [probe])

  // A file page is served at a clave-preview url; that url is its home.
  const preview = usePreviewUrl(isFile ? url : null)
  const home = isFile ? preview.url : url
  const showFrame = isFile ? !!preview.url : probe === 'up' && (!serverId || !!partition)

  const guestRef = useRef<PageGuestHandle | null>(null)
  // The trail carries the home it was read against: a file page's home is
  // only known once the main process has served it, and a trail read against
  // an earlier home (or the declared path) is not this page's trail.
  const [trail, setTrail] = useState<PageTrail & { home: string | null }>({
    url: home ?? url,
    title: '',
    canGoBack: false,
    canGoForward: false,
    home
  })
  const onTrail = useCallback((t: PageTrail) => setTrail({ ...t, home }), [home])
  const current: PageTrail =
    trail.home === home
      ? trail
      : { url: home ?? url, title: '', canGoBack: false, canGoForward: false }
  // At home on the declared address, and on the address a load of it landed
  // on when the home answers with a redirect (PRDCT-6510).
  const atHome =
    !home ||
    isAtHome(home, current.url) ||
    (!!current.landing && isAtHome(current.landing, current.url))

  // A file page follows its file: a report an agent is rewriting reloads in
  // place, where the reader is.
  useFileChanged(isFile ? url : null, () => guestRef.current?.reload())

  const handleStart = useCallback(() => {
    if (!start) return
    const at = Date.now()
    setStartedAt(at)
    setNow(at)
    setStartError(null)
    setAttempts((n) => n + 1)
    setProbe('starting')
    start.run().catch((err: unknown) => {
      // Nothing is running: say why, and hand the button back.
      setStartedAt(null)
      setStartError(err instanceof Error ? err.message : String(err))
      setProbe('down')
    })
  }, [start])
  useEffect(() => {
    handleStartRef.current = handleStart
  }, [handleStart])

  // Reload reloads the page the reader is ON — the trail survives. A frame the
  // probe has not brought up yet remounts instead.
  const handleRefresh = useCallback(() => {
    if (showFrame && guestRef.current) {
      guestRef.current.reload()
      if (!isFile) void probeNow()
      return
    }
    setNonce((n) => n + 1)
    if (!isFile) void probeNow()
  }, [isFile, showFrame, probeNow])

  const handleOpenExternal = useCallback(() => {
    if (isFile && atHome) window.electronAPI.openPath(url)
    else window.electronAPI.openExternal(current.url || url)
  }, [isFile, atHome, url, current.url])

  // The header names the page the reader is on: the declared title at home,
  // the guest's own title once the reader has followed a link. The address
  // line shows a file page as a path: at home the file's own, away in the
  // same folder its sibling's (same token, same folder — the protocol's rule).
  const shownTitle = atHome || !current.title ? title : current.title
  const shownUrl = ((): string => {
    if (!isFile) return current.url || url
    if (atHome) return homePath(url)
    try {
      const c = new URL(current.url)
      if (c.protocol === PREVIEW_PROTOCOL) {
        const dir = homePath(url).replace(/\/[^/]*$/, '')
        return dir + decodeURIComponent(c.pathname)
      }
    } catch {
      // not a url — show it as it is
    }
    return current.url
  })()

  // The notice under a page that is not up: what is happening, for how long,
  // and what the reader can do about it.
  const elapsedMs = startedAt !== null ? now - startedAt : 0
  const starting = probe === 'starting'
  const patient = starting && elapsedMs >= STARTING_PATIENCE_MS
  const noticeState =
    serverId && profileError
      ? 'down'
      : probe === 'unknown' || (serverId && !partition)
        ? 'checking'
        : starting
          ? 'starting'
          : 'down'

  // The page menu: Home, the page in the browser, its address (PRDCT-6508).
  const menu: FileMenuAction[] = [
    {
      id: 'home',
      label: 'Home',
      icon: HomeIcon,
      disabled: atHome,
      onSelect: () => guestRef.current?.home()
    },
    // A server's page has the server's own address: this Mac's browser
    // would open its own localhost (PRDCT-4500).
    ...(serverId
      ? []
      : [
          {
            id: 'browser',
            label: isFile && atHome ? 'Open externally' : 'Open in browser',
            icon: ArrowTopRightOnSquareIcon,
            onSelect: handleOpenExternal
          }
        ]),
    {
      id: 'copy-address',
      label: 'Copy address',
      icon: ClipboardDocumentIcon,
      done: 'Copied',
      onSelect: () => navigator.clipboard.writeText(isFile && atHome ? url : current.url || url)
    }
  ]
  const Icon = isFile ? DocumentTextIcon : GlobeAltIcon

  const bar = (
    // `data-at-home`: whether the menu's Home has anywhere to go, read by the specs
    // without opening the menu.
    <header className="pane-header" data-at-home={atHome ? 'true' : 'false'}>
      <div className="pane-header-lead" title={shownUrl}>
        <Icon className="w-4 h-4 flex-shrink-0 text-text-tertiary" />
        {renderTitle ? (
          renderTitle(shownTitle)
        ) : (
          <span className="pane-header-title" data-testid="view-title">
            {shownTitle}
          </span>
        )}
        <span className="pane-header-meta" data-testid="view-current-url">
          {shownUrl}
        </span>
      </div>
      <div className="pane-header-actions">
        <IconButton
          className="panel-icon-btn"
          tooltip="Back"
          aria-label="Back"
          disabled={!current.canGoBack}
          onClick={() => guestRef.current?.back()}
          data-testid="view-nav-back"
        >
          <ArrowLeftIcon className="w-4 h-4" />
        </IconButton>
        <IconButton
          className="panel-icon-btn"
          tooltip="Forward"
          aria-label="Forward"
          disabled={!current.canGoForward}
          onClick={() => guestRef.current?.forward()}
          data-testid="view-nav-forward"
        >
          <ArrowRightIcon className="w-4 h-4" />
        </IconButton>
        <IconButton
          className="panel-icon-btn"
          tooltip="Reload"
          aria-label="Reload"
          onClick={handleRefresh}
          data-testid="view-reload"
        >
          <ArrowPathIcon className="w-4 h-4" />
        </IconButton>
        <FileMenu label="Page menu" actions={menu} />
        <IconButton
          className="panel-icon-btn"
          tooltip={closeLabel}
          aria-label={closeLabel}
          onClick={onClose}
          data-testid="view-close"
        >
          <XMarkIcon className="w-4 h-4" />
        </IconButton>
      </div>
    </header>
  )

  const body = (
    <div
      className={frame === 'panel' ? 'linked-document-content relative' : 'flex-1 min-h-0 relative'}
    >
      {isFile && preview.error ? (
        <div className="px-4 py-8 text-center text-sm text-text-tertiary">
          Failed to render page
          <div className="mt-1 text-xs">{preview.error}</div>
        </div>
      ) : showFrame && home ? (
        <>
          {/* Keyed by nonce: a remount is a new history, which is what a
                server coming back up wants and a Reload does not. */}
          <PageGuest
            // A guest's profile is fixed once it has loaded, so a change of
            // profile (the page moved to or from the server's localhost) is
            // a new guest too, and so is a new address, with a new history
            // (PRDCT-6508).
            key={`${partition ?? 'view'}:${url}:${nonce}`}
            ref={guestRef}
            src={home}
            title={title}
            partition={partition}
            onTrail={onTrail}
            onFirstLoad={() => setLoadedNonce(nonce)}
          />
          {/* A served page keeps the notice over the frame until it has
                painted once, then lets it fade — no white flash, no half-built
                dashboard. A file page paints at once and never needs it. */}
          <AnimatePresence>
            {!isFile && !loaded && (
              <motion.div
                key={`veil-${nonce}`}
                className="absolute inset-0 z-10"
                initial={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16, ease: 'easeOut' }}
              >
                <ViewNotice state="loading" title={title} url={url} command={start?.command} />
              </motion.div>
            )}
          </AnimatePresence>
        </>
      ) : isFile ? (
        <div className="px-4 py-8 text-center text-sm text-text-tertiary">Loading…</div>
      ) : (
        <ViewNotice
          state={noticeState}
          title={title}
          url={url}
          elapsedMs={elapsedMs}
          patient={patient}
          command={start?.command}
          error={profileError ?? (notCarried ? NOT_CARRIED : null) ?? startError}
          startLabel={attempts > 0 ? 'Restart' : 'Start'}
          onStart={start ? handleStart : undefined}
          onShowTerminal={start?.show}
          onRetry={() => void probeNow()}
        />
      )}
    </div>
  )

  if (frame === 'panel')
    return (
      <section className="linked-document-panel" data-testid="web-page-panel">
        {bar}
        {body}
      </section>
    )
  return (
    <div className="h-full flex flex-col floating-card overflow-hidden">
      {bar}
      {body}
    </div>
  )
}
