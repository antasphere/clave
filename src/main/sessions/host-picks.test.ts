import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * A model or an effort picked in a chat's composer becomes the next chat's
 * default once the session says it runs on it, never before (Valentin's
 * report #423, PRDCT-5505). Before, the host remembered a pick the moment it
 * wrote it: a pick the provider refused, or applied as another level (Claude
 * Code acknowledges any effort and runs at what the model takes), became the
 * default all the same, and a write that failed later never reached the
 * caller. The manager is the real one; the adapter's answers are played by
 * hand, as a provider would give them.
 */
const mocks = vi.hoisted(() => ({
  rememberChatModel: vi.fn(),
  rememberChatEffort: vi.fn()
}))
vi.mock('electron', () => {
  throw new Error('the host imported electron')
})
vi.mock('../pty-manager', () => ({ ptyManager: {} }))
vi.mock('./lifecycle', () => ({
  readScreen: vi.fn(),
  restartSession: vi.fn(),
  typeIntoSession: vi.fn(),
  resizeSession: vi.fn(),
  spawnSession: vi.fn(),
  stopSession: vi.fn(),
  writeTerminal: vi.fn()
}))
vi.mock('../title-generator', () => ({ notifyChatMessage: vi.fn() }))
vi.mock('./attachments', () => ({ preparePrompt: vi.fn() }))
vi.mock('./chat-model-default', () => ({
  rememberChatModel: mocks.rememberChatModel,
  rememberChatEffort: mocks.rememberChatEffort
}))
vi.mock('./chat-view-default', () => ({ rememberChatView: vi.fn() }))
vi.mock('./records', () => ({ sessionRecords: {} }))
import { createSessionHost } from './host'
import { SessionManager } from './session-manager'
import { EchoAdapter } from './adapters/echo-adapter'
import type { SessionStream } from '@clave/contract/sessions'

let sequence = 0
type Event = Extract<SessionStream, { kind: 'event' }>['event']

function chat(
  adapterId = 'claude-chat',
  provider = 'claude'
): {
  id: string
  host: ReturnType<typeof createSessionHost>
  manager: SessionManager
  adapter: EchoAdapter
  write: ReturnType<typeof vi.spyOn>
  say: (event: Event) => void
} {
  const manager = new SessionManager()
  const adapter = new EchoAdapter()
  const id = `pick-${++sequence}`
  const session = {
    id,
    provider,
    transport: 'events' as const,
    cwd: '/project',
    windowKey: 'window',
    state: 'idle' as const,
    createdAt: 1,
    adapterId,
    title: 'Chat'
  }
  manager.adopt(session, adapter.prepare(session), adapter)
  // The provider answers nothing by itself: each test plays its answers.
  const write = vi.spyOn(adapter, 'write').mockImplementation(() => undefined)
  const host = createSessionHost({
    manager,
    lifecycle: { spawn: vi.fn(), stop: vi.fn(), resize: vi.fn(), writeTerminal: vi.fn() }
  })
  const say = (event: Event): void => adapter.inject(id, { kind: 'event', event } as never)
  return { id, host, manager, adapter, write, say }
}

const meta = (model: string | null): Event =>
  ({ type: 'session_meta', model, providerSessionId: null }) as Event
const effort = (level: string | null): Event => ({ type: 'effort', effort: level }) as Event
const refusal = (message: string): Event => ({ type: 'error', message, fatal: false }) as Event

beforeEach(() => {
  vi.useFakeTimers()
  mocks.rememberChatModel.mockClear()
  mocks.rememberChatEffort.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('a model picked in a composer is the next chat’s default once the session runs on it (#423, PRDCT-5505)', () => {
  it('is remembered when the session names it, and not before', async () => {
    const c = chat()
    await c.host.write(c.id, { type: 'set_model', model: 'claude-opus-5-5' })
    expect(c.write).toHaveBeenCalledWith(expect.anything(), {
      type: 'set_model',
      model: 'claude-opus-5-5'
    })
    expect(mocks.rememberChatModel).not.toHaveBeenCalled()
    c.say(meta('claude-opus-5-5'))
    expect(mocks.rememberChatModel).toHaveBeenCalledExactlyOnceWith(
      'claude-chat',
      'claude-opus-5-5'
    )
    // Said again later (a settings read), it is not remembered twice.
    c.say(meta('claude-opus-5-5'))
    expect(mocks.rememberChatModel).toHaveBeenCalledTimes(1)
  })

  it('takes the name with its date stamp or context size as the same model', async () => {
    const c = chat()
    await c.host.write(c.id, { type: 'set_model', model: 'claude-fable-5-1' })
    c.say(meta('claude-fable-5-1[1m]'))
    expect(mocks.rememberChatModel).toHaveBeenCalledExactlyOnceWith(
      'claude-chat',
      'claude-fable-5-1'
    )
    const d = chat()
    await d.host.write(d.id, { type: 'set_model', model: 'claude-haiku-4-5' })
    d.say(meta('claude-haiku-4-5-20251001'))
    expect(mocks.rememberChatModel).toHaveBeenLastCalledWith('claude-chat', 'claude-haiku-4-5')
  })

  it('is not remembered when the provider refuses it, even if its name comes back later', async () => {
    const c = chat()
    await c.host.write(c.id, { type: 'set_model', model: 'claude-opus-5-5' })
    c.say(refusal('Claude refused to switch to claude-opus-5-5'))
    c.say(meta('claude-opus-5-5'))
    expect(mocks.rememberChatModel).not.toHaveBeenCalled()
  })

  it('is not taken for another model the session names (a settings read answering out of order)', async () => {
    const c = chat()
    await c.host.write(c.id, { type: 'set_model', model: 'claude-opus-5-5' })
    c.say(meta('claude-sonnet-5-5'))
    // Fable 5.1 is not Fable 5: names must be equal, a stamp aside.
    c.say(meta('claude-opus-5-5-preview'))
    expect(mocks.rememberChatModel).not.toHaveBeenCalled()
  })

  it('is forgotten after a minute of silence, so a much later word is not taken for it', async () => {
    const c = chat()
    await c.host.write(c.id, { type: 'set_model', model: 'claude-opus-5-5' })
    await vi.advanceTimersByTimeAsync(60_000)
    c.say(meta('claude-opus-5-5'))
    expect(mocks.rememberChatModel).not.toHaveBeenCalled()
  })

  it('still takes the word that comes just before the minute is up', async () => {
    const c = chat()
    await c.host.write(c.id, { type: 'set_model', model: 'claude-opus-5-5' })
    await vi.advanceTimersByTimeAsync(59_999)
    c.say(meta('claude-opus-5-5'))
    expect(mocks.rememberChatModel).toHaveBeenCalledExactlyOnceWith(
      'claude-chat',
      'claude-opus-5-5'
    )
  })

  it('is replaced by a newer pick: only the newer is remembered, the older’s answer is not taken', async () => {
    const c = chat()
    await c.host.write(c.id, { type: 'set_model', model: 'claude-opus-5-5' })
    await c.host.write(c.id, { type: 'set_model', model: 'claude-sonnet-5-5' })
    c.say(meta('claude-opus-5-5'))
    expect(mocks.rememberChatModel).not.toHaveBeenCalled()
    c.say(meta('claude-sonnet-5-5'))
    expect(mocks.rememberChatModel).toHaveBeenCalledExactlyOnceWith(
      'claude-chat',
      'claude-sonnet-5-5'
    )
  })

  it('reaches the caller when the write fails, at once or later, and is not remembered', async () => {
    const c = chat()
    c.write.mockImplementationOnce(() => {
      throw new Error('Invalid model name')
    })
    await expect(c.host.write(c.id, { type: 'set_model', model: 'bad' })).rejects.toThrow(
      'Invalid model name'
    )
    c.write.mockImplementationOnce(() => Promise.reject(new Error('The process is gone')))
    await expect(
      c.host.write(c.id, { type: 'set_model', model: 'claude-opus-5-5' })
    ).rejects.toThrow('The process is gone')
    c.say(meta('bad'))
    c.say(meta('claude-opus-5-5'))
    expect(mocks.rememberChatModel).not.toHaveBeenCalled()
  })

  it('is not remembered when the session ends before it says it, even by the process a restart brings', async () => {
    // The manager stops listening to a process that exited; a restart binds
    // the next one, whose first words must not answer a pick the ended one
    // never took (the lane's verifier, round 1, F2).
    const end = (c: ReturnType<typeof chat>): void =>
      (
        c.adapter as unknown as {
          emitter(h: { id: string }): { emit(e: string, v: unknown): void }
        }
      )
        .emitter({ id: c.id })
        .emit('exit', 0)
    const c = chat()
    await c.host.write(c.id, { type: 'set_model', model: 'claude-opus-5-5' })
    await c.host.write(c.id, { type: 'set_effort', effort: 'high' })
    end(c)
    await c.manager.attach(c.id)
    c.say(meta('claude-opus-5-5'))
    c.say(effort('high'))
    expect(mocks.rememberChatModel).not.toHaveBeenCalled()
    expect(mocks.rememberChatEffort).not.toHaveBeenCalled()
  })

  it('back to the provider’s default forgets the remembered model once the session answers', async () => {
    const c = chat()
    await c.host.write(c.id, { type: 'set_model', model: null })
    expect(mocks.rememberChatModel).not.toHaveBeenCalled()
    c.say(meta('claude-sonnet-5-5'))
    expect(mocks.rememberChatModel).toHaveBeenCalledExactlyOnceWith('claude-chat', null)
  })

  it('back to the default refused first forgets nothing', async () => {
    const c = chat()
    await c.host.write(c.id, { type: 'set_model', model: null })
    c.say(refusal('Claude refused to switch to the default model'))
    c.say(meta('claude-sonnet-5-5'))
    expect(mocks.rememberChatModel).not.toHaveBeenCalled()
  })

  it('a move the policy makes at a cap, and an OpenCode or Pi pick, are never remembered', async () => {
    const c = chat()
    await c.host.write(c.id, { type: 'set_model', model: 'claude-opus-5-5', remember: false })
    c.say(meta('claude-opus-5-5'))
    const pi = chat('pi-chat', 'pi')
    await pi.host.write(pi.id, { type: 'set_model', model: 'anthropic/claude-opus-5-5' })
    pi.say(meta('anthropic/claude-opus-5-5'))
    const opencode = chat('opencode-chat', 'opencode')
    await opencode.host.write(opencode.id, {
      type: 'set_model',
      model: 'anthropic/claude-opus-5-5'
    })
    opencode.say(meta('anthropic/claude-opus-5-5'))
    expect(mocks.rememberChatModel).not.toHaveBeenCalled()
  })
})

describe('an effort picked in a composer is the next chat’s default once the session runs at it (#423, PRDCT-5505)', () => {
  it('is remembered when the session says that level, and not before', async () => {
    const c = chat()
    await c.host.write(c.id, { type: 'set_effort', effort: 'high' })
    expect(mocks.rememberChatEffort).not.toHaveBeenCalled()
    c.say(effort('high'))
    expect(mocks.rememberChatEffort).toHaveBeenCalledExactlyOnceWith('claude-chat', 'high')
  })

  it('is not remembered when the session runs at another level (Claude acknowledges any)', async () => {
    const c = chat()
    await c.host.write(c.id, { type: 'set_effort', effort: 'max' })
    // Claude Code answers success and its settings read says what it applied.
    c.say(effort('low'))
    await vi.advanceTimersByTimeAsync(60_000)
    c.say(effort('max'))
    expect(mocks.rememberChatEffort).not.toHaveBeenCalled()
  })

  it('is not remembered when refused, nor when a model that takes none says none', async () => {
    const c = chat()
    await c.host.write(c.id, { type: 'set_effort', effort: 'max' })
    c.say(refusal('Claude refused the Max effort'))
    c.say(effort('max'))
    const d = chat()
    await d.host.write(d.id, { type: 'set_effort', effort: 'max' })
    d.say(effort(null))
    expect(mocks.rememberChatEffort).not.toHaveBeenCalled()
  })

  it('does not take an older pick’s answer for a newer pick', async () => {
    const c = chat()
    await c.host.write(c.id, { type: 'set_effort', effort: 'low' })
    await c.host.write(c.id, { type: 'set_effort', effort: 'max' })
    c.say(effort('low'))
    c.say(refusal('Claude refused the Max effort'))
    expect(mocks.rememberChatEffort).not.toHaveBeenCalled()
  })

  it('a model pick and an effort pick wait side by side, each for its own word', async () => {
    const c = chat()
    await c.host.write(c.id, { type: 'set_model', model: 'claude-opus-5-5' })
    await c.host.write(c.id, { type: 'set_effort', effort: 'high' })
    c.say(meta('claude-opus-5-5'))
    c.say(effort('high'))
    expect(mocks.rememberChatModel).toHaveBeenCalledExactlyOnceWith(
      'claude-chat',
      'claude-opus-5-5'
    )
    expect(mocks.rememberChatEffort).toHaveBeenCalledExactlyOnceWith('claude-chat', 'high')
  })
})
