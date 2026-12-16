import { describe, expect, it } from 'vitest'
import { pageId } from './page-dots'
import { pageKeyOf, showsPage, variantPage } from './page-variants'
import type { GroupPage } from '../store/session-types'

const sync: GroupPage = {
  key: 'tasks/acme-1a2b3c4d/sync',
  id: 'sync',
  title: 'Sync',
  icon: 'bolt',
  color: 'purple',
  serverId: 'local',
  source: 'addon:tasks',
  placement: 'toolbar',
  variants: true
}

describe('a page’s variants in a window (PRDCT-6489)', () => {
  it('cuts a variant off a key, and leaves a page’s own key as it is', () => {
    expect(pageKeyOf(`${sync.key}~02`)).toBe(sync.key)
    expect(pageKeyOf(sync.key)).toBe(sync.key)
  })

  it('makes a variant a page of its own: its key, the two titles, the look kept, no arrow', () => {
    const page = variantPage(sync, { id: '01', label: 'Cycle 01 · closed', key: `${sync.key}~01` })
    expect(page).toEqual({
      key: `${sync.key}~01`,
      id: 'sync',
      title: 'Sync · Cycle 01 · closed',
      icon: 'bolt',
      color: 'purple',
      serverId: 'local',
      source: 'addon:tasks',
      placement: 'toolbar'
    })
    expect(page).not.toHaveProperty('variants')
  })

  it('says whether the page on screen is the page or one of its variants, on its server', () => {
    expect(showsPage(pageId('local', sync.key), 'local', sync.key)).toBe(true)
    expect(showsPage(pageId('local', `${sync.key}~02`), 'local', sync.key)).toBe(true)
    expect(showsPage(pageId('srv~a', `${sync.key}~02`), 'srv~a', sync.key)).toBe(true)
    expect(showsPage(null, 'local', sync.key)).toBe(false)
    // Another server's, another page, a page whose key starts like this one's.
    expect(showsPage(pageId('other', `${sync.key}~02`), 'local', sync.key)).toBe(false)
    expect(showsPage(pageId('local', 'tasks/acme-1a2b3c4d/board'), 'local', sync.key)).toBe(false)
    expect(showsPage(pageId('local', `${sync.key}-more`), 'local', sync.key)).toBe(false)
    expect(showsPage(pageId('local', `${sync.key}~`), 'local', sync.key)).toBe(false)
  })
})
