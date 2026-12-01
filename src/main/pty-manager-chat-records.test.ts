import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILT_IN_STYLES, composeStyleText } from '../shared/writing-styles'
import { setWritingStylesSource } from './writing-styles/source'
import fs from 'node:fs'
import { installTerminalPorts, resetTerminalPorts } from './ports/terminals'
import { fileStorage } from './ports/storage'
import { tempDataDir } from './ports/testing'

// A chat tab has no PTY, so nothing wrote it a session record and it was gone
// at the next launch. These pin the facade's half of the fix: the record is
// written at spawn, dropped on a real close, kept on quit, and a restore
// resumes the conversation under the tab's own id.

/** The person's launch settings (Settings → Harnesses), per test. */
const launch = vi.hoisted(() => ({
  harnesses: {} as Record<string, { permissionDefault?: string }>
}))
const mocks = vi.hoisted(() => {
  const handles = new Map<string, { id: string }>()
  return {
    handles,
    /** The profile `launchProfileManager.resolve` answers for a test that
     *  needs one with flags of its own; null answers the bare chat id. */
    resolvedProfile: null as null | Record<string, unknown>,
    backend: {
      writeEventSessionRecord: vi.fn(() => true),
      discardSessionRecord: vi.fn(),
      setSessionViewRecord: vi.fn(),
      setSessionWorkspace: vi.fn(),
      setSessionClaudeSessionId: vi.fn(),
      setSessionCodexThreadId: vi.fn(),
      setSessionRuntime: vi.fn(),
      setSessionLimitReported: vi.fn(() => true),
      setSessionPlanFile: vi.fn(() => true),
      getSessionRecord: vi.fn(() => null),
      tmuxNameOf: vi.fn(() => null),
      waitForTmuxSessionGone: vi.fn(async () => undefined),
      listAdoptableSessions: vi.fn(() => []),
      getSession: vi.fn(),
      getAllSessions: vi.fn(() => [])
    },
    claude: {
      id: 'claude-chat',
      provider: 'claude',
      configure: vi.fn(),
      spawn: vi.fn(async (spec: { id: string }) => ({ id: spec.id })),
      kill: vi.fn(async () => undefined)
    },
    codexConfigure: vi.fn(),
    /** The chats that run over the Agent Client Protocol and Pi's rpc mode,
     *  stood in for: what the spawn configures them with is what is held. */
    antigravity: {
      id: 'antigravity-chat',
      provider: 'antigravity',
      configure: vi.fn(),
      chosenMode: vi.fn(() => undefined),
      spawn: vi.fn(async (spec: { id: string }) => ({ id: spec.id })),
      kill: vi.fn(async () => undefined)
    },
    opencode: {
      id: 'opencode-chat',
      provider: 'opencode',
      configure: vi.fn(),
      spawn: vi.fn(async (spec: { id: string }) => ({ id: spec.id })),
      kill: vi.fn(async () => undefined)
    },
    pi: {
      id: 'pi-chat',
      provider: 'pi',
      configure: vi.fn(),
      spawn: vi.fn(async (spec: { id: string }) => ({ id: spec.id })),
      kill: vi.fn(async () => undefined)
    },
    hasCodexRollout: vi.fn<(threadId: string, root: string) => boolean>(() => true),
    streams: new Map<string, (stream: unknown) => void>(),
    remembered: vi.fn<(adapterId: string) => string | undefined>(() => undefined),
    rememberedEffort: vi.fn<(adapterId: string) => string | undefined>(() => undefined),
    findTranscript: vi.fn<(id: string, cwd: string, configDir?: string) => string | null>(),
    title: { scheduleChatTitle: vi.fn(), cleanup: vi.fn(), cancelAll: vi.fn(), shutdown: vi.fn() },
    manager: {
      registerAdapter: vi.fn(),
      getAdapter: vi.fn(),
      adopt: vi.fn((record: { id: string }) => handles.set(record.id, record)),
      get: vi.fn((id: string) => handles.get(id)),
      kill: vi.fn(async () => undefined),
      forget: vi.fn((id: string) => handles.delete(id)),
      list: vi.fn(() => [...handles.values()]),
      subscribe: vi.fn(),
      subscribeExit: vi.fn(() => () => undefined)
    }
  }
})

vi.mock('./sessions/adapters/pty-backend', () => ({
  ptyBackend: mocks.backend,
  buildSpawnEnv: (base: Record<string, string>) => ({ ...base }),
  codexHomeForSpawn: () => undefined,
  getLoginShellEnv: () => ({})
}))
vi.mock('./session-history/codex', () => ({
  codexRoot: () => '/codex/sessions',
  findCodexThreadForSession: () => null,
  hasCodexRollout: mocks.hasCodexRollout
}))
vi.mock('./sessions/adapters/pty-adapter', () => ({
  ptyAdapter: { id: 'pty', provider: 'terminal', prepare: vi.fn(), detach: vi.fn() }
}))
vi.mock('./sessions/adapters/claude-adapter', () => ({
  ClaudeAdapter: class {
    constructor() {
      return mocks.claude
    }
  },
  findTranscript: mocks.findTranscript
}))
vi.mock('./sessions/adapters/codex-adapter', () => ({
  CodexAdapter: class {
    id = 'codex-chat'
    provider = 'codex'
    configure = mocks.codexConfigure
  }
}))
vi.mock('./sessions/adapters/acp-adapter', () => ({
  AcpAdapter: class {
    constructor(spec: { id: string }) {
      return spec.id === 'antigravity-chat' ? mocks.antigravity : mocks.opencode
    }
  }
}))
vi.mock('./sessions/adapters/pi-rpc-adapter', () => ({
  PiRpcAdapter: class {
    constructor() {
      return mocks.pi
    }
  }
}))
vi.mock('./sessions/adapters/echo-adapter', () => ({
  EchoAdapter: class {
    id = 'echo'
    provider = 'echo'
  }
}))
// The Antigravity CLI's own settings file, never read off this machine.
vi.mock('./antigravity-cli', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./antigravity-cli')>()),
  readAntigravityStartMode: () => 'auto'
}))
// PRDCT-4551: the ledger of starts a Pi chat writes, kept off the disk.
vi.mock('./usage-ledger', () => ({ recordHarnessStart: vi.fn() }))
vi.mock('./sessions/chat-model-default', () => ({
  rememberedChatModel: mocks.remembered,
  rememberedChatEffort: mocks.rememberedEffort
}))
vi.mock('./preferences-manager', () => ({
  preferencesManager: {
    get: (key: string) => (key === 'harnessSettings' ? launch.harnesses : undefined),
    set: () => {}
  }
}))
vi.mock('./sessions/chat-view-default', () => ({
  initialChatView: (profileDefault: string | undefined) => profileDefault
}))
vi.mock('./sessions/session-manager', () => ({ sessionManager: mocks.manager }))
vi.mock('./title-generator', () => mocks.title)
vi.mock('./launch-profile-manager', () => ({
  defaultViewFor: () => 'clave.chat-view/chat',
  eventsProfile: (id?: string) =>
    id === 'claude-chat' ||
    id === 'codex-chat' ||
    id === 'antigravity-chat' ||
    id === 'opencode-chat' ||
    id === 'pi-chat'
      ? { id, adapterId: id }
      : undefined,
  isEchoLaunchProfile: () => false,
  launchProfileManager: { resolve: () => mocks.resolvedProfile ?? { id: 'claude-chat' } }
}))

import { ptyManager } from './pty-manager'
import { ptyAdapter } from './sessions/adapters/pty-adapter'

const TAB = '11111111-1111-4111-8111-111111111111'
const CONVERSATION = '33333333-3333-4333-8333-333333333333'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.handles.clear()
  mocks.manager.getAdapter.mockReturnValue(mocks.claude)
  mocks.findTranscript.mockReturnValue('/transcripts/conversation.jsonl')
  mocks.remembered.mockReturnValue(undefined)
  mocks.rememberedEffort.mockReturnValue(undefined)
  mocks.hasCodexRollout.mockReturnValue(true)
  mocks.backend.getSessionRecord.mockImplementation(() => null)
  mocks.backend.listAdoptableSessions.mockReturnValue([])
  mocks.streams.clear()
  mocks.manager.subscribe.mockImplementation((id: string, listener: (stream: unknown) => void) => {
    mocks.streams.set(id, listener)
    return () => mocks.streams.delete(id)
  })
})

describe('a Claude chat tab survives a restart', () => {
  it('writes its session record at spawn', async () => {
    const session = await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      model: 'opus',
      dangerousMode: true,
      workspaceId: 'ws',
      windowKey: 'win'
    })

    expect(mocks.backend.writeEventSessionRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        id: session.id,
        adapterId: 'claude-chat',
        transport: 'events',
        claudeSessionId: session.claudeSessionId,
        claudeMode: true,
        launchProfileId: 'claude-chat',
        model: 'opus',
        dangerousMode: true,
        workspaceId: 'ws',
        windowKey: 'win',
        cwd: '/project'
      })
    )
  })

  it("writes the link of a routine's run on the record, so the boot never adopts it as a tab (ADR 0004)", async () => {
    const link = { kind: 'routine' as const, routineKey: '/w/default.clave::Health', runId: 'r1' }
    const session = await ptyManager.spawn('/project', { launchProfileId: 'claude-chat', link })
    expect(mocks.backend.writeEventSessionRecord).toHaveBeenCalledWith(
      expect.objectContaining({ id: session.id, transport: 'events', link })
    )
  })

  it('comes back under its own id, resuming its conversation', async () => {
    const session = await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      adoptSessionId: TAB,
      resumeSessionId: CONVERSATION
    })

    expect(session.id).toBe(TAB)
    expect(session.claudeSessionId).toBe(CONVERSATION)
    expect(mocks.claude.spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        id: TAB,
        options: expect.objectContaining({ resume: CONVERSATION })
      })
    )
  })

  it('keeps the name it was saved under in the record it rewrites', async () => {
    mocks.backend.getSessionRecord.mockImplementation(((id: string) =>
      id === TAB ? { id: TAB, displayName: 'Hackathon', userRenamed: true } : null) as never)

    await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      adoptSessionId: TAB,
      resumeSessionId: CONVERSATION
    })

    expect(mocks.backend.writeEventSessionRecord).toHaveBeenCalledWith(
      expect.objectContaining({ id: TAB, displayName: 'Hackathon', userRenamed: true })
    )
  })

  it('writes the tab that opened it, and carries it when restored (#259, V1-F2)', async () => {
    const parent = '66666666-6666-4666-8666-666666666666'
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat', spawnedBy: parent })
    expect(mocks.backend.writeEventSessionRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ spawnedBy: parent })
    )
    mocks.backend.getSessionRecord.mockImplementation(((id: string) =>
      id === TAB ? { id: TAB, spawnedBy: parent } : null) as never)
    await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      adoptSessionId: TAB,
      resumeSessionId: CONVERSATION
    })
    expect(mocks.backend.writeEventSessionRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: TAB, spawnedBy: parent })
    )
  })

  it('carries its work when restored, a restart’s own winning (PRDCT-4123)', async () => {
    const work = {
      unit: 'stable-wave/lane-a',
      kind: 'lane',
      label: 'Lane A',
      role: 'lead',
      standing: 'current',
      joinedAt: 1,
      since: 1
    } as const
    mocks.backend.getSessionRecord.mockImplementation(((id: string) =>
      id === TAB ? { id: TAB, work } : null) as never)
    const restore = { launchProfileId: 'claude-chat', adoptSessionId: TAB }
    await ptyManager.spawn('/project', { ...restore, resumeSessionId: CONVERSATION })
    expect(mocks.backend.writeEventSessionRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: TAB, work })
    )
    await ptyManager.kill(TAB, true)
    const handedOver = { ...work, standing: 'superseded' as const, since: 2 }
    await ptyManager.spawn('/project', { ...restore, work: handedOver })
    expect(mocks.backend.writeEventSessionRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: TAB, work: handedOver })
    )
  })

  it('relaunches fresh under the same id when the tab never got a message', async () => {
    mocks.findTranscript.mockReturnValue(null)

    const session = await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      adoptSessionId: TAB,
      resumeSessionId: CONVERSATION
    })

    expect(session.claudeSessionId).toBe(CONVERSATION)
    const spec = mocks.claude.spawn.mock.calls[0][0] as unknown as { options: { resume?: string } }
    expect(spec.options.resume).toBeUndefined()
    expect(mocks.claude.configure).toHaveBeenCalledWith(
      TAB,
      expect.objectContaining({ claudeSessionId: CONVERSATION })
    )
  })

  it('the quit ends the title jobs with the sessions and shuts the door', async () => {
    // The one call that makes a quit end a running `claude -p` and start no
    // other (PRDCT-3375): the whole suite stayed green with it removed
    // (round 1 of the verifier), and the door shut on a window's close
    // left every later tab unnamed (round 2).
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    await ptyManager.killAll({ quit: true })
    expect(mocks.title.shutdown).toHaveBeenCalledTimes(1)
    expect(mocks.title.cancelAll).not.toHaveBeenCalled()
  })

  it("the last window's close ends the title jobs and leaves the door open", async () => {
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    await ptyManager.killAll()
    expect(mocks.title.cancelAll).toHaveBeenCalledTimes(1)
    expect(mocks.title.shutdown).not.toHaveBeenCalled()
  })

  it('drops the record on a real close and keeps it on quit', async () => {
    const closed = await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    const kept = await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })

    await ptyManager.kill(closed.id)
    await ptyManager.kill(kept.id, false)

    expect(mocks.backend.discardSessionRecord).toHaveBeenCalledTimes(1)
    expect(mocks.backend.discardSessionRecord).toHaveBeenCalledWith(closed.id)
  })

  it('drops the record of a stopped tab closed before it was resumed, and keeps it on quit', async () => {
    // A restart places every stopped tab without starting it (PRDCT-4236):
    // no process here, only its record. Closing it left the record, and the
    // next launch brought the closed tab back.
    const tmuxKeyed = '22222222-2222-4222-8222-222222222222'
    mocks.backend.listAdoptableSessions.mockReturnValue([
      { id: TAB },
      { id: tmuxKeyed, tmuxName: 'clave-project-abc123' }
    ] as never)

    await ptyManager.kill(TAB, false)
    expect(mocks.backend.discardSessionRecord).not.toHaveBeenCalled()

    await ptyManager.kill(TAB)
    await ptyManager.kill(tmuxKeyed)
    expect(mocks.backend.discardSessionRecord).toHaveBeenNthCalledWith(1, TAB)
    expect(mocks.backend.discardSessionRecord).toHaveBeenNthCalledWith(2, 'clave-project-abc123')
    expect(mocks.manager.kill).not.toHaveBeenCalled()
  })
})

// A Codex chat tab wrote no record, so it was gone at the next launch while
// every Claude chat tab beside it came back: a workspace worked in Codex lost
// all its tabs at every restart. The record is written at spawn, carries the
// thread the app-server opened, and a restore resumes that thread — unless
// the thread never got a message, which Codex cannot resume.
describe('a Codex chat tab survives a restart', () => {
  const THREAD = '01a0e825-64d8-7bf3-9bd4-5a09ab6e5e09'
  const codexChat = {
    id: 'codex-chat',
    provider: 'codex',
    spawn: mocks.claude.spawn,
    kill: mocks.claude.kill
  }
  const spawned = (): { options: { resume?: string } } =>
    mocks.claude.spawn.mock.calls.at(-1)?.[0] as unknown as { options: { resume?: string } }

  beforeEach(() => {
    mocks.manager.getAdapter.mockImplementation((id: string) =>
      id === 'codex-chat' ? codexChat : mocks.claude
    )
  })

  it('writes its session record at spawn', async () => {
    const session = await ptyManager.spawn('/project', {
      launchProfileId: 'codex-chat',
      model: 'gpt-5.5',
      dangerousMode: true,
      codexAccountId: 'acct-2',
      codexAccountLabel: 'Work',
      workspaceId: 'ws-2',
      windowKey: 'win'
    })

    expect(mocks.backend.writeEventSessionRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        id: session.id,
        adapterId: 'codex-chat',
        transport: 'events',
        codexMode: true,
        claudeMode: false,
        launchProfileId: 'codex-chat',
        model: 'gpt-5.5',
        dangerousMode: true,
        codexAccountId: 'acct-2',
        codexAccountLabel: 'Work',
        workspaceId: 'ws-2',
        windowKey: 'win',
        cwd: '/project'
      })
    )
  })

  it('records the thread the app-server opened', async () => {
    const session = await ptyManager.spawn('/project', { launchProfileId: 'codex-chat' })
    ptyManager.attachListeners(
      session.id,
      () => undefined,
      () => undefined
    )

    mocks.streams.get(session.id)?.({
      kind: 'event',
      event: { type: 'session_meta', model: 'gpt-5.5', providerSessionId: THREAD }
    })

    expect(mocks.backend.setSessionCodexThreadId).toHaveBeenCalledWith(session.id, THREAD)
  })

  it('comes back under its own id, resuming its thread', async () => {
    const session = await ptyManager.spawn('/project', {
      launchProfileId: 'codex-chat',
      adoptSessionId: TAB,
      resumeSessionId: THREAD
    })

    expect(session.id).toBe(TAB)
    expect(mocks.hasCodexRollout).toHaveBeenCalledWith(THREAD, '/codex/sessions')
    expect(spawned().options.resume).toBe(THREAD)
    expect(mocks.backend.writeEventSessionRecord).toHaveBeenCalledWith(
      expect.objectContaining({ id: TAB, codexThreadId: THREAD })
    )
    expect(mocks.title.scheduleChatTitle).not.toHaveBeenCalled()
  })

  it('starts fresh under the same id when its thread never got a message', async () => {
    mocks.hasCodexRollout.mockReturnValue(false)

    const session = await ptyManager.spawn('/project', {
      launchProfileId: 'codex-chat',
      adoptSessionId: TAB,
      resumeSessionId: THREAD
    })

    expect(session.id).toBe(TAB)
    expect(spawned().options.resume).toBeUndefined()
    expect(mocks.title.scheduleChatTitle).toHaveBeenCalledWith(TAB, expect.anything())
  })

  it('drops the record on a real close and keeps it on quit', async () => {
    const closed = await ptyManager.spawn('/project', { launchProfileId: 'codex-chat' })
    const kept = await ptyManager.spawn('/project', { launchProfileId: 'codex-chat' })

    await ptyManager.kill(closed.id)
    await ptyManager.kill(kept.id, false)

    expect(mocks.backend.discardSessionRecord).toHaveBeenCalledTimes(1)
    expect(mocks.backend.discardSessionRecord).toHaveBeenCalledWith(closed.id)
  })
})

// A chat tab is named by its first message. The facade knows which tabs start
// a fresh conversation — the terminal path decides the same at spawn — and a
// resumed conversation keeps the name it was saved under.
describe('a chat tab is named by its first message', () => {
  it('a fresh chat tab waits for its first message, to be named by the agent it runs', async () => {
    const session = await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      workspaceId: 'ws-1',
      claudeProfileId: 'acct-work',
      configDir: '/Users/me/.claude-work'
    })
    expect(mocks.title.scheduleChatTitle).toHaveBeenCalledWith(session.id, {
      workspaceId: 'ws-1',
      launchProfileId: 'claude-chat',
      claudeProfileId: 'acct-work',
      configDir: '/Users/me/.claude-work'
    })
  })

  it('a chat on another agent waits too, with its own profile for the resolver to refuse', async () => {
    // Codex answers no Claude prompt; the launch profile manager's Claude-CLI
    // resolver is what turns this profile into the workspace's Claude.
    mocks.manager.getAdapter.mockImplementation((id: string) =>
      id === 'codex-chat'
        ? {
            id: 'codex-chat',
            provider: 'codex',
            spawn: mocks.claude.spawn,
            kill: mocks.claude.kill
          }
        : mocks.claude
    )
    const session = await ptyManager.spawn('/project', {
      launchProfileId: 'codex-chat',
      workspaceId: 'ws-1'
    })
    expect(mocks.title.scheduleChatTitle).toHaveBeenCalledWith(
      session.id,
      expect.objectContaining({ workspaceId: 'ws-1', launchProfileId: 'codex-chat' })
    )
  })

  it('a launch prompt reaches a Codex chat tab as it reaches a Claude one', async () => {
    // A workspace session's prompt used to be handed to the Claude adapter
    // only; the Codex adapter got the profile and the environment and the
    // prompt vanished, so a Codex tab opened empty where a Claude tab opened
    // on the prompt's answer.
    mocks.manager.getAdapter.mockImplementation((id: string) =>
      id === 'codex-chat'
        ? {
            id: 'codex-chat',
            provider: 'codex',
            spawn: mocks.claude.spawn,
            kill: mocks.claude.kill
          }
        : mocks.claude
    )
    const codex = await ptyManager.spawn('/project', {
      launchProfileId: 'codex-chat',
      initialPrompt: 'read the brief'
    })
    expect(mocks.codexConfigure).toHaveBeenCalledWith(
      codex.id,
      expect.anything(),
      expect.anything(),
      'read the brief'
    )
    const claude = await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      initialPrompt: 'read the brief'
    })
    expect(mocks.claude.configure).toHaveBeenCalledWith(
      claude.id,
      expect.objectContaining({ initialPrompt: 'read the brief' })
    )
  })

  it('a resumed conversation keeps the name it was saved under', async () => {
    await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      adoptSessionId: TAB,
      resumeSessionId: CONVERSATION
    })
    expect(mocks.title.scheduleChatTitle).not.toHaveBeenCalled()
  })

  it('a restored tab that never got a message is named by the one it gets now', async () => {
    mocks.findTranscript.mockReturnValue(null)
    await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      adoptSessionId: TAB,
      resumeSessionId: CONVERSATION
    })
    expect(mocks.title.scheduleChatTitle).toHaveBeenCalledWith(TAB, expect.anything())
  })

  it('a closed tab stops waiting', async () => {
    const session = await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    await ptyManager.kill(session.id)
    expect(mocks.title.cleanup).toHaveBeenCalledWith(session.id)
  })
})

describe('a new chat starts on the model last picked in a composer', () => {
  const launched = (): unknown =>
    (mocks.claude.spawn.mock.calls.at(-1)?.[0] as unknown as { options: { model?: string } })
      .options.model

  it('uses the remembered model when the launch names none', async () => {
    mocks.remembered.mockReturnValue('opus')
    const session = await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(mocks.remembered).toHaveBeenCalledWith('claude-chat')
    expect(launched()).toBe('opus')
    expect(session.model).toBe('opus')
    expect(mocks.backend.writeEventSessionRecord).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'opus' })
    )
  })

  it('keeps a model the launch names', async () => {
    mocks.remembered.mockReturnValue('opus')
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat', model: 'haiku' })
    expect(launched()).toBe('haiku')
  })

  it('leaves a restored tab on its own model', async () => {
    mocks.remembered.mockReturnValue('opus')
    await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      adoptSessionId: TAB,
      resumeSessionId: CONVERSATION
    })
    expect(launched()).toBeUndefined()
  })

  it('starts on the CLI default when nothing was picked', async () => {
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(launched()).toBeUndefined()
  })
})

describe("a chat tab's dangerous mode reaches its agent", () => {
  it('asks Codex for full access, not only for no approvals', async () => {
    const codex = { ...mocks.claude, id: 'codex-chat', provider: 'codex' }
    mocks.manager.getAdapter.mockReturnValue(codex)
    await ptyManager.spawn('/project', { launchProfileId: 'codex-chat', dangerousMode: true })
    expect(codex.spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ permissionMode: 'never', sandbox: 'danger-full-access' })
      })
    )
  })

  it('leaves a Codex tab without it to its profile and config', async () => {
    const codex = { ...mocks.claude, id: 'codex-chat', provider: 'codex' }
    mocks.manager.getAdapter.mockReturnValue(codex)
    await ptyManager.spawn('/project', { launchProfileId: 'codex-chat' })
    const options = (codex.spawn.mock.calls[0] as unknown as [{ options: object }])[0].options
    expect(options).not.toHaveProperty('sandbox', expect.anything())
    expect(options).not.toHaveProperty('permissionMode', expect.anything())
  })

  it('asks Claude to bypass permissions', async () => {
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat', dangerousMode: true })
    expect(mocks.claude.spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ permissionMode: 'bypassPermissions' })
      })
    )
  })
})

describe("the person's permission default reaches a chat (PRDCT-4424)", () => {
  const optionsOf = (adapter: {
    spawn: { mock: { calls: unknown[][] } }
  }): Record<string, unknown> =>
    (adapter.spawn.mock.calls.at(-1) as unknown as [{ options: Record<string, unknown> }])[0]
      .options
  beforeEach(() => {
    launch.harnesses = {}
  })

  it('hands a Codex chat its rung, and a Claude chat its mode', async () => {
    launch.harnesses = {
      codex: { permissionDefault: 'workspace-write' },
      claude: { permissionDefault: 'acceptEdits' }
    }
    const codex = { ...mocks.claude, id: 'codex-chat', provider: 'codex' }
    mocks.manager.getAdapter.mockReturnValue(codex)
    await ptyManager.spawn('/project', { launchProfileId: 'codex-chat', codexMode: true })
    expect(optionsOf(codex)).toMatchObject({ permissionRung: 'workspace-write' })
    expect(optionsOf(codex).permissionMode).toBeUndefined()
    mocks.manager.getAdapter.mockReturnValue(mocks.claude)
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(optionsOf(mocks.claude)).toMatchObject({ permissionMode: 'acceptEdits' })
  })

  it("lets the spawn's own mode and the dangerous flag win, and drops a rung off the ladder", async () => {
    launch.harnesses = { claude: { permissionDefault: 'plan' } }
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat', permissionMode: 'auto' })
    expect(optionsOf(mocks.claude)).toMatchObject({ permissionMode: 'auto' })
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat', dangerousMode: true })
    expect(optionsOf(mocks.claude)).toMatchObject({ permissionMode: 'bypassPermissions' })
    launch.harnesses = { claude: { permissionDefault: 'workspace-write' } }
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(optionsOf(mocks.claude).permissionMode).toBeUndefined()
  })

  it('applies no default rung to a profile that sets its own permissions (verifier, round 3)', async () => {
    launch.harnesses = { claude: { permissionDefault: 'bypassPermissions' } }
    mocks.resolvedProfile = {
      id: 'claude-chat',
      name: 'Claude (chat)',
      family: 'claude',
      command: ['claude'],
      additionalArgs: ['--permission-mode', 'plan']
    }
    try {
      await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
      expect(optionsOf(mocks.claude).permissionMode).toBeUndefined()
      expect(optionsOf(mocks.claude).dangerousMode).not.toBe(true)
    } finally {
      mocks.resolvedProfile = null
    }
  })

  it('turns the bypass rung into the dangerous flag', async () => {
    launch.harnesses = { claude: { permissionDefault: 'bypassPermissions' } }
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(optionsOf(mocks.claude)).toMatchObject({ permissionMode: 'bypassPermissions' })
  })
})

describe('a chat starts on the effort last picked in a composer', () => {
  const launched = (): unknown =>
    (mocks.claude.spawn.mock.calls.at(-1)?.[0] as unknown as { options: { effort?: string } })
      .options.effort

  it('hands the remembered effort to the adapter, per adapter', async () => {
    mocks.rememberedEffort.mockReturnValue('xhigh')
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(mocks.rememberedEffort).toHaveBeenCalledWith('claude-chat')
    expect(launched()).toBe('xhigh')
  })

  it('keeps it for a restored tab, whose record holds no effort of its own', async () => {
    mocks.rememberedEffort.mockReturnValue('low')
    await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      adoptSessionId: TAB,
      resumeSessionId: CONVERSATION
    })
    expect(launched()).toBe('low')
  })

  it('starts on the CLI default when nothing was picked', async () => {
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(launched()).toBeUndefined()
  })
})

// Valentin's report #423 (PRDCT-5505): a chat started on the effort last
// picked in another chat, appended after its profile's own and so winning
// over it. Its own comes first now, the launch's still before both, and the
// record says from the first frame the level the chat starts on.
describe("a chat starts on its profile's own effort (#423, PRDCT-5505)", () => {
  const spawned = (adapter: {
    spawn: { mock: { calls: unknown[][] } }
  }): { effort?: string; options: { effort?: string; model?: string } } =>
    adapter.spawn.mock.calls.at(-1)![0] as {
      effort?: string
      options: { effort?: string; model?: string }
    }
  const recorded = (): Record<string, unknown> =>
    (
      mocks.backend.writeEventSessionRecord.mock.calls.at(-1) as unknown as [
        Record<string, unknown>
      ]
    )[0]
  const profile = (command: string[], additionalArgs: string[] = []): Record<string, unknown> => ({
    id: 'claude-chat',
    name: 'Claude (chat)',
    family: command.includes('codex') ? 'codex' : 'claude',
    command,
    additionalArgs
  })
  afterEach(() => {
    mocks.resolvedProfile = null
  })

  it("wins over the effort last picked, in Claude's --effort and --effort=", async () => {
    mocks.rememberedEffort.mockReturnValue('high')
    mocks.resolvedProfile = profile(['claude'], ['--effort', 'low'])
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(spawned(mocks.claude).options.effort).toBe('low')
    mocks.resolvedProfile = profile(['claude'], ['--effort=medium'])
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(spawned(mocks.claude).options.effort).toBe('medium')
  })

  it('wins over the effort last picked, in the variable an env wrapper sets for Claude', async () => {
    mocks.rememberedEffort.mockReturnValue('high')
    mocks.resolvedProfile = profile(['env', 'CLAUDE_CODE_EFFORT_LEVEL=low', 'claude'])
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(spawned(mocks.claude).options.effort).toBe('low')
  })

  it("wins over the effort last picked, in Codex's model_reasoning_effort", async () => {
    mocks.rememberedEffort.mockReturnValue('high')
    const codex = { ...mocks.claude, id: 'codex-chat', provider: 'codex' }
    mocks.manager.getAdapter.mockReturnValue(codex)
    for (const args of [
      ['-c', 'model_reasoning_effort="low"'],
      ['--config', 'model_reasoning_effort=low'],
      ['--config=model_reasoning_effort="low"'],
      ['-cmodel_reasoning_effort="low"']
    ]) {
      mocks.resolvedProfile = { ...profile(['codex'], args), id: 'codex-chat' }
      await ptyManager.spawn('/project', { launchProfileId: 'codex-chat', codexMode: true })
      expect(spawned(codex).options.effort, args.join(' ')).toBe('low')
    }
  })

  it('loses to an effort the launch names', async () => {
    mocks.rememberedEffort.mockReturnValue('high')
    mocks.resolvedProfile = profile(['claude'], ['--effort', 'low'])
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat', effort: 'max' })
    expect(spawned(mocks.claude).options.effort).toBe('max')
  })

  it("keeps the level of a Claude profile's variable even over a named effort, as the CLI does, and says it", async () => {
    // Claude Code runs at CLAUDE_CODE_EFFORT_LEVEL whatever --effort says
    // (2.1.333, read back through its settings answer): the chat and its
    // record name the level the CLI runs at.
    mocks.resolvedProfile = profile(
      ['env', 'CLAUDE_CODE_EFFORT_LEVEL=low', 'claude'],
      ['--effort', 'high']
    )
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat', effort: 'max' })
    expect(spawned(mocks.claude).options.effort).toBe('low')
    expect(recorded()).toMatchObject({ effort: 'low' })
  })

  it('leaves the last pick for a profile that names no effort, or one that is not a level', async () => {
    mocks.rememberedEffort.mockReturnValue('high')
    mocks.resolvedProfile = profile(['claude'], ['--effort', 'Max!'])
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(spawned(mocks.claude).options.effort).toBe('high')
    mocks.resolvedProfile = profile(['claude'], ['--verbose'])
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(spawned(mocks.claude).options.effort).toBe('high')
  })

  // The same precedence for the model (#423 criterion 3; pull request #424's
  // verifier, round 1, V3): Claude's --model and Codex's -m are Clave's own
  // flags, so a profile names its model in Claude's ANTHROPIC_MODEL, which
  // the CLI's --model beats, or in Codex's config override.
  it('starts on the model its profile names, which the model last picked does not override', async () => {
    mocks.remembered.mockReturnValue('claude-opus-5-5')
    mocks.resolvedProfile = profile(['env', 'ANTHROPIC_MODEL=claude-haiku-4-5', 'claude'])
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(spawned(mocks.claude).options).toMatchObject({ model: 'claude-haiku-4-5' })
    const codex = { ...mocks.claude, id: 'codex-chat', provider: 'codex' }
    mocks.manager.getAdapter.mockReturnValue(codex)
    mocks.remembered.mockReturnValue('gpt-remembered')
    mocks.resolvedProfile = { ...profile(['codex'], ['-c', 'model="gpt-a"']), id: 'codex-chat' }
    await ptyManager.spawn('/project', { launchProfileId: 'codex-chat', codexMode: true })
    expect(spawned(codex).options).toMatchObject({ model: 'gpt-a' })
    // A model the launch names still wins.
    await ptyManager.spawn('/project', {
      launchProfileId: 'codex-chat',
      codexMode: true,
      model: 'gpt-named'
    })
    expect(spawned(codex).options).toMatchObject({ model: 'gpt-named' })
  })

  // The lane's verifier, round 1 (F5, F6).
  it("lets a named effort through when the profile's variable is a value the CLI ignores", async () => {
    mocks.resolvedProfile = profile(['env', 'CLAUDE_CODE_EFFORT_LEVEL=minimal', 'claude'])
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat', effort: 'max' })
    expect(spawned(mocks.claude).options.effort).toBe('max')
    expect(recorded()).toMatchObject({ effort: 'max' })
  })

  it('adds no last pick to a profile that names a model Clave does not pass on', async () => {
    mocks.remembered.mockReturnValue('claude-opus-5-5')
    mocks.resolvedProfile = profile(['env', 'ANTHROPIC_MODEL=claude-sonnet-4-5@20250929', 'claude'])
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(spawned(mocks.claude).options.model).toBeUndefined()
  })

  it('writes the effort it starts on to the record from the first frame, the profile’s or the last pick', async () => {
    mocks.rememberedEffort.mockReturnValue('high')
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(recorded()).toMatchObject({ effort: 'high' })
    mocks.resolvedProfile = profile(['claude'], ['--effort', 'low'])
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(recorded()).toMatchObject({ effort: 'low' })
  })
})

// PRDCT-4191: a chat moved to another mode, model or effort came back from a
// Resume in the ones it was launched with. The provider's acknowledgements
// are written back to the record, and a restart reads them from there.
describe('a chat tab keeps what it was running on, for the spawn that brings it back', () => {
  const listening = async (): Promise<{ id: string; emit: (event: unknown) => void }> => {
    const session = await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    ptyManager.attachListeners(
      session.id,
      () => undefined,
      () => undefined
    )
    return {
      id: session.id,
      emit: (event) => mocks.streams.get(session.id)?.({ kind: 'event', event })
    }
  }

  it('writes the mode the provider reports to the record', async () => {
    const { id, emit } = await listening()
    emit({ type: 'permission_mode', mode: 'plan', modes: [] })
    expect(mocks.backend.setSessionRuntime).toHaveBeenCalledExactlyOnceWith(id, {
      permissionMode: 'plan'
    })
  })

  it('writes the effort the provider reports, null included', async () => {
    const { id, emit } = await listening()
    emit({ type: 'effort', effort: 'high' })
    emit({ type: 'effort', effort: null })
    expect(mocks.backend.setSessionRuntime.mock.calls).toEqual([
      [id, { effort: 'high' }],
      [id, { effort: null }]
    ])
  })

  it("writes a meta's model, and nothing for a meta naming none", async () => {
    const { id, emit } = await listening()
    // "The provider's default" refines nothing, so it never erases the model.
    emit({ type: 'session_meta', model: null, providerSessionId: null })
    expect(mocks.backend.setSessionRuntime).not.toHaveBeenCalled()
    emit({ type: 'session_meta', model: 'sonnet', providerSessionId: null })
    expect(mocks.backend.setSessionRuntime).toHaveBeenCalledExactlyOnceWith(id, {
      model: 'sonnet'
    })
  })

  it('a restart carries the opener of the spawn, else the record', async () => {
    const opener = '77777777-7777-4777-8777-777777777777'
    const opened = await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      openedBy: opener
    })
    expect(ptyManager.restartSpawn(opened.id, {})?.options.openedBy).toBe(opener)
    // A spawn made without it (an older restore): the record still knows.
    const restored = await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    mocks.backend.getSessionRecord.mockImplementation(((id: string) =>
      id === restored.id ? { id, openedBy: opener } : null) as never)
    expect(ptyManager.restartSpawn(restored.id, {})?.options.openedBy).toBe(opener)
  })

  it("a restart runs in the record's reported mode, not the launch's", async () => {
    const session = await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      model: 'opus',
      dangerousMode: false
    })
    let record: Record<string, unknown> = { permissionMode: 'bypassPermissions', model: 'sonnet' }
    mocks.backend.getSessionRecord.mockImplementation(((id: string) =>
      id === session.id ? { id, ...record } : null) as never)
    expect(ptyManager.restartSpawn(session.id, {})?.options).toMatchObject({
      dangerousMode: true,
      model: 'sonnet'
    })
    expect(ptyManager.restartSpawn(session.id, {})?.options.permissionMode).toBeUndefined()
    record = { dangerousMode: true, permissionMode: 'plan', effort: 'low' }
    expect(ptyManager.restartSpawn(session.id, {})?.options).toMatchObject({
      dangerousMode: false,
      permissionMode: 'plan',
      effort: 'low'
    })
  })
})

describe('a restart that moves the tab to another provider (PRDCT-4300)', () => {
  const codex = {
    id: 'codex-chat',
    provider: 'codex',
    spawn: vi.fn(async (spec: { id: string }) => ({ id: spec.id })),
    kill: vi.fn(async () => undefined)
  }
  it('rebuilds the spawn on the other adapter under the same id, resuming the converted thread, and the record changes adapter', async () => {
    mocks.manager.getAdapter.mockImplementation(((id: string) =>
      id === 'codex-chat' ? codex : mocks.claude) as never)
    const session = await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      model: 'claude-opus-5-5',
      claudeProfileId: 'work',
      claudeProfileLabel: 'Work',
      configDir: '/cfg/work',
      spawnedBy: '77777777-7777-4777-8777-777777777777'
    })
    // The record the spawn wrote carries its link: since PRDCT-4997 the
    // restart reads where the tab is nested off the record, not the spawn.
    mocks.backend.getSessionRecord.mockImplementation(((id: string) =>
      id === session.id
        ? {
            id,
            adapterId: 'claude-chat',
            claudeSessionId: session.claudeSessionId,
            spawnedBy: '77777777-7777-4777-8777-777777777777'
          }
        : null) as never)
    const plan = ptyManager.restartSpawn(session.id, {
      adapterId: 'codex-chat',
      model: 'gpt-5.5',
      resume: 'thread-7',
      codexAccountId: 'c1',
      codexAccountLabel: 'Codex 1',
      continuedFrom: { provider: 'claude', road: 'converted' }
    })
    expect(plan).toMatchObject({ cwd: '/project', resumed: true })
    expect(plan?.options).toMatchObject({
      adoptSessionId: session.id,
      codexMode: true,
      claudeMode: false,
      launchProfileId: 'codex-chat',
      model: 'gpt-5.5',
      resumeSessionId: 'thread-7',
      codexAccountId: 'c1',
      codexAccountLabel: 'Codex 1',
      spawnedBy: '77777777-7777-4777-8777-777777777777',
      continuedFrom: { provider: 'claude', road: 'converted' }
    })
    expect(plan?.options.claudeProfileId).toBeUndefined()
    expect(plan?.options.claudeSessionId).toBeUndefined()
    // The same spawn made again: the same tab, now a Codex chat whose record
    // says so, resuming the thread, with the card's note on it.
    await ptyManager.kill(session.id)
    const moved = await ptyManager.spawn(plan!.cwd, plan!.options)
    expect(moved.id).toBe(session.id)
    expect(codex.spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        id: session.id,
        adapterId: 'codex-chat',
        provider: 'codex',
        options: expect.objectContaining({ resume: 'thread-7', model: 'gpt-5.5' })
      })
    )
    expect(mocks.backend.writeEventSessionRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: session.id,
        adapterId: 'codex-chat',
        codexMode: true,
        claudeMode: false,
        codexThreadId: 'thread-7',
        codexAccountId: 'c1',
        model: 'gpt-5.5',
        continuedFrom: { provider: 'claude', road: 'converted' }
      })
    )
    const written = (
      mocks.backend.writeEventSessionRecord.mock.lastCall as unknown[] | undefined
    )?.[0]
    expect(written).not.toHaveProperty('claudeSessionId', session.claudeSessionId)
  })
  it('a restart that names no adapter keeps the provider, the conversation and the card', async () => {
    const session = await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    mocks.backend.getSessionRecord.mockImplementation(((id: string) =>
      id === session.id
        ? { id, adapterId: 'claude-chat', continuedFrom: { provider: 'codex', road: 'handoff' } }
        : null) as never)
    const plan = ptyManager.restartSpawn(session.id, { claudeProfileId: 'play' })
    expect(plan?.options).toMatchObject({
      launchProfileId: 'claude-chat',
      resumeSessionId: session.claudeSessionId,
      continuedFrom: { provider: 'codex', road: 'handoff' }
    })
    expect(plan?.options.codexMode).toBeFalsy()
    expect(plan?.options.claudeMode).not.toBe(false)
  })
  it('a handoff opens the fresh conversation with the message, and resumes nothing', async () => {
    mocks.manager.getAdapter.mockImplementation(((id: string) =>
      id === 'codex-chat' ? codex : mocks.claude) as never)
    const session = await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    mocks.backend.getSessionRecord.mockImplementation(((id: string) =>
      id === session.id ? { id, adapterId: 'claude-chat' } : null) as never)
    const plan = ptyManager.restartSpawn(session.id, {
      adapterId: 'codex-chat',
      firstMessage: '# Continued from Claude · handoff',
      continuedFrom: { provider: 'claude', road: 'handoff' }
    })
    expect(plan).toMatchObject({ resumed: false })
    expect(plan?.options.resumeSessionId).toBeUndefined()
    expect(plan?.options.initialPrompt).toBe('# Continued from Claude · handoff')
    expect(plan?.options.initialInput).toBeUndefined()
  })
})

describe('bypass kept reachable on the spawn and the record (PRDCT-4191, round 3 C5)', () => {
  it('passes allowDangerous to a Claude chat and records bypass as available', async () => {
    await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      permissionMode: 'plan',
      allowDangerous: true
    })
    expect(mocks.claude.spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ permissionMode: 'plan', allowDangerous: true })
      })
    )
    expect(mocks.backend.writeEventSessionRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ dangerousMode: true, permissionMode: 'plan' })
    )
  })
  it('passes nothing of it to a chat launched without it', async () => {
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat', permissionMode: 'plan' })
    const options = (
      mocks.claude.spawn.mock.calls.at(-1)![0] as unknown as { options: Record<string, unknown> }
    ).options
    expect(options.allowDangerous).toBeUndefined()
    expect(mocks.backend.writeEventSessionRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ dangerousMode: false })
    )
  })
})

describe('a chat tab starts with its writing style, and keeps it (PRDCT-5166)', () => {
  const dense = {
    id: 'dense',
    name: 'Dense',
    description: 'Short.',
    text: 'Be short.',
    statusCard: false,
    builtIn: false
  }
  const quietText = composeStyleText(BUILT_IN_STYLES.find((style) => style.id === 'quiet')!)
  let defaultStyleId: string | null = 'dense'
  beforeEach(() => {
    defaultStyleId = 'dense'
    setWritingStylesSource({
      view: () => ({
        styles: [...BUILT_IN_STYLES, dense],
        defaultStyleId,
        claudeOutputStyle: null
      })
    })
  })
  afterEach(() => setWritingStylesSource(null))
  const configured = (): { writingStyle?: string; writingStyleText?: string } =>
    mocks.claude.configure.mock.calls.at(-1)![1] as never
  const recorded = (): { writingStyle?: string } =>
    (mocks.backend.writeEventSessionRecord.mock.calls.at(-1) as unknown[])[0] as never

  it("a fresh chat runs on the machine's default and its record names it", async () => {
    const session = await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(configured()).toMatchObject({ writingStyle: 'dense', writingStyleText: 'Be short.' })
    expect(recorded().writingStyle).toBe('dense')
    // The spawn's answer says the style applied, as the record does.
    expect(session.writingStyle).toBe('dense')
  })

  it('a launch that names a style gets it; one that says none gets none, recorded as none', async () => {
    const named = await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      writingStyle: 'Quiet'
    })
    expect(configured()).toMatchObject({ writingStyle: 'quiet', writingStyleText: quietText })
    // The answer names the style by its id, never by the name the launch gave.
    expect(named.writingStyle).toBe('quiet')
    const none = await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      writingStyle: 'none'
    })
    expect(configured().writingStyleText).toBeUndefined()
    expect(recorded()).not.toHaveProperty('writingStyle')
    expect(none).not.toHaveProperty('writingStyle')
  })

  it('a style the machine does not have refuses the spawn before any process', async () => {
    await expect(
      ptyManager.spawn('/project', { launchProfileId: 'claude-chat', writingStyle: 'verbose' })
    ).rejects.toThrow(/Unknown writing style "verbose"/)
    expect(mocks.claude.spawn).not.toHaveBeenCalled()
    expect(mocks.backend.writeEventSessionRecord).not.toHaveBeenCalled()
  })

  it("a routine's run that names none runs on none", async () => {
    await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      link: { kind: 'routine', routineKey: 'r', runId: 'run' }
    })
    expect(configured().writingStyleText).toBeUndefined()
  })

  it("a restored tab runs on its record's style, never the default", async () => {
    mocks.backend.getSessionRecord.mockImplementation(((id: string) =>
      id === TAB ? { id: TAB, writingStyle: 'quiet' } : null) as never)
    await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      adoptSessionId: TAB,
      resumeSessionId: CONVERSATION
    })
    expect(configured()).toMatchObject({ writingStyle: 'quiet', writingStyleText: quietText })
    expect(recorded().writingStyle).toBe('quiet')
    // A tab from before the styles comes back on none, whatever the default.
    mocks.backend.getSessionRecord.mockImplementation(((id: string) =>
      id === TAB ? { id: TAB } : null) as never)
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat', adoptSessionId: TAB })
    expect(configured().writingStyleText).toBeUndefined()
    expect(recorded()).not.toHaveProperty('writingStyle')
  })

  it('a restart keeps the style, read off the record before the kill takes it', async () => {
    const session = await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      writingStyle: 'quiet'
    })
    mocks.backend.getSessionRecord.mockImplementation(((id: string) =>
      id === session.id ? { id, writingStyle: 'quiet' } : null) as never)
    const plan = ptyManager.restartSpawn(session.id, { claudeProfileId: 'other' })!
    expect(plan.options.writingStyle).toBe('quiet')
    // The kill took the record, and the machine's default changed since.
    mocks.backend.getSessionRecord.mockImplementation(() => null)
    defaultStyleId = 'dense'
    await ptyManager.spawn(plan.cwd, plan.options)
    expect(configured()).toMatchObject({ writingStyle: 'quiet', writingStyleText: quietText })
    expect(recorded()).toMatchObject({ id: session.id, writingStyle: 'quiet' })
  })

  it('a restart of a tab on no style stays on none, never taking the default', async () => {
    const session = await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      writingStyle: 'none'
    })
    mocks.backend.getSessionRecord.mockImplementation(((id: string) =>
      id === session.id ? { id } : null) as never)
    const plan = ptyManager.restartSpawn(session.id, { claudeProfileId: 'other' })!
    expect(plan.options.writingStyle).toBeUndefined()
    mocks.backend.getSessionRecord.mockImplementation(() => null)
    await ptyManager.spawn(plan.cwd, plan.options)
    expect(configured().writingStyleText).toBeUndefined()
    expect(recorded()).not.toHaveProperty('writingStyle')
  })

  it("a restart reads the style off the record, not off the spawn's own options", async () => {
    // Its first launch named a style, and the spawn's options carry it; its
    // record names none (its harness could not take it there).
    const session = await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      writingStyle: 'quiet'
    })
    expect(configured().writingStyle).toBe('quiet')
    mocks.backend.getSessionRecord.mockImplementation(((id: string) =>
      id === session.id ? { id } : null) as never)
    const plan = ptyManager.restartSpawn(session.id, { claudeProfileId: 'other' })!
    expect(plan.options.writingStyle).toBeUndefined()
    mocks.backend.getSessionRecord.mockImplementation(() => null)
    await ptyManager.spawn(plan.cwd, plan.options)
    expect(configured().writingStyleText).toBeUndefined()
    expect(recorded()).not.toHaveProperty('writingStyle')
  })

  it('a style named for an Antigravity terminal refuses the spawn before anything is configured', async () => {
    mocks.resolvedProfile = { id: 'builtin-antigravity', command: ['agy'], additionalArgs: [] }
    try {
      await expect(
        ptyManager.spawn('/project', {
          claudeMode: false,
          antigravityMode: true,
          writingStyle: 'quiet'
        })
      ).rejects.toThrow(
        'Antigravity takes no writing style in a terminal tab: open it as a chat, or name no style.'
      )
    } finally {
      mocks.resolvedProfile = null
    }
    expect(ptyAdapter.prepare).not.toHaveBeenCalled()
    expect(mocks.antigravity.configure).not.toHaveBeenCalled()
    expect(mocks.backend.writeEventSessionRecord).not.toHaveBeenCalled()
  })

  it('a Codex chat is handed the style as its developer instructions', async () => {
    const codex = {
      id: 'codex-chat',
      provider: 'codex',
      spawn: vi.fn(async (spec: { id: string }) => ({ id: spec.id })),
      kill: vi.fn(async () => undefined)
    }
    mocks.manager.getAdapter.mockImplementation(((id: string) =>
      id === 'codex-chat' ? codex : mocks.claude) as never)
    await ptyManager.spawn('/project', { launchProfileId: 'codex-chat' })
    expect(mocks.codexConfigure.mock.calls.at(-1)?.[4]).toBe('Be short.')
    expect(recorded().writingStyle).toBe('dense')
  })

  describe('the chats over the Agent Client Protocol and Pi’s rpc mode', () => {
    let dir: string
    beforeEach(() => {
      dir = tempDataDir('clave-chat-style-')
      installTerminalPorts({ storage: fileStorage(dir) })
      mocks.manager.getAdapter.mockImplementation(((id: string) =>
        id === 'antigravity-chat'
          ? mocks.antigravity
          : id === 'opencode-chat'
            ? mocks.opencode
            : id === 'pi-chat'
              ? mocks.pi
              : mocks.claude) as never)
    })
    afterEach(() => {
      resetTerminalPorts()
      mocks.resolvedProfile = null
    })

    it('an Antigravity chat hands its adapter the style it records, and none when it has none', async () => {
      mocks.resolvedProfile = { id: 'builtin-antigravity', command: ['agy'], additionalArgs: [] }
      await ptyManager.spawn('/project', {
        launchProfileId: 'antigravity-chat',
        claudeMode: false,
        antigravityMode: true,
        writingStyle: 'quiet'
      })
      const styled = mocks.antigravity.configure.mock.calls.at(-1)![1] as { styleText?: string }
      expect(styled.styleText).toBe(quietText)
      expect(recorded().writingStyle).toBe('quiet')
      await ptyManager.spawn('/project', {
        launchProfileId: 'antigravity-chat',
        claudeMode: false,
        antigravityMode: true,
        writingStyle: 'none'
      })
      const plain = mocks.antigravity.configure.mock.calls.at(-1)![1] as Record<string, unknown>
      expect(plain).not.toHaveProperty('styleText')
      expect(recorded()).not.toHaveProperty('writingStyle')
    })

    it('an OpenCode chat names the style’s file in its inline configuration, and nothing without one', async () => {
      mocks.resolvedProfile = { id: 'builtin-opencode', command: ['opencode'], additionalArgs: [] }
      await ptyManager.spawn('/project', {
        launchProfileId: 'opencode-chat',
        writingStyle: 'quiet'
      })
      const styled = mocks.opencode.configure.mock.calls.at(-1)![1] as {
        env: Record<string, string>
        connectionVariables?: string[]
      }
      const config = JSON.parse(styled.env.OPENCODE_CONFIG_CONTENT) as { instructions: string[] }
      expect(config.instructions).toHaveLength(1)
      expect(config.instructions[0].startsWith(dir)).toBe(true)
      expect(fs.readFileSync(config.instructions[0], 'utf8')).toBe(quietText)
      expect(styled.connectionVariables).toEqual(['OPENCODE_CONFIG_CONTENT'])
      expect(recorded().writingStyle).toBe('quiet')
      await ptyManager.spawn('/project', { launchProfileId: 'opencode-chat', writingStyle: 'none' })
      const plain = mocks.opencode.configure.mock.calls.at(-1)![1] as {
        env: Record<string, string>
        connectionVariables?: string[]
      }
      expect(plain.env).not.toHaveProperty('OPENCODE_CONFIG_CONTENT')
      expect(plain).not.toHaveProperty('connectionVariables')
      expect(recorded()).not.toHaveProperty('writingStyle')
    })

    it('a Pi chat carries the style on its command line, and nothing without one', async () => {
      mocks.resolvedProfile = {
        id: 'builtin-pi',
        family: 'pi',
        command: ['pi'],
        additionalArgs: []
      }
      await ptyManager.spawn('/project', { launchProfileId: 'pi-chat', writingStyle: 'quiet' })
      const styled = (mocks.pi.configure.mock.calls.at(-1)![1] as { command: string[] }).command
      const at = styled.indexOf('--append-system-prompt')
      expect(at).toBeGreaterThan(-1)
      expect(styled[at + 1]).toBe(quietText)
      expect(recorded().writingStyle).toBe('quiet')
      await ptyManager.spawn('/project', { launchProfileId: 'pi-chat', writingStyle: 'none' })
      const plain = (mocks.pi.configure.mock.calls.at(-1)![1] as { command: string[] }).command
      expect(plain).not.toContain('--append-system-prompt')
      expect(recorded()).not.toHaveProperty('writingStyle')
    })
  })
})

// PRDCT-5399: the limit report still open on a chat tab lives on its record,
// so a window away when it was told reads it there. A restore brings it back
// and arms it again; a restart carries it only when it keeps the account and
// the adapter, since a move closes it in the window at once and a record
// that kept it would put the pill back at the window's next read.
describe('the open limit report on a chat tab’s record (PRDCT-5399)', () => {
  const report = { scope: 'shared', resetsAt: 9_000 } as const
  const served = {
    type: 'provider_event',
    provider: 'claude',
    payload: { type: 'assistant', message: { model: 'claude-opus-5-5', content: [] } }
  }
  const recordWith = (fields: Record<string, unknown>): void => {
    mocks.backend.getSessionRecord.mockImplementation(((id: string) =>
      id === TAB ? { id: TAB, adapterId: 'claude-chat', ...fields } : null) as never)
  }
  const listen = (id: string): ((event: unknown) => void) => {
    ptyManager.attachListeners(
      id,
      () => undefined,
      () => undefined
    )
    return (event) => mocks.streams.get(id)?.({ kind: 'event', event })
  }

  it('a restore brings the record’s report back and arms it: the first turn served closes it', async () => {
    recordWith({ limitReported: report })
    const cleared: string[] = []
    const stop = ptyManager.onLimitCleared((id) => cleared.push(id))
    await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      adoptSessionId: TAB,
      resumeSessionId: CONVERSATION
    })
    expect(mocks.backend.writeEventSessionRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: TAB, limitReported: report })
    )
    listen(TAB)(served)
    stop()
    expect(cleared).toEqual([TAB])
    expect(mocks.backend.setSessionLimitReported).toHaveBeenCalledWith(TAB, null)
  })

  it('a fresh tab starts with none, and a restore of a record with none brings none', async () => {
    const fresh = await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(mocks.backend.writeEventSessionRecord).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ limitReported: expect.anything() })
    )
    await ptyManager.kill(fresh.id, true)
    recordWith({})
    const cleared: string[] = []
    const stop = ptyManager.onLimitCleared((id) => cleared.push(id))
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat', adoptSessionId: TAB })
    expect(mocks.backend.writeEventSessionRecord).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ limitReported: expect.anything() })
    )
    listen(TAB)(served)
    stop()
    expect(cleared).toEqual([])
  })

  it('a restart on the same account carries the record’s report; a move to another account or adapter closes it', async () => {
    await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      adoptSessionId: TAB,
      claudeProfileId: 'work',
      claudeProfileLabel: 'Work'
    })
    recordWith({ limitReported: report, claudeProfileId: 'work' })
    expect(ptyManager.restartSpawn(TAB, {})?.options.limitReported).toEqual(report)
    expect(
      ptyManager.restartSpawn(TAB, { claudeProfileId: 'work', claudeProfileLabel: 'Work' })?.options
        .limitReported
    ).toEqual(report)
    expect(
      ptyManager.restartSpawn(TAB, { claudeProfileId: 'play', claudeProfileLabel: 'Play' })?.options
        .limitReported
    ).toBeNull()
    expect(
      ptyManager.restartSpawn(TAB, {
        adapterId: 'codex-chat',
        model: 'gpt-5.5',
        codexAccountId: 'c1',
        codexAccountLabel: 'Codex 1'
      })?.options.limitReported
    ).toBeNull()
    expect(ptyManager.restartSpawn(TAB, { adapterId: 'pty' })?.options.limitReported).toBeNull()
    // A record with none carries none, whatever the spawn's own options held.
    recordWith({ claudeProfileId: 'work' })
    expect(ptyManager.restartSpawn(TAB, {})?.options.limitReported).toBeUndefined()
  })

  it('the spawn a move made writes no report, though the record it replaces had one', async () => {
    recordWith({ limitReported: report })
    await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      adoptSessionId: TAB,
      limitReported: null
    })
    expect(mocks.backend.writeEventSessionRecord).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ limitReported: expect.anything() })
    )
    // And a restart's carried one wins over the record's.
    const carried = { scope: { family: 'Fable' } }
    await ptyManager.kill(TAB, true)
    await ptyManager.spawn('/project', {
      launchProfileId: 'claude-chat',
      adoptSessionId: TAB,
      limitReported: carried
    })
    expect(mocks.backend.writeEventSessionRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ limitReported: carried })
    )
  })
})
