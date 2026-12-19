import { afterEach, beforeEach, expect, it, vi } from 'vitest'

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

it("keeps Vibe's list five minutes and a failure one", async () => {
  await read('vibe-chat')
  vi.advanceTimersByTime(4 * 60_000)
  await read('vibe-chat')
  expect(cli.vibe).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(61_000)
  cli.vibe.mockRejectedValueOnce(new Error('Sign in to Vibe'))
  expect(await read('vibe-chat')).toBe('failed')
  vi.advanceTimersByTime(30_000)
  expect(await read('vibe-chat')).toBe('failed')
  expect(cli.vibe).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(31_000)
  expect(await read('vibe-chat')).toEqual([{ id: 'stand-in-large', label: 'Stand-in Large' }])
  expect(cli.vibe).toHaveBeenCalledTimes(3)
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
