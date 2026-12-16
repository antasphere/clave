/**
 * A group's page has no versions (PRDCT-6246): it is built again from its
 * record by its command, so its view offers no version bar, neither Clave's
 * chip nor Slideless's own bar in the frame, whose Save version would keep
 * versions of a folder the build writes again. An artefact keeps its bar
 * (`lib/artefact-version.test.ts`, and Save version from Clave's bar in
 * `tests/e2e/fleet-artefacts.spec.mjs`).
 */
import { describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createRoot } from 'react-dom/client'
import { withVersion } from '../../lib/artefact-version'
import { variantPage } from '../../lib/page-variants'
import { PageFrame, PageViewPanel } from './PageViewPanel'
import { type FakeNode, withFakeDom } from '../../lib/fake-dom'

const hide = vi.fn()
vi.mock('../../store/page-store', () => ({
  pageId: (serverId: string, key: string) => `${serverId}\u0000${key}`,
  usePageStore: Object.assign(
    (select: (s: unknown) => unknown) => select({ states: {}, hide, heard: () => {} }),
    { getState: () => ({ heard: () => {} }) }
  )
}))
// The hold answers at once with the page's address.
vi.mock('../../lib/artefact-hold', () => ({
  startHoldLoop: (deps: { onUrl: (url: string) => void }) => {
    deps.onUrl('http://127.0.0.1:4100/')
    return { wake: () => {}, stop: () => {} }
  }
}))
// The tooltip's portal and pointer machinery are not what is under test.
vi.mock('@clave/ui/components', () => ({
  IconButton: (props: { tooltip: unknown } & React.ButtonHTMLAttributes<HTMLButtonElement>) => {
    const button = { ...props } as Partial<typeof props>
    delete button.tooltip
    return <button {...button} />
  }
}))

const page = { key: 'addon:tasks/board', id: 'board', title: 'Board', serverId: 'local' }

describe('the page view', () => {
  it('frames the working folder without Slideless’s bar, whatever the url asked', () => {
    const src = (url: string): string | undefined =>
      renderToStaticMarkup(<PageFrame url={url} title="Board" />).match(/src="([^"]*)"/)?.[1]
    expect(src('http://127.0.0.1:4100/')).toBe('http://127.0.0.1:4100/?bar=0')
    expect(src('http://127.0.0.1:4100/?v=2')).toBe('http://127.0.0.1:4100/?bar=0')
    expect(src('http://127.0.0.1:4100/?bar=1')).toBe('http://127.0.0.1:4100/?bar=0')
  })

  it('carries no version controls of its own', () => {
    const html = renderToStaticMarkup(<PageViewPanel page={page} />)
    expect(html).toContain('data-testid="page-view-title"')
    expect(html).not.toMatch(/Save version|Live|version/i)
  })

  it('leaves the artefacts’ frame its version: the choice stays theirs', () => {
    expect(withVersion('http://127.0.0.1:4100/', '3')).toBe('http://127.0.0.1:4100/?bar=0&v=3')
  })
})

describe('a kept page hidden and shown again (PRDCT-6340)', () => {
  it('has the artefact panel’s bar: its title, Build again, then Hide page, no segmented control', () => {
    const html = renderToStaticMarkup(<PageViewPanel page={page} />)
    expect(html).toMatch(/<header class="pane-header">/)
    expect(html).toContain('class="pane-header-lead"')
    expect(html).toContain('class="pane-header-title" data-testid="page-view-title"')
    expect(html).not.toContain('segmented')
    expect(html).not.toContain('Sessions')
    const actions = html.slice(html.indexOf('pane-header-actions'))
    expect(actions.indexOf('Build again')).toBeGreaterThan(-1)
    expect(actions.indexOf('Hide page')).toBeGreaterThan(actions.indexOf('Build again'))
  })

  it('« Hide page » calls hide, and the frame is the same node after active goes false then true', async () => {
    await withFakeDom(async (document) => {
      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container as unknown as HTMLElement)
      const frame = (): FakeNode | undefined =>
        container.all().find((n) => n.attributes['data-testid'] === 'page-view-frame')
      await act(async () => root.render(<PageViewPanel page={page} active />))
      const first = frame()
      expect(first?.attributes.src).toBe('http://127.0.0.1:4100/?bar=0')
      // Compared as a boolean: printing two nodes of a tree on a failure never ends.
      await act(async () => root.render(<PageViewPanel page={page} active={false} />))
      expect(frame() === first).toBe(true)
      await act(async () => root.render(<PageViewPanel page={page} active />))
      expect(frame() === first).toBe(true)
      expect(frame()?.attributes.src).toBe('http://127.0.0.1:4100/?bar=0')

      const back = container.all().find((n) => n.attributes['data-testid'] === 'page-view-back')
      const onClick = Object.entries(back ?? {}).find(([k]) =>
        k.startsWith('__reactProps')
      )?.[1] as { onClick?: () => void } | undefined
      onClick?.onClick?.()
      expect(hide).toHaveBeenCalledTimes(1)
      await act(async () => root.unmount())
    })
  })
})

describe('a variant’s view (PRDCT-6489)', () => {
  it('reads the page’s title and the variant’s in its bar', () => {
    const sync = { key: 'tasks/acme/sync', id: 'sync', title: 'Sync', serverId: 'local' }
    const variant = variantPage(sync, {
      id: '01',
      label: 'Cycle 01 · closed',
      key: 'tasks/acme/sync~01'
    })
    const html = renderToStaticMarkup(<PageViewPanel page={variant} />)
    expect(html).toContain('data-testid="page-view-title">Sync · Cycle 01 · closed</span>')
  })
})
