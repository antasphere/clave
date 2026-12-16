import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  emptyConversation,
  reduceConversation,
  type Conversation
} from '../../../../plugins/chat-view/src/reducer'
import {
  unfinishedTextOnly,
  makePresentationSchedule
} from '../../../../plugins/chat-view/src/presentation-policy'
import { createThrottledConversationStore } from '../../../../plugins/chat-view/src/presentation'

const initial = (): Conversation => ({
  ...emptyConversation,
  state: 'working',
  entries: [
    { kind: 'user', text: 'question', final: true, at: 1 },
    { kind: 'assistant', text: 'first ', final: false, at: 2 }
  ]
})
function append(value: Conversation, text = 'second '): Conversation {
  const last = value.entries.at(-1)!
  if (last.kind !== 'assistant') throw new Error('test requires an assistant entry')
  return { ...value, entries: [...value.entries.slice(0, -1), { ...last, text: last.text + text }] }
}

afterEach(() => vi.useRealTimers())
describe('unfinished assistant presentation', () => {
  it('coalesces only append-only text on the same unfinished answer', () => {
    const before = initial()
    expect(unfinishedTextOnly(before, append(before))).toBe(true)
    expect(unfinishedTextOnly(before, append(append(before)))).toBe(true)
    expect(unfinishedTextOnly(before, { ...append(before), first: -1 })).toBe(false)
    expect(
      unfinishedTextOnly(before, {
        ...append(before),
        entries: [...before.entries, { kind: 'assistant', text: 'new answer', final: false, at: 3 }]
      })
    ).toBe(false)
  })
  it('flushes state, model, effort, mode, exit, final and non-assistant updates', () => {
    const before = initial(),
      after = append(before)
    const changes: Conversation[] = [
      { ...after, state: 'blocked' },
      { ...after, state: 'done' },
      { ...after, model: 'new-model' },
      { ...after, effort: 'high' },
      { ...after, permissionMode: { mode: 'ask', modes: [] } },
      { ...after, exitCode: 0 },
      {
        ...after,
        entries: [
          after.entries[0],
          { kind: 'assistant', text: 'first second ', final: true, at: 2 }
        ]
      },
      {
        ...after,
        entries: [{ kind: 'user', text: 'changed', final: true, at: 1 }, after.entries[1]]
      },
      {
        ...after,
        entries: [
          ...after.entries,
          {
            kind: 'permission',
            at: 3,
            request: {
              type: 'permission_request',
              id: 'q',
              description: 'Question?',
              options: [{ id: 'yes', label: 'Yes' }]
            }
          }
        ]
      }
    ]
    for (const change of changes) expect(unfinishedTextOnly(before, change)).toBe(false)
  })
  it('does not defer replacement text or another answer with a different timestamp', () => {
    const before = initial()
    for (const last of [
      { kind: 'assistant' as const, text: 'replacement', final: false, at: 2 },
      { kind: 'assistant' as const, text: 'first second ', final: false, at: 3 }
    ])
      expect(unfinishedTextOnly(before, { ...before, entries: [before.entries[0], last] })).toBe(
        false
      )
  })
})

describe('bounded presentation clock', () => {
  it('keeps the latest snapshot at a fixed deadline under continuous input', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const paints: Array<{ at: number; value: number }> = []
    const schedule = makePresentationSchedule<number>(
      (value) => paints.push({ at: Date.now(), value }),
      Date.now
    )
    schedule.commit(0)
    for (let value = 1; value <= 12; value++) {
      vi.advanceTimersByTime(20)
      schedule.offer(value)
    }
    expect(paints).toEqual([{ at: 150, value: 7 }])
    vi.advanceTimersByTime(60)
    expect(paints).toEqual([
      { at: 150, value: 7 },
      { at: 300, value: 12 }
    ])
  })
  it('an immediate control/final commit cancels stale text rather than painting it later', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const paint = vi.fn(),
      schedule = makePresentationSchedule(paint, Date.now)
    schedule.commit('first')
    schedule.offer('queued text')
    vi.advanceTimersByTime(50)
    schedule.commit('permission and final text')
    vi.advanceTimersByTime(200)
    expect(paint).not.toHaveBeenCalled()
  })
  it('hide/unmount cancellation prevents delayed painting and reveal starts a fresh interval', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const paint = vi.fn(),
      schedule = makePresentationSchedule(paint, Date.now)
    schedule.commit('first')
    schedule.offer('queued before hide')
    vi.advanceTimersByTime(100)
    schedule.cancel()
    vi.advanceTimersByTime(200)
    expect(paint).not.toHaveBeenCalled()
    schedule.commit('revealed latest')
    schedule.offer('new delta')
    vi.advanceTimersByTime(149)
    expect(paint).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(paint).toHaveBeenCalledWith('new delta')
    schedule.offer('unmounted')
    schedule.cancel()
    vi.advanceTimersByTime(200)
    expect(paint).toHaveBeenCalledTimes(1)
  })
})

describe('createThrottledConversationStore', () => {
  it('suppresses hidden unfinished text notifications while keeping latest current and revealing immediately', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const store = createThrottledConversationStore(initial(), false, Date.now)
    const onNotify = vi.fn()
    store.subscribe(onNotify)

    store.dispatch({ event: { type: 'assistant_text', delta: 'more ', final: false }, at: 2 })
    store.dispatch({ event: { type: 'assistant_text', delta: 'words', final: false }, at: 2 })
    vi.advanceTimersByTime(500)
    expect(onNotify).not.toHaveBeenCalled()
    expect(store.getLatest().entries.at(-1)).toMatchObject({ text: 'first more words' })
    expect(store.read(false).presentation.entries.at(-1)).toMatchObject({ text: 'first ' })

    // Pure reveal read does not mutate store visibility or frozen presentation
    // if React aborts the render before layout effects commit.
    expect(store.read(true).presentation.entries.at(-1)).toMatchObject({
      text: 'first more words'
    })
    expect(store.read(false).presentation.entries.at(-1)).toMatchObject({ text: 'first ' })
    store.dispatch({ event: { type: 'assistant_text', delta: '!', final: false }, at: 2 })
    vi.advanceTimersByTime(500)
    expect(onNotify).not.toHaveBeenCalled()

    // Committing visibility reuses the reveal snapshot identity (zero redundant
    // useSyncExternalStore re-render) and resumes bounded visible cadence.
    const preCommitReveal = store.read(true)
    store.syncVisible(true)
    expect(store.read(true)).toBe(preCommitReveal)
    expect(store.read(true).presentation.entries.at(-1)).toMatchObject({
      text: 'first more words!'
    })

    // Hiding also reuses the hidden snapshot identity on commit.
    const preCommitHide = store.read(false)
    store.syncVisible(false)
    expect(store.read(false)).toBe(preCommitHide)
    store.syncVisible(true)
    vi.advanceTimersByTime(50)
    store.dispatch({ event: { type: 'assistant_text', delta: ' live', final: false }, at: 2 })
    expect(onNotify).not.toHaveBeenCalled()
    vi.advanceTimersByTime(100)
    expect(onNotify).toHaveBeenCalledTimes(1)
    expect(store.read(true).presentation.entries.at(-1)).toMatchObject({
      text: 'first more words! live'
    })
  })

  it('keeps visible streaming alive after an aborted hide read and StrictMode cancelPending', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const store = createThrottledConversationStore(initial(), true, Date.now)
    const onNotify = vi.fn()
    store.subscribe(onNotify)

    // Aborted render with visible=false must not stall future streaming.
    expect(store.read(false).presentation.entries.at(-1)).toMatchObject({ text: 'first ' })
    // StrictMode layout-effect cleanup cancels timers without dropping listeners.
    store.cancelPending()
    store.syncVisible(true)

    vi.advanceTimersByTime(50)
    store.dispatch({ event: { type: 'assistant_text', delta: 'next', final: false }, at: 2 })
    vi.advanceTimersByTime(150)
    expect(onNotify).toHaveBeenCalledTimes(1)
    expect(store.read(true).presentation.entries.at(-1)).toMatchObject({ text: 'first next' })
  })

  it('notifies non-text events immediately while hidden without mutating frozen presentation', () => {
    const store = createThrottledConversationStore(initial(), false, Date.now)
    const onNotify = vi.fn()
    store.subscribe(onNotify)

    store.dispatch({ event: { type: 'state_change', state: 'done' }, at: 3 })
    expect(onNotify).toHaveBeenCalledTimes(1)
    const snap = store.read(false)
    expect(snap.conversation.state).toBe('done')
    expect(snap.presentation.state).toBe('working')
  })

  it('does not treat un-withdrawing an earlier user message as unfinishedTextOnly', () => {
    let state = reduceConversation(emptyConversation, {
      event: { type: 'state_change', state: 'working' },
      at: 1
    })
    state = reduceConversation(state, {
      event: { type: 'user_message', text: 'hello' },
      at: 2
    })
    state = reduceConversation(state, {
      event: { type: 'assistant_text', delta: '\n', final: false },
      at: 3
    })
    state = reduceConversation(state, { withdraw: true })
    expect(state.entries[0]).toMatchObject({ kind: 'user', withdrawn: true })

    const restored = reduceConversation(state, {
      event: { type: 'assistant_text', delta: 'Hello', final: false },
      at: 4
    })
    expect(restored.entries[0]).toMatchObject({ kind: 'user', withdrawn: undefined })
    expect(unfinishedTextOnly(state, restored)).toBe(false)
  })

  it('tracks append-only prefix and text lineage cleanly across 50+ deltas', () => {
    let state = reduceConversation(emptyConversation, {
      event: { type: 'state_change', state: 'working' },
      at: 1
    })
    state = reduceConversation(state, {
      event: { type: 'user_message', text: 'go' },
      at: 2
    })
    state = reduceConversation(state, {
      event: { type: 'assistant_text', delta: 'start', final: false },
      at: 3
    })
    const baseline = state
    for (let i = 0; i < 60; i++) {
      state = reduceConversation(state, {
        event: { type: 'assistant_text', delta: ` w${i}`, final: false },
        at: 3
      })
    }
    expect(unfinishedTextOnly(baseline, state)).toBe(true)
  })
})
