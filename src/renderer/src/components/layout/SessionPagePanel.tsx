import { isRemoteKey, ownerOf, remotePageRoad } from '../../lib/fleet-identity'
import type { Session } from '../../store/session-store'
import { useArtefactStore } from '../../store/artefact-store'
import { ensureSessionViewServer } from '../../lib/session-view'
import { ArtefactPicker } from '../files/ArtefactPicker'
import { WebViewPane } from './WebViewPane'
import { ViewRefusal } from './ViewRefusal'

/**
 * A tab's web page (session.view) in the slot beside its chat or terminal,
 * where an artefact shows (PRDCT-6508), under the artefact panel's bar. Its
 * close hides THIS page (by its address) until the row's icon, the chip in
 * the tab's header or a new attach shows it again. When the tab also has
 * artefacts, the bar's title is the one picker of what the slot shows.
 *
 * The start action respawns the hidden serving session from the view's
 * stored command, so a page survives its server: after a restart the probe
 * finds the page down and the pane brings it back unasked (the command was
 * attached to be run). The serving session is hidden by design, so there is
 * no terminal to show here.
 */
export function SessionPagePanel({
  session,
  active = true
}: {
  session: Session
  /** False while this panel is mounted but hidden (another tab on screen). */
  active?: boolean
}): React.JSX.Element | null {
  const hidePage = useArtefactStore((s) => s.hidePage)
  const view = session.view
  if (!view) return null
  const close = (): void => hidePage(session.id, view.url)
  const title = view.title || session.name
  // A server's page (PRDCT-4500): one on the server's own loopback is shown
  // through that server, one on another host as this Mac's own, and the two
  // it cannot carry say so.
  const road = isRemoteKey(session.id) ? remotePageRoad(view.url) : null
  if (road === 'https-loopback' || road === 'file')
    return (
      <ViewRefusal road={road} title={title} closeLabel="Hide page" onClose={close} frame="panel" />
    )

  return (
    <WebViewPane
      url={view.url}
      title={title}
      frame="panel"
      closeLabel="Hide page"
      onClose={close}
      renderTitle={(shownTitle) => (
        <ArtefactPicker sessionId={session.id} shown={{ kind: 'page', title: shownTitle }} />
      )}
      active={active}
      serverId={road === 'server' ? ownerOf(session.id) : undefined}
      start={
        view.command
          ? {
              command: view.command,
              run: () => ensureSessionViewServer(session.id),
              auto: true
            }
          : null
      }
    />
  )
}
