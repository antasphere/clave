import { useState } from 'react'
import {
  ArrowTopRightOnSquareIcon,
  BookmarkSquareIcon,
  ClipboardDocumentIcon,
  CodeBracketIcon,
  DocumentTextIcon,
  FolderIcon,
  LinkIcon,
  PresentationChartBarIcon,
  XMarkIcon
} from '@heroicons/react/24/outline'
import { LOCAL_SERVER_ID, resourceKey } from '@clave/contract/fleet'
import type { Artefact } from '@clave/contract/artefacts/model'
import { IconButton } from '@clave/ui/components'
import { useSessionStore } from '../../store/session-store'
import { ownerOfSession, useArtefactStore } from '../../store/artefact-store'
import { SlidelessArtefact } from './SlidelessArtefact'
import { ArtefactVersionChip } from './ArtefactVersionChip'
import { ArtefactPicker } from './ArtefactPicker'
import { CreateLinkDialog } from './CreateLinkDialog'
import { FileMenu } from './FileMenu'
import { inBrowser, shownFor } from '../../lib/artefact-version'
import { useFleetStore } from '../../store/fleet-store'
import { serverNameOf } from '../../lib/drop-refusal'
import { presentArtefact } from '../../lib/artefact-presenter'

/**
 * The panel a session's artefact lives in (PRDCT-4474), the other half of the
 * session's frame beside the conversation (see TerminalGrid), its body the
 * Slideless frame. Its bar is the session bar's height (PRDCT-4491) and
 * carries what Slideless's own bar did (PRDCT-4494): the version shown, in a
 * chip beside the title, and in the ⋯ menu Present (the deck alone in a
 * window of its own, PRDCT-4980), Save version, the page's source as
 * a file tab of the machine the session runs on, and the file's place. Hiding
 * the panel keeps the artefact on its server; the chip in the session's
 * header brings it back.
 *
 * « Create link » (PRDCT-4266), in the bar before the menu and first in it,
 * pushes the artefact to its deck on a Slideless site and makes a link to it
 * (`CreateLinkDialog`), for the artefact shown when it was asked.
 */
export function ArtefactPanel({
  sessionId,
  artefact
}: {
  sessionId: string
  artefact: Artefact
}): React.JSX.Element {
  const addFileTab = useSessionStore((s) => s.addFileTab)
  const setHidden = useArtefactStore((s) => s.setHidden)
  const noteSaved = useArtefactStore((s) => s.noteSaved)
  // The version controls need the machine's Slideless (PRDCT-4494); without it the card below says why.
  const owner = ownerOfSession(sessionId)
  const own = owner === LOCAL_SERVER_ID
  const ready = useArtefactStore((s) => s.slideless[owner]?.phase === 'ready')
  const previewUrl = useArtefactStore((s) => s.previewUrl[sessionId])
  const shown = useArtefactStore((s) => shownFor(s.version[sessionId], artefact.openedAt))
  const machine = useFleetStore((s) => (own ? 'this Mac' : serverNameOf(s.connections, owner)))
  /** The artefact « Create link » was asked for, while its dialog is open. */
  const [linking, setLinking] = useState<Artefact | null>(null)
  return (
    <section className="linked-document-panel" data-testid="artefact-panel">
      {/* The session bar's classes: one control tall beside the session's own bar (PRDCT-4491). */}
      <header className="pane-header">
        <div className="pane-header-lead" title={artefact.page}>
          <DocumentTextIcon className="w-4 h-4 flex-shrink-0 text-text-tertiary" />
          {/* PRDCT-5022, PRDCT-6508: a picker of the session's artefacts and its page. */}
          <ArtefactPicker sessionId={sessionId} shown={{ kind: 'artefact', artefact }} />
          {ready && (
            <ArtefactVersionChip
              sessionId={sessionId}
              target={artefact.target}
              openedAt={artefact.openedAt}
            />
          )}
        </div>
        <div className="pane-header-actions">
          <IconButton
            className="panel-icon-btn"
            tooltip="Create link"
            aria-label="Create link"
            disabled={!ready}
            onClick={() => setLinking(artefact)}
            data-create-link-open
          >
            <LinkIcon className="w-4 h-4" />
          </IconButton>
          <FileMenu
            label="Artefact menu"
            actions={[
              {
                // PRDCT-4266: pushed to its deck on a Slideless site, and a link made to it.
                id: 'create-link',
                label: 'Create link…',
                icon: LinkIcon,
                disabled: !ready,
                onSelect: () => setLinking(artefact)
              },
              {
                // PRDCT-4980: the deck alone in a window of its own.
                id: 'present',
                label: 'Present',
                icon: PresentationChartBarIcon,
                disabled: !ready,
                onSelect: () => {
                  presentArtefact(sessionId)
                }
              },
              {
                id: 'save-version',
                label: 'Save version',
                icon: BookmarkSquareIcon,
                separated: true,
                disabled: !ready,
                reports: true,
                onSelect: async () => {
                  const saved = await window.electronAPI.artefacts.saveVersion(
                    sessionId,
                    artefact.target
                  )
                  noteSaved(sessionId)
                  return saved.created
                    ? `Saved as v${saved.version}`
                    : `No change since v${saved.version}`
                }
              },
              {
                id: 'source',
                label: "Open the page's source",
                icon: CodeBracketIcon,
                separated: true,
                onSelect: () =>
                  addFileTab({
                    id: `file-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    filePath: resourceKey('file', owner, artefact.page),
                    name: artefact.page.split('/').pop() ?? artefact.title
                  })
              },
              // The folder and the file are this Mac's only for a session of
              // this Mac: a server's artefact is a file of the server's disk.
              ...(own
                ? [
                    {
                      id: 'reveal',
                      label: 'Reveal in Finder',
                      icon: FolderIcon,
                      onSelect: () => window.electronAPI.showItemInFolder(artefact.page)
                    },
                    {
                      id: 'browser',
                      label: 'Open in browser',
                      icon: ArrowTopRightOnSquareIcon,
                      disabled: !previewUrl,
                      onSelect: () => {
                        if (previewUrl)
                          void window.electronAPI.openExternal(inBrowser(previewUrl, shown))
                      }
                    }
                  ]
                : [
                    // A server's preview is on that server's loopback, and the
                    // port this Mac forwards it on answers Clave's windows alone:
                    // a browser cannot open it, and a copy of the files would lose
                    // its fonts and modules (file:// gives the page no origin).
                    {
                      id: 'browser',
                      label: 'Open in browser',
                      icon: ArrowTopRightOnSquareIcon,
                      disabled: true,
                      hint: `Runs on ${machine}: its preview lives on that machine, so this Mac's browser cannot open it.`,
                      onSelect: () => {}
                    }
                  ]),
              {
                id: 'copy-path',
                label: 'Copy path',
                icon: ClipboardDocumentIcon,
                done: 'Copied',
                onSelect: () => navigator.clipboard.writeText(artefact.page)
              }
            ]}
          />
          <IconButton
            className="panel-icon-btn"
            tooltip="Hide artefact"
            aria-label="Hide artefact"
            onClick={() => setHidden(sessionId, artefact.openedAt)}
          >
            <XMarkIcon className="w-4 h-4" />
          </IconButton>
        </div>
      </header>
      <div className="linked-document-content">
        <SlidelessArtefact sessionId={sessionId} artefact={artefact} />
      </div>
      {linking && (
        <CreateLinkDialog
          sessionId={sessionId}
          artefact={linking}
          owner={owner}
          machineName={own ? null : machine}
          onClose={() => setLinking(null)}
        />
      )}
    </section>
  )
}
