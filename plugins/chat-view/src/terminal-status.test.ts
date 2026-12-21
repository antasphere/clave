import { describe, expect, it } from 'vitest'
import type { HistoryItem, SessionEvent, SessionGoal } from '../../../src/shared/session-model'
import { SESSION_GOAL_STATUSES } from '../../../src/shared/session-model'
import { GOAL_STATUS_LABEL, emptyStatus, reduceStatus, standingStatus } from './terminal-status'

const goal = (status: SessionGoal['status'], objective = 'Every test passes'): SessionEvent => ({
  type: 'goal',
  goal: { objective, status }
})

describe("the goal in a chat's status (PRDCT-6853)", () => {
  it('starts with none, takes the one the agent says, and each change after it', () => {
    expect(emptyStatus.goal).toBeNull()
    const active = reduceStatus(emptyStatus, goal('active'))
    expect(active.goal).toEqual({ objective: 'Every test passes', status: 'active' })
    expect(reduceStatus(active, goal('complete')).goal?.status).toBe('complete')
  })

  it('drops it when the agent says the conversation has none', () => {
    const active = reduceStatus(emptyStatus, goal('active'))
    expect(reduceStatus(active, { type: 'goal', goal: null }).goal).toBeNull()
  })

  it('keeps it across the turns: a done, an interruption and a context reading change nothing of it', () => {
    let status = reduceStatus(emptyStatus, goal('active'))
    for (const event of [
      { type: 'state_change', state: 'done' },
      { type: 'turn_interrupted' },
      { type: 'context_usage', used: 10, window: 100 },
      { type: 'state_change', state: 'ended' }
    ] as SessionEvent[])
      status = reduceStatus(status, event)
    expect(status.goal).toEqual({ objective: 'Every test passes', status: 'active' })
    expect(status.contextUsed).toBe(10)
  })

  it('has words for every status the contract names, each its own', () => {
    expect(Object.keys(GOAL_STATUS_LABEL).sort()).toEqual([...SESSION_GOAL_STATUSES].sort())
    expect(GOAL_STATUS_LABEL).toEqual({
      active: 'Goal active',
      paused: 'Goal paused',
      blocked: 'Goal blocked',
      complete: 'Goal complete',
      limited: 'Goal stopped by a limit',
      stopped: 'Goal stopped'
    })
  })
})

describe('what a page of the past says of the standing status (PRDCT-6853)', () => {
  const items = (...events: SessionEvent[]): HistoryItem[] => events.map((event) => ({ event }))
  const usage = (used: number): SessionEvent => ({ type: 'context_usage', used, window: 100 })
  const apply = (status = emptyStatus, page: HistoryItem[], newest: boolean): typeof emptyStatus =>
    standingStatus(page, newest).reduce((s, event) => reduceStatus(s, event), status)

  it('the newest page says its last goal and its last context reading, whatever came between', () => {
    const page = items(
      goal('active'),
      usage(10),
      { type: 'assistant_text', delta: 'working', final: true },
      goal('paused'),
      usage(20),
      { type: 'state_change', state: 'done' }
    )
    expect(standingStatus(page, true)).toEqual([usage(20), goal('paused')])
    const status = apply(emptyStatus, page, true)
    expect(status.goal?.status).toBe('paused')
    expect(status.contextUsed).toBe(20)
  })

  it('says nothing of what the page does not hold', () => {
    expect(standingStatus([], true)).toEqual([])
    expect(standingStatus(items({ type: 'state_change', state: 'done' }), true)).toEqual([])
    expect(standingStatus(items(goal('complete')), true)).toEqual([goal('complete')])
  })

  it('an earlier page a reader scrolls back to never says its goal over the current one', () => {
    // The view drew the newest page, where the goal is complete; scrolling up
    // prepends the page before it, where the goal was set.
    const current = apply(emptyStatus, items(usage(30), goal('complete')), true)
    expect(current.goal?.status).toBe('complete')
    const earlier = items(goal('active'), usage(5))
    expect(standingStatus(earlier, false).some((event) => event.type === 'goal')).toBe(false)
    expect(apply(current, earlier, false).goal?.status).toBe('complete')
  })
})
