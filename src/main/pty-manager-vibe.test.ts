import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { vibeSessionDir } from '../shared/vibe'
import { readAntigravitySettingFrom } from './antigravity-setting'

// A Mistral Vibe terminal through the facade: the policy it starts on (the
// person's setting, the bypass rung as the dangerous flag, a profile's own
// left alone, a routine's run asking), and a Resume on a session Vibe never
// wrote starting fresh under the same id, as Pi's does.

const mocks = vi.hoisted(() => ({
  backend: {
    writeEventSessionRecord: vi.fn(() => true),
    discardSessionRecord: vi.fn(),
    setSessionViewRecord: vi.fn(),
    setSessionWorkspace: vi.fn(),
    setSessionClaudeSessionId: vi.fn(),
    setSessionRuntime: vi.fn(),
    setSessionCodexThreadId: vi.fn(),
    setSessionOpencodeSessionId: vi.fn(),
    getSessionRecord: vi.fn<(id: string) => unknown>(() => null),
    tmuxNameOf: vi.fn(() => null),
    waitForTmuxSessionGone: vi.fn(async () => undefined),
    listAdoptableSessions: vi.fn(() => []),
    getSession: vi.fn<(id: string) => unknown>(() => undefined),
    getAllSessions: vi.fn(() => [])
  },
  loginEnv: {} as Record<string, string>,
  pty: {
    id: 'pty',
    provider: 'terminal',
    prepare: vi.fn<(cwd: string, options: Record<string, unknown>) => unknown>(),
    detach: vi.fn()
  },
  manager: {
    registerAdapter: vi.fn(),
    getAdapter: vi.fn(),
    adopt: vi.fn(),
    get: vi.fn(),
    kill: vi.fn(async () => undefined),
    forget: vi.fn(),
    list: vi.fn(() => []),
    subscribe: vi.fn(),
    subscribeExit: vi.fn(() => () => undefined)
  },
  harnesses: {} as Record<string, { permissionDefault?: string }>,
  /** A saved profile's own arguments, by id. */
  profiles: {} as Record<string, string[]>
}))

vi.mock('./sessions/adapters/pty-backend', () => ({
  ptyBackend: mocks.backend,
  accountTokenForSpawn: async () => undefined,
  buildSpawnEnv: (base: Record<string, string>) => base,
  codexHomeForSpawn: () => undefined,
  getLoginShellEnv: () => ({ ...mocks.loginEnv })
}))
vi.mock('./provider-injection-spawn', () => ({
  providerInjectionForSpawn: async () => ({}),
  piSessionLookupEnv: () => ({ ...mocks.loginEnv })
}))
vi.mock('./session-history/codex', () => ({
  codexRoot: () => '/codex/sessions',
  findCodexThreadForSession: () => null,
  hasCodexRollout: () => false
}))
vi.mock('./sessions/adapters/pty-adapter', () => ({ ptyAdapter: mocks.pty }))
vi.mock('./sessions/adapters/claude-adapter', () => ({
  ClaudeAdapter: class {
    id = 'claude-chat'
    provider = 'claude'
    configure = vi.fn()
  },
  findTranscript: () => null
}))
vi.mock('./sessions/adapters/codex-adapter', () => ({
  CodexAdapter: class {
    id = 'codex-chat'
    provider = 'codex'
  }
}))
vi.mock('./sessions/adapters/acp-adapter', () => ({
  AcpAdapter: class {
    id = 'opencode-chat'
    provider = 'opencode'
  }
}))
vi.mock('./sessions/adapters/pi-rpc-adapter', () => ({
  PiRpcAdapter: class {
    id = 'pi-chat'
    provider = 'pi'
  }
}))
vi.mock('./sessions/adapters/echo-adapter', () => ({
  EchoAdapter: class {
    id = 'echo'
    provider = 'echo'
  }
}))
vi.mock('./sessions/chat-model-default', () => ({
  rememberedChatModel: () => undefined,
  rememberedChatEffort: () => undefined
}))
vi.mock('./preferences-manager', () => ({
  preferencesManager: {
    get: (key: string) => (key === 'harnessSettings' ? mocks.harnesses : undefined),
    set: () => {}
  }
}))
vi.mock('./sessions/chat-view-default', () => ({
  initialChatView: (profileDefault: string | undefined) => profileDefault
}))
vi.mock('./sessions/session-manager', () => ({ sessionManager: mocks.manager }))
vi.mock('./agent-state-manager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./agent-state-manager')>()),
  connectionReportPath: (id: string) => `/stand-in/agent-state/${id}.connection`,
  clearConnectionReport: () => {},
  lastConnectionReport: () => {}
}))
vi.mock('./usage-ledger', () => ({ recordHarnessStart: vi.fn() }))
vi.mock('./title-generator', () => ({
  scheduleChatTitle: vi.fn(),
  scheduleTitleGeneration: vi.fn(),
  cleanup: vi.fn(),
  cancelAll: vi.fn(),
  shutdown: vi.fn()
}))
vi.mock('./launch-profile-manager', () => ({
  defaultViewFor: () => 'clave.chat-view/chat',
  eventsProfile: () => undefined,
  isEchoLaunchProfile: () => false,
  launchProfileManager: {
    resolve: (family: string, _workspaceId?: string, profileId?: string) => ({
      id: profileId ?? `builtin-${family}`,
      name: profileId ?? family,
      family,
      command: [family],
      additionalArgs: (profileId && mocks.profiles[profileId]) ?? []
    })
  }
}))

import { ptyManager } from './pty-manager'

const SESSION = '0b7a3c1e-4d2f-4a8b-9c6d-1e2f3a4b5c6d'
let vibeHome: string

beforeEach(() => {
  vi.clearAllMocks()
  vibeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'clave-vibe-home-'))
  mocks.loginEnv = { PATH: '/login/bin', VIBE_HOME: vibeHome }
  mocks.harnesses = {}
  mocks.profiles = {}
  mocks.backend.getSessionRecord.mockImplementation(() => null)
  mocks.backend.getSession.mockImplementation(() => undefined)
  mocks.pty.prepare.mockImplementation(((cwd: string) => ({
    id: 'vibe-term',
    cwd,
    folderName: 'project',
    alive: true,
    ptyProcess: null
  })) as never)
})
afterEach(() => {
  fs.rmSync(vibeHome, { recursive: true, force: true })
})

/** A Vibe terminal spawned through the facade: the options the backend got. */
async function vibeTerminal(extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  await ptyManager.spawn('/project', { claudeMode: false, vibeMode: true, ...extra })
  return mocks.pty.prepare.mock.calls.at(-1)![1]
}

function writeVibeSession(id: string): void {
  fs.mkdirSync(vibeSessionDir(vibeHome, id), { recursive: true })
}

describe('a Vibe terminal asked to resume a session Vibe never wrote', () => {
  it('starts fresh under the same id instead', async () => {
    const options = await vibeTerminal({ resumeSessionId: SESSION })
    expect(options.resumeSessionId).toBeUndefined()
    expect(options.vibeSessionId).toBe(SESSION)
  })

  it('resumes it once Vibe wrote it', async () => {
    writeVibeSession(SESSION)
    const options = await vibeTerminal({ resumeSessionId: SESSION })
    expect(options.resumeSessionId).toBe(SESSION)
    expect(options.vibeSessionId).toBeUndefined()
  })

  it('hasConversation reads the same folder', () => {
    expect(ptyManager.hasConversation('vibe', SESSION, '/project')).toBe(false)
    writeVibeSession(SESSION)
    expect(ptyManager.hasConversation('vibe', SESSION, '/project')).toBe(true)
  })

  // A person may move Vibe's session folder in the tab's own folder
  // (`<cwd>/.vibe/config.toml`): the default folder then says nothing of a
  // session, and it is resumed, never started again under an id Vibe holds.
  describe("with the session folder moved in the tab's own folder", () => {
    let project: string
    beforeEach(() => {
      project = fs.mkdtempSync(path.join(os.tmpdir(), 'clave-vibe-project-'))
      fs.mkdirSync(path.join(project, '.vibe'))
      fs.writeFileSync(
        path.join(project, '.vibe', 'config.toml'),
        '[session_logging]\nsave_dir = "sessions"\n'
      )
    })
    afterEach(() => fs.rmSync(project, { recursive: true, force: true }))

    it('a tab in that folder resumes a session the default folder does not hold', async () => {
      await ptyManager.spawn(project, {
        claudeMode: false,
        vibeMode: true,
        resumeSessionId: SESSION
      })
      const options = mocks.pty.prepare.mock.calls.at(-1)![1]
      expect(options.resumeSessionId).toBe(SESSION)
      expect(options.vibeSessionId).toBeUndefined()
    })

    it('a tab in another folder still starts fresh', async () => {
      const options = await vibeTerminal({ resumeSessionId: SESSION })
      expect(options.resumeSessionId).toBeUndefined()
      expect(options.vibeSessionId).toBe(SESSION)
    })

    it('hasConversation reads the folder it is asked about', () => {
      expect(ptyManager.hasConversation('vibe', SESSION, project)).toBe(true)
      expect(ptyManager.hasConversation('vibe', SESSION, '/project')).toBe(false)
    })
  })
})

describe('the policy a Vibe terminal starts on', () => {
  it("is the person's setting when the launch names none", async () => {
    mocks.harnesses = { vibe: { permissionDefault: 'smart-approve' } }
    const options = await vibeTerminal()
    expect(options.permissionMode).toBe('smart-approve')
    expect(options.dangerousMode).toBeFalsy()
  })

  it('turns the bypass rung of the setting into the dangerous flag, never a mode', async () => {
    mocks.harnesses = { vibe: { permissionDefault: 'auto-approve' } }
    const options = await vibeTerminal()
    expect(options.dangerousMode).toBe(true)
    expect(options.permissionMode).toBeUndefined()
  })

  it('is no rung at all with no setting: Vibe’s own default', async () => {
    const options = await vibeTerminal()
    expect(options.permissionMode).toBeUndefined()
    expect(options.dangerousMode).toBeFalsy()
  })

  it('a mode the launch names wins over the setting', async () => {
    mocks.harnesses = { vibe: { permissionDefault: 'smart-approve' } }
    const options = await vibeTerminal({ permissionMode: 'ask' })
    expect(options.permissionMode).toBe('ask')
  })

  it("is the setting in the app's own file on a server the app started, its own preferences naming none", async () => {
    // A server the app starts keeps preferences of its own, which hold no copy.
    fs.writeFileSync(
      path.join(vibeHome, 'preferences.json'),
      '{"harnessSettings":{"vibe":{"permissionDefault":"ask"}}}'
    )
    readAntigravitySettingFrom(vibeHome)
    try {
      const options = await vibeTerminal()
      expect(options.permissionMode).toBe('ask')
      expect(options.dangerousMode).toBeFalsy()
    } finally {
      readAntigravitySettingFrom(undefined)
    }
  })

  it("a profile's own policy is left alone by the setting", async () => {
    mocks.profiles = { 'own-vibe': ['--approval-policy', 'accept-edits'] }
    mocks.harnesses = { vibe: { permissionDefault: 'auto-approve' } }
    const options = await vibeTerminal({ launchProfileId: 'own-vibe' })
    expect(options.permissionMode).toBeUndefined()
    expect(options.dangerousMode).toBeFalsy()
  })
})

describe("a routine's run on Vibe", () => {
  const routine = { link: { kind: 'routine', routineKey: 'r', runId: 'run-1' } }

  it('asks when nothing gave it a policy: nobody is at the keyboard', async () => {
    const options = await vibeTerminal(routine)
    expect(options.permissionMode).toBe('ask')
  })

  it('keeps the setting it was given', async () => {
    mocks.harnesses = { vibe: { permissionDefault: 'accept-edits' } }
    const options = await vibeTerminal(routine)
    expect(options.permissionMode).toBe('accept-edits')
  })

  it('keeps the dangerous flag it was given, with no mode beside it', async () => {
    const options = await vibeTerminal({ ...routine, dangerousMode: true })
    expect(options.dangerousMode).toBe(true)
    expect(options.permissionMode).toBeUndefined()
  })

  it("leaves a profile's own policy alone", async () => {
    mocks.profiles = { 'own-vibe': ['--yolo'] }
    const options = await vibeTerminal({ ...routine, launchProfileId: 'own-vibe' })
    expect(options.permissionMode).toBeUndefined()
  })

  it('is no rule for a tab a person opened', async () => {
    const options = await vibeTerminal({ link: { kind: 'toolbar', key: 'k' } })
    expect(options.permissionMode).toBeUndefined()
  })
})

describe("a Vibe terminal's conversation", () => {
  it('is the session its record says it runs on, else the one it was asked to resume', async () => {
    const terminal = await ptyManager.spawn('/project', { claudeMode: false, vibeMode: true })
    mocks.backend.getSession.mockImplementation(((key: string) =>
      key === terminal.id ? terminal : undefined) as never)
    mocks.backend.getSessionRecord.mockImplementation(((key: string) =>
      key === terminal.id
        ? { id: terminal.id, vibeMode: true, vibeSessionId: SESSION }
        : null) as never)
    expect(ptyManager.conversationIdOf(terminal.id)).toBe(SESSION)
    mocks.backend.getSessionRecord.mockImplementation(() => null)
    expect(ptyManager.conversationIdOf(terminal.id)).toBeNull()
  })

  it('is provider vibe on the session the facade registers, never claude', async () => {
    await ptyManager.spawn('/project', { vibeMode: true })
    expect(mocks.manager.adopt.mock.calls.at(-1)?.[0]).toMatchObject({ provider: 'vibe' })
  })
})
