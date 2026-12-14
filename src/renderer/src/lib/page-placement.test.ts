/**
 * Where a pin's pages show (PRDCT-6340): the toolbar of the workspace that IS
 * the project, once, and the project's row everywhere else. A machine holding
 * many projects in one workspace with no key keeps every page on its row: a
 * toolbar of fifty buttons is what the rule is there to prevent.
 */
import { describe, expect, it } from 'vitest'
import type { PinnedGroup, PinnedGroupPage } from '../store/session-types'
import { onToolbar, rowPagesOf, toolbarPagesOf, toolbarPinShown } from './page-placement'

type Pin = Pick<PinnedGroup, 'pages' | 'addons' | 'discoveredBy'>

const page = (slug: string, id: string, placement?: 'toolbar'): PinnedGroupPage => ({
  id,
  title: id,
  icon: 'bolt',
  color: 'purple',
  key: `tasks/${slug}/${id}`,
  source: 'addon:tasks',
  ...(placement && { placement })
})

/** A discovered project's group: the add-on matched `slug` and names `tasks.<slug>`. */
const projectPin = (slug: string, options: { workspace?: boolean } = {}): Pin => ({
  discoveredBy: `/work/${slug}/.clave/workspaces/default.clave`,
  addons: [
    {
      id: 'tasks',
      slug,
      recordPath: `/work/${slug}`,
      ...(options.workspace !== false && { workspace: `tasks.${slug}` })
    }
  ],
  pages: [page(slug, 'board', 'toolbar'), page(slug, 'brain', 'toolbar')]
})

describe('a toolbar page', () => {
  it('1. shows once on the toolbar of the workspace keyed for its project, and leaves the row', () => {
    const acme = projectPin('acme')
    expect(toolbarPagesOf([acme], 'tasks.acme').map((p) => p.key)).toEqual([
      'tasks/acme/board',
      'tasks/acme/brain'
    ])
    expect(rowPagesOf(acme, 'tasks.acme')).toEqual([])
  })

  it('2. shows once per key when the project file holds three groups', () => {
    const groups = [projectPin('acme'), projectPin('acme'), projectPin('acme')]
    expect(toolbarPagesOf(groups, 'tasks.acme').map((p) => p.key)).toEqual([
      'tasks/acme/board',
      'tasks/acme/brain'
    ])
    for (const pin of groups) expect(rowPagesOf(pin, 'tasks.acme')).toEqual([])
  })

  it('3. stays on each row in a workspace with no key holding 25 projects', () => {
    const pins = Array.from({ length: 25 }, (_, i) => projectPin(`p${i}`))
    for (const key of [undefined, null, '']) {
      expect(toolbarPagesOf(pins, key)).toEqual([])
      for (const pin of pins) expect(rowPagesOf(pin, key)).toHaveLength(2)
    }
  })

  it('4. stays on the row in a workspace keyed for another project', () => {
    const acme = projectPin('acme')
    expect(toolbarPagesOf([acme], 'tasks.other')).toEqual([])
    expect(rowPagesOf(acme, 'tasks.other').map((p) => p.id)).toEqual(['board', 'brain'])
  })

  it('5. a page with no placement never reaches the toolbar, whatever the key', () => {
    const acme: Pin = { ...projectPin('acme'), pages: [page('acme', 'board')] }
    for (const key of ['tasks.acme', 'tasks.other', null]) {
      expect(toolbarPagesOf([acme], key)).toEqual([])
      expect(rowPagesOf(acme, key).map((p) => p.id)).toEqual(['board'])
    }
    // Nor does a page whose add-on names no workspace, or another add-on's.
    const unnamed = projectPin('acme', { workspace: false })
    expect(onToolbar(unnamed, unnamed.pages![0]!, 'tasks.acme')).toBe(false)
    const foreign = { ...page('acme', 'x', 'toolbar'), source: 'addon:other' }
    expect(onToolbar(projectPin('acme'), foreign, 'tasks.acme')).toBe(false)
  })
})

describe('a toolbar: true group', () => {
  it('6. shows from its own file and from a repository that is no project; a project’s on its key only', () => {
    // The workspace's own file, an ad-hoc pin: always.
    expect(toolbarPinShown({ discoveredBy: null, addons: [] }, null)).toBe(true)
    expect(toolbarPinShown({ discoveredBy: null }, 'tasks.acme')).toBe(true)
    // A discovered repository no add-on names a workspace for: always.
    expect(toolbarPinShown({ discoveredBy: '/work/lib/.clave/x.clave' }, null)).toBe(true)
    expect(toolbarPinShown(projectPin('acme', { workspace: false }), 'tasks.other')).toBe(true)
    // A discovered project: on its own workspace only.
    expect(toolbarPinShown(projectPin('acme'), 'tasks.acme')).toBe(true)
    expect(toolbarPinShown(projectPin('acme'), 'tasks.other')).toBe(false)
    expect(toolbarPinShown(projectPin('acme'), null)).toBe(false)
    // 25 discovered projects' toolbar groups in a workspace with no key: none.
    const pins = Array.from({ length: 25 }, (_, i) => projectPin(`p${i}`))
    expect(pins.filter((pin) => toolbarPinShown(pin, undefined))).toEqual([])
  })
})
