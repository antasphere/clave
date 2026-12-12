import { describe, expect, it } from 'vitest'
import { nextUnread, pageId, visiblePageId } from './page-dots'
import type { GroupPage } from '../store/session-types'

const page = (key: string, serverId = 'local'): GroupPage => ({
  key,
  id: key.split('/').pop()!,
  title: key,
  serverId
})

describe('the dot on a page button (PRDCT-6246)', () => {
  const a = pageId('local', 'tasks/acme/board')
  const b = pageId('local', 'tasks/acme/notes')

  it('lights when the folder changed while another thing was on screen', () => {
    expect(nextUnread({}, a, true, null)).toEqual({ [a]: true })
    expect(nextUnread({}, a, true, b)).toEqual({ [a]: true })
  })

  it('never lights for the page being looked at, nor for a build that changed nothing', () => {
    expect(nextUnread({}, a, true, a)).toEqual({})
    expect(nextUnread({}, a, false, null)).toEqual({})
  })

  it('keeps the dots it had', () => {
    const before = { [b]: true as const }
    expect(nextUnread(before, a, true, null)).toEqual({ [a]: true, [b]: true })
    expect(nextUnread(before, b, true, null)).toBe(before)
  })

  it('names the page on screen only while its group’s layer is up', () => {
    const shown = { groupId: 'g1', page: page('tasks/acme/board') }
    expect(visiblePageId(shown, 'g1')).toBe(a)
    expect(visiblePageId(shown, 'g2')).toBeNull()
    expect(visiblePageId(shown, null)).toBeNull()
    expect(visiblePageId(null, 'g1')).toBeNull()
  })

  it('tells servers apart', () => {
    expect(pageId('local', 'tasks/acme/board')).not.toBe(pageId('srv', 'tasks/acme/board'))
  })
})
