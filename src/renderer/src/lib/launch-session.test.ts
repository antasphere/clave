import { afterEach, describe, expect, it, vi } from 'vitest'
import { resourceKey } from '@clave/contract/fleet'

const f = vi.hoisted(() => ({
  add: vi.fn(),
  spawn: vi.fn(),
  remember: vi.fn(),
  list: vi.fn(),
  kill: vi.fn(),
  fleetStart: vi.fn(),
  fleetSnapshot: vi.fn(),
  moveItems: vi.fn(),
  setState: vi.fn(),
  pickFolder: vi.fn(),
  notice: vi.fn(),
  leavePage: vi.fn(),
  focusedSessionId: null as string | null,
  accountId: null as string | null,
  accountCalls: [] as [string, string | undefined, string | undefined][],
  // PRDCT-6183: the workspace each Claude pick was asked in.
  accountWorkspaces: [] as (string | null | undefined)[],
  accountRefusal: null as string | null,
  launchModel: vi.fn(async () => undefined as string | undefined),
  modes: { codexMode: true } as Record<string, boolean>,
  activeWorkspaceId: 'workspace' as string | null,
  workspaces: new Map<string, { id: string; rootDir: string }>(),
  statuses: {} as Record<string, { state: string }>
}))
vi.mock('../store/session-store', () => ({
  useSessionStore: {
    getState: () => ({
      addSessionInGroup: f.add,
      moveItems: f.moveItems,
      sessions: [],
      focusedSessionId: f.focusedSessionId
    }),
    setState: f.setState
  }
}))
vi.mock('../store/page-store', () => ({ leavePageFor: f.leavePage }))
vi.mock('../store/fleet-store', () => ({
  useFleetStore: {
    getState: () => ({
      connections: [{ id: 'fixture-remote', name: 'Studio server' }],
      statuses: f.statuses
    })
  }
}))
vi.mock('../store/server-folder-store', () => ({ pickServerFolder: f.pickFolder }))
vi.mock('../store/launch-notice-store', () => ({
  showLaunchNotice: f.notice,
  clearLaunchNotice: () => {}
}))
vi.mock('../store/claude-profile-store', () => ({
  claudeProfileSpawnFields: (p: { id: string }) => ({ claudeProfileId: p.id })
}))
vi.mock('../store/codex-account-store', () => ({
  codexAccountSpawnFields: (p: { id: string }) => ({ codexAccountId: p.id })
}))
vi.mock('./switch-account', () => ({
  accountForLaunch: (provider: string, id: string, model?: string, workspaceId?: string | null) => {
    f.accountCalls.push([provider, id, model])
    f.accountWorkspaces.push(workspaceId)
    if (f.accountRefusal && provider === 'claude') throw new Error(f.accountRefusal)
    return { id: f.accountId ?? id }
  }
}))
vi.mock('./launch-model', () => ({ rememberedLaunchModel: f.launchModel }))
vi.mock('../store/workspace-store', () => ({
  getActiveWorkspaceId: () => f.activeWorkspaceId,
  getWorkspaceById: (id: string) => f.workspaces.get(id) ?? null,
  workspaceServer: (id: string | null) =>
    id?.startsWith('clave-owner:workspace:') ? decodeURIComponent(id.split(':')[2]) : null
}))
vi.mock('../store/launch-prefs', () => ({
  agentAcceptsPrompt: () => true,
  agentSetupToModes: () => f.modes,
  rememberAgentSetup: f.remember
}))
import {
  launchSession,
  providerConnectionFields,
  setupSpawnFlags,
  transportProfileFor,
  withoutGoneConnection
} from './launch-session'
import { LOCAL_SERVER_ID } from '@clave/contract/fleet'
import { useProviderConnectionsStore } from '../store/provider-connections-store'
import type { AgentSetup } from '../store/launch-prefs'
import { useLaunchSettingsStore } from '../store/launch-settings-store'
import { useLaunchProfileStore } from '../store/launch-profile-store'
import { DEFAULT_LAUNCH_PROFILE_PREFERENCES } from '../../../shared/agent-launch'

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  f.accountId = null
  f.accountCalls = []
  f.accountWorkspaces = []
  f.accountRefusal = null
  f.launchModel.mockReset()
  f.launchModel.mockResolvedValue(undefined)
  f.modes = { codexMode: true }
  f.focusedSessionId = null
  f.activeWorkspaceId = 'workspace'
  f.workspaces.clear()
  f.statuses = {}
  useLaunchSettingsStore.setState({ harnesses: {} })
})

describe('launchSession acknowledgement and opt-in errors', () => {
  const request = {
    cwd: { kind: 'path' as const, path: '/private/triage' },
    setup: {
      kind: 'codex' as const,
      dangerousMode: false,
      launchProfileId: 'codex-work',
      codexAccountId: 'work'
    },
    initialPrompt: 'Read this capture',
    workspaceId: 'capture-workspace',
    remember: false
  }
  it('retains the created id before placement, preserves selections, and writes no default', async () => {
    vi.stubGlobal('window', { electronAPI: { spawnSession: f.spawn } })
    const onCreated = vi.fn()
    f.spawn.mockResolvedValue({
      id: 'new',
      cwd: '/private/triage',
      folderName: 'triage',
      alive: true
    })
    f.add.mockImplementation(() => expect(onCreated).toHaveBeenCalledWith('new'))
    expect(await launchSession({ ...request, onCreated, throwOnError: true })).toBe('new')
    expect(f.spawn).toHaveBeenCalledWith(
      '/private/triage',
      expect.objectContaining({
        codexAccountId: 'work',
        launchProfileId: 'codex-work',
        dangerousMode: false,
        initialPrompt: 'Read this capture',
        workspaceId: 'capture-workspace'
      })
    )
    expect(f.add.mock.calls[0][1]).toBeNull()
    expect(f.add.mock.calls[0][0].workspaceId).toBe('capture-workspace')
    expect(f.remember).not.toHaveBeenCalled()
  })
  it('keeps a launch in a Mac workspace on this Mac while a remote session is focused', async () => {
    vi.stubGlobal('window', { electronAPI: { spawnSession: f.spawn, fleetStart: f.fleetStart } })
    f.focusedSessionId = resourceKey('session', 'fixture-remote', 'working-chat')
    f.spawn.mockResolvedValue({ id: 'local-support' })
    const onCreated = vi.fn()
    expect(await launchSession({ ...request, onCreated })).toBe('local-support')
    expect(f.fleetStart).not.toHaveBeenCalled()
    expect(f.spawn).toHaveBeenCalledWith(
      '/private/triage',
      expect.objectContaining({
        codexAccountId: 'work',
        launchProfileId: 'codex-work',
        workspaceId: 'capture-workspace'
      })
    )
    expect(onCreated).toHaveBeenCalledExactlyOnceWith('local-support')
  })

  it('keeps explicit remote launches remote when a local session is focused', async () => {
    vi.stubGlobal('window', {
      electronAPI: {
        spawnSession: f.spawn,
        fleetStart: f.fleetStart,
        fleetSnapshot: f.fleetSnapshot
      }
    })
    f.statuses = { 'fixture-remote': { state: 'connected' } }
    f.focusedSessionId = 'local-chat'
    f.fleetStart.mockResolvedValue({ id: resourceKey('session', 'fixture-remote', 'new') })
    expect(
      await launchSession({ ...request, workspaceId: undefined, serverId: 'fixture-remote' })
    ).toBe(resourceKey('session', 'fixture-remote', 'new'))
    expect(f.fleetStart).toHaveBeenCalledWith(
      'fixture-remote',
      '/private/triage',
      expect.anything()
    )
    expect(f.spawn).not.toHaveBeenCalled()
  })

  it('propagates provider errors when requested without creating a renderer tab', async () => {
    vi.stubGlobal('window', { electronAPI: { spawnSession: f.spawn } })
    const failure = new Error('adapter unavailable')
    f.spawn.mockRejectedValue(failure)
    await expect(launchSession({ ...request, throwOnError: true })).rejects.toBe(failure)
    expect(f.add).not.toHaveBeenCalled()
  })
  it('makes creation known even when placement subsequently fails', async () => {
    vi.stubGlobal('window', { electronAPI: { spawnSession: f.spawn } })
    f.spawn.mockResolvedValue({ id: 'new' })
    f.add.mockImplementation(() => {
      throw new Error('placement')
    })
    const onCreated = vi.fn()
    await expect(launchSession({ ...request, throwOnError: true, onCreated })).rejects.toThrow(
      'placement'
    )
    expect(onCreated).toHaveBeenCalledWith('new')
  })

  it('rejects a fallback before placement and removes only its new unused terminal handle', async () => {
    vi.stubGlobal('window', {
      electronAPI: { spawnSession: f.spawn, sessionsList: f.list, killSession: f.kill }
    })
    const existing = { id: 'existing', transport: 'pty', state: 'working' }
    f.list
      .mockResolvedValueOnce([existing])
      .mockResolvedValueOnce([existing, { id: 'new', transport: 'pty', state: 'idle' }])
      .mockResolvedValueOnce([existing])
    f.spawn.mockResolvedValue({ id: 'new', launchProfileId: 'builtin-codex' })
    const onCreated = vi.fn()
    await expect(
      launchSession({ ...request, exactProfile: true, throwOnError: true, onCreated })
    ).rejects.toMatchObject({ code: 'launch-profile-mismatch', cleanupSucceeded: true })
    expect(f.kill).toHaveBeenCalledExactlyOnceWith('new')
    expect(f.add).not.toHaveBeenCalled()
    expect(onCreated).not.toHaveBeenCalled()
  })

  it.each(['existing', 'events', 'working'])(
    'never cleans up a mismatched %s handle',
    async (kind) => {
      vi.stubGlobal('window', {
        electronAPI: { spawnSession: f.spawn, sessionsList: f.list, killSession: f.kill }
      })
      const id = kind === 'existing' ? 'existing' : 'new'
      f.list.mockResolvedValueOnce([{ id: 'existing' }]).mockResolvedValueOnce([
        {
          id,
          transport: kind === 'events' ? 'events' : 'pty',
          state: kind === 'working' ? 'working' : 'idle'
        }
      ])
      f.spawn.mockResolvedValue({ id, launchProfileId: 'unexpected' })
      await expect(
        launchSession({ ...request, exactProfile: true, throwOnError: true })
      ).rejects.toMatchObject({ code: 'launch-profile-mismatch', cleanupSucceeded: false })
      expect(f.kill).not.toHaveBeenCalled()
      expect(f.add).not.toHaveBeenCalled()
    }
  )

  it("judges the account for the model the launch will run (PRDCT-4302): the launcher's account button and the keyboard pass their chat's remembered model", async () => {
    vi.stubGlobal('window', { electronAPI: { spawnSession: f.spawn } })
    f.spawn.mockResolvedValue({
      id: 'new',
      cwd: '/private/triage',
      folderName: 'triage',
      alive: true
    })
    f.launchModel.mockResolvedValue('gpt-5.5')
    await launchSession({ ...request, throwOnError: true })
    // The model is read for the launch's profile in the launch's workspace.
    expect(f.launchModel).toHaveBeenCalledWith('codex', 'codex-work', 'capture-workspace')
    expect(f.accountCalls).toEqual([['codex', 'work', 'gpt-5.5']])
  })

  it("judges a Claude chat's account for its remembered model too (round 1, L1)", async () => {
    vi.stubGlobal('window', { electronAPI: { spawnSession: f.spawn } })
    f.spawn.mockResolvedValue({
      id: 'new',
      cwd: '/private/triage',
      folderName: 'triage',
      alive: true
    })
    f.modes = { claudeMode: true }
    f.launchModel.mockResolvedValue('claude-opus-5-5')
    await launchSession({
      ...request,
      setup: {
        kind: 'claude',
        dangerousMode: false,
        launchProfileId: 'claude-chat',
        claudeProfileId: 'mac'
      },
      throwOnError: true
    })
    expect(f.launchModel).toHaveBeenCalledWith('claude', 'claude-chat', 'capture-workspace')
    expect(f.accountCalls).toEqual([['claude', 'mac', 'claude-opus-5-5']])
    expect(f.spawn).toHaveBeenCalledWith(
      '/private/triage',
      expect.objectContaining({ claudeProfileId: 'mac' })
    )
  })

  it('judges a launch whose model this Mac cannot know on the shared caps alone', async () => {
    vi.stubGlobal('window', { electronAPI: { spawnSession: f.spawn } })
    f.spawn.mockResolvedValue({
      id: 'new',
      cwd: '/private/triage',
      folderName: 'triage',
      alive: true
    })
    await launchSession({ ...request, throwOnError: true })
    expect(f.accountCalls).toEqual([['codex', 'work', undefined]])
  })

  it('judges the account on the model picked in the launcher and passes it and the permission rung to the spawn (PRDCT-4423)', async () => {
    vi.stubGlobal('window', { electronAPI: { spawnSession: f.spawn } })
    f.spawn.mockResolvedValue({ id: 'new', cwd: '/private/triage', folderName: 'triage' })
    f.modes = { claudeMode: true }
    f.launchModel.mockResolvedValue('claude-opus-5-5')
    useLaunchSettingsStore.setState({
      harnesses: { claude: { permissionDefault: 'acceptEdits' } }
    })
    await launchSession({
      ...request,
      setup: {
        kind: 'claude',
        dangerousMode: false,
        launchProfileId: 'claude-chat',
        model: 'claude-fable-5-1[1m]'
      },
      throwOnError: true
    })
    // The picked model wins over the composer's remembered one.
    expect(f.accountCalls).toEqual([['claude', undefined, 'claude-fable-5-1[1m]']])
    // Asked in the launch's workspace, which may name its Claude account (PRDCT-6183).
    expect(f.accountWorkspaces).toEqual(['capture-workspace'])
    expect(f.spawn).toHaveBeenCalledWith(
      '/private/triage',
      expect.objectContaining({ model: 'claude-fable-5-1[1m]', permissionMode: 'acceptEdits' })
    )
  })

  // PRDCT-6183: the workspace's Claude account is strict; a label that no
  // longer resolves refuses the launch in the launch notice, spawning nothing.
  it("says a workspace account's refusal in the launch notice and starts nothing", async () => {
    vi.stubGlobal('window', { electronAPI: { spawnSession: f.spawn } })
    f.modes = { claudeMode: true }
    f.accountRefusal =
      'The workspace "Client A" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
    const claude = { ...request, setup: { kind: 'claude' as const, dangerousMode: false } }
    expect(await launchSession(claude)).toBeNull()
    expect(f.notice).toHaveBeenCalledWith(
      'The workspace "Client A" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
    )
    expect(f.spawn).not.toHaveBeenCalled()
    await expect(launchSession({ ...claude, throwOnError: true })).rejects.toThrow('Gone login')
  })

  it('never sends a rung with a skip-approvals launch, nor a model it was not given', async () => {
    vi.stubGlobal('window', { electronAPI: { spawnSession: f.spawn } })
    f.spawn.mockResolvedValue({ id: 'new', cwd: '/private/triage', folderName: 'triage' })
    useLaunchSettingsStore.setState({
      harnesses: { codex: { permissionDefault: 'workspace-write' } }
    })
    await launchSession({
      ...request,
      setup: { ...request.setup, dangerousMode: true },
      throwOnError: true
    })
    const options = f.spawn.mock.calls[0][1]
    expect(options.dangerousMode).toBe(true)
    expect(options).not.toHaveProperty('permissionMode')
    expect(options).not.toHaveProperty('model')
    f.spawn.mockClear()
    await launchSession({ ...request, throwOnError: true })
    expect(f.spawn.mock.calls[0][1]).toMatchObject({ permissionMode: 'workspace-write' })
  })

  it('carries a Pi or OpenCode provider connection to the spawn, its id and name alone (PRDCT-4496)', async () => {
    vi.stubGlobal('window', { electronAPI: { spawnSession: f.spawn } })
    f.spawn.mockResolvedValue({ id: 'new', cwd: '/private/triage', folderName: 'triage' })
    await launchSession({
      ...request,
      setup: {
        kind: 'opencode',
        dangerousMode: false,
        model: 'deepseek-chat',
        connectionId: 'c1',
        connectionLabel: 'My DeepSeek'
      },
      throwOnError: true
    })
    expect(f.spawn.mock.calls[0][1]).toMatchObject({
      connectionId: 'c1',
      connectionLabel: 'My DeepSeek'
    })
    // Another harness never carries one, whatever the setup says.
    expect(
      providerConnectionFields({ kind: 'claude', dangerousMode: false, connectionId: 'c1' })
    ).toEqual({})
  })

  it('drops a remembered connection the machine no longer stores, with its model, before the spawn (PRDCT-4496)', async () => {
    const fleetProviderConnections = vi.fn(async () => [
      { id: 'c-kept', label: 'Kept', company: 'deepseek', needsKey: true, hasKey: true }
    ])
    vi.stubGlobal('window', { electronAPI: { spawnSession: f.spawn, fleetProviderConnections } })
    f.spawn.mockResolvedValue({ id: 'new', cwd: '/private/triage', folderName: 'triage' })
    useProviderConnectionsStore.setState({ byMachine: {} })
    const setup = (connectionId: string): AgentSetup => ({
      kind: 'pi',
      dangerousMode: false,
      model: 'deepseek-chat',
      connectionId,
      connectionLabel: 'Named'
    })
    await launchSession({ ...request, setup: setup('c-gone'), remember: true, throwOnError: true })
    // The list was read from the machine the launch runs on, once.
    expect(fleetProviderConnections).toHaveBeenCalledWith(LOCAL_SERVER_ID)
    const dropped = f.spawn.mock.calls[0][1]
    expect(dropped).not.toHaveProperty('connectionId')
    expect(dropped).not.toHaveProperty('connectionLabel')
    expect(dropped).not.toHaveProperty('model')
    // What is remembered is the setup without it, so the button never replays it.
    expect(f.remember.mock.calls[0][1]).toEqual({ kind: 'pi', dangerousMode: false })
    // A connection still stored goes out with its model; the list is not read again.
    await launchSession({ ...request, setup: setup('c-kept'), throwOnError: true })
    expect(f.spawn.mock.calls[1][1]).toMatchObject({
      connectionId: 'c-kept',
      model: 'deepseek-chat'
    })
    expect(fleetProviderConnections).toHaveBeenCalledTimes(1)
    useProviderConnectionsStore.setState({ byMachine: {} })
  })

  it('keeps the remembered connection when the machine’s list could not be read: the spawn says why', async () => {
    vi.stubGlobal('window', {
      electronAPI: {
        spawnSession: f.spawn,
        fleetProviderConnections: vi.fn(async () => {
          throw new Error('unreachable')
        })
      }
    })
    useProviderConnectionsStore.setState({ byMachine: {} })
    const kept = await withoutGoneConnection(
      { kind: 'opencode', dangerousMode: false, model: 'm', connectionId: 'c1' },
      LOCAL_SERVER_ID
    )
    expect(kept).toMatchObject({ connectionId: 'c1', model: 'm' })
    // Another harness, or no connection: untouched and nothing read.
    const claude: AgentSetup = { kind: 'claude', dangerousMode: false, connectionId: 'c1' }
    expect(await withoutGoneConnection(claude, LOCAL_SERVER_ID)).toBe(claude)
    useProviderConnectionsStore.setState({ byMachine: {} })
  })

  it('rejects a different account from the existing pool helper before any spawn', async () => {
    vi.stubGlobal('window', {
      electronAPI: { spawnSession: f.spawn, sessionsList: f.list, killSession: f.kill }
    })
    f.accountId = 'another-account'
    await expect(
      launchSession({ ...request, exactProfile: true, throwOnError: true })
    ).rejects.toMatchObject({ code: 'launch-account-unavailable', cleanupSucceeded: true })
    expect(f.spawn).not.toHaveBeenCalled()
    expect(f.kill).not.toHaveBeenCalled()
  })
})

describe('launches in a server workspace (#241)', () => {
  const serverWorkspace = resourceKey('workspace', 'fixture-remote', 'ws-1')
  const setup = {
    kind: 'claude' as const,
    dangerousMode: true,
    launchProfileId: 'claude-work',
    claudeProfileId: 'mac-account'
  }
  const withServer = (): void => {
    vi.stubGlobal('window', {
      electronAPI: {
        spawnSession: f.spawn,
        fleetStart: f.fleetStart,
        fleetSnapshot: f.fleetSnapshot,
        openFolderDialog: vi.fn(),
        claveFileExists: vi.fn()
      }
    })
    f.activeWorkspaceId = serverWorkspace
    f.workspaces.set(serverWorkspace, { id: serverWorkspace, rootDir: '/srv/repo' })
    f.statuses = { 'fixture-remote': { state: 'connected' } }
    f.fleetStart.mockResolvedValue({ id: resourceKey('session', 'fixture-remote', 'new') })
    f.fleetSnapshot.mockResolvedValue(undefined)
  }

  it("sends a server Antigravity's setting as a marked mode too, for one older than the field", async () => {
    withServer()
    f.fleetStart.mockClear()
    useLaunchSettingsStore.setState({ harnesses: { antigravity: { permissionDefault: 'plan' } } })
    await launchSession({
      setup: { kind: 'antigravity', dangerousMode: false },
      cwd: { kind: 'workspace-root' }
    })
    expect(f.fleetStart.mock.calls[0][2]).toMatchObject({
      permissionDefault: 'plan',
      permissionMode: 'plan',
      permissionModeFromSetting: true
    })
    useLaunchSettingsStore.setState({ harnesses: {} })
    f.fleetStart.mockClear()
  })

  it('starts on the server with the model picked and no rung of this Mac (#423, PRDCT-5505)', async () => {
    withServer()
    f.fleetStart.mockClear()
    useLaunchSettingsStore.setState({ harnesses: { claude: { permissionDefault: 'plan' } } })
    try {
      await launchSession({
        setup: { kind: 'claude', dangerousMode: false, model: 'claude-sonnet-5-5' },
        cwd: { kind: 'workspace-root' }
      })
      const options = f.fleetStart.mock.calls[0][2]
      expect(options).toMatchObject({ model: 'claude-sonnet-5-5', dangerousMode: false })
      expect(options).not.toHaveProperty('permissionMode')
    } finally {
      useLaunchSettingsStore.setState({ harnesses: {} })
      f.fleetStart.mockClear()
    }
  })

  it('starts on the server at the workspace root with the launch profile, never a Mac account', async () => {
    withServer()
    const id = await launchSession({ setup, cwd: { kind: 'workspace-root' }, remember: true })
    expect(id).toBe(resourceKey('session', 'fixture-remote', 'new'))
    expect(f.fleetStart).toHaveBeenCalledExactlyOnceWith('fixture-remote', '/srv/repo', {
      codexMode: true,
      dangerousMode: true,
      launchProfileId: 'claude-work',
      workspaceId: serverWorkspace
    })
    const options = f.fleetStart.mock.calls[0][2]
    expect(options).not.toHaveProperty('claudeProfileId')
    expect(options).not.toHaveProperty('codexAccountId')
    expect(f.spawn).not.toHaveBeenCalled()
    expect(f.fleetSnapshot).toHaveBeenCalledWith('fixture-remote')
    expect(f.setState).toHaveBeenCalledWith(
      expect.objectContaining({ focusedSessionId: id, selectedSessionIds: [id] })
    )
    expect(f.remember).toHaveBeenCalledWith(serverWorkspace, setup)
  })

  it('sends the server’s own profile definition and account when the setup names them, reading the server first when it was not read yet (PRDCT-4162)', async () => {
    withServer()
    // The modes rule is mocked to Codex above, so the pick exercised is a Codex one.
    const { registerServerSettingsLoader, useServerSettingsStore } =
      await import('../store/server-settings-state')
    const serverProfile = {
      id: 'srv-recorder',
      name: 'Server recorder',
      family: 'codex' as const,
      command: ['/srv/bin/codex'],
      additionalArgs: []
    }
    const filled = {
      status: 'ready' as const,
      error: null,
      claude: [{ id: 'default', label: 'Default' }],
      codex: [
        { id: 'default', label: 'Default' },
        { id: 'srv-acc', label: 'Second server account' }
      ],
      migrated: [],
      profiles: {
        version: 1 as const,
        customProfiles: [serverProfile],
        globalDefaults: {},
        workspaceOverrides: {}
      },
      usage: { claude: {}, codex: {} }
    }
    // Not read yet: the launch reads the server first, through the registered loader.
    const load = vi.fn(async (serverId: string) => {
      useServerSettingsStore.setState({ byServer: { [serverId]: filled as never } })
    })
    registerServerSettingsLoader(load)
    useServerSettingsStore.setState({ byServer: {} })
    await launchSession({
      setup: {
        kind: 'codex',
        dangerousMode: false,
        launchProfileId: 'srv-recorder',
        codexAccountId: 'srv-acc'
      },
      cwd: { kind: 'workspace-root' }
    })
    expect(load).toHaveBeenCalledWith('fixture-remote')
    expect(f.fleetStart.mock.calls[0][2]).toMatchObject({
      launchProfileId: 'srv-recorder',
      launchProfile: serverProfile,
      codexAccountId: 'srv-acc',
      codexAccountLabel: 'Second server account'
    })
    // Already read: no second read; a Mac account the server does not list never travels.
    f.fleetStart.mockClear()
    await launchSession({
      setup: {
        kind: 'codex',
        dangerousMode: false,
        launchProfileId: 'codex-work',
        codexAccountId: 'mac-account'
      },
      cwd: { kind: 'workspace-root' }
    })
    expect(load).toHaveBeenCalledTimes(1)
    const options = f.fleetStart.mock.calls[0][2]
    expect(options).toMatchObject({ launchProfileId: 'codex-work' })
    expect(options).not.toHaveProperty('launchProfile')
    expect(options).not.toHaveProperty('codexAccountId')
    useServerSettingsStore.setState({ byServer: {} })
    registerServerSettingsLoader(async () => undefined)
  })

  it('carries a Pi or OpenCode provider connection to the server (PRDCT-4496)', async () => {
    withServer()
    await launchSession({
      setup: { kind: 'pi', dangerousMode: false, connectionId: 'c1', connectionLabel: 'Kimi' },
      cwd: { kind: 'workspace-root' }
    })
    expect(f.fleetStart.mock.calls[0][2]).toMatchObject({
      connectionId: 'c1',
      connectionLabel: 'Kimi'
    })
  })

  it('asks for a folder on the server, opened at the workspace root, for ⌥', async () => {
    withServer()
    f.pickFolder.mockResolvedValue('/srv/repo/sub')
    await launchSession({ setup: null, cwd: { kind: 'ask' } })
    expect(f.pickFolder).toHaveBeenCalledWith({
      serverId: 'fixture-remote',
      serverName: 'Studio server',
      startPath: '/srv/repo'
    })
    expect(f.fleetStart).toHaveBeenCalledWith(
      'fixture-remote',
      '/srv/repo/sub',
      expect.objectContaining({ claudeMode: false })
    )
    expect(window.electronAPI.openFolderDialog).not.toHaveBeenCalled()
  })

  it('starts nothing when the server folder pick is cancelled', async () => {
    withServer()
    f.pickFolder.mockResolvedValue(null)
    expect(await launchSession({ setup, cwd: { kind: 'ask' } })).toBeNull()
    expect(f.fleetStart).not.toHaveBeenCalled()
    expect(f.spawn).not.toHaveBeenCalled()
  })

  it('places a group + launch in the group of its server', async () => {
    withServer()
    const groupId = resourceKey('group', 'fixture-remote', 'g')
    await launchSession({ setup, cwd: { kind: 'path', path: '/srv/repo/pkg' }, groupId })
    expect(f.fleetStart).toHaveBeenCalledWith(
      'fixture-remote',
      '/srv/repo/pkg',
      expect.objectContaining({ workspaceId: serverWorkspace })
    )
    expect(f.moveItems).toHaveBeenCalledWith(
      [resourceKey('session', 'fixture-remote', 'new')],
      groupId,
      'inside'
    )
  })

  it('gives the pane to the tab it started, on a server as on this Mac, and to none it did not start (PRDCT-6340)', async () => {
    withServer()
    f.leavePage.mockClear()
    await launchSession({ setup, cwd: { kind: 'workspace-root' } })
    expect(f.leavePage.mock.calls).toEqual([[resourceKey('session', 'fixture-remote', 'new')]])
    f.spawn.mockResolvedValue({ id: 'local-new' })
    await launchSession({ setup, cwd: { kind: 'path', path: '/mac/x' }, groupId: 'local-group' })
    expect(f.leavePage.mock.calls[1]).toEqual(['local-new'])
    f.leavePage.mockClear()
    f.pickFolder.mockResolvedValue(null)
    expect(await launchSession({ setup, cwd: { kind: 'ask' } })).toBeNull()
    expect(f.leavePage).not.toHaveBeenCalled()
  })

  it('launches a local group + on this Mac even in a server workspace', async () => {
    withServer()
    f.spawn.mockResolvedValue({ id: 'local-new' })
    await launchSession({ setup, cwd: { kind: 'path', path: '/mac/x' }, groupId: 'local-group' })
    expect(f.fleetStart).not.toHaveBeenCalled()
    expect(f.spawn).toHaveBeenCalledWith('/mac/x', expect.anything())
  })

  it('refuses with a notice when the server is offline', async () => {
    withServer()
    f.statuses = { 'fixture-remote': { state: 'disconnected' } }
    expect(await launchSession({ setup, cwd: { kind: 'workspace-root' } })).toBeNull()
    expect(f.fleetStart).not.toHaveBeenCalled()
    expect(f.spawn).not.toHaveBeenCalled()
    expect(f.notice).toHaveBeenCalledWith(expect.stringContaining('Studio server is offline'))
    await expect(
      launchSession({ setup, cwd: { kind: 'workspace-root' }, throwOnError: true })
    ).rejects.toThrow('offline')
  })

  it('shows a notice when the server refuses the start', async () => {
    withServer()
    f.fleetStart.mockRejectedValue(new Error('no such profile'))
    expect(await launchSession({ setup, cwd: { kind: 'workspace-root' } })).toBeNull()
    expect(f.notice).toHaveBeenCalledWith(expect.stringContaining('could not start the session'))
    expect(f.setState).not.toHaveBeenCalled()
  })

  // PRDCT-6183: the server refusing a workspace's Claude account that no
  // longer resolves is said in the server's own sentence.
  it("says the server's refusal of the workspace's Claude account in its own words", async () => {
    withServer()
    f.fleetStart.mockRejectedValue(
      new Error(
        `Error invoking remote method 'fleet:start': Error: The workspace "Client A" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).`
      )
    )
    expect(await launchSession({ setup, cwd: { kind: 'workspace-root' } })).toBeNull()
    expect(f.notice).toHaveBeenCalledWith(
      'The workspace "Client A" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
    )
  })
})

describe('transportProfileFor', () => {
  // The transport of every road (PRDCT-4425): the launcher's rows, the agent
  // button, the shortcuts and a server launch run on the family's chat default
  // when the mode is a chat view, on nothing (the terminal) otherwise. Round 1
  // of the verifier: only the rows followed the mode.
  const chat = (family: 'claude' | 'codex' | 'opencode'): string | undefined =>
    family === 'claude' ? 'chat:claude:work' : family === 'opencode' ? 'opencode-chat' : undefined
  afterEach(() => {
    useLaunchSettingsStore.setState({ interactionMode: 'chat' })
    vi.unstubAllGlobals()
  })
  it("answers the chat default in a chat mode, and nothing when the family's selected profile is a chat-capable agent of its own", () => {
    vi.stubGlobal('window', { electronAPI: { platform: 'darwin' } })
    useLaunchSettingsStore.setState({ interactionMode: 'folio' })
    expect(transportProfileFor({ kind: 'claude', dangerousMode: false }, chat)).toBe(
      'chat:claude:work'
    )
    // A plugin's adapter selected as the default has no chat form: main runs
    // it as it is (the echo adapter of the chat-view specs).
    expect(transportProfileFor({ kind: 'codex', dangerousMode: false }, chat)).toBeUndefined()
    // OpenCode has a chat view (lane D, PRDCT-4427): its chat default.
    expect(transportProfileFor({ kind: 'opencode', dangerousMode: false }, chat)).toBe(
      'opencode-chat'
    )
  })
  it('answers nothing in Terminal mode, for a harness with no chat, for claude agents, and for a Claude chat on Windows', () => {
    vi.stubGlobal('window', { electronAPI: { platform: 'darwin' } })
    useLaunchSettingsStore.setState({ interactionMode: 'terminal' })
    expect(transportProfileFor({ kind: 'claude', dangerousMode: false }, chat)).toBeUndefined()
    useLaunchSettingsStore.setState({ interactionMode: 'chat' })
    expect(transportProfileFor({ kind: 'pi', dangerousMode: false }, chat)).toBeUndefined()
    expect(transportProfileFor({ kind: 'antigravity', dangerousMode: false }, chat)).toBeUndefined()
    expect(
      transportProfileFor({ kind: 'claude-agents', dangerousMode: false }, chat)
    ).toBeUndefined()
    expect(transportProfileFor(null, chat)).toBeUndefined()
    vi.stubGlobal('window', { electronAPI: { platform: 'win32' } })
    expect(transportProfileFor({ kind: 'claude', dangerousMode: false }, chat)).toBeUndefined()
    expect(transportProfileFor({ kind: 'codex', dangerousMode: false }, () => 'codex-chat')).toBe(
      'codex-chat'
    )
  })
  it('keeps a profile the setup names, whatever the mode', () => {
    vi.stubGlobal('window', { electronAPI: { platform: 'darwin' } })
    useLaunchSettingsStore.setState({ interactionMode: 'terminal' })
    expect(
      transportProfileFor({ kind: 'claude', dangerousMode: false, launchProfileId: 'work' }, chat)
    ).toBe('work')
  })
})

describe('setupSpawnFlags', () => {
  // The person's default rung never travels with a profile that sets its own
  // permissions (verifier, round 3: the renderer's guard is the only one on
  // the Claude chat road).
  afterEach(() => {
    useLaunchSettingsStore.setState({ harnesses: {} })
    useLaunchProfileStore.setState({ preferences: DEFAULT_LAUNCH_PROFILE_PREFERENCES })
  })
  it('sends the default rung for a bare profile, none for a profile with a mode of its own', () => {
    useLaunchSettingsStore.setState({
      harnesses: { claude: { permissionDefault: 'bypassPermissions' } }
    })
    useLaunchProfileStore.setState({
      preferences: {
        ...DEFAULT_LAUNCH_PROFILE_PREFERENCES,
        customProfiles: [
          {
            id: 'planned',
            name: 'Planned',
            family: 'claude',
            command: ['claude'],
            additionalArgs: ['--permission-mode', 'plan']
          }
        ]
      }
    })
    const setup = { kind: 'claude' as const, dangerousMode: false, model: 'claude-opus-5-5' }
    expect(setupSpawnFlags(setup)).toEqual({
      model: 'claude-opus-5-5',
      permissionMode: 'bypassPermissions'
    })
    expect(setupSpawnFlags(setup, 'planned')).toEqual({ model: 'claude-opus-5-5' })
    expect(setupSpawnFlags({ ...setup, dangerousMode: true }, 'planned')).toEqual({
      model: 'claude-opus-5-5'
    })
  })
})

describe('a desktop launch on a Clave server leaves the permissions to the server (#423, PRDCT-5505)', () => {
  // This Mac's rung, judged against this Mac's profile, overrode the
  // server's own default and its profile's own permissions: the server
  // applies both itself when the launch names no rung. The model picked
  // still travels, and so does a launch that skips the permissions.
  afterEach(() => {
    useLaunchSettingsStore.setState({ harnesses: {} })
  })
  it('sends a server no rung of this Mac, for Claude and for Codex, and the model picked', () => {
    useLaunchSettingsStore.setState({
      harnesses: {
        claude: { permissionDefault: 'acceptEdits' },
        codex: { permissionDefault: 'danger-full-access' }
      }
    })
    const claude = { kind: 'claude' as const, dangerousMode: false, model: 'claude-opus-5-5' }
    expect(setupSpawnFlags(claude, undefined, null, true)).toEqual({ model: 'claude-opus-5-5' })
    expect(setupSpawnFlags({ kind: 'codex', dangerousMode: false }, undefined, null, true)).toEqual(
      {}
    )
    // On this Mac the rung still goes with the launch.
    expect(setupSpawnFlags(claude, undefined, null)).toEqual({
      model: 'claude-opus-5-5',
      permissionMode: 'acceptEdits'
    })
  })
})

describe("setupSpawnFlags and Antigravity's setting", () => {
  it('always carries the setting, as a setting', () => {
    useLaunchSettingsStore.setState({ harnesses: { antigravity: { permissionDefault: 'plan' } } })
    const setup = { kind: 'antigravity', dangerousMode: false } as const
    expect(setupSpawnFlags(setup, undefined, null)).toEqual({ permissionDefault: 'plan' })
  })
  it('sends a server both, marked: one older than the field reads the mode alone', () => {
    useLaunchSettingsStore.setState({ harnesses: { antigravity: { permissionDefault: 'plan' } } })
    const setup = { kind: 'antigravity', dangerousMode: false } as const
    expect(setupSpawnFlags(setup, undefined, null, true)).toEqual({
      permissionDefault: 'plan',
      permissionMode: 'plan',
      permissionModeFromSetting: true
    })
  })
  it('never as a pick, skip permissions or not', () => {
    useLaunchSettingsStore.setState({ harnesses: { antigravity: { permissionDefault: 'plan' } } })
    const setup = { kind: 'antigravity', dangerousMode: true } as const
    expect(setupSpawnFlags(setup, undefined, null)).toEqual({ permissionDefault: 'plan' })
  })
})

// Mistral Vibe takes the generic road Codex takes: the person's rung as the
// mode, none with a skip-approvals launch, none to a server, none beside a
// profile that names its own policy; no account. Its chat runs on `vibe-acp`.
describe('a Mistral Vibe launch', () => {
  afterEach(() => {
    useLaunchSettingsStore.setState({ harnesses: {} })
    useLaunchProfileStore.setState({ preferences: DEFAULT_LAUNCH_PROFILE_PREFERENCES })
  })
  const vibe = { kind: 'vibe' as const, dangerousMode: false }

  it('sends the person’s rung as the mode, and never as a setting', () => {
    useLaunchSettingsStore.setState({ harnesses: { vibe: { permissionDefault: 'smart-approve' } } })
    expect(setupSpawnFlags({ ...vibe, model: 'devstral-2' })).toEqual({
      model: 'devstral-2',
      permissionMode: 'smart-approve'
    })
    expect(setupSpawnFlags({ ...vibe, dangerousMode: true })).toEqual({})
    expect(setupSpawnFlags(vibe, undefined, null, true)).toEqual({})
  })

  it('sends no rung beside a profile that names its own policy', () => {
    useLaunchSettingsStore.setState({ harnesses: { vibe: { permissionDefault: 'auto-approve' } } })
    useLaunchProfileStore.setState({
      preferences: {
        ...DEFAULT_LAUNCH_PROFILE_PREFERENCES,
        customProfiles: [
          {
            id: 'careful',
            name: 'Careful',
            family: 'vibe',
            command: ['vibe'],
            additionalArgs: ['--approval-policy', 'ask']
          }
        ]
      }
    })
    expect(setupSpawnFlags(vibe, 'careful')).toEqual({})
  })

  // A Vibe chat runs on `vibe-acp`: in a chat mode the launch names the
  // family's chat profile and carries the rung as the terminal does.
  const launchVibeChat = async (setup: AgentSetup, workspaceId?: string): Promise<unknown> => {
    vi.stubGlobal('window', { electronAPI: { platform: 'darwin', spawnSession: f.spawn } })
    f.spawn.mockResolvedValue({ id: 'new', cwd: '/private/triage', folderName: 'triage' })
    f.modes = { claudeMode: false, vibeMode: true }
    await launchSession({
      cwd: { kind: 'path', path: '/private/triage' },
      setup,
      ...(workspaceId ? { workspaceId } : {}),
      remember: false,
      throwOnError: true
    })
    return f.spawn.mock.calls[0][1]
  }

  it('opens the built-in Vibe chat in a chat mode', async () => {
    useLaunchSettingsStore.setState({ interactionMode: 'chat' })
    const options = await launchVibeChat(vibe)
    expect(options).toMatchObject({
      vibeMode: true,
      claudeMode: false,
      launchProfileId: 'vibe-chat'
    })
  })

  it("opens the chat form of the workspace's saved Vibe default", async () => {
    useLaunchSettingsStore.setState({ interactionMode: 'chat' })
    useLaunchProfileStore.setState({
      preferences: {
        ...DEFAULT_LAUNCH_PROFILE_PREFERENCES,
        customProfiles: [
          { id: 'own', name: 'Own', family: 'vibe', command: ['vibe'], additionalArgs: [] },
          {
            id: 'chat:vibe:own',
            name: 'Own (chat)',
            family: 'vibe',
            command: ['vibe'],
            additionalArgs: [],
            sourceProfileId: 'own'
          }
        ],
        workspaceOverrides: { 'vibe-workspace': { vibe: 'own' } }
      }
    })
    const options = await launchVibeChat(vibe, 'vibe-workspace')
    expect(options).toMatchObject({ launchProfileId: 'chat:vibe:own' })
  })

  it('sends the person’s rung to the chat as its mode', async () => {
    useLaunchSettingsStore.setState({
      interactionMode: 'chat',
      harnesses: { vibe: { permissionDefault: 'ask' } }
    })
    const options = await launchVibeChat(vibe)
    expect(options).toMatchObject({ launchProfileId: 'vibe-chat', permissionMode: 'ask' })
  })

  it('keeps skip approvals for the chat, with no rung beside it', async () => {
    useLaunchSettingsStore.setState({
      interactionMode: 'chat',
      harnesses: { vibe: { permissionDefault: 'ask' } }
    })
    const options = await launchVibeChat({ ...vibe, dangerousMode: true })
    expect(options).toMatchObject({ launchProfileId: 'vibe-chat', dangerousMode: true })
    expect(options).not.toHaveProperty('permissionMode')
  })

  it('spawns a Vibe tab on no account', async () => {
    vi.stubGlobal('window', { electronAPI: { spawnSession: f.spawn } })
    f.spawn.mockResolvedValue({ id: 'new', cwd: '/private/triage', folderName: 'triage' })
    f.modes = { claudeMode: false, vibeMode: true }
    useLaunchSettingsStore.setState({
      interactionMode: 'terminal',
      harnesses: { vibe: { permissionDefault: 'ask' } }
    })
    await launchSession({
      cwd: { kind: 'path', path: '/private/triage' },
      setup: vibe,
      remember: false,
      throwOnError: true
    })
    expect(f.accountCalls).toEqual([])
    const options = f.spawn.mock.calls[0][1]
    expect(options).toMatchObject({ vibeMode: true, claudeMode: false, permissionMode: 'ask' })
    expect(options).not.toHaveProperty('claudeProfileId')
    expect(options).not.toHaveProperty('permissionDefault')
  })
})
