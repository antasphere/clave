import { describe, expect, it } from 'vitest'
import { OPEN_CALLS_MAX, reduceOpenCalls, type OpenCall } from './open-calls'
import type { SessionEvent } from './session-model'

const run = (events: SessionEvent[], start: readonly OpenCall[] = []): readonly OpenCall[] =>
  events.reduce((calls, event, i) => reduceOpenCalls(calls, event, 1000 + i), start)
const call = (id: string, parent?: string): SessionEvent => ({
  type: 'tool_call',
  id,
  name: 'Agent',
  input: { description: id },
  ...(parent ? { parent } : {})
})

describe('the calls a turn waits on (PRDCT-5397)', () => {
  it('holds a call of the turn until its result', () => {
    const open = run([call('a'), call('b'), { type: 'tool_result', id: 'a', output: 'done' }])
    expect(open.map((c) => c.id)).toEqual(['b'])
    expect(open[0]).toMatchObject({
      name: 'Agent',
      input: { description: 'b' },
      startedAt: 1001,
      lastActiveAt: 1001,
      toolCount: 0,
      contextUsed: null,
      model: null
    })
  })

  it('counts its subagent’s calls and readings as its activity, never as calls of the turn', () => {
    const open = run([
      call('a'),
      call('a-1', 'a'),
      call('a-2', 'a'),
      { type: 'context_usage', used: 9_000, window: null, parent: 'a' },
      { type: 'subagent_model', parent: 'a', model: 'claude-haiku-5-5' },
      { type: 'tool_result', id: 'a-1', output: 'x', parent: 'a' } as SessionEvent
    ])
    expect(open).toEqual([
      {
        id: 'a',
        name: 'Agent',
        input: { description: 'a' },
        startedAt: 1000,
        lastActiveAt: 1003,
        toolCount: 2,
        contextUsed: 9_000,
        model: 'claude-haiku-5-5'
      }
    ])
  })

  it('lets go of everything when the turn ends or is interrupted', () => {
    expect(run([call('a'), { type: 'state_change', state: 'done' }])).toEqual([])
    // Codex rests on idle.
    expect(run([call('a'), { type: 'state_change', state: 'idle' }])).toEqual([])
    expect(run([call('a'), { type: 'state_change', state: 'working' }]).length).toBe(1)
    expect(run([call('a'), { type: 'state_change', state: 'ended' }])).toEqual([])
    expect(run([call('a'), { type: 'turn_interrupted' }])).toEqual([])
    expect(run([call('a'), { type: 'state_change', state: 'blocked' }]).length).toBe(1)
  })

  it('changes nothing, the same array, on an event that is no work', () => {
    const open = run([call('a')])
    expect(run([{ type: 'assistant_text', delta: 'hi', final: true }], open)).toBe(open)
    expect(run([call('a')], open)).toBe(open)
    expect(run([{ type: 'tool_result', id: 'other', output: '' }], open)).toBe(open)
    expect(run([call('x-1', 'other')], open)).toBe(open)
  })

  it('keeps the newest calls past its bound', () => {
    const many = run(Array.from({ length: OPEN_CALLS_MAX + 5 }, (_, i) => call(`c${i}`)))
    expect(many).toHaveLength(OPEN_CALLS_MAX)
    expect(many[0].id).toBe('c5')
  })
})
