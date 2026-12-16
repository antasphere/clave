import { describe, expect, it, vi } from 'vitest'
import type { Artefact } from '@clave/contract/artefacts/model'

vi.mock('../../store/artefact-store', () => ({ useArtefactStore: () => undefined }))
vi.mock('../../store/session-store', () => ({ useSessionStore: () => undefined }))
vi.mock('../../lib/artefact-version', () => ({ shortTime: (at: string) => at.slice(11, 16) }))

import { pickerItems } from './ArtefactPicker'

/** One picker of what the panel beside a tab shows (PRDCT-5022, PRDCT-6508). */
const a = (target: string, openedAt: string): Artefact => ({
  sessionId: 's1',
  target,
  page: `${target}/index.html`,
  title: target.split('/').pop()!,
  openedAt
})
const deck = a('/work/deck', '2026-12-16T08:00:00.000Z')
const talk = a('/work/talk', '2026-12-16T09:00:00.000Z')
const page = { title: 'Dashboard', url: 'http://localhost:4000/' }

describe('the picker’s list', () => {
  it('lists the page first, then the artefacts newest first with their time', () => {
    expect(pickerItems([deck, talk], page).map((i) => [i.kind, i.title, i.hint])).toEqual([
      ['page', 'Dashboard', 'web page'],
      ['artefact', 'talk', '09:00'],
      ['artefact', 'deck', '08:00']
    ])
  })

  it('is the artefacts alone for a tab without a page, the page alone without artefacts', () => {
    expect(pickerItems([deck, talk], null).map((i) => i.key)).toEqual(['/work/talk', '/work/deck'])
    expect(pickerItems(undefined, page)).toEqual([
      { kind: 'page', key: 'page', title: 'Dashboard', hint: 'web page', tip: page.url }
    ])
    expect(pickerItems([], null)).toEqual([])
  })

  it('makes a picker of one page and one artefact', () => {
    expect(pickerItems([deck], page)).toHaveLength(2)
  })
})
