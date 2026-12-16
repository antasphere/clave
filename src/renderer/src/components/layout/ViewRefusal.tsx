/**
 * What a server's tab or group shows in place of a page this Mac cannot show
 * (PRDCT-4500): an https address on the server's own loopback, which is not
 * carried, or a file on the server, which shows as an artefact instead.
 */
const LINES = {
  'https-loopback':
    "This page is an https address on the server's own localhost, which Clave does not carry. Serve it over http, or attach an address this Mac reaches by itself.",
  file: 'This view is a file on the server. Ask the agent to open it as an artefact, which shows here.'
} as const

export function ViewRefusal({
  road,
  onBack
}: {
  road: keyof typeof LINES
  onBack: () => void
}): React.JSX.Element {
  return (
    <div className="p-4 text-sm text-text-secondary" data-testid="view-refusal" data-road={road}>
      {LINES[road]}
      <button className="btn-secondary" onClick={onBack}>
        Back to sessions
      </button>
    </div>
  )
}
