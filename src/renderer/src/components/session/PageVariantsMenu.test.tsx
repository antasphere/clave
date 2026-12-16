/**
 * The menu of a page's variants (PRDCT-6489): the list asked of the server at
 * every open and never before, its three states (loading, the rows or the
 * empty line, the refusal), and a row chosen.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { type FakeNode, withFakeDom } from '../../lib/fake-dom'
import { pageId } from '../../lib/page-dots'
import type { GroupPage } from '../../store/session-types'

// The dropdown's portal and pointer machinery are not what is under test: a
// menu that draws its rows while open, and says how it is opened.
const menu = vi.hoisted(() => ({ onOpenChange: null as ((open: boolean) => void) | null }))
vi.mock('@clave/ui/components', () => ({
  cn: (...names: unknown[]) => names.filter(Boolean).join(' '),
  DropdownMenu: ({
    children,
    onOpenChange
  }: {
    children: React.ReactNode
    onOpenChange: (open: boolean) => void
  }) => {
    menu.onOpenChange = onOpenChange
    return <div data-menu>{children}</div>
  },
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children, open }: { children: React.ReactNode; open: boolean }) =>
    open ? <div role="menu">{children}</div> : null,
  DropdownMenuItem: ({
    children,
    onSelect,
    disabled,
    ...rest
  }: {
    children: React.ReactNode
    onSelect?: () => void
    disabled?: boolean
  }) => (
    <div role="menuitem" data-disabled={disabled ? 'true' : undefined} {...rest}>
      <button data-row onClick={() => onSelect?.()}>
        {children}
      </button>
    </div>
  )
}))
import { PageVariantsMenu } from './PageVariantsMenu'

const sync: GroupPage = {
  key: 'tasks/acme-1a2b3c4d/sync',
  id: 'sync',
  title: 'Sync',
  serverId: 'local',
  variants: true
}
const LIST = {
  variants: [
    { id: '02', label: 'Cycle 02 · at the gate', key: `${sync.key}~02` },
    { id: '01', label: 'Cycle 01 · closed', key: `${sync.key}~01` }
  ],
  current: '02'
}

const fake = globalThis as unknown as { electronAPI?: unknown }
afterEach(() => {
  delete fake.electronAPI
  menu.onOpenChange = null
})

const props = (node: FakeNode): Record<string, unknown> =>
  (Object.entries(node).find(([k]) => k.startsWith('__reactProps'))?.[1] ?? {}) as Record<
    string,
    unknown
  >

describe('the menu of a page’s variants', () => {
  it('asks nothing before a click, shows Loading… then the rows, marks the current and the one on screen, and a row chosen shows it', async () => {
    await withFakeDom(async (document) => {
      let answer: (value: typeof LIST) => void = () => {}
      const variants = vi.fn(
        () =>
          new Promise<typeof LIST>((resolve) => {
            answer = resolve
          })
      )
      fake.electronAPI = { pages: { variants } }
      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container as unknown as HTMLElement)
      const chosen: unknown[] = []
      const draw = (): React.JSX.Element => (
        <PageVariantsMenu
          page={sync}
          color="#123456"
          sizeClass="btn-icon-xs"
          visibleId={pageId('local', `${sync.key}~01`)}
          onChoose={(v) => chosen.push(v)}
        />
      )
      await act(async () => root.render(draw()))
      const items = (): FakeNode[] =>
        container.all().filter((n) => n.attributes.role === 'menuitem')
      const arrow = container.all().find((n) => 'data-page-variants' in n.attributes)!
      expect(arrow.attributes['aria-label']).toBe('Sync: choose')
      expect(arrow.attributes['aria-haspopup']).toBe('menu')
      expect(variants).not.toHaveBeenCalled()
      expect(items()).toEqual([])

      await act(async () => menu.onOpenChange!(true))
      expect(variants).toHaveBeenCalledWith('local', sync.key)
      expect(items().map((n) => n.textContent)).toEqual(['Loading…'])

      await act(async () => answer(LIST))
      expect(items().map((n) => n.textContent)).toEqual([
        'Cycle 02 · at the gate',
        'Cycle 01 · closed'
      ])
      expect(items().map((n) => n.attributes['aria-current'])).toEqual(['true', undefined])
      expect(items().map((n) => n.attributes['data-selected'])).toEqual([undefined, 'true'])

      const row = items()[1]!
        .all()
        .find((n) => 'data-row' in n.attributes)!
      await act(async () => (props(row).onClick as () => void)())
      expect(chosen).toEqual([LIST.variants[1]])
      expect(items()).toEqual([])

      // Asked again at the next open: nothing was kept.
      await act(async () => menu.onOpenChange!(true))
      expect(variants).toHaveBeenCalledTimes(2)
      expect(items().map((n) => n.textContent)).toEqual(['Loading…'])
      await act(async () => root.unmount())
    })
  })

  it('says when there is nothing to choose, and says the refusal', async () => {
    await withFakeDom(async (document) => {
      const variants = vi
        .fn()
        .mockResolvedValueOnce({ variants: [], current: null })
        .mockRejectedValueOnce(new Error('The list of « Sync » could not be read: no record'))
      fake.electronAPI = { pages: { variants } }
      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container as unknown as HTMLElement)
      await act(async () =>
        root.render(
          <PageVariantsMenu
            page={sync}
            color={undefined}
            sizeClass="btn-icon-md"
            visibleId={null}
            onChoose={() => {}}
          />
        )
      )
      const items = (): string[] =>
        container
          .all()
          .filter((n) => n.attributes.role === 'menuitem')
          .map((n) => n.textContent)
      await act(async () => menu.onOpenChange!(true))
      expect(items()).toEqual(['Nothing to choose yet'])
      await act(async () => menu.onOpenChange!(false))
      await act(async () => menu.onOpenChange!(true))
      expect(items()).toEqual(['The list of « Sync » could not be read: no record'])
      await act(async () => root.unmount())
    })
  })

  it('drops an answer that comes after its menu closed: a late list never shows', async () => {
    await withFakeDom(async (document) => {
      type Answer = { variants: typeof LIST.variants; current: string | null }
      const answers: Array<(value: Answer) => void> = []
      const variants = vi.fn(
        () =>
          new Promise<Answer>((resolve) => {
            answers.push(resolve)
          })
      )
      fake.electronAPI = { pages: { variants } }
      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container as unknown as HTMLElement)
      await act(async () =>
        root.render(
          <PageVariantsMenu
            page={sync}
            color={undefined}
            sizeClass="btn-icon-xs"
            visibleId={null}
            onChoose={() => {}}
          />
        )
      )
      const items = (): string[] =>
        container
          .all()
          .filter((n) => n.attributes.role === 'menuitem')
          .map((n) => n.textContent)
      // Opened, closed while its list is asked, opened again: two asks pending.
      await act(async () => menu.onOpenChange!(true))
      await act(async () => menu.onOpenChange!(false))
      await act(async () => menu.onOpenChange!(true))
      expect(variants).toHaveBeenCalledTimes(2)
      expect(answers).toHaveLength(2)
      // The first ask answers late: its list is not this open's.
      await act(async () =>
        answers[0]!({
          variants: [{ id: 'old', label: 'STALE', key: `${sync.key}~old` }],
          current: null
        })
      )
      expect(items()).toEqual(['Loading…'])
      expect(items()).not.toContain('STALE')
      // The second ask answers: its list shows.
      await act(async () => answers[1]!(LIST))
      expect(items()).toEqual(['Cycle 02 · at the gate', 'Cycle 01 · closed'])
      await act(async () => root.unmount())
    })
  })
})
