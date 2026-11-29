import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { Session, SessionStream } from '../../shared/session-model'
import type { SessionAdapter, SessionAdapterEvents } from './adapter'
import { SessionManager } from './session-manager'

/**
 * A view that opens while a message waits for the agent shows it (PRDCT-4566):
 * the OpenCode and Pi adapters list what waits each time the list changes,
 * and a pane mounted after that (another skin of the same tab, a window
 * reloaded) would otherwise show nothing waiting until the next change. And a
 * view that subscribes again after its connection dropped is told the list
 * whole, empty included (PRDCT-5397): one that missed the agent taking its
 * message would otherwise show it waiting until the tab was reopened.
 */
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
vi.mock('./chat-model-default', () => ({ rememberChatEffort: vi.fn(), rememberChatModel: vi.fn() }))
vi.mock('./chat-view-default', () => ({ rememberChatView: vi.fn() }))
vi.mock('./records', () => ({ sessionRecords: {} }))
import { createSessionHost } from './host'

const record: Session = {
  id: 'a',
  provider: 'opencode',
  adapterId: 'opencode-chat',
  transport: 'events',
  cwd: '/tmp',
  windowKey: 'w',
  state: 'idle',
  createdAt: 1,
  title: 'OpenCode'
}

function setup(): { manager: SessionManager; emitter: EventEmitter } {
  const manager = new SessionManager()
  const emitter = new EventEmitter()
  const adapter: SessionAdapter = {
    id: 'opencode-chat',
    provider: 'opencode',
    transports: ['events'],
    spawn: vi.fn(),
    attach: vi.fn(async (id: string) => ({ id })),
    write: vi.fn(),
    kill: vi.fn(),
    on: <K extends keyof SessionAdapterEvents>(
      _handle: { id: string },
      event: K,
      cb: (value: SessionAdapterEvents[K]) => void
    ) => {
      emitter.on(event, cb)
      return () => {
        emitter.off(event, cb)
      }
    }
  }
  manager.adopt(record, { id: 'a' }, adapter)
  return { manager, emitter }
}
const host = (manager: SessionManager): ReturnType<typeof createSessionHost> =>
  createSessionHost({
    manager,
    lifecycle: { spawn: vi.fn(), stop: vi.fn(), resize: vi.fn(), writeTerminal: vi.fn() }
  })
const waitingOf = (calls: unknown[][]): unknown[] =>
  calls
    .map(([stream]) => stream as SessionStream)
    .flatMap((s) => (s.kind === 'event' && s.event.type === 'waiting_messages' ? [s.event] : []))
const listed = (messages: { id: string; text: string }[], returned?: unknown): SessionStream => ({
  kind: 'event',
  event: {
    type: 'waiting_messages',
    messages,
    takes: 'turn',
    ...(returned ? { returned } : {})
  } as Extract<SessionStream, { kind: 'event' }>['event']
})

describe('the host shows a late view what waits for the agent (PRDCT-4566)', () => {
  it('a view that subscribes while a message waits is told the list, without what was handed back', () => {
    const { manager, emitter } = setup()
    const sessions = host(manager)
    sessions.subscribe('a', vi.fn())
    emitter.emit(
      'stream',
      listed([{ id: 'w2', text: 'and then this' }], {
        why: 'withdrawn',
        messages: [{ id: 'w1', text: 'first thought' }]
      })
    )
    const late = vi.fn()
    sessions.subscribe('a', late)
    expect(waitingOf(late.mock.calls)).toEqual([
      { type: 'waiting_messages', messages: [{ id: 'w2', text: 'and then this' }], takes: 'turn' }
    ])
  })

  it('a view that subscribes again after the agent took every message is told that nothing waits', () => {
    const { manager, emitter } = setup()
    const sessions = host(manager)
    sessions.subscribe('a', vi.fn())
    emitter.emit('stream', listed([{ id: 'w1', text: 'one' }]))
    // The view's connection drops; the agent takes the message meanwhile.
    emitter.emit('stream', listed([]))
    const again = vi.fn()
    sessions.subscribe('a', again)
    expect(waitingOf(again.mock.calls)).toEqual([
      { type: 'waiting_messages', messages: [], takes: 'turn' }
    ])
    expect(manager.waiting('a')).toBeNull()
  })

  it('after the process ended, a view is told that nothing waits', () => {
    const { manager, emitter } = setup()
    const sessions = host(manager)
    sessions.subscribe('a', vi.fn())
    emitter.emit('stream', listed([{ id: 'w2', text: 'two' }]))
    expect(manager.waiting('a')?.messages).toEqual([{ id: 'w2', text: 'two' }])
    emitter.emit('exit', 0)
    expect(manager.waiting('a')).toBeNull()
    const after = vi.fn()
    sessions.subscribe('a', after)
    expect(waitingOf(after.mock.calls)).toEqual([
      { type: 'waiting_messages', messages: [], takes: 'turn' }
    ])
    expect(manager.waiting('absent')).toBeNull()
  })

  it("an empty list keeps the adapter's last word on when it takes a message", () => {
    const { manager, emitter } = setup()
    const sessions = host(manager)
    sessions.subscribe('a', vi.fn())
    const step = (messages: { id: string; text: string }[]): SessionStream => ({
      kind: 'event',
      event: { type: 'waiting_messages', messages, takes: 'step' }
    })
    emitter.emit('stream', step([{ id: 'w1', text: 'one' }]))
    emitter.emit('stream', step([]))
    const again = vi.fn()
    sessions.subscribe('a', again)
    expect(waitingOf(again.mock.calls)).toEqual([
      { type: 'waiting_messages', messages: [], takes: 'step' }
    ])
  })

  it('a session whose agent never listed one is told an empty list, taken after the turn', () => {
    const { manager } = setup()
    const view = vi.fn()
    host(manager).subscribe('a', view)
    expect(waitingOf(view.mock.calls)).toEqual([
      { type: 'waiting_messages', messages: [], takes: 'turn' }
    ])
  })
})
