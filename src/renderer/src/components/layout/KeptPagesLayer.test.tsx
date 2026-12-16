/**
 * The layer that keeps a window's pages mounted (PRDCT-6340). What it must
 * hold, each a reload or a stray click when it does not: every kept page is
 * drawn, not only the one on screen; in the order first shown, since a frame
 * moved in the tree loads again; a hidden one takes no click; a page no pin
 * carries any more is dropped; and the frames are the same nodes throughout.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
// The stores read localStorage and the preload bridge when they load.
vi.hoisted(() => {
  const localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  Object.assign(globalThis, { localStorage, window: { localStorage, electronAPI: {} } })
})
vi.mock('../../lib/workspace-actions', () => ({ setActiveWorkspace: vi.fn() }))
// The page view itself is PageViewPanel.test.tsx's: here, a frame that says its page.
vi.mock('./PageViewPanel', () => ({
  PageViewPanel: ({ page, active }: { page: { key: string }; active: boolean }) => (
    <iframe data-testid="page-view-frame" data-page={page.key} data-active={String(active)} />
  )
}))
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { pageId, toolbarOwner, usePageStore } from '../../store/page-store'
import { useWorkspaceStore } from '../../store/workspace-store'
import type { GroupPage } from '../../store/session-types'
import { type FakeNode, withFakeDom } from '../../lib/fake-dom'
import { variantPage } from '../../lib/page-variants'
import { KeptPagesLayer } from './KeptPagesLayer'

const page = (key: string): GroupPage => ({ key, id: key, title: key, serverId: 'local' })
const board = page('tasks/acme/board')
const roadmap = page('tasks/acme/roadmap')
const pinOf = (...pages: GroupPage[]): { workspaceId: string; pages: GroupPage[] } => ({
  workspaceId: 'ws-a',
  pages
})

function Layer({
  shown,
  pins
}: {
  shown: GroupPage | null
  pins: ReturnType<typeof pinOf>[]
}): React.JSX.Element {
  const kept = usePageStore((s) => s.kept)
  return (
    <KeptPagesLayer
      kept={kept}
      shownId={shown ? pageId(shown.serverId, shown.key) : null}
      pins={pins}
    />
  )
}

beforeEach(() => {
  useWorkspaceStore.setState({
    workspaces: [
      { id: 'ws-a', name: 'Alpha', rootDir: '/work/a', profileFile: null, createdAt: 1 }
    ],
    activeWorkspaceId: 'ws-a'
  })
  usePageStore.setState({
    states: {},
    unread: {},
    shown: null,
    kept: { kept: [], recent: [], pages: {} }
  })
})

describe('the layer of kept pages', () => {
  it('draws every kept page in the order first shown, hides the others from the eye and the pointer, keeps each frame, and drops a page no pin carries', async () => {
    await withFakeDom(async (document) => {
      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container as unknown as HTMLElement)
      const wrappers = (): FakeNode[] =>
        container.all().filter((n) => 'data-kept-page' in n.attributes)
      const keys = (): string[] => wrappers().map((n) => n.attributes['data-kept-page']!)
      const frameOf = (key: string): FakeNode | undefined =>
        container
          .all()
          .find(
            (n) =>
              n.attributes['data-testid'] === 'page-view-frame' && n.attributes['data-page'] === key
          )
      const hidden = (key: string): boolean => {
        const node = wrappers().find((n) => n.attributes['data-kept-page'] === key)!
        return node.style.visibility === 'hidden'
      }
      // Hidden from a screen reader too: `aria-hidden` on every page not on screen.
      const unread = (key: string): boolean =>
        wrappers().find((n) => n.attributes['data-kept-page'] === key)!.attributes[
          'aria-hidden'
        ] === 'true'
      const clickable = (key: string): boolean => {
        const node = wrappers().find((n) => n.attributes['data-kept-page'] === key)!
        return node.style.pointerEvents !== 'none'
      }
      const both = [pinOf(board, roadmap)]

      // The Board, then the Roadmap: both drawn, the Board first, the Roadmap on screen.
      const owner = toolbarOwner('ws-a')
      usePageStore.getState().show(owner, board)
      usePageStore.getState().show(owner, roadmap)
      await act(async () => root.render(<Layer shown={roadmap} pins={both} />))
      expect(keys()).toEqual([board.key, roadmap.key])
      expect([hidden(board.key), hidden(roadmap.key)]).toEqual([true, false])
      expect([clickable(board.key), clickable(roadmap.key)]).toEqual([false, true])
      expect([unread(board.key), unread(roadmap.key)]).toEqual([true, false])
      expect(frameOf(roadmap.key)?.attributes['data-active']).toBe('true')
      expect(frameOf(board.key)?.attributes['data-active']).toBe('false')
      const frames = { board: frameOf(board.key), roadmap: frameOf(roadmap.key) }
      expect(frames.board && frames.roadmap).toBeTruthy()

      // Back to the Board: the same two frames, in the same order, the Board on screen.
      await act(async () => {
        usePageStore.getState().show(owner, board)
        root.render(<Layer shown={board} pins={both} />)
      })
      expect(keys()).toEqual([board.key, roadmap.key])
      expect([hidden(board.key), hidden(roadmap.key)]).toEqual([false, true])
      expect([clickable(board.key), clickable(roadmap.key)]).toEqual([true, false])
      expect([unread(board.key), unread(roadmap.key)]).toEqual([false, true])
      expect(frameOf(board.key) === frames.board).toBe(true)
      expect(frameOf(roadmap.key) === frames.roadmap).toBe(true)

      // No page on screen (a tab was picked): both stay, hidden, the same frames.
      await act(async () => root.render(<Layer shown={null} pins={both} />))
      expect(keys()).toEqual([board.key, roadmap.key])
      expect([hidden(board.key), hidden(roadmap.key)]).toEqual([true, true])
      expect(frameOf(board.key) === frames.board).toBe(true)

      // The Roadmap's add-on is gone from every pin: its page is dropped, the Board's frame stays.
      await act(async () => root.render(<Layer shown={board} pins={[pinOf(board)]} />))
      expect(usePageStore.getState().kept.kept).toEqual([pageId('local', board.key)])
      expect(keys()).toEqual([board.key])
      expect(frameOf(board.key) === frames.board).toBe(true)
      await act(async () => root.unmount())
    })
  })

  it('keeps a variant while a pin carries its page, and drops it when none does (PRDCT-6489)', async () => {
    await withFakeDom(async (document) => {
      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container as unknown as HTMLElement)
      const sync = { ...page('tasks/acme/sync'), variants: true }
      const cycle01 = variantPage(sync, {
        id: '01',
        label: 'Cycle 01 · closed',
        key: 'tasks/acme/sync~01'
      })
      const keys = (): string[] =>
        container
          .all()
          .filter((n) => 'data-kept-page' in n.attributes)
          .map((n) => n.attributes['data-kept-page']!)
      usePageStore.getState().show(toolbarOwner('ws-a'), cycle01)
      await act(async () => root.render(<Layer shown={cycle01} pins={[pinOf(sync, board)]} />))
      expect(keys()).toEqual([cycle01.key])
      expect(usePageStore.getState().kept.kept).toEqual([pageId('local', cycle01.key)])
      // The page's add-on gone: its variant goes with it.
      await act(async () => root.render(<Layer shown={cycle01} pins={[pinOf(board)]} />))
      expect(usePageStore.getState().kept.kept).toEqual([])
      expect(keys()).toEqual([])
      await act(async () => root.unmount())
    })
  })
})
