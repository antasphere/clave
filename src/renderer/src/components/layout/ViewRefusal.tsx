import { GlobeAltIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { IconButton } from '@clave/ui/components'

/**
 * What a server's tab or group shows in place of a page this Mac cannot show
 * (PRDCT-4500): an https address on the server's own loopback, which is not
 * carried, or a file on the server, which shows as an artefact instead.
 *
 * It stands where the page would: in the slot beside a tab's chat or over a
 * group's sessions, under the same bar as a page and with its close button
 * (PRDCT-6508), so the way out is where it is for every page.
 */
const LINES = {
  'https-loopback':
    "This page is an https address on the server's own localhost, which Clave does not carry. Serve it over http, or attach an address this Mac reaches by itself.",
  file: 'This view is a file on the server. Ask the agent to open it as an artefact, which shows here.'
} as const

export function ViewRefusal({
  road,
  title,
  closeLabel,
  onClose,
  frame = 'card'
}: {
  road: keyof typeof LINES
  title: string
  /** What the close button says, as on the page's own bar. */
  closeLabel: string
  onClose: () => void
  /** `panel` for the slot beside a tab's chat, `card` over a group's sessions. */
  frame?: 'card' | 'panel'
}): React.JSX.Element {
  const content = (
    <>
      <header className="pane-header">
        <div className="pane-header-lead">
          <GlobeAltIcon className="w-4 h-4 flex-shrink-0 text-text-tertiary" />
          <span className="pane-header-title" data-testid="view-title">
            {title}
          </span>
        </div>
        <div className="pane-header-actions">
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
      <div className="p-4 text-sm text-text-secondary" data-testid="view-refusal" data-road={road}>
        {LINES[road]}
      </div>
    </>
  )
  if (frame === 'panel') return <section className="linked-document-panel">{content}</section>
  return <div className="h-full flex flex-col floating-card overflow-hidden">{content}</div>
}
