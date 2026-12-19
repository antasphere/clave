import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILT_IN_STYLES } from '../shared/writing-styles'
import { VIBE_LADDER, VIBE_SIGN_IN_HINT, vibeTrustNotice } from '../shared/vibe'
import { setWritingStylesSource } from './writing-styles/source'

// Mistral Vibe opens in Clave's chat views through the ACP adapter
// (`vibe-acp`). These pin the facade's half: the registration on Vibe's own
// ladder, the spawn configuring the adapter with the protocol binary alone,
// the policy handed to the session (and the one kept as picked), the tab's
// record with Vibe's own fields, the session the agent opened, the record
// keeping a pick and never a default, and a restart, in place or onto the
// terminal, carrying the session and the mode.

const mocks = vi.hoisted(() => {
  const handles = new Map<string, { id: string; adapterId?: string }>()
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the mocks' own types are what the tests read
  const chat = (id: string, provider: string) => ({
    id,
    provider,
    configure: vi.fn(),
    chosenMode: vi.fn<(id: string) => string | undefined>(() => undefined),
    spawn: vi.fn(async (spec: { id: string }) => ({ id: spec.id })),
    kill: vi.fn(async () => undefined)
  })
  return {
    handles,
    backend: {
      writeEventSessionRecord: vi.fn<(record: Record<string, unknown>) => boolean>(() => true),
      discardSessionRecord: vi.fn(),
      setSessionViewRecord: vi.fn(),
      setSessionWorkspace: vi.fn(),
      setSessionClaudeSessionId: vi.fn(),
      setSessionRuntime: vi.fn(),
      setSessionCodexThreadId: vi.fn(),
      setSessionOpencodeSessionId: vi.fn(),
      setSessionAntigravitySessionId: vi.fn(),
      setSessionVibeSessionId: vi.fn(),
      getSessionRecord: vi.fn<(id: string) => unknown>(() => null),
      tmuxNameOf: vi.fn(() => null),
      waitForTmuxSessionGone: vi.fn(async () => undefined),
      listAdoptableSessions: vi.fn(() => []),
      getSession: vi.fn<(id: string) => unknown>(() => undefined),
      getAllSessions: vi.fn(() => [])
    },
    buildSpawnEnv: vi.fn<
      (base: Record<string, string>, account: Record<string, unknown>) => Record<string, string>
    >((base) => ({ ...base, TERM: 'xterm-256color' })),
    pty: { id: 'pty', provider: 'terminal', prepare: vi.fn(), detach: vi.fn() },
    claude: chat('claude-chat', 'claude'),
    codex: chat('codex-chat', 'codex'),
    opencode: chat('opencode-chat', 'opencode'),
    antigravity: chat('antigravity-chat', 'antigravity'),
    vibe: chat('vibe-chat', 'vibe'),
    acpSpecs: [] as unknown[],
    preferences: {} as Record<string, unknown>,
    /** The command the resolved Vibe profile runs, when a test sets one. */
    vibeCommand: ['vibe'] as string[],
    /** The resolved Vibe profile's own arguments. */
    vibeArgs: [] as string[],
    streams: new Map<string, (stream: unknown) => void>(),
    title: { scheduleChatTitle: vi.fn(), cleanup: vi.fn(), cancelAll: vi.fn(), shutdown: vi.fn() },
    manager: {
      registerAdapter: vi.fn(),
      getAdapter: vi.fn(),
      adopt: vi.fn((record: { id: string; adapterId?: string }) => handles.set(record.id, record)),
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
  accountTokenForSpawn: async () => undefined,
  buildSpawnEnv: mocks.buildSpawnEnv,
  codexHomeForSpawn: () => undefined,
  getLoginShellEnv: () => ({ PATH: '/login/bin', LOGIN_SHELL: 'yes' })
}))
vi.mock('./provider-injection-spawn', () => ({
  providerInjectionForSpawn: async () => ({}),
  piSessionLookupEnv: () => ({ PATH: '/login/bin', LOGIN_SHELL: 'yes' })
}))
vi.mock('./session-history/codex', () => ({
  codexRoot: () => '/codex/sessions',
  findCodexThreadForSession: () => null,
  hasCodexRollout: () => false
}))
// Whether Vibe wrote a session's folder: what a move to the terminal reads.
const vibeCli = vi.hoisted(() => ({ written: vi.fn(() => false) }))
vi.mock('./vibe-cli', () => ({ vibeSessionWritten: vibeCli.written }))
vi.mock('./sessions/adapters/pty-adapter', () => ({ ptyAdapter: mocks.pty }))
vi.mock('./sessions/adapters/claude-adapter', () => ({
  ClaudeAdapter: class {
    constructor() {
      return mocks.claude
    }
  },
  findTranscript: () => null
}))
vi.mock('./sessions/adapters/codex-adapter', () => ({
  CodexAdapter: class {
    constructor() {
      return mocks.codex
    }
  }
}))
vi.mock('./sessions/adapters/acp-adapter', () => ({
  AcpAdapter: class {
    constructor(spec: { id: string }) {
      mocks.acpSpecs.push(spec)
      return spec.id === 'vibe-chat'
        ? mocks.vibe
        : spec.id === 'antigravity-chat'
          ? mocks.antigravity
          : mocks.opencode
    }
  }
}))
vi.mock('./sessions/adapters/echo-adapter', () => ({
  EchoAdapter: class {
    id = 'echo'
    provider = 'echo'
  }
}))
// The model and the level last picked in a chat composer, per chat adapter
// (`chatModels`, `chatEfforts`): none unless a test sets one.
const remembered = vi.hoisted(() => ({
  models: {} as Record<string, string>,
  efforts: {} as Record<string, string>
}))
vi.mock('./sessions/chat-model-default', () => ({
  rememberedChatModel: (adapterId: string) => remembered.models[adapterId],
  rememberedChatEffort: (adapterId: string) => remembered.efforts[adapterId]
}))
vi.mock('./preferences-manager', () => ({
  preferencesManager: { get: (key: string) => mocks.preferences[key], set: () => {} }
}))
vi.mock('./sessions/chat-view-default', () => ({
  initialChatView: (profileDefault: string | undefined) => profileDefault
}))
vi.mock('./sessions/session-manager', () => ({ sessionManager: mocks.manager }))
vi.mock('./usage-ledger', () => ({ recordHarnessStart: vi.fn() }))
vi.mock('./title-generator', () => mocks.title)
vi.mock('./antigravity-cli', () => ({
  readAntigravityStartMode: () => 'auto',
  readProfileSettings: () => ({}),
  settingsFileThatAsks: () => undefined
}))
// The person's Vibe policy, answered from where a real one reads it with no
// app folder told: this process's own preferences (`harnessSettings`).
const setting = vi.hoisted(() => ({
  vibe: vi.fn<() => string | undefined>()
}))
const ownVibeRung = (): string | undefined =>
  (mocks.preferences.harnessSettings as { vibe?: { permissionDefault?: string } } | undefined)?.vibe
    ?.permissionDefault
vi.mock('./antigravity-setting', () => ({
  personAntigravityRung: () => undefined,
  personVibeRung: setting.vibe
}))
vi.mock('./launch-profile-manager', () => ({
  defaultViewFor: () => 'clave.chat-view/chat',
  eventsProfile: (id?: string) =>
    id === 'claude-chat' || id === 'antigravity-chat' || id === 'vibe-chat'
      ? { id, adapterId: id }
      : id?.startsWith('chat:vibe:')
        ? { id, adapterId: 'vibe-chat', sourceProfileId: id.slice('chat:vibe:'.length) }
        : undefined,
  isEchoLaunchProfile: () => false,
  launchProfileManager: {
    resolve: (family: string, _workspaceId?: string, profileId?: string) => ({
      id: profileId ?? `builtin-${family}`,
      family,
      command: family === 'vibe' ? mocks.vibeCommand : [family],
      additionalArgs: family === 'vibe' ? mocks.vibeArgs : []
    })
  }
}))

import { ptyManager } from './pty-manager'

/** The adapters the facade registered at import, before any test clears the mocks. */
const registeredAtImport = mocks.manager.registerAdapter.mock.calls.map((call) => call[0])

const SESSION = '0b7a3c1e-4d2f-4a8b-9c6d-1e2f3a4b5c6d'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.handles.clear()
  mocks.vibeCommand = ['vibe']
  mocks.vibeArgs = []
  mocks.preferences = {}
  remembered.models = {}
  remembered.efforts = {}
  setting.vibe.mockImplementation(ownVibeRung)
  vibeCli.written.mockReturnValue(false)
  mocks.vibe.chosenMode.mockReturnValue(undefined)
  mocks.antigravity.chosenMode.mockReturnValue(undefined)
  mocks.backend.getSessionRecord.mockImplementation(() => null)
  mocks.backend.getSession.mockImplementation(() => undefined)
  mocks.manager.getAdapter.mockImplementation(((id: string) =>
    id === 'vibe-chat'
      ? mocks.vibe
      : id === 'antigravity-chat'
        ? mocks.antigravity
        : mocks.claude) as never)
  mocks.manager.subscribe.mockImplementation((id: string, listener: (stream: unknown) => void) => {
    mocks.streams.set(id, listener)
    return () => mocks.streams.delete(id)
  })
})
afterEach(() => setWritingStylesSource(null))

/** A Vibe chat as the launcher opens it. */
async function openVibeChat(
  extra: Record<string, unknown> = {}
): Promise<Awaited<ReturnType<typeof ptyManager.spawn>>> {
  return ptyManager.spawn('/project', {
    launchProfileId: 'vibe-chat',
    claudeMode: false,
    vibeMode: true,
    ...extra
  })
}

function spawnOptions(): Record<string, unknown> {
  const call = mocks.vibe.spawn.mock.calls.at(-1) as unknown as [
    { options: Record<string, unknown> }
  ]
  return call[0].options
}

function configured(): Record<string, unknown> {
  return mocks.vibe.configure.mock.calls.at(-1)?.[1] as Record<string, unknown>
}

function writtenRecord(): Record<string, unknown> {
  return mocks.backend.writeEventSessionRecord.mock.calls.at(-1)![0]
}

/** The agent's own word on the session it opened (`session_meta`). */
function saySession(id: string, providerSessionId = SESSION): void {
  ptyManager.attachListeners(
    id,
    () => undefined,
    () => undefined
  )
  mocks.streams.get(id)?.({
    kind: 'event',
    event: { type: 'session_meta', model: 'devstral-2', providerSessionId }
  })
}

/** The agent's own word on the mode the session runs on. */
function sayMode(id: string, mode: string): void {
  mocks.streams.get(id)?.({
    kind: 'event',
    event: { type: 'permission_mode', mode, modes: [] }
  })
}

describe('the Vibe chat adapter is registered', () => {
  it('as an ACP adapter named vibe-chat on its own ladder, its trust notice and its sign-in hint', () => {
    const spec = mocks.acpSpecs.find(
      (entry) => (entry as { id?: string }).id === 'vibe-chat'
    ) as Record<string, unknown>
    expect(spec).toMatchObject({
      id: 'vibe-chat',
      provider: 'vibe',
      label: 'Vibe',
      claveTools: 'acp-http',
      sessionOptions: true
    })
    expect(spec.ladder).toBe(VIBE_LADDER)
    expect(spec.openNotice).toBe(vibeTrustNotice)
    expect(spec.signInHint).toBe(VIBE_SIGN_IN_HINT)
    expect(registeredAtImport).toContain(mocks.vibe)
  })
  it('keeps the model and the level of a session loaded back (keepsOnLoad), and Antigravity does not', () => {
    const spec = (id: string): Record<string, unknown> =>
      mocks.acpSpecs.find((entry) => (entry as { id?: string }).id === id) as Record<
        string,
        unknown
      >
    expect(spec('vibe-chat').keepsOnLoad).toBe(true)
    // `agy acp` opens a loaded session on its defaults: its model and level are set again.
    expect(spec('antigravity-chat').keepsOnLoad).toBeUndefined()
  })
})

describe('a Vibe chat spawn', () => {
  it('configures the adapter with vibe-acp alone, on the login shell env, the prompt through configure', async () => {
    const session = await openVibeChat({ initialPrompt: 'start here' })
    expect(mocks.vibe.configure).toHaveBeenCalledWith(session.id, {
      command: ['vibe-acp'],
      env: { PATH: '/login/bin', LOGIN_SHELL: 'yes', TERM: 'xterm-256color' },
      initialPrompt: 'start here'
    })
    expect(mocks.antigravity.configure).not.toHaveBeenCalled()
    expect(mocks.opencode.configure).not.toHaveBeenCalled()
  })
  it("runs the vibe-acp beside a saved profile's vibe, never the TUI's flags", async () => {
    mocks.vibeCommand = ['/opt/tools/bin/vibe', '--approval-policy', 'ask']
    mocks.vibeArgs = ['--agent', 'plan']
    const session = await openVibeChat({ launchProfileId: 'chat:vibe:mine' })
    expect(mocks.vibe.configure.mock.calls.at(-1)?.[0]).toBe(session.id)
    expect(configured().command).toEqual(['/opt/tools/bin/vibe-acp'])
  })
  it("hands a writing style's text to the adapter, and none when there is none", async () => {
    await openVibeChat()
    expect(configured()).not.toHaveProperty('styleText')
    setWritingStylesSource({
      view: () => ({ styles: [...BUILT_IN_STYLES], defaultStyleId: null, claudeOutputStyle: null })
    })
    await openVibeChat({ writingStyle: 'quiet' })
    expect(configured().styleText).toEqual(expect.any(String))
    expect((configured().styleText as string).length).toBeGreaterThan(0)
    expect(writtenRecord().writingStyle).toBe('quiet')
  })
})

describe('the policy a Vibe chat hands its session', () => {
  it('a mode that was named, as the mode and as picked', async () => {
    await openVibeChat({ permissionMode: 'ask' })
    expect(spawnOptions()).toMatchObject({ mode: 'ask', pickedMode: 'ask' })
    expect(spawnOptions().defaultMode).toBeUndefined()
  })
  it('the dangerous flag runs on auto-approve, over a profile that asks', async () => {
    mocks.vibeArgs = ['--approval-policy', 'ask']
    await openVibeChat({ dangerousMode: true })
    expect(spawnOptions()).toMatchObject({ mode: 'auto-approve', pickedMode: 'auto-approve' })
  })
  it("a named mode never runs looser than the profile's own policy", async () => {
    mocks.vibeArgs = ['--approval-policy', 'ask']
    await openVibeChat({ permissionMode: 'accept-edits' })
    expect(spawnOptions()).toMatchObject({ mode: 'ask', pickedMode: 'ask' })
  })
  it("nothing named runs on the profile's own policy, which is never kept as picked", async () => {
    mocks.vibeArgs = ['--approval-policy', 'smart-approve']
    await openVibeChat()
    expect(spawnOptions().mode).toBe('smart-approve')
    expect(spawnOptions().pickedMode).toBeUndefined()
  })
  it('nothing named, no profile flag and no setting: nothing is set, and Vibe decides', async () => {
    await openVibeChat()
    expect(spawnOptions().mode).toBeUndefined()
    expect(spawnOptions().pickedMode).toBeUndefined()
    expect(spawnOptions().defaultMode).toBeUndefined()
  })
  it("starts on the person's permission default (Settings → Harnesses), its bypass as the dangerous flag", async () => {
    mocks.preferences.harnessSettings = { vibe: { permissionDefault: 'ask' } }
    await openVibeChat()
    expect(spawnOptions()).toMatchObject({ mode: 'ask', pickedMode: 'ask' })
    mocks.preferences.harnessSettings = { vibe: { permissionDefault: 'auto-approve' } }
    await openVibeChat()
    expect(spawnOptions()).toMatchObject({ mode: 'auto-approve', pickedMode: 'auto-approve' })
    expect(writtenRecord().dangerousMode).toBe(true)
  })
  it('asks in a routine’s run that names nothing', async () => {
    await openVibeChat({ link: { kind: 'routine', routineKey: 'k', runId: 'r' } })
    expect(spawnOptions().mode).toBe('ask')
  })
  it.each([
    ['default', 'ask'],
    ['plan', 'ask'],
    ['acceptEdits', 'accept-edits']
  ])('reads the named mode %s in Vibe’s words, as %s', async (permissionMode, mode) => {
    await openVibeChat({ permissionMode })
    expect(spawnOptions()).toMatchObject({ mode, pickedMode: mode })
  })
  it('never answers allow for the person, dangerous or not', async () => {
    await openVibeChat({ dangerousMode: true })
    expect(spawnOptions().autoApprove).toBeUndefined()
    expect(spawnOptions().permissionMode).toBeUndefined()
    await openVibeChat({ permissionMode: 'ask' })
    expect(spawnOptions().autoApprove).toBeUndefined()
  })
})

describe("the person's Vibe setting, read where the app wrote it", () => {
  it("starts a chat that names nothing on the rung personVibeRung answers, this process's own naming none", async () => {
    setting.vibe.mockReturnValue('ask')
    await openVibeChat()
    expect(setting.vibe).toHaveBeenCalled()
    expect(spawnOptions()).toMatchObject({ mode: 'ask', pickedMode: 'ask' })
  })
  it('sets nothing when it answers a word that is no rung of Vibe', async () => {
    setting.vibe.mockReturnValue('nonsense')
    await openVibeChat()
    expect(spawnOptions().mode).toBeUndefined()
    expect(spawnOptions().pickedMode).toBeUndefined()
  })
  it('takes the dangerous road when it answers auto-approve', async () => {
    setting.vibe.mockReturnValue('auto-approve')
    await openVibeChat()
    expect(spawnOptions()).toMatchObject({ mode: 'auto-approve', pickedMode: 'auto-approve' })
    expect(writtenRecord().dangerousMode).toBe(true)
  })
  it('is never read for an Antigravity or a Claude spawn', async () => {
    setting.vibe.mockReturnValue('auto-approve')
    await ptyManager.spawn('/project', {
      launchProfileId: 'antigravity-chat',
      claudeMode: false,
      antigravityMode: true
    })
    await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    expect(setting.vibe).not.toHaveBeenCalled()
    expect(writtenRecord().dangerousMode).toBe(false)
  })
})

describe("a Vibe chat's record", () => {
  it('names the Vibe chat alone, with no account, no connection and no setting of its own', async () => {
    const session = await openVibeChat({
      configDir: '/claude/config',
      claudeProfileId: 'work',
      codexAccountId: 'acct'
    })
    const record = writtenRecord()
    expect(record).toMatchObject({
      id: session.id,
      adapterId: 'vibe-chat',
      transport: 'events',
      vibeMode: true,
      claudeMode: false,
      codexMode: false,
      opencodeMode: false,
      antigravityMode: false,
      piMode: false,
      claudeAgentsMode: false,
      dangerousMode: false,
      launchProfileId: 'vibe-chat'
    })
    for (const key of [
      'vibeSessionId',
      'permissionDefault',
      'antigravitySessionId',
      'claudeSessionId',
      'codexThreadId',
      'opencodeSessionId',
      'piSessionId',
      'connectionId',
      'configDir',
      'claudeProfileId',
      'codexAccountId'
    ])
      expect(record[key], key).toBeUndefined()
  })
  it('keeps the session a resumed chat loads, and the dangerous flag it was launched with', async () => {
    await openVibeChat({ resumeSessionId: SESSION, dangerousMode: true })
    expect(spawnOptions().resume).toBe(SESSION)
    expect(writtenRecord()).toMatchObject({ vibeSessionId: SESSION, dangerousMode: true })
    expect(mocks.title.scheduleChatTitle).not.toHaveBeenCalled()
  })
  it('names the pick from its first write, never a mode the profile asks more than', async () => {
    mocks.vibeArgs = ['--approval-policy', 'ask']
    await openVibeChat({ launchProfileId: 'chat:vibe:mine', permissionMode: 'accept-edits' })
    expect(writtenRecord().permissionMode).toBe('ask')
  })
  it.each([
    ['plan', 'ask'],
    ['default', 'ask'],
    ['acceptEdits', 'accept-edits']
  ])('names the named mode %s in Vibe’s word from its first write, as %s', async (said, kept) => {
    await openVibeChat({ permissionMode: said })
    expect(writtenRecord().permissionMode).toBe(kept)
  })
  it('names auto-approve from its first write for a chat launched dangerous', async () => {
    await openVibeChat({ dangerousMode: true })
    expect(writtenRecord().permissionMode).toBe('auto-approve')
    expect(writtenRecord().dangerousMode).toBe(true)
  })
  it("keeps no mode when nothing was picked: the profile's own policy is never pinned", async () => {
    mocks.vibeArgs = ['--approval-policy', 'smart-approve']
    await openVibeChat()
    expect('permissionMode' in writtenRecord()).toBe(false)
  })
  it("leaves another chat's record alone: an Antigravity chat keeps the mode as given", async () => {
    await ptyManager.spawn('/project', {
      launchProfileId: 'antigravity-chat',
      claudeMode: false,
      antigravityMode: true,
      permissionMode: 'accept-edits' as never
    })
    expect(writtenRecord().adapterId).toBe('antigravity-chat')
    expect(writtenRecord().permissionMode).toBe('accept-edits')
  })
})

describe('the session a Vibe chat opened', () => {
  it('is kept on the record from its session_meta, and conversationIdOf answers it', async () => {
    const session = await openVibeChat()
    saySession(session.id)
    expect(mocks.backend.setSessionVibeSessionId).toHaveBeenCalledWith(session.id, SESSION)
    expect(mocks.backend.setSessionAntigravitySessionId).not.toHaveBeenCalled()
    expect(mocks.backend.setSessionOpencodeSessionId).not.toHaveBeenCalled()
    expect(ptyManager.conversationIdOf(session.id)).toBe(SESSION)
  })
  it("an Antigravity chat's session_meta never reaches the Vibe setter", async () => {
    const session = await ptyManager.spawn('/project', {
      launchProfileId: 'antigravity-chat',
      claudeMode: false,
      antigravityMode: true
    })
    saySession(session.id)
    expect(mocks.backend.setSessionAntigravitySessionId).toHaveBeenCalledWith(session.id, SESSION)
    expect(mocks.backend.setSessionVibeSessionId).not.toHaveBeenCalled()
  })
  it('is forgotten with a kill for good', async () => {
    const session = await openVibeChat()
    saySession(session.id)
    await ptyManager.kill(session.id, true)
    // The id still names a live terminal: only the chat's own entry is gone.
    mocks.backend.getSession.mockImplementation(((key: string) =>
      key === session.id
        ? { id: session.id, cwd: '/project', folderName: 'project', alive: true, ptyProcess: null }
        : undefined) as never)
    expect(ptyManager.conversationIdOf(session.id)).toBeNull()
  })
})

describe("a Vibe chat's record keeps the mode that was picked", () => {
  it('writes back the pick, never the mode the agent says when they differ', async () => {
    const session = await openVibeChat({ permissionMode: 'ask' })
    saySession(session.id)
    mocks.vibe.chosenMode.mockReturnValue('ask')
    sayMode(session.id, 'auto-approve')
    expect(mocks.backend.setSessionRuntime).toHaveBeenCalledWith(session.id, {
      permissionMode: 'ask'
    })
    expect(mocks.backend.setSessionRuntime).not.toHaveBeenCalledWith(session.id, {
      permissionMode: 'auto-approve'
    })
  })
  it("takes the mode off the record when nothing was picked: Vibe's default is never pinned", async () => {
    const session = await openVibeChat()
    saySession(session.id)
    sayMode(session.id, 'auto-approve')
    expect(mocks.backend.setSessionRuntime).toHaveBeenCalledWith(session.id, {
      permissionMode: null
    })
    expect(mocks.backend.setSessionRuntime).not.toHaveBeenCalledWith(session.id, {
      permissionMode: 'auto-approve'
    })
  })
  it('a Claude chat still writes the mode its provider says (no ladder of its own)', async () => {
    const session = await ptyManager.spawn('/project', { launchProfileId: 'claude-chat' })
    ptyManager.attachListeners(
      session.id,
      () => undefined,
      () => undefined
    )
    sayMode(session.id, 'plan')
    expect(mocks.backend.setSessionRuntime).toHaveBeenCalledWith(session.id, {
      permissionMode: 'plan'
    })
    expect(mocks.vibe.chosenMode).not.toHaveBeenCalled()
  })
})

describe('a Vibe chat brought back', () => {
  /** The chat's record, as the write-back left it. */
  const recordSays = (id: string, fields: Record<string, unknown>): void => {
    mocks.backend.getSessionRecord.mockImplementation(((key: string) =>
      key === id ? { id, adapterId: 'vibe-chat', vibeMode: true, ...fields } : null) as never)
  }

  it('restarts in the mode its record holds, its session loaded', async () => {
    const session = await openVibeChat()
    saySession(session.id)
    recordSays(session.id, { permissionMode: 'accept-edits', dangerousMode: false })
    const plan = ptyManager.restartSpawn(session.id, {})!
    expect(plan.options).toMatchObject({
      permissionMode: 'accept-edits',
      dangerousMode: false,
      resumeSessionId: SESSION,
      launchProfileId: 'vibe-chat',
      vibeMode: true
    })
    expect(plan.resumed).toBe(true)
  })
  it('restarts on the dangerous flag when its record holds auto-approve', async () => {
    const session = await openVibeChat()
    saySession(session.id)
    recordSays(session.id, { permissionMode: 'auto-approve', dangerousMode: false })
    const plan = ptyManager.restartSpawn(session.id, {})!
    expect(plan.options.dangerousMode).toBe(true)
    expect(plan.options.permissionMode).toBeUndefined()
  })
  it('a chat launched dangerous and moved to ask comes back asking, the way back kept open', async () => {
    const session = await openVibeChat({ dangerousMode: true })
    saySession(session.id)
    recordSays(session.id, { permissionMode: 'ask', dangerousMode: true })
    const plan = ptyManager.restartSpawn(session.id, {})!
    expect(plan.options).toMatchObject({
      permissionMode: 'ask',
      dangerousMode: false,
      allowDangerous: true
    })
  })

  it('moved to its terminal: starts under the session id when Vibe never wrote it, its mode kept', async () => {
    const session = await openVibeChat()
    saySession(session.id)
    recordSays(session.id, { permissionMode: 'accept-edits', dangerousMode: false })
    const asked = vi.spyOn(ptyManager, 'hasConversation')
    const plan = ptyManager.restartSpawn(session.id, { adapterId: 'pty' })!
    expect(asked).toHaveBeenCalledWith('vibe', SESSION, '/project', undefined, undefined)
    expect(vibeCli.written).toHaveBeenCalled()
    expect(plan).toMatchObject({ resumed: false, keepView: false })
    expect(plan.options).toMatchObject({
      vibeMode: true,
      vibeSessionId: SESSION,
      permissionMode: 'accept-edits',
      adoptSessionId: session.id
    })
    expect(plan.options.resumeSessionId).toBeUndefined()
    expect(plan.options.viewId).toBeUndefined()
    expect(plan.options.launchProfileId).toBeUndefined()
    asked.mockRestore()
  })
  it('moved to its terminal: resumes the session once Vibe wrote it', async () => {
    const session = await openVibeChat()
    saySession(session.id)
    recordSays(session.id, { permissionMode: 'ask', dangerousMode: false })
    vibeCli.written.mockReturnValue(true)
    const plan = ptyManager.restartSpawn(session.id, { adapterId: 'pty' })!
    expect(plan.resumed).toBe(true)
    expect(plan.options).toMatchObject({ resumeSessionId: SESSION, permissionMode: 'ask' })
    expect(plan.options.vibeSessionId).toBeUndefined()
  })
})

describe('the model and the level a Vibe chat starts on', () => {
  it('a fresh chat that names no model starts on the model and the level last picked in a Vibe chat', async () => {
    remembered.models = { 'vibe-chat': 'stand-in-small', 'antigravity-chat': 'gemini' }
    remembered.efforts = { 'vibe-chat': 'high', 'antigravity-chat': 'low' }
    await openVibeChat()
    expect(spawnOptions()).toMatchObject({ model: 'stand-in-small', effort: 'high' })
    expect(spawnOptions().resume).toBeUndefined()
  })
  it('a model the launch names wins over the one last picked', async () => {
    remembered.models = { 'vibe-chat': 'stand-in-small' }
    await openVibeChat({ model: 'stand-in-large' })
    expect(spawnOptions().model).toBe('stand-in-large')
  })
  it('a chat restored from its record hands the adapter its session, and no model last picked', async () => {
    remembered.models = { 'vibe-chat': 'stand-in-small' }
    await openVibeChat({ resumeSessionId: SESSION })
    expect(spawnOptions().resume).toBe(SESSION)
    expect(spawnOptions().model).toBeUndefined()
  })
  it("starts on nothing of Antigravity's picks", async () => {
    remembered.models = { 'antigravity-chat': 'gemini' }
    remembered.efforts = { 'antigravity-chat': 'low' }
    await openVibeChat()
    expect(spawnOptions().model).toBeUndefined()
    expect(spawnOptions().effort).toBeUndefined()
  })
})
