import { describe, expect, it } from 'vitest'
import type { HistoryItem, SessionEvent, SessionGoal } from '../../../src/shared/session-model'
import { SESSION_GOAL_STATUSES } from '../../../src/shared/session-model'
import { GOAL_STATUS_LABEL, emptyStatus, reduceStatus, standingStatus } from './terminal-status'

const goal = (status: SessionGoal['status'], objective = 'Every test passes'): SessionEvent => ({
  type: 'goal',
  goal: { objective, status }
})
const items = (...events: SessionEvent[]): HistoryItem[] => events.map((event) => ({ event }))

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

  it('has words for every status the contract names', () => {
    expect(Object.keys(GOAL_STATUS_LABEL).sort()).toEqual([...SESSION_GOAL_STATUSES].sort())
    for (const status of SESSION_GOAL_STATUSES) expect(GOAL_STATUS_LABEL[status]).toMatch(/^Goal /)
  })
})

describe('what a page of the past says of the standing status', () => {
  it('takes the last goal and the last context reading, whatever came between', () => {
    const page = items(
      goal('active'),
      { type: 'context_usage', used: 10, window: 100 },
      { type: 'assistant_text', delta: 'working', final: true },
      goal('paused'),
      { type: 'context_usage', used: 20, window: 100 },
      { type: 'state_change', state: 'done' }
    )
    expect(standingStatus(page)).toEqual([
      { type: 'context_usage', used: 20, window: 100 },
      { type: 'goal', goal: { objective: 'Every test passes', status: 'paused' } }
    ])
    const status = standingStatus(page).reduce((s, event) => reduceStatus(s, event), emptyStatus)
    expect(status.goal?.status).toBe('paused')
    expect(status.contextUsed).toBe(20)
  })

  it('says nothing of what the page does not hold', () => {
    expect(standingStatus([])).toEqual([])
    expect(standingStatus(items({ type: 'state_change', state: 'done' }))).toEqual([])
    expect(standingStatus(items(goal('complete')))).toEqual([goal('complete')])
  })
})
