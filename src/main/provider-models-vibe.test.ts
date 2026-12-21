import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Vibe's list comes from a session of its protocol binary that never runs
// (`vibe-facts.ts`), on Antigravity's clock and beside it: each adapter keeps
// its own list and its own time.
const cli = vi.hoisted(() => ({
  antigravity: vi.fn(
    async (): Promise<{ id: string; label: string }[]> => [{ id: 'gemini', label: 'Gemini' }]
  ),
  vibe: vi.fn(
    async (): Promise<{ id: string; label: string }[]> => [
      { id: 'stand-in-large', label: 'Stand-in Large' }
    ]
  )
}))
vi.mock('./antigravity-cli', () => ({
  antigravityCommand: () => 'agy',
  listAntigravityModels: cli.antigravity
}))
vi.mock('./vibe-facts', () => ({ listVibeModels: cli.vibe }))
vi.mock('./pty-manager', () => ({}))
vi.mock('./sessions/session-manager', () => ({ sessionManager: { getAdapter: () => undefined } }))
vi.mock('./sessions/adapters/claude-adapter', () => ({ ClaudeAdapter: class {} }))
vi.mock('./sessions/adapters/codex-adapter', () => ({ CodexAdapter: class {} }))
vi.mock('./sessions/adapters/echo-adapter', () => ({ EchoAdapter: class {} }))
vi.mock('./launch-profile-manager', () => ({ launchProfileManager: {} }))

/** A fresh module each test: its lists and clocks are module state. */
let providerModels: (adapterId: string, cwd: string) => Promise<unknown>
beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  cli.antigravity.mockClear()
  cli.vibe.mockClear()
  ;({ providerModels } = await import('./provider-models'))
})
afterEach(() => vi.useRealTimers())

const read = (adapterId: string): Promise<unknown> =>
  providerModels(adapterId, '/').catch(() => 'failed')

it("answers Vibe's own list for the Vibe chat", async () => {
  expect(await read('vibe-chat')).toEqual([{ id: 'stand-in-large', label: 'Stand-in Large' }])
  expect(cli.vibe).toHaveBeenCalledTimes(1)
  expect(cli.antigravity).not.toHaveBeenCalled()
})

type List = { id: string; label: string }[]
/** A read that lands when the test says. */
function deferred(): {
  promise: Promise<List>
  resolve: (list: List) => void
  reject: (error: Error) => void
} {
  let resolve!: (list: List) => void
  let reject!: (error: Error) => void
  const promise = new Promise<List>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
const A: List = [{ id: 'a', label: 'A' }]
const B: List = [{ id: 'b', label: 'B' }]
const C: List = [{ id: 'c', label: 'C' }]
/** Whether an ask has an answer yet, once the pending callbacks ran. */
async function answered(ask: Promise<unknown>): Promise<{ done: boolean; value?: unknown }> {
  const state: { done: boolean; value?: unknown } = { done: false }
  void ask.then((value) => {
    state.done = true
    state.value = value
  })
  for (let i = 0; i < 10; i++) await Promise.resolve()
  return state
}
const FIVE_MINUTES = 5 * 60_000

describe("Vibe's list, the last one served while a new one is read", () => {
  it('waits for the first read', async () => {
    const first = deferred()
    cli.vibe.mockReturnValueOnce(first.promise)
    const ask = read('vibe-chat')
    expect((await answered(ask)).done).toBe(false)
    first.resolve(A)
    expect(await ask).toEqual(A)
  })

  it('answers an ask past five minutes at once with the last list, while a new read starts', async () => {
    cli.vibe.mockResolvedValueOnce(A)
    await read('vibe-chat')
    vi.advanceTimersByTime(4 * 60_000)
    expect(await read('vibe-chat')).toEqual(A)
    expect(cli.vibe).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(FIVE_MINUTES)
    const refresh = deferred()
    cli.vibe.mockReturnValueOnce(refresh.promise)
    expect(await answered(read('vibe-chat'))).toEqual({ done: true, value: A })
    expect(cli.vibe).toHaveBeenCalledTimes(2)
  })

  it('answers every ask with the last list while that read runs, and the new list once it lands', async () => {
    cli.vibe.mockResolvedValueOnce(A)
    await read('vibe-chat')
    vi.advanceTimersByTime(FIVE_MINUTES + 1)
    const refresh = deferred()
    cli.vibe.mockReturnValueOnce(refresh.promise)
    await read('vibe-chat')
    vi.advanceTimersByTime(10_000)
    expect(await answered(read('vibe-chat'))).toEqual({ done: true, value: A })
    expect(await answered(read('vibe-chat'))).toEqual({ done: true, value: A })
    refresh.resolve(B)
    await answered(refresh.promise)
    expect(await read('vibe-chat')).toEqual(B)
    expect(cli.vibe).toHaveBeenCalledTimes(2)
  })

  it('forgets the last list when a refresh fails: the next minute rejects, then a new read is waited for', async () => {
    cli.vibe.mockResolvedValueOnce(A)
    await read('vibe-chat')
    vi.advanceTimersByTime(FIVE_MINUTES + 1)
    const refresh = deferred()
    cli.vibe.mockReturnValueOnce(refresh.promise)
    expect(await read('vibe-chat')).toEqual(A)
    refresh.reject(new Error('Sign in to Vibe'))
    await answered(refresh.promise.catch(() => undefined))
    expect(await read('vibe-chat')).toBe('failed')
    vi.advanceTimersByTime(30_000)
    expect(await read('vibe-chat')).toBe('failed')
    expect(cli.vibe).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(31_000)
    const again = deferred()
    cli.vibe.mockReturnValueOnce(again.promise)
    const ask = read('vibe-chat')
    expect((await answered(ask)).done).toBe(false)
    again.resolve(C)
    expect(await ask).toEqual(C)
    expect(cli.vibe).toHaveBeenCalledTimes(3)
  })

  it("leaves Antigravity's expired list waited for, never served stale", async () => {
    cli.antigravity.mockResolvedValueOnce(A)
    expect(await read('antigravity-chat')).toEqual(A)
    vi.advanceTimersByTime(FIVE_MINUTES + 1)
    const refresh = deferred()
    cli.antigravity.mockReturnValueOnce(refresh.promise)
    const ask = read('antigravity-chat')
    expect((await answered(ask)).done).toBe(false)
    refresh.resolve(B)
    expect(await ask).toEqual(B)
    vi.advanceTimersByTime(FIVE_MINUTES + 1)
    cli.antigravity.mockRejectedValueOnce(new Error('signed out'))
    expect(await read('antigravity-chat')).toBe('failed')
  })
})

it("a failed Antigravity read does not shorten Vibe's list", async () => {
  await read('vibe-chat')
  vi.advanceTimersByTime(1_000)
  cli.antigravity.mockRejectedValueOnce(new Error('signed out'))
  expect(await read('antigravity-chat')).toBe('failed')
  vi.advanceTimersByTime(2 * 60_000)
  await read('vibe-chat')
  expect(cli.vibe).toHaveBeenCalledTimes(1)
  // Antigravity's own failure lasted its minute.
  await read('antigravity-chat')
  expect(cli.antigravity).toHaveBeenCalledTimes(2)
})

it("a failed Vibe read does not shorten Antigravity's list", async () => {
  await read('antigravity-chat')
  vi.advanceTimersByTime(1_000)
  cli.vibe.mockRejectedValueOnce(new Error('Sign in to Vibe'))
  expect(await read('vibe-chat')).toBe('failed')
  vi.advanceTimersByTime(2 * 60_000)
  await read('antigravity-chat')
  expect(cli.antigravity).toHaveBeenCalledTimes(1)
  await read('vibe-chat')
  expect(cli.vibe).toHaveBeenCalledTimes(2)
})

it('an adapter with no road to a list still says so', async () => {
  await expect(providerModels('opencode-chat', '/')).rejects.toThrow(
    'No model list without a session for opencode-chat'
  )
  expect(cli.vibe).not.toHaveBeenCalled()
  expect(cli.antigravity).not.toHaveBeenCalled()
})
