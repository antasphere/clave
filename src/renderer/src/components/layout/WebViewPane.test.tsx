/**
 * The pane of a server's page (PRDCT-4500), as first rendered: it waits for
 * the server's profile before any guest mounts, and it offers no "Open in
 * browser", since this Mac's browser would open its own localhost. The
 * profile's answer, the probe through the server and the guest on its
 * partition are the end-to-end spec's to prove.
 */
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('./ViewNotice', () => ({
  ViewNotice: (props: { state: string }) => (
    <div data-testid="view-notice" data-state={props.state} />
  )
}))
vi.mock('../../hooks/use-preview-url', () => ({
  usePreviewUrl: () => ({ url: null, error: null })
}))
vi.mock('../../hooks/use-file-changed', () => ({ useFileChanged: () => {} }))

import { WebViewPane } from './WebViewPane'

const render = (serverId?: string, url = 'http://localhost:3000/'): string =>
  renderToStaticMarkup(
    <WebViewPane
      url={url}
      title="App"
      backLabel="Terminal"
      onBack={() => {}}
      start={null}
      serverId={serverId}
    />
  )

describe('WebViewPane with a server', () => {
  it('shows the real address and checks first, no guest mounted yet', () => {
    const html = render('srv-a')
    expect(html).toContain('http://localhost:3000/')
    expect(html).toContain('data-state="checking"')
    expect(html).not.toContain('<webview')
  })

  it('offers no Open in browser for a server page, and keeps it for a page of this Mac', () => {
    expect(render('srv-a')).not.toContain('data-testid="view-open-external"')
    expect(render(undefined, 'https://dash.example.com/')).toContain(
      'data-testid="view-open-external"'
    )
  })

  it("never reads a server's absolute path as a file of this Mac", () => {
    // A server page is always probed: a path never reaches the file road.
    const html = render('srv-a', '/srv/a.html')
    expect(html).toContain('data-state="checking"')
  })
})
