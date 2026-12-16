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
// The tooltip's portal and pointer machinery are not what is under test.
vi.mock('@clave/ui/components', () => ({
  IconButton: (props: { tooltip: unknown } & React.ButtonHTMLAttributes<HTMLButtonElement>) => {
    const button = { ...props } as Partial<typeof props>
    delete button.tooltip
    return <button {...button} />
  }
}))
// The page menu's rows render in a portal: drawn here as a list to read.
vi.mock('../files/FileMenu', () => ({
  FileMenu: (props: {
    label: string
    actions: Array<{ id: string; label: string; disabled?: boolean }>
  }) => (
    <ul aria-label={props.label}>
      {props.actions.map((a) => (
        <li key={a.id} data-action={a.id} data-disabled={a.disabled ? 'true' : 'false'}>
          {a.label}
        </li>
      ))}
    </ul>
  )
}))

import { WebViewPane } from './WebViewPane'

const render = (
  serverId?: string,
  url = 'http://localhost:3000/',
  frame?: 'card' | 'panel'
): string =>
  renderToStaticMarkup(
    <WebViewPane
      url={url}
      title="App"
      closeLabel="Hide page"
      onClose={() => {}}
      frame={frame}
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
    expect(render('srv-a')).not.toContain('data-action="browser"')
    expect(render(undefined, 'https://dash.example.com/')).toContain('data-action="browser"')
  })

  it("never reads a server's absolute path as a file of this Mac", () => {
    // A server page is always probed: a path never reaches the file road.
    const html = render('srv-a', '/srv/a.html')
    expect(html).toContain('data-state="checking"')
  })
})

/** One bar for every page, the artefact panel's (PRDCT-6508). */
describe('the page bar', () => {
  it('has the title, the address, Back, Forward, Reload, the page menu, then the close', () => {
    const html = render(undefined, 'https://dash.example.com/')
    expect(html).toContain('class="pane-header"')
    expect(html).toContain('data-testid="view-title">App</span>')
    expect(html).toContain('class="pane-header-meta" data-testid="view-current-url"')
    const order = ['view-nav-back', 'view-nav-forward', 'view-reload', 'aria-label="Page menu"']
    const at = order.map((mark) => html.indexOf(mark))
    expect(at.every((i) => i > 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(html.indexOf('aria-label="Hide page"')).toBeGreaterThan(at[3])
    // Gone: the switch, the dot, Home beside the arrows.
    expect(html).not.toContain('segmented')
    expect(html).not.toContain('rounded-full')
    expect(html).not.toContain('view-nav-home')
  })

  it('keeps Home in the menu, disabled at home, and a way to copy the address', () => {
    const html = render(undefined, 'https://dash.example.com/')
    expect(html).toContain('data-action="home" data-disabled="true">Home</li>')
    expect(html).toContain('data-action="copy-address" data-disabled="false">Copy address</li>')
  })

  it('names Open externally for a file page at home', () => {
    expect(render(undefined, '/tmp/report.html')).toContain('>Open externally</li>')
  })

  it('takes the artefact panel’s shape in the slot, and a card of its own over a group', () => {
    expect(render(undefined, 'https://dash.example.com/', 'panel')).toMatch(
      /^<section class="linked-document-panel" data-testid="web-page-panel">/
    )
    expect(render(undefined, 'https://dash.example.com/')).toMatch(
      /^<div class="[^"]*floating-card/
    )
  })
})
