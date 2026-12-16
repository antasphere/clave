import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionManager } from './session-manager'

/**
 * What the host does for the served agent tools (wave 4): a rename kept on
 * the record as the sidebar's rename keeps it, the page on a tab's row, a
 * message typed into a chat tab as a user message. The manager and the PTY
 * manager are fakes; the lifecycle is mocked where the host only delegates.
 */
const mocks = vi.hoisted(() => ({
  setSessionDisplayName: vi.fn(),
  setSessionViewRecord: vi.fn(),
  setSessionClaudeSessionId: vi.fn(),
  setSessionWorkspace: vi.fn(),
  getSessionRecord: vi.fn(),
  setSessionWindowKey: vi.fn(),
  folderName: 'app',
  typed: vi.fn(async () => ({ submitted: true, draftHandling: 'none' as const })),
  notifyChatMessage: vi.fn()
}))
vi.mock('electron', () => {
  throw new Error('the host imported electron')
})
vi.mock('../pty-manager', () => ({
  ptyManager: {
    setSessionDisplayName: mocks.setSessionDisplayName,
    setSessionViewRecord: mocks.setSessionViewRecord,
    setSessionClaudeSessionId: mocks.setSessionClaudeSessionId,
    setSessionWorkspace: mocks.setSessionWorkspace,
    getSessionRecord: mocks.getSessionRecord,
    setSessionWindowKey: mocks.setSessionWindowKey,
    getSession: (id: string) => (id === 'gone' ? undefined : { id, folderName: mocks.folderName }),
    // The records a rename reads its chain from (PRDCT-5678): none here.
    listHandoverRecords: () => []
  }
}))
vi.mock('./lifecycle', () => ({
  readScreen: vi.fn(),
  restartSession: vi.fn(),
  typeIntoSession: mocks.typed,
  resizeSession: vi.fn(),
  spawnSession: vi.fn(),
  stopSession: vi.fn(),
  writeTerminal: vi.fn()
}))
vi.mock('../title-generator', () => ({ notifyChatMessage: mocks.notifyChatMessage }))
vi.mock('./attachments', () => ({ preparePrompt: vi.fn() }))
vi.mock('./chat-model-default', () => ({ rememberChatEffort: vi.fn(), rememberChatModel: vi.fn() }))
vi.mock('./chat-view-default', () => ({ rememberChatView: vi.fn() }))
// The records source is an object the host reads lazily; nothing here reaches it.
vi.mock('./records', () => ({ sessionRecords: {} }))
import { createSessionHost } from './host'
import { rememberChatModel } from './chat-model-default'

const sessions = new Map<string, { id: string; transport: string; title: string }>()
const writes: unknown[] = []
/** The stream a pick listens on for the session's word (PRDCT-5505). */
const streams = new Map<string, (stream: unknown) => void>()
const manager = {
  get: (id: string) => sessions.get(id),
  list: () => [...sessions.values()],
  write: (id: string, input: unknown) => void writes.push([id, input]),
  capabilities: () => ({ images: false }),
  subscribe: (id: string, listener: (stream: unknown) => void) => {
    streams.set(id, listener)
    return () => streams.delete(id)
  },
  subscribeExit: () => () => {}
} as unknown as SessionManager
const host = createSessionHost({
  manager,
  lifecycle: {
    spawn: vi.fn(),
    stop: vi.fn(),
    resize: vi.fn(),
    writeTerminal: vi.fn()
  }
})

beforeEach(() => {
  vi.clearAllMocks()
  sessions.clear()
  writes.length = 0
  sessions.set('t1', { id: 't1', transport: 'pty', title: 'app' })
  sessions.set('c1', { id: 'c1', transport: 'events', title: 'chat' })
})

describe('a rename through the host', () => {
  it('keeps the name on the record, protected from the auto-title', () => {
    host.rename('t1', ' Lane D ')
    expect(mocks.setSessionDisplayName).toHaveBeenCalledWith('t1', 'Lane D', true)
  })
  it('a name equal to the folder name, or empty, is "no name", still protected', () => {
    host.rename('t1', 'app')
    host.rename('t1', '   ')
    expect(mocks.setSessionDisplayName.mock.calls).toEqual([
      ['t1', null, true],
      ['t1', null, true]
    ])
  })
  it('refuses an unknown tab', () => {
    expect(() => host.rename('zz', 'x')).toThrow('Unknown session: zz')
    expect(mocks.setSessionDisplayName).not.toHaveBeenCalled()
  })
})

describe('the page on a tab, and a message typed in', () => {
  it('writes the page to the record, null to take it off', () => {
    host.setPage('t1', { url: 'http://x', title: 'X' })
    host.setPage('t1', null)
    expect(mocks.setSessionViewRecord.mock.calls).toEqual([
      ['t1', { url: 'http://x', title: 'X' }],
      ['t1', null]
    ])
    expect(() => host.setPage('zz', null)).toThrow('Unknown session: zz')
  })
  it('refuses a page on a tab that keeps no record, and still takes one off', () => {
    mocks.setSessionViewRecord.mockReturnValue(false)
    expect(() => host.setPage('t1', { url: 'http://x' })).toThrow(
      'This tab keeps no record, so a page cannot be attached to it'
    )
    expect(() => host.setPage('t1', null)).not.toThrow()
    mocks.setSessionViewRecord.mockReset()
  })
  it('types into a terminal through the lifecycle, and into a chat as a user message', async () => {
    expect(await host.type('t1', 'hello')).toEqual({ submitted: true, draftHandling: 'none' })
    expect(mocks.typed).toHaveBeenCalledWith('t1', 'hello')
    expect(await host.type('c1', 'hello')).toEqual({ submitted: true, draftHandling: 'none' })
    expect(writes).toEqual([['c1', { type: 'user_message', text: 'hello' }]])
    expect(mocks.notifyChatMessage).toHaveBeenCalledWith('c1', 'hello', null)
    await expect(host.type('zz', 'x')).rejects.toThrow('Unknown session: zz')
  })
})

describe('what the window keeps on the record (wave 6, lane A, PRDCT-3526)', () => {
  it('claims only the expected window stamp, without replacing or replaying the session', () => {
    mocks.getSessionRecord.mockReturnValue({ id: 'c1' })
    host.keepOnRecord('c1', { window: { key: 'primary', expectedKey: null } })
    expect(mocks.setSessionWindowKey).toHaveBeenCalledExactlyOnceWith('c1', 'primary')
    mocks.getSessionRecord.mockReturnValue({ id: 'c1', windowKey: 'secondary' })
    host.keepOnRecord('c1', { window: { key: 'primary', expectedKey: null } })
    expect(mocks.setSessionWindowKey).toHaveBeenCalledTimes(1)
    mocks.getSessionRecord.mockReturnValue(undefined)
    host.keepOnRecord('gone', { window: { key: 'primary', expectedKey: null } })
    expect(mocks.setSessionWindowKey).toHaveBeenCalledTimes(1)
    expect(writes).toEqual([])
  })
  it('writes the name as given, an auto-title included, and the page, each only when sent', () => {
    host.keepOnRecord('c1', { name: { displayName: 'Lane A', userRenamed: true } })
    host.keepOnRecord('c1', { name: { displayName: null, userRenamed: false } })
    expect(mocks.setSessionDisplayName.mock.calls).toEqual([
      ['c1', 'Lane A', true],
      ['c1', null, false]
    ])
    expect(mocks.setSessionViewRecord).not.toHaveBeenCalled()
    const page = { url: 'http://127.0.0.1:4826', title: 'Lane A' }
    host.keepOnRecord('c1', { page })
    host.keepOnRecord('c1', { page: null })
    expect(mocks.setSessionViewRecord.mock.calls).toEqual([
      ['c1', page],
      ['c1', null]
    ])
    expect(mocks.setSessionDisplayName).toHaveBeenCalledTimes(2)
    expect(mocks.setSessionClaudeSessionId).not.toHaveBeenCalled()
    expect(mocks.setSessionWorkspace).not.toHaveBeenCalled()
  })
  it('follows a /clear and a workspace move, a cleared workspace included', () => {
    host.keepOnRecord('c1', { claudeSessionId: 'after-clear' })
    host.keepOnRecord('c1', { workspaceId: 'ws-2' })
    host.keepOnRecord('c1', { workspaceId: null })
    expect(mocks.setSessionClaudeSessionId.mock.calls).toEqual([['c1', 'after-clear']])
    expect(mocks.setSessionWorkspace.mock.calls).toEqual([
      ['c1', 'ws-2'],
      ['c1', null]
    ])
    expect(mocks.setSessionDisplayName).not.toHaveBeenCalled()
    expect(mocks.setSessionViewRecord).not.toHaveBeenCalled()
  })
})

describe('a model switch through the host (PRDCT-4302)', () => {
  it("the composer's pick is written, and remembered as the next chat's default once the session runs on it (#423)", async () => {
    sessions.set('c2', {
      id: 'c2',
      transport: 'events',
      title: 'chat',
      adapterId: 'claude-chat'
    } as never)
    await host.write('c2', { type: 'set_model', model: 'claude-opus-5-5' })
    expect(writes).toEqual([['c2', { type: 'set_model', model: 'claude-opus-5-5' }]])
    expect(rememberChatModel).not.toHaveBeenCalled()
    streams.get('c2')?.({
      kind: 'event',
      event: { type: 'session_meta', model: 'claude-opus-5-5', providerSessionId: null }
    })
    expect(rememberChatModel).toHaveBeenCalledWith('claude-chat', 'claude-opus-5-5')
  })
  it("the policy's move at a cap is written and NOT remembered (remember: false)", async () => {
    sessions.set('c2', {
      id: 'c2',
      transport: 'events',
      title: 'chat',
      adapterId: 'claude-chat'
    } as never)
    await host.write('c2', { type: 'set_model', model: 'claude-opus-5-5', remember: false })
    expect(writes).toEqual([
      ['c2', { type: 'set_model', model: 'claude-opus-5-5', remember: false }]
    ])
    expect(rememberChatModel).not.toHaveBeenCalled()
  })
})

describe('a message the phone sends, through the host (PRDCT-4448)', () => {
  it('carries the id the client minted into the message the manager writes', async () => {
    await host.write('c1', { type: 'user_message', text: 'hi', clientMessageId: 'phone-00000001' })
    expect(writes).toEqual([
      ['c1', { type: 'user_message', text: 'hi', clientMessageId: 'phone-00000001' }]
    ])
  })
  it('settles a message with attachments only once the session acknowledged it', async () => {
    let acknowledge!: () => void
    vi.spyOn(manager, 'write').mockImplementationOnce((id, input) => {
      writes.push([id, input])
      return new Promise<void>((resolve) => {
        acknowledge = resolve
      })
    })
    let settled = false
    const written = host
      .write('c1', {
        type: 'user_message',
        text: 'see this',
        attachments: [
          {
            id: 'a',
            path: '/tmp/x.png',
            name: 'x.png',
            mimeType: 'image/png',
            size: 3,
            delivery: 'image'
          }
        ],
        clientMessageId: 'phone-00000002'
      })
      .then(() => {
        settled = true
      })
    await vi.waitFor(() => expect(writes).toHaveLength(1))
    await new Promise((resolve) => setImmediate(resolve))
    expect(settled).toBe(false)
    acknowledge()
    await written
    expect(settled).toBe(true)
  })
})
