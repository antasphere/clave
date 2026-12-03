import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { Session, SessionStream } from '../../shared/session-model'
import type { SessionAdapter, SessionAdapterEvents } from './adapter'
import { SessionManager } from './session-manager'

/**
 * A view that subscribes is told the background list whole, empty included
 * (PRDCT-5396): one that subscribes again after its connection dropped, while
 * an agent ended, must learn that nothing runs anymore, or the agent's card
 * stays « quiet » until the tab is reopened.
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
const backgroundOf = (calls: unknown[][]): unknown[] =>
  calls
    .map(([stream]) => stream as SessionStream)
    .flatMap((s) => (s.kind === 'event' && s.event.type === 'background_tasks' ? [s.event] : []))
const list = (ids: string[]): Extract<SessionStream, { kind: 'event' }>['event'] => ({
  type: 'background_tasks',
  tasks: ids.map((id) => ({ id, kind: 'agent', description: 'a verifier', startedAt: 1 }))
})
const listed = (ids: string[]): SessionStream => ({ kind: 'event', event: list(ids) })

describe('the host tells a view that subscribes what still runs (PRDCT-5396)', () => {
  it('a view that subscribes while an agent runs is told the list', () => {
    const { manager, emitter } = setup()
    emitter.emit('stream', listed(['task-1']))
    const view = vi.fn()
    host(manager).subscribe('a', view)
    expect(backgroundOf(view.mock.calls)).toEqual([list(['task-1'])])
  })

  it('a view that subscribes again after the agent ended is told that nothing runs', () => {
    const { manager, emitter } = setup()
    emitter.emit('stream', listed(['task-1']))
    // The view's connection drops; the agent ends meanwhile, unheard.
    emitter.emit('stream', listed([]))
    const view = vi.fn()
    host(manager).subscribe('a', view)
    expect(backgroundOf(view.mock.calls)).toEqual([list([])])
  })
})
