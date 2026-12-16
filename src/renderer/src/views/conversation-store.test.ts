import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  attachSessionLog,
  useBackgroundTasksStore,
  useConversationStore,
  type SessionLog
} from './conversation-store'
import type { Session, SessionStream } from '../../../shared/session-model'

type StreamListener = (stream: SessionStream) => void
const bridge = {
  streams: new Map<string, StreamListener[]>(),
  exits: new Map<string, ((code: number) => void)[]>(),
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
  /** Main's records, which confirm an end before the log takes it. */
  records: [] as Pick<Session, 'id' | 'state'>[]
}
const electronAPI = {
  onSessionStream: (id: string, callback: StreamListener) => {
    const list = bridge.streams.get(id) ?? []
    bridge.streams.set(id, [...list, callback])
    return () =>
      bridge.streams.set(
        id,
        (bridge.streams.get(id) ?? []).filter((c) => c !== callback)
      )
  },
  onSessionStreamExit: (id: string, callback: (code: number) => void) => {
    const list = bridge.exits.get(id) ?? []
    bridge.exits.set(id, [...list, callback])
    return () =>
      bridge.exits.set(
        id,
        (bridge.exits.get(id) ?? []).filter((c) => c !== callback)
      )
  },
  sessionsList: () => Promise.resolve(bridge.records),
  sessionsSubscribe: (id: string) => bridge.subscribe(id),
  sessionsUnsubscribe: (id: string) => bridge.unsubscribe(id)
}
const emit = (id: string, text: string): void => {
  for (const listener of bridge.streams.get(id) ?? [])
    listener({ kind: 'event', event: { type: 'user_message', text } })
}
const logOf = (id: string): SessionLog | undefined => useConversationStore.getState().logs[id]
/** The log of a session this test has attached: absent is a failure, not a
 *  shape the assertions below should have to carry. */
const heldLog = (id: string): SessionLog => {
  const log = logOf(id)
  if (!log) throw new Error(`No log held for ${id}`)
  return log
}

beforeEach(() => {
  bridge.streams.clear()
  bridge.exits.clear()
  bridge.subscribe.mockReset().mockResolvedValue({ id: 'session' })
  bridge.unsubscribe.mockReset().mockResolvedValue(undefined)
  bridge.records = []
  useConversationStore.setState({ logs: {} })
  ;(globalThis as { window?: unknown }).window = { electronAPI }
})

describe('the host-owned session log', () => {
  it('keeps every event that arrived, in order, with its arrival', async () => {
    const release = attachSessionLog('a')
    await Promise.resolve()
    expect(heldLog('a').ready).toBe(true)
    emit('a', 'first')
    emit('a', 'second')
    expect(heldLog('a').events.map((e) => e.event)).toEqual([
      { type: 'user_message', text: 'first' },
      { type: 'user_message', text: 'second' }
    ])
    expect(heldLog('a').events.every((e) => typeof e.at === 'number')).toBe(true)
    release()
  })
  it('subscribes once for many holders and releases on the last of them', async () => {
    const first = attachSessionLog('a')
    const second = attachSessionLog('a')
    await Promise.resolve()
    expect(bridge.subscribe).toHaveBeenCalledTimes(1)
    emit('a', 'kept')
    first()
    expect(bridge.unsubscribe).not.toHaveBeenCalled()
    // The log outlives a holder: this is what a view switch rests on.
    expect(heldLog('a').events).toHaveLength(1)
    second()
    expect(bridge.unsubscribe).toHaveBeenCalledExactlyOnceWith('a')
    expect(logOf('a')).toBeUndefined()
  })
  it("ignores a holder released twice rather than dropping another holder's claim", async () => {
    const first = attachSessionLog('a')
    const second = attachSessionLog('a')
    first()
    first()
    expect(bridge.unsubscribe).not.toHaveBeenCalled()
    expect(logOf('a')).toBeDefined()
    second()
    expect(bridge.unsubscribe).toHaveBeenCalledOnce()
  })
  it('records the exit code and a subscription that never came up', async () => {
    attachSessionLog('a')
    await Promise.resolve()
    bridge.records = [{ id: 'a', state: 'ended' }]
    for (const listener of bridge.exits.get('a') ?? []) listener(3)
    await vi.waitFor(() => expect(heldLog('a').exitCode).toBe(3))
    bridge.subscribe.mockRejectedValueOnce(new Error('Unknown session'))
    attachSessionLog('b')
    await Promise.resolve()
    await Promise.resolve()
    expect(heldLog('b').error).toContain('Unknown session')
    expect(heldLog('b').ready).toBe(false)
  })
  it('drops the end of a process that a live one replaced under the same id', async () => {
    // A tab moved to another account: the old process's end can arrive after
    // the new process is up and on record.
    attachSessionLog('moved')
    await Promise.resolve()
    bridge.records = [{ id: 'moved', state: 'idle' }]
    for (const listener of bridge.exits.get('moved') ?? []) listener(1)
    for (const listener of bridge.streams.get('moved') ?? [])
      listener({ kind: 'event', event: { type: 'state_change', state: 'ended' } })
    emit('moved', 'after the move')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(heldLog('moved').exitCode).toBeUndefined()
    expect(heldLog('moved').events.map((e) => e.event.type)).toEqual(['user_message'])
  })
  it('holds nothing for a session with no event transport', () => {
    const release = attachSessionLog('')
    release()
    expect(bridge.subscribe).not.toHaveBeenCalled()
    expect(useConversationStore.getState().logs).toEqual({})
  })
  it('skips retaining streamed events under recordEvents: false while keeping background tasks live', async () => {
    const release = attachSessionLog('bg', { recordEvents: false })
    await Promise.resolve()
    emit('bg', 'ignored text event')
    expect(heldLog('bg').events).toEqual([])
    const tasks = [
      {
        id: 't1',
        kind: 'shell' as const,
        description: 'Running tests',
        command: 'npm test',
        startedAt: 1
      }
    ]
    for (const listener of bridge.streams.get('bg') ?? [])
      listener({ kind: 'event', event: { type: 'background_tasks', tasks } })
    expect(useBackgroundTasksStore.getState().bySession['bg']).toEqual(tasks)
    expect(heldLog('bg').events).toEqual([])
    release()
    expect(useBackgroundTasksStore.getState().bySession['bg']).toBeUndefined()
  })
})
