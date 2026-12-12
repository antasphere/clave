/**
 * A group's page has no versions (PRDCT-6246): it is built again from its
 * record by its command, so its view offers no version bar, neither Clave's
 * chip nor Slideless's own bar in the frame, whose Save version would keep
 * versions of a folder the build writes again. An artefact keeps its bar
 * (`lib/artefact-version.test.ts`, and Save version from Clave's bar in
 * `tests/e2e/fleet-artefacts.spec.mjs`).
 */
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { withVersion } from '../../lib/artefact-version'
import { PageFrame, PageViewPanel } from './PageViewPanel'

vi.mock('../../store/page-store', () => ({
  pageId: (serverId: string, key: string) => `${serverId}\u0000${key}`,
  usePageStore: (select: (s: unknown) => unknown) =>
    select({ states: {}, hide: () => {}, heard: () => {} })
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
