/**
 * A page's button beside its variants (PRDCT-6489): the arrow drawn for a
 * page that offers some, the button pressed while the page or one of its
 * variants is on screen, and a click on it while a variant is up showing the
 * page itself rather than hiding.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
// The stores read localStorage and the preload bridge when they load.
vi.hoisted(() => {
  const localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  Object.assign(globalThis, { localStorage, window: { localStorage, electronAPI: {} } })
})
vi.mock('../../lib/workspace-actions', () => ({ setActiveWorkspace: vi.fn() }))
// The menu is PageVariantsMenu.test.tsx's: here, the arrow alone.
vi.mock('./PageVariantsMenu', () => ({
  PageVariantsMenu: ({ page }: { page: { id: string } }) => <span data-page-variants={page.id} />
}))
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { pageId, toolbarOwner, usePageStore } from '../../store/page-store'
import { useSessionStore } from '../../store/session-store'
import type { GroupPage } from '../../store/session-types'
import { variantPage } from '../../lib/page-variants'
import { type FakeNode, withFakeDom } from '../../lib/fake-dom'
import { PageButtons } from './PageButtons'

const sync: GroupPage = {
  key: 'tasks/acme-1a2b3c4d/sync',
  id: 'sync',
  title: 'Sync',
  icon: 'bolt',
  color: 'purple',
  serverId: 'local',
  variants: true
}
const board: GroupPage = { ...sync, key: 'tasks/acme-1a2b3c4d/board', id: 'board', title: 'Board' }
delete board.variants
const cycle01 = variantPage(sync, { id: '01', label: 'Cycle 01 · closed', key: `${sync.key}~01` })
const owner = toolbarOwner('ws-a')

beforeEach(() => {
  usePageStore.setState({
    states: {},
    unread: {},
    shown: null,
    kept: { kept: [], recent: [], pages: {} }
  })
})

const props = (node: FakeNode): Record<string, unknown> =>
  (Object.entries(node).find(([k]) => k.startsWith('__reactProps'))?.[1] ?? {}) as Record<
    string,
    unknown
  >
const click = (node: FakeNode): void =>
  (props(node).onClick as (e: { stopPropagation: () => void }) => void)({
    stopPropagation: () => {}
  })

describe('the page buttons with variants', () => {
  it('draw the arrow for a page that offers variants only, press the page while its variant is up, and show the page itself on a click', async () => {
    await withFakeDom(async (document) => {
      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container as unknown as HTMLElement)
      const button = (id: string): FakeNode =>
        container.all().find((n) => n.attributes['data-page-button'] === id)!
      const arrows = (): string[] =>
        container
          .all()
          .filter((n) => 'data-page-variants' in n.attributes)
          .map((n) => n.attributes['data-page-variants']!)
      const draw = async (): Promise<void> =>
        act(async () => root.render(<PageButtons groupId={owner} pages={[sync, board]} />))

      await draw()
      expect(arrows()).toEqual(['sync'])
      expect(button('sync').attributes['aria-pressed']).toBe('false')

      // A variant on screen: the page's button reads pressed, the other's not.
      await act(async () => usePageStore.getState().show(owner, cycle01))
      await draw()
      expect(useSessionStore.getState().activeGroupViewId).toBe(owner)
      expect(button('sync').attributes['aria-pressed']).toBe('true')
      expect(button('sync').attributes.class).toContain('bg-surface-200')
      expect(button('board').attributes['aria-pressed']).toBe('false')

      // A click while the variant is up shows the page itself.
      await act(async () => click(button('sync')))
      expect(usePageStore.getState().shown?.page.key).toBe(sync.key)
      expect(button('sync').attributes['aria-pressed']).toBe('true')

      // A click while the page itself is up hides it, as before.
      await act(async () => click(button('sync')))
      expect(usePageStore.getState().shown).toBeNull()
      expect(button('sync').attributes['aria-pressed']).toBe('false')
      // The dot stays on the page's button, for the page's own key.
      await act(async () =>
        usePageStore.setState({ unread: { [pageId('local', cycle01.key)]: true } })
      )
      expect(button('sync').attributes['data-unread']).toBeUndefined()
      await act(async () =>
        usePageStore.setState({ unread: { [pageId('local', sync.key)]: true } })
      )
      expect(button('sync').attributes['data-unread']).toBe('true')
      await act(async () => root.unmount())
    })
  })
})
