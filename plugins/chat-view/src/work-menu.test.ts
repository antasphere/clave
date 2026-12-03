import { describe, expect, it, vi } from 'vitest'
import type { SubAgent } from './terminal-status'
import { workMenuItems, workStopFor } from './WorkMenu'

const agent = (over: Partial<SubAgent> = {}): SubAgent => ({
  id: 'call-1',
  taskId: 'task-1',
  kind: 'agent',
  fromAgentTool: true,
  requestedBackground: false,
  type: 'Explore',
  description: 'Map the views',
  command: null,
  outputFile: null,
  background: true,
  startedAt: 0,
  lastAction: null,
  lastActiveAt: 0,
  toolCount: 0,
  contextUsed: null,
  model: null,
  ...over
})

/**
 * The right-click menu of a running card (PRDCT-5692): since Escape ends the
 * turn alone (PRDCT-5691), it is the one way to stop one agent or command.
 * Fails if a Claude chat's background task is not offered its stop, if a
 * provider that refuses `stop_task` is offered one, or if the entry stops
 * anything but its own card.
 */
describe('the running cards’ stop menu', () => {
  it('a Claude chat stops a background task by itself; an agent the turn waits on stops with the turn', () => {
    const stop = workStopFor('claude')
    expect(stop(agent())).toBe('task')
    expect(stop(agent({ kind: 'shell', type: 'shell' }))).toBe('task')
    expect(stop(agent({ taskId: null, background: false }))).toBe('turn')
  })

  it('a provider that stops no single task offers no menu', () => {
    for (const provider of ['codex', 'echo', 'pi', 'opencode'])
      expect(workStopFor(provider)(agent())).toBe('none')
  })

  it('the stop entry names what it stops, and stops that card alone', () => {
    const onStop = vi.fn()
    const [item, ...rest] = workMenuItems(agent(), 'task', onStop)
    expect(rest).toEqual([])
    expect(item).toMatchObject({ label: 'Stop this agent', danger: true })
    expect(item.disabled).toBeFalsy()
    item.onClick()
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(onStop.mock.calls[0][0]).toMatchObject({ id: 'call-1', taskId: 'task-1' })
    expect(workMenuItems(agent({ kind: 'shell' }), 'task', onStop)[0].label).toBe(
      'Stop this command'
    )
  })

  it('an agent the turn waits on says it stops with the answer, and stops nothing', () => {
    const onStop = vi.fn()
    const items = workMenuItems(agent({ taskId: null, background: false }), 'turn', onStop)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ disabled: true })
    expect(items[0].label).toMatch(/with the answer/)
    items[0].onClick()
    expect(onStop).not.toHaveBeenCalled()
  })
})
