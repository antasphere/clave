import { useEffect, useRef, useState } from 'react'
import { ArrowPathIcon } from '@heroicons/react/24/outline'
import { startHoldLoop } from '../../lib/artefact-hold'
import { pageId, usePageStore } from '../../store/page-store'
import type { GroupPage } from '../../store/session-types'
import { pageLook } from '../../lib/page-look'
import { pageFrame } from '../../lib/artefact-version'

/** How long a hold of a page with nothing to show yet waits before it asks again
 *  (a change of the page, heard from its server, asks at once). */
const WAITING_TTL_MS = 30_000
/** The build's last lines shown while it runs or once it failed. */
const LOG_TAIL = 40

/**
 * A group's page (PRDCT-6246), over the whole pane like a group's view: the
 * server that read the group's `.clave` builds it (its first open builds it,
 * a change of what it watches builds it again) and serves its folder through
 * the artefacts' preview, which reloads the frame when the folder changes.
 * The header names the page and keeps the way back to the sessions; its
 * reload builds the page again. While a build runs the last render stays (or
 * "Building…" with the log's last lines when there is none yet); a failed
 * build shows its log and a retry. A page has no versions: the view carries
 * no version chip, and the frame hides Slideless's own bar (`PageFrame`).
 */
export function PageViewPanel({ page }: { page: GroupPage }): React.JSX.Element {
  const id = pageId(page.serverId, page.key)
  const state = usePageStore((s) => s.states[id])
  const hide = usePageStore((s) => s.hide)
  const [url, setUrl] = useState<string | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const [reloads, setReloads] = useState(0)
  const wake = useRef<(() => void) | null>(null)

  // Keyed by its page in the pane: a page of its own starts from nothing.
  useEffect(() => {
    // The artefacts' hold loop: one hold call at a time, renewed at a third
    // of its time, released when the page leaves the pane.
    const loop = startHoldLoop({
      hold: async (holdId) => {
        const held = await window.electronAPI.pages.hold(page.serverId, page.key, holdId)
        usePageStore.getState().heard(page.serverId, held.state, false)
        return { url: held.url ?? '', holdId: held.holdId, ttlMs: held.ttlMs ?? WAITING_TTL_MS }
      },
      release: (holdId) => window.electronAPI.pages.release(page.serverId, page.key, holdId),
      onUrl: (next) => setUrl(next || null),
      onRefused: setRefused
    })
    wake.current = loop.wake
    return () => {
      wake.current = null
      loop.stop()
    }
  }, [page.serverId, page.key])

  // A change heard from the server: hold again, so a page rendered for the
  // first time (or a preview started again) reaches the frame at once.
  useEffect(() => {
    wake.current?.()
  }, [state?.changedAt, state?.rendered, state?.phase])

  const rebuild = (): void => {
    void window.electronAPI.pages
      .rebuild(page.serverId, page.key)
      .then((next) => usePageStore.getState().heard(page.serverId, next, false))
      .catch((error: unknown) => setRefused(error instanceof Error ? error.message : String(error)))
    setReloads((n) => n + 1)
  }

  const { Icon, color } = pageLook(page)
  const building = state?.phase === 'building'
  const failed = state?.phase === 'failed'
  const tail = (state?.log ?? []).slice(-LOG_TAIL)

  return (
    <div className="h-full flex flex-col floating-card overflow-hidden" data-testid="page-view">
      <div className="flex items-center gap-2 px-4 py-2 border-b border-border-subtle flex-shrink-0 bg-surface-0">
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <span className="flex-shrink-0 flex items-center w-4 h-4" style={{ color }}>
            <Icon className="w-4 h-4" />
          </span>
          <span
            className="text-sm font-medium text-text-primary truncate"
            data-testid="page-view-title"
          >
            {page.title}
          </span>
          {building && (
            <span className="text-[11px] text-text-tertiary flex-shrink-0">Building…</span>
          )}
          {failed && url && (
            <span className="text-[11px] text-red-400 flex-shrink-0">Last build failed</span>
          )}
        </div>
        <div className="segmented flex-shrink-0">
          <button className="segmented-item" data-active={true}>
            Page
          </button>
          <button className="segmented-item" onClick={hide} data-testid="page-view-back">
            Sessions
          </button>
        </div>
        <button
          onClick={rebuild}
          className="btn-icon flex-shrink-0"
          title="Build again"
          data-testid="page-view-rebuild"
        >
          <ArrowPathIcon className="w-4 h-4" />
        </button>
      </div>
      <div className="flex-1 min-h-0 relative">
        {refused ? (
          <div className="px-4 py-8 text-center text-sm text-text-tertiary">
            This page cannot be shown
            <div className="mt-1 text-xs">{refused}</div>
          </div>
        ) : url && !(failed && !state?.rendered) ? (
          <PageFrame key={`${url}#${reloads}`} url={url} title={page.title} />
        ) : (
          <div className="h-full overflow-auto px-4 py-6" data-testid="page-view-status">
            <div className="text-sm text-text-secondary">
              {failed ? `The build failed${state?.error ? `: ${state.error}` : ''}` : 'Building…'}
            </div>
            {failed && (
              <button className="btn-secondary mt-3" onClick={rebuild}>
                Retry
              </button>
            )}
            {tail.length > 0 && (
              <pre className="mt-4 text-[11px] leading-snug text-text-tertiary whitespace-pre-wrap">
                {tail.join('\n')}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/** The page's frame: the preview of its folder, always the working folder and
 *  never under Slideless's version bar (its Save version would keep versions
 *  of a folder the build writes again). The artefacts' frame keeps its own
 *  choice of version (`SlidelessArtefact`). */
export function PageFrame({ url, title }: { url: string; title: string }): React.JSX.Element {
  return (
    <iframe
      src={pageFrame(url)}
      data-testid="page-view-frame"
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
      referrerPolicy="no-referrer"
      className="w-full h-full border-0 bg-white"
      title={title}
    />
  )
}
