import { describe, expect, it } from 'vitest'
import {
  chainRenames,
  handoverEvents,
  handoverOpeners,
  handoverPlan,
  handoverPreview,
  HandoverRefusal,
  HandoverSessionUnknown,
  type HandoverPlan,
  type HandoverRecord
} from './handover-rules'
import type { WorkAssignment } from './work-rules'

// Session ids are UUIDs on the records; these read as their part in a test.
const ID = {
  opener: '00000000-0000-4000-8000-000000000001',
  from: '00000000-0000-4000-8000-000000000002',
  to: '00000000-0000-4000-8000-000000000003',
  next: '00000000-0000-4000-8000-000000000004',
  helper: '00000000-0000-4000-8000-000000000005',
  page: '00000000-0000-4000-8000-000000000006',
  wave: '00000000-0000-4000-8000-000000000007',
  child: '00000000-0000-4000-8000-000000000008',
  c1: '00000000-0000-4000-8000-000000000011',
  c2: '00000000-0000-4000-8000-000000000012',
  c3: '00000000-0000-4000-8000-000000000013',
  c4: '00000000-0000-4000-8000-000000000014',
  c5: '00000000-0000-4000-8000-000000000015',
  ghost: '00000000-0000-4000-8000-00000000000f'
} as const

const NAME = 'Lane · Invoice export'
const NOW = 1000

const tab = (id: string, name: string, over: Partial<HandoverRecord> = {}): HandoverRecord => ({
  id,
  name,
  workspaceId: 'ws',
  windowKey: 'w1',
  ...over
})

const lane = (over: Partial<WorkAssignment> = {}): WorkAssignment => ({
  unit: 'lane-invoice',
  kind: 'lane',
  label: 'Invoice export',
  role: 'lead',
  standing: 'current',
  joinedAt: 10,
  since: 10,
  ...over
})

/** The records once a plan is written, as the host writes it. */
function written(all: HandoverRecord[], plan: HandoverPlan): HandoverRecord[] {
  return all.map((r) => {
    const next = { ...r }
    for (const n of plan.renamed) if (n.id === r.id) next.name = n.name
    for (const n of plan.nested) if (n.id === r.id) next.under = n.under
    for (const o of plan.openers) if (o.id === r.id) next.openedBy = o.openedBy
    for (const w of plan.work) if (w.id === r.id) next.work = w.work
    return next
  })
}

const refusal = (fn: () => unknown): string => {
  try {
    fn()
  } catch (error) {
    if (error instanceof HandoverRefusal) return error.message
    throw error
  }
  throw new Error('not refused')
}

describe('a fold: the successor takes the name, the earlier sessions are numbered under it', () => {
  it('folds a first handover', () => {
    const all = [
      tab(ID.opener, 'Wave · Billing'),
      tab(ID.from, NAME, { openedBy: ID.opener }),
      tab(ID.to, 'New tab', { openedBy: ID.from })
    ]
    expect(handoverPlan(all, ID.from, ID.to, {}, NOW)).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'fold',
      name: NAME,
      changed: true,
      renamed: [
        { id: ID.from, name: `(1/2) ${NAME}` },
        { id: ID.to, name: NAME }
      ],
      nested: [{ id: ID.from, under: ID.to }],
      openers: [{ id: ID.to, openedBy: ID.opener }],
      work: [],
      fold: [ID.from],
      placeSuccessor: 'before'
    })
  })

  it('renumbers the earlier session at a second handover', () => {
    const all = [
      tab(ID.opener, 'Wave · Billing'),
      tab(ID.from, `(1/2) ${NAME}`, { under: ID.to, openedBy: ID.opener }),
      tab(ID.to, NAME, { openedBy: ID.opener }),
      tab(ID.next, 'New tab', { openedBy: ID.to })
    ]
    expect(handoverPlan(all, ID.to, ID.next, {}, NOW)).toEqual({
      from: ID.to,
      to: ID.next,
      kind: 'fold',
      name: NAME,
      changed: true,
      renamed: [
        { id: ID.from, name: `(1/3) ${NAME}` },
        { id: ID.to, name: `(2/3) ${NAME}` },
        { id: ID.next, name: NAME }
      ],
      nested: [
        { id: ID.from, under: ID.next },
        { id: ID.to, under: ID.next }
      ],
      openers: [{ id: ID.next, openedBy: ID.opener }],
      work: [],
      fold: [ID.from, ID.to],
      placeSuccessor: 'before'
    })
  })

  it('keeps the ranks when the middle record is gone, never closing them up', () => {
    const all = [
      tab(ID.c1, `(1/3) ${NAME}`, { under: ID.from }),
      tab(ID.from, NAME),
      tab(ID.to, 'New tab')
    ]
    expect(handoverPlan(all, ID.from, ID.to, {}, NOW)).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'fold',
      name: NAME,
      changed: true,
      renamed: [
        { id: ID.c1, name: `(1/4) ${NAME}` },
        { id: ID.from, name: `(3/4) ${NAME}` },
        { id: ID.to, name: NAME }
      ],
      nested: [
        { id: ID.c1, under: ID.to },
        { id: ID.from, under: ID.to }
      ],
      openers: [],
      work: [],
      fold: [ID.c1, ID.from],
      placeSuccessor: 'before'
    })
  })

  it('continues a chain folded by hand', () => {
    const chain = [ID.c1, ID.c2, ID.c3, ID.c4, ID.c5]
    const all = [
      // Listed out of order: the ranks order them, not the records.
      ...[...chain]
        .reverse()
        .map((id) => tab(id, `(${chain.indexOf(id) + 1}/6) ${NAME}`, { under: ID.from })),
      tab(ID.from, NAME),
      tab(ID.to, 'New tab')
    ]
    expect(handoverPlan(all, ID.from, ID.to, {}, NOW)).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'fold',
      name: NAME,
      changed: true,
      renamed: [
        ...chain.map((id, i) => ({ id, name: `(${i + 1}/7) ${NAME}` })),
        { id: ID.from, name: `(6/7) ${NAME}` },
        { id: ID.to, name: NAME }
      ],
      nested: [...chain.map((id) => ({ id, under: ID.to })), { id: ID.from, under: ID.to }],
      openers: [],
      work: [],
      fold: [...chain, ID.from],
      placeSuccessor: 'before'
    })
  })

  it('reads the rank of the holder from the count when only the first ranks are left', () => {
    const all = [
      tab(ID.c1, `(1/6) ${NAME}`, { under: ID.from }),
      tab(ID.c2, `(2/6) ${NAME}`, { under: ID.from }),
      tab(ID.from, NAME),
      tab(ID.to, 'New tab')
    ]
    expect(handoverPlan(all, ID.from, ID.to, {}, NOW)).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'fold',
      name: NAME,
      changed: true,
      renamed: [
        { id: ID.c1, name: `(1/7) ${NAME}` },
        { id: ID.c2, name: `(2/7) ${NAME}` },
        { id: ID.from, name: `(6/7) ${NAME}` },
        { id: ID.to, name: NAME }
      ],
      nested: [
        { id: ID.c1, under: ID.to },
        { id: ID.c2, under: ID.to },
        { id: ID.from, under: ID.to }
      ],
      openers: [],
      work: [],
      fold: [ID.c1, ID.c2, ID.from],
      placeSuccessor: 'before'
    })
  })

  it('moves the helpers nested under the holder without renaming them, and leaves a hidden one', () => {
    const all = [
      tab(ID.helper, 'Verifier', { under: ID.from }),
      tab(ID.c1, `(1/2) ${NAME}`, { under: ID.from }),
      tab(ID.page, 'Page server', { under: ID.from, hidden: true }),
      tab(ID.from, NAME),
      tab(ID.to, 'New tab')
    ]
    expect(handoverPlan(all, ID.from, ID.to, {}, NOW)).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'fold',
      name: NAME,
      changed: true,
      renamed: [
        { id: ID.c1, name: `(1/3) ${NAME}` },
        { id: ID.from, name: `(2/3) ${NAME}` },
        { id: ID.to, name: NAME }
      ],
      nested: [
        { id: ID.c1, under: ID.to },
        { id: ID.helper, under: ID.to },
        { id: ID.from, under: ID.to }
      ],
      openers: [],
      work: [],
      fold: [ID.c1, ID.from, ID.helper],
      placeSuccessor: 'before'
    })
  })

  it('counts no hidden session in the chain, even one numbered under the holder’s name', () => {
    // A session that is no tab of the sidebar (a page's server) is not part
    // of a chain: not counted, not renamed, not moved under the successor.
    const all = [
      tab(ID.page, `(1/2) ${NAME}`, { under: ID.from, hidden: true }),
      tab(ID.from, NAME),
      tab(ID.to, 'New tab')
    ]
    expect(handoverPlan(all, ID.from, ID.to, {}, NOW)).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'fold',
      name: NAME,
      changed: true,
      renamed: [
        { id: ID.from, name: `(1/2) ${NAME}` },
        { id: ID.to, name: NAME }
      ],
      nested: [{ id: ID.from, under: ID.to }],
      openers: [],
      work: [],
      fold: [ID.from],
      placeSuccessor: 'before'
    })
  })

  it('gives the successor the place of a holder nested under another tab', () => {
    const all = [
      tab(ID.wave, 'Wave · Billing'),
      tab(ID.from, NAME, { under: ID.wave }),
      tab(ID.to, 'New tab')
    ]
    expect(handoverPlan(all, ID.from, ID.to, {}, NOW)).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'fold',
      name: NAME,
      changed: true,
      renamed: [
        { id: ID.from, name: `(1/2) ${NAME}` },
        { id: ID.to, name: NAME }
      ],
      nested: [
        { id: ID.to, under: ID.wave },
        { id: ID.from, under: ID.to }
      ],
      openers: [],
      work: [],
      fold: [ID.from],
      placeSuccessor: 'before'
    })
  })

  it('re-points the openers: the successor gets the holder’s, the tabs the holder opened get the successor', () => {
    const all = [
      tab(ID.opener, 'Wave · Billing'),
      tab(ID.from, NAME, { openedBy: ID.opener }),
      tab(ID.child, 'Helper', { openedBy: ID.from }),
      tab(ID.to, 'New tab', { openedBy: ID.from })
    ]
    expect(handoverPlan(all, ID.from, ID.to, {}, NOW)).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'fold',
      name: NAME,
      changed: true,
      renamed: [
        { id: ID.from, name: `(1/2) ${NAME}` },
        { id: ID.to, name: NAME }
      ],
      nested: [{ id: ID.from, under: ID.to }],
      openers: [
        { id: ID.to, openedBy: ID.opener },
        { id: ID.child, openedBy: ID.to }
      ],
      work: [],
      fold: [ID.from],
      placeSuccessor: 'before'
    })
  })

  it('lets the successor keep its own opener when it opened the holder, and clears it when the holder has none', () => {
    const openedByTo = [
      tab(ID.opener, 'Wave · Billing'),
      tab(ID.from, NAME, { openedBy: ID.to }),
      tab(ID.to, 'New tab', { openedBy: ID.opener })
    ]
    expect(handoverPlan(openedByTo, ID.from, ID.to, {}, NOW).openers).toEqual([])
    const nobody = [tab(ID.from, NAME), tab(ID.to, 'New tab', { openedBy: ID.from })]
    expect(handoverPlan(nobody, ID.from, ID.to, {}, NOW)).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'fold',
      name: NAME,
      changed: true,
      renamed: [
        { id: ID.from, name: `(1/2) ${NAME}` },
        { id: ID.to, name: NAME }
      ],
      nested: [{ id: ID.from, under: ID.to }],
      openers: [{ id: ID.to, openedBy: null }],
      work: [],
      fold: [ID.from],
      placeSuccessor: 'before'
    })
  })

  it('names the chain after the name passed, trimmed', () => {
    const all = [
      tab(ID.c1, `(1/2) ${NAME}`, { under: ID.from }),
      tab(ID.from, NAME),
      tab(ID.to, 'New tab')
    ]
    expect(handoverPlan(all, ID.from, ID.to, { name: '  Lane · CSV export ' }, NOW)).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'fold',
      name: 'Lane · CSV export',
      changed: true,
      renamed: [
        { id: ID.c1, name: '(1/3) Lane · CSV export' },
        { id: ID.from, name: '(2/3) Lane · CSV export' },
        { id: ID.to, name: 'Lane · CSV export' }
      ],
      nested: [
        { id: ID.c1, under: ID.to },
        { id: ID.from, under: ID.to }
      ],
      openers: [],
      work: [],
      fold: [ID.c1, ID.from],
      placeSuccessor: 'before'
    })
  })

  it('takes a successor nested under the holder out first, so no loop is written', () => {
    const all = [
      tab(ID.wave, 'Wave · Billing'),
      tab(ID.from, NAME, { under: ID.wave }),
      tab(ID.to, 'New tab', { under: ID.from, openedBy: ID.from })
    ]
    const plan = handoverPlan(all, ID.from, ID.to, {}, NOW)
    expect(plan).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'fold',
      name: NAME,
      changed: true,
      renamed: [
        { id: ID.from, name: `(1/2) ${NAME}` },
        { id: ID.to, name: NAME }
      ],
      nested: [
        { id: ID.to, under: ID.wave },
        { id: ID.from, under: ID.to }
      ],
      openers: [{ id: ID.to, openedBy: null }],
      work: [],
      fold: [ID.from],
      placeSuccessor: 'before'
    })
    const after = written(all, plan)
    expect(after.find((r) => r.id === ID.to)?.under).toBe(ID.wave)
    expect(after.find((r) => r.id === ID.from)?.under).toBe(ID.to)
  })

  it('rewrites no name that already reads so', () => {
    const all = [tab(ID.from, NAME), tab(ID.to, NAME)]
    expect(handoverPlan(all, ID.from, ID.to, {}, NOW).renamed).toEqual([
      { id: ID.from, name: `(1/2) ${NAME}` }
    ])
  })

  it('keeps the place of a successor the holder is nested under', () => {
    const all = [tab(ID.to, 'New tab'), tab(ID.from, NAME, { under: ID.to })]
    expect(handoverPlan(all, ID.from, ID.to, {}, NOW).nested).toEqual([])
  })

  it('answers the same call twice as made, with nothing to write', () => {
    const all = [
      tab(ID.opener, 'Wave · Billing'),
      tab(ID.from, NAME, { openedBy: ID.opener }),
      tab(ID.to, 'New tab', { openedBy: ID.from })
    ]
    const once = written(all, handoverPlan(all, ID.from, ID.to, {}, NOW))
    expect(handoverPlan(once, ID.from, ID.to, {}, NOW)).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'fold',
      name: NAME,
      changed: false,
      renamed: [],
      nested: [],
      openers: [],
      work: [],
      fold: [],
      placeSuccessor: 'before'
    })
  })
})

describe('the refusals, in their order', () => {
  const base = (): HandoverRecord[] => [tab(ID.from, NAME), tab(ID.to, 'New tab')]

  it('refuses a tab handing over to itself', () => {
    expect(refusal(() => handoverPlan(base(), ID.from, ID.from, {}, NOW))).toBe(
      'A tab cannot hand over to itself'
    )
  })

  it('names the id nobody knows', () => {
    for (const [from, to, unknown] of [
      [ID.ghost, ID.to, ID.ghost],
      [ID.from, ID.ghost, ID.ghost]
    ]) {
      let thrown: unknown
      try {
        handoverPlan(base(), from, to, {}, NOW)
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(HandoverSessionUnknown)
      expect((thrown as HandoverSessionUnknown).id).toBe(unknown)
    }
  })

  it('refuses a session that is no tab, on either side', () => {
    expect(
      refusal(() =>
        handoverPlan(
          [tab(ID.from, NAME, { hidden: true }), tab(ID.to, 'x')],
          ID.from,
          ID.to,
          {},
          NOW
        )
      )
    ).toBe('This session is not a tab of the sidebar: only a tab hands over')
    expect(
      refusal(() =>
        handoverPlan(
          [tab(ID.from, NAME), tab(ID.to, 'x', { hidden: true })],
          ID.from,
          ID.to,
          {},
          NOW
        )
      )
    ).toBe('That session is not a tab of the sidebar: a tab hands over to a tab')
  })

  it('refuses two tabs of different workspaces or windows, an absent key reading as none', () => {
    expect(
      refusal(() =>
        handoverPlan(
          [tab(ID.from, NAME), tab(ID.to, 'x', { workspaceId: 'other' })],
          ID.from,
          ID.to,
          {},
          NOW
        )
      )
    ).toBe(
      'The two tabs are in different workspaces: a tab hands over to a tab of its own workspace'
    )
    expect(
      refusal(() =>
        handoverPlan(
          [tab(ID.from, NAME), tab(ID.to, 'x', { windowKey: 'w2' })],
          ID.from,
          ID.to,
          {},
          NOW
        )
      )
    ).toBe(
      'The two tabs are in different windows: move the successor into the other window first, then hand over'
    )
    expect(
      handoverPlan(
        [
          { id: ID.from, name: NAME, windowKey: null, workspaceId: null },
          { id: ID.to, name: 'x' }
        ],
        ID.from,
        ID.to,
        {},
        NOW
      ).changed
    ).toBe(true)
  })

  it('refuses a tab that already handed over to another', () => {
    const all = [
      tab(ID.from, `(1/2) ${NAME}`, { under: ID.to }),
      tab(ID.to, NAME),
      tab(ID.next, 'New tab')
    ]
    expect(refusal(() => handoverPlan(all, ID.from, ID.next, {}, NOW))).toBe(
      `That tab already handed over: "${NAME}" (${ID.to}) holds its role now. Hand over from that tab`
    )
  })

  it('refuses a tab that does not hold its role now', () => {
    const all = [tab(ID.from, NAME, { work: lane({ standing: 'superseded' }) }), tab(ID.to, 'x')]
    expect(refusal(() => handoverPlan(all, ID.from, ID.to, {}, NOW))).toBe(
      'That tab does not hold its role in "Invoice export" now (its standing is superseded): hand over from the tab that holds it'
    )
  })

  it('refuses a plain tab handing over to a tab that works on a lane', () => {
    const all = [tab(ID.from, NAME), tab(ID.to, 'x', { work: lane() })]
    expect(refusal(() => handoverPlan(all, ID.from, ID.to, {}, NOW))).toBe(
      'That tab works on the lane "Invoice export": a tab that works on no wave or lane cannot hand over to it'
    )
  })

  it('refuses a successor that already has earlier sessions of its own', () => {
    const all = [
      tab(ID.c1, '(1/2) Lane · Reports', { under: ID.to }),
      tab(ID.to, 'Lane · Reports'),
      tab(ID.from, NAME)
    ]
    expect(refusal(() => handoverPlan(all, ID.from, ID.to, {}, NOW))).toBe(
      '"Lane · Reports" already has earlier sessions folded under it: a tab takes over from one tab. Nest this tab under it with clave_attach_session instead'
    )
  })
})

describe('a role: the work rules transfer it, nothing is nested', () => {
  it('offers and accepts in one plan, the predecessor numbered', () => {
    const all = [
      tab(ID.opener, 'Wave · Billing'),
      tab(ID.from, NAME, { work: lane(), openedBy: ID.opener }),
      tab(ID.to, 'New tab', { openedBy: ID.from })
    ]
    expect(handoverPlan(all, ID.from, ID.to, {}, NOW)).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'role',
      name: NAME,
      changed: true,
      renamed: [
        { id: ID.from, name: `(1/2) ${NAME}` },
        { id: ID.to, name: NAME }
      ],
      nested: [],
      openers: [{ id: ID.to, openedBy: ID.opener }],
      work: [
        {
          id: ID.to,
          work: lane({ standing: 'current', joinedAt: NOW, since: NOW, from: ID.from })
        },
        { id: ID.from, work: lane({ standing: 'superseded', since: NOW }) }
      ],
      fold: [],
      placeSuccessor: 'after'
    })
  })

  it('accepts alone for a successor already offered the role', () => {
    const all = [
      tab(ID.from, NAME, { work: lane() }),
      tab(ID.to, 'New tab', {
        work: lane({ standing: 'pending', joinedAt: 50, since: 50, from: ID.from })
      })
    ]
    expect(handoverPlan(all, ID.from, ID.to, {}, NOW)).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'role',
      name: NAME,
      changed: true,
      renamed: [
        { id: ID.from, name: `(1/2) ${NAME}` },
        { id: ID.to, name: NAME }
      ],
      nested: [],
      openers: [],
      work: [
        { id: ID.to, work: lane({ standing: 'current', joinedAt: 50, since: NOW, from: ID.from }) },
        { id: ID.from, work: lane({ standing: 'superseded', since: NOW }) }
      ],
      fold: [],
      placeSuccessor: 'after'
    })
  })

  it('refuses in the work rules’ own words', () => {
    const all = [
      tab(ID.from, NAME, { work: lane() }),
      tab(ID.to, 'x', { work: lane({ unit: 'lane-other', label: 'Reports' }) })
    ]
    expect(refusal(() => handoverPlan(all, ID.from, ID.to, {}, NOW))).toBe(
      'That tab is the current lead of "Reports"; it cannot take "Invoice export" over too'
    )
  })

  it('answers a role already transferred as made', () => {
    const all = [
      tab(ID.from, `(1/2) ${NAME}`, { work: lane({ standing: 'superseded', since: 50 }) }),
      tab(ID.to, NAME, { work: lane({ since: 50, from: ID.from }) })
    ]
    expect(handoverPlan(all, ID.from, ID.to, {}, NOW)).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'role',
      name: NAME,
      changed: false,
      renamed: [],
      nested: [],
      openers: [],
      work: [],
      fold: [],
      placeSuccessor: 'after'
    })
  })
})

describe('the facts a written plan tells the windows', () => {
  it('tells the work, the names, the nest links and the openers, in that order', () => {
    const plan = {
      changed: true,
      work: [{ id: ID.to, work: lane() }],
      renamed: [{ id: ID.from, name: `(1/2) ${NAME}` }],
      nested: [{ id: ID.from, under: ID.to }],
      openers: [{ id: ID.to, openedBy: null }]
    }
    expect(handoverEvents(plan)).toEqual([
      { _tag: 'session.work_changed', id: ID.to, work: lane() },
      { _tag: 'session.renamed', id: ID.from, name: `(1/2) ${NAME}` },
      { _tag: 'session.nested', id: ID.from, under: ID.to },
      { _tag: 'session.opener_changed', id: ID.to, openedBy: null }
    ])
    expect(handoverEvents({ ...plan, changed: false })).toEqual([])
  })
})

describe('the openers of a handover, by ids (`handoverOpeners`)', () => {
  it('gives the successor the holder’s opener, and the tabs the holder opened the successor', () => {
    const all = [
      tab(ID.opener, 'Coordinator'),
      tab(ID.from, NAME, { openedBy: ID.opener }),
      tab(ID.to, 'next'),
      tab(ID.helper, 'helper', { openedBy: ID.from }),
      tab(ID.child, 'other', { openedBy: ID.opener })
    ]
    expect(handoverOpeners(all, ID.from, ID.to)).toEqual([
      { id: ID.to, openedBy: ID.opener },
      { id: ID.helper, openedBy: ID.to }
    ])
  })

  it('lets a successor that opened the holder keep its own, and clears one the holder lacks', () => {
    const opened = [
      tab(ID.to, 'next', { openedBy: ID.opener }),
      tab(ID.from, NAME, { openedBy: ID.to })
    ]
    expect(handoverOpeners(opened, ID.from, ID.to)).toEqual([])
    const none = [tab(ID.from, NAME), tab(ID.to, 'next', { openedBy: ID.opener })]
    expect(handoverOpeners(none, ID.from, ID.to)).toEqual([{ id: ID.to, openedBy: null }])
    // The successor already answering the holder's opener: nothing to write.
    const same = [
      tab(ID.from, NAME, { openedBy: ID.opener }),
      tab(ID.to, 'next', { openedBy: ID.opener })
    ]
    expect(handoverOpeners(same, ID.from, ID.to)).toEqual([])
  })

  it('answers nothing for an id nobody knows', () => {
    const all = [tab(ID.from, NAME), tab(ID.to, 'next')]
    expect(handoverOpeners(all, ID.ghost, ID.to)).toEqual([])
    expect(handoverOpeners(all, ID.from, ID.ghost)).toEqual([])
  })
})

describe('the preview of a successor not opened yet', () => {
  it('says what it will inherit, and the shape', () => {
    const all = [
      tab(ID.wave, 'Wave · Billing'),
      tab(ID.from, NAME, { under: ID.wave, openedBy: ID.opener }),
      tab(ID.opener, 'Coordinator'),
      tab(ID.next, 'Lane · Reports', { work: lane(), workspaceId: null })
    ]
    expect(handoverPreview(all, ID.from)).toEqual({
      name: NAME,
      under: ID.wave,
      openedBy: ID.opener,
      workspaceId: 'ws',
      kind: 'fold'
    })
    expect(handoverPreview(all, ID.next)).toEqual({
      name: 'Lane · Reports',
      under: null,
      openedBy: null,
      workspaceId: null,
      kind: 'role'
    })
  })

  it('refuses on the side of the holder alone', () => {
    expect(() => handoverPreview([], ID.ghost)).toThrow(HandoverSessionUnknown)
    expect(refusal(() => handoverPreview([tab(ID.from, NAME, { hidden: true })], ID.from))).toBe(
      'This session is not a tab of the sidebar: only a tab hands over'
    )
    expect(
      refusal(() =>
        handoverPreview(
          [tab(ID.from, `(1/2) ${NAME}`, { under: ID.to }), tab(ID.to, NAME)],
          ID.from
        )
      )
    ).toBe(
      `That tab already handed over: "${NAME}" (${ID.to}) holds its role now. Hand over from that tab`
    )
    expect(
      refusal(() =>
        handoverPreview([tab(ID.from, NAME, { work: lane({ standing: 'completed' }) })], ID.from)
      )
    ).toBe(
      'That tab does not hold its role in "Invoice export" now (its standing is completed): hand over from the tab that holds it'
    )
  })
})

/** A rename as the host makes it: the chain first read, then the tab's own
 *  name and the chain's written. */
function renamedTo(all: HandoverRecord[], id: string, name: string): HandoverRecord[] {
  const before = all.find((r) => r.id === id)!.name
  const chain = chainRenames(all, id, before, name)
  return all.map((r) => {
    if (r.id === id) return { ...r, name }
    const c = chain.find((x) => x.id === r.id)
    return c ? { ...r, name: c.name } : r
  })
}

describe('a rename carries the chain (`chainRenames`, PRDCT-5678)', () => {
  const RENAMED = 'Lane · Ledger'
  it('renames the sessions folded under the tab, rank and count kept', () => {
    const all = [
      tab(ID.c1, `(1/3) ${NAME}`, { under: ID.to }),
      tab(ID.c2, `(2/3) ${NAME}`, { under: ID.to }),
      tab(ID.to, NAME)
    ]
    expect(chainRenames(all, ID.to, NAME, RENAMED)).toEqual([
      { id: ID.c1, name: `(1/3) ${RENAMED}` },
      { id: ID.c2, name: `(2/3) ${RENAMED}` }
    ])
  })
  it('renames the superseded holders of the role the tab holds, in its unit alone', () => {
    const all = [
      tab(ID.c1, `(1/2) ${NAME}`, { work: lane({ standing: 'superseded', since: 50 }) }),
      tab(ID.c2, `(1/2) ${NAME}`, {
        work: lane({ unit: 'lane-other', standing: 'superseded', since: 50 })
      }),
      tab(ID.c3, `(1/2) ${NAME}`, { work: lane({ role: 'verifier', standing: 'superseded' }) }),
      tab(ID.to, NAME, { work: lane({ since: 50, from: ID.c1 }) })
    ]
    expect(chainRenames(all, ID.to, NAME, RENAMED)).toEqual([
      { id: ID.c1, name: `(1/2) ${RENAMED}` }
    ])
  })
  it('never touches a tab numbered under another name, a hidden one, or a tab of no chain', () => {
    const all = [
      tab(ID.c1, `(1/2) Another lane`, { under: ID.to }),
      tab(ID.c2, `(1/2) ${NAME}`, { under: ID.to, hidden: true }),
      tab(ID.c3, `(1/2) ${NAME}`),
      tab(ID.helper, 'Verifier', { under: ID.to }),
      tab(ID.to, NAME)
    ]
    expect(chainRenames(all, ID.to, NAME, RENAMED)).toEqual([])
  })
  it('renames nothing when the name does not change or the new one is empty', () => {
    const all = [tab(ID.c1, `(1/2) ${NAME}`, { under: ID.to }), tab(ID.to, NAME)]
    expect(chainRenames(all, ID.to, NAME, NAME)).toEqual([])
    expect(chainRenames(all, ID.to, NAME, '  ')).toEqual([])
  })

  it('a renamed successor keeps one chain: the next handover numbers it (1/3), (2/3) under the new name', () => {
    // E hands over to F, F is renamed, F hands over to G.
    const E = ID.c1
    const F = ID.c2
    const G = ID.c3
    let all = [tab(E, NAME), tab(F, 'New tab'), tab(G, 'Next tab')]
    all = written(all, handoverPlan(all, E, F, {}, NOW))
    all = renamedTo(all, F, RENAMED)
    expect(all.find((r) => r.id === E)!.name).toBe(`(1/2) ${RENAMED}`)
    const plan = handoverPlan(all, F, G, {}, NOW)
    expect(plan.renamed).toEqual([
      { id: E, name: `(1/3) ${RENAMED}` },
      { id: F, name: `(2/3) ${RENAMED}` },
      { id: G, name: RENAMED }
    ])
    expect(plan.nested).toEqual([
      { id: E, under: G },
      { id: F, under: G }
    ])
  })
  it('a handover repeated after the successor was renamed answers made, and renames nothing', () => {
    const C = ID.c1
    const D = ID.c2
    let all = [tab(C, NAME), tab(D, 'New tab')]
    all = written(all, handoverPlan(all, C, D, {}, NOW))
    all = renamedTo(all, D, RENAMED)
    const again = handoverPlan(all, C, D, {}, NOW)
    expect(again.changed).toBe(false)
    expect(again.renamed).toEqual([])
    expect(again.nested).toEqual([])
  })
  it('a tab folded under the successor with a name numbered under ANOTHER name is made, never renumbered', () => {
    const all = [tab(ID.from, `(1/2) Another lane`, { under: ID.to }), tab(ID.to, NAME)]
    expect(handoverPlan(all, ID.from, ID.to, {}, NOW)).toEqual({
      from: ID.from,
      to: ID.to,
      kind: 'fold',
      name: NAME,
      changed: false,
      renamed: [],
      nested: [],
      openers: [],
      work: [],
      fold: [],
      placeSuccessor: 'before'
    })
  })
  it('a renamed lead hands its role over under the new name: (1/3), (2/3)', () => {
    const P = ID.c1
    const L = ID.c2
    const N = ID.c3
    let all = [
      tab(P, `(1/2) ${NAME}`, { work: lane({ standing: 'superseded', since: 50 }) }),
      tab(L, NAME, { work: lane({ since: 50, from: P }) }),
      tab(N, 'New tab')
    ]
    all = renamedTo(all, L, RENAMED)
    expect(all.find((r) => r.id === P)!.name).toBe(`(1/2) ${RENAMED}`)
    const plan = handoverPlan(all, L, N, {}, NOW)
    expect(plan.renamed).toEqual([
      { id: P, name: `(1/3) ${RENAMED}` },
      { id: L, name: `(2/3) ${RENAMED}` },
      { id: N, name: RENAMED }
    ])
  })
})
