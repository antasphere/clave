import { beforeAll, beforeEach, afterEach, expect, it, vi } from 'vitest'
import { resourceKey } from '@clave/contract/fleet'
import type { SessionGroup, Session, PinnedGroup } from './session-types'

const mocks = vi.hoisted(() => ({
  launch: vi.fn(),
  resolveAccount: vi.fn(),
  // PRDCT-6183: the account a workspace names, by workspace id.
  workspaceAccountId: vi.fn<(id: string | null | undefined) => string | undefined>(() => undefined),
  workspaceNamesAccount: vi.fn<(id: string | null | undefined) => boolean>(() => false),
  launchModel: vi.fn<(provider: string) => Promise<string | undefined>>(async () => undefined),
  // What pinned-store subscribed to the session store with at load: the sync of
  // a group's name and colour to its linked pin.
  subscribers: [] as ((
    state: { groups: SessionGroup[] },
    prev: { groups: SessionGroup[] }
  ) => void)[],
  state: {
    groups: [] as SessionGroup[],
    sessions: [] as Session[],
    addSession: vi.fn(),
    createGroup: vi.fn(),
    renameSession: vi.fn(),
    setFocusedSession: vi.fn(),
    selectSession: vi.fn()
  }
}))
vi.mock('../lib/launch-session', () => ({ launchSession: mocks.launch }))
vi.mock('../lib/switch-account', () => ({
  resolveAccountRef: mocks.resolveAccount,
  workspaceClaudeAccountId: mocks.workspaceAccountId,
  workspaceNamesClaudeAccount: mocks.workspaceNamesAccount
}))
vi.mock('../lib/launch-model', () => ({ rememberedLaunchModel: mocks.launchModel }))
vi.mock('./claude-profile-store', () => ({ getClaudeProfile: vi.fn() }))
vi.mock('./codex-account-store', () => ({ getCodexAccount: vi.fn() }))
vi.mock('./session-store', () => ({
  useSessionStore: {
    getState: () => mocks.state,
    setState: (updater: (state: typeof mocks.state) => Partial<typeof mocks.state>) =>
      Object.assign(mocks.state, updater(mocks.state)),
    subscribe: (fn: (typeof mocks.subscribers)[number]) => {
      mocks.subscribers.push(fn)
      return () => {}
    }
  }
}))
let pinned: typeof import('./pinned-store')
let workspace: typeof import('./workspace-store')
const workspaceId = resourceKey('workspace', 'vps', 'ws')
const file = (path: string): string => resourceKey('file', 'vps', path)
const pin = (): PinnedGroup => ({
  id: 'pin',
  name: 'Server group',
  cwd: '/repo/project',
  color: null,
  sessions: [
    {
      name: 'Agent',
      cwd: '/repo/project',
      claudeMode: false,
      antigravityMode: false,
      codexMode: true,
      piMode: false,
      claudeAgentsMode: false,
      dangerousMode: true,
      account: 'Mac-only',
      rootSession: true,
      prompt: 'Read @root_path'
    },
    {
      name: 'Terminal',
      cwd: '/repo/project',
      claudeMode: false,
      antigravityMode: false,
      codexMode: false,
      piMode: false,
      claudeAgentsMode: false,
      dangerousMode: false
    }
  ],
  terminals: [],
  createdAt: 1,
  activeGroupId: null,
  visible: false,
  workspaceId,
  workspaceRoot: '/repo',
  filePath: file('/repo/default.clave'),
  rootDir: file('/repo')
})
beforeAll(async () => {
  vi.stubGlobal('window', { electronAPI: {} })
  vi.stubGlobal('localStorage', { getItem: () => null })
  pinned = await import('./pinned-store')
  workspace = await import('./workspace-store')
})
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  pinned.usePinnedStore.setState({ pinnedGroups: [] })
  mocks.state.groups = []
  mocks.state.sessions = []
  mocks.state.createGroup.mockImplementation((ids, name, workspaceId) => {
    mocks.state.groups.push({
      id: resourceKey('group', 'vps', 'group'),
      name,
      sessionIds: ids,
      workspaceId,
      terminals: [],
      cwd: '/repo',
      collapsed: false
    } as SessionGroup)
  })
  mocks.launch.mockImplementation(async () =>
    resourceKey('session', 'vps', String(mocks.launch.mock.calls.length))
  )
  workspace.useWorkspaceStore.setState({
    activeWorkspaceId: workspaceId,
    serverWorkspaces: {
      vps: [{ id: workspaceId, name: 'Server', rootDir: '/repo', profileFile: null, createdAt: 1 }]
    }
  })
  window.electronAPI = {
    spawnSession: vi.fn(),
    discoverClaveFiles: vi.fn(async () => [
      { name: 'other', path: file('/repo/other.clave'), rootDir: file('/repo') },
      { name: 'default', path: file('/repo/default.clave'), rootDir: file('/repo') }
    ]),
    claveFileExists: vi.fn(async () => true),
    readClaveFile: vi.fn(async () => ({
      type: 'single',
      name: 'Fresh',
      cwd: '/repo',
      color: null,
      sessions: [],
      terminals: []
    })),
    watchClaveFile: vi.fn(async () => {}),
    unwatchClaveFile: vi.fn(async () => {}),
    readAutoDiscoverConfig: vi.fn(async () => null)
  } as unknown as Window['electronAPI']
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})
it('launches each server session through launchSession with no account fields or local addSession', async () => {
  const p = pin()
  pinned.usePinnedStore.getState().addPinnedGroup(p)
  await pinned.togglePinnedGroup(p.id)
  expect(mocks.launch).toHaveBeenCalledTimes(2)
  expect(mocks.launch.mock.calls[0][0]).toEqual({
    serverId: 'vps',
    cwd: { kind: 'path', path: '/repo' },
    setup: { kind: 'codex', dangerousMode: true },
    initialPrompt: 'Read /repo',
    workspaceId,
    throwOnError: true
  })
  expect(mocks.launch.mock.calls[1][0]).toEqual({
    serverId: 'vps',
    cwd: { kind: 'path', path: '/repo/project' },
    setup: null,
    initialPrompt: undefined,
    workspaceId,
    throwOnError: true
  })
  expect(mocks.resolveAccount).not.toHaveBeenCalled()
  expect(window.electronAPI.spawnSession).not.toHaveBeenCalled()
  expect(mocks.state.addSession).not.toHaveBeenCalled()
  expect(mocks.state.createGroup).toHaveBeenCalledWith(
    [resourceKey('session', 'vps', '1'), resourceKey('session', 'vps', '2')],
    p.name,
    workspaceId
  )
  expect(pinned.usePinnedStore.getState().pinnedGroups[0].activeGroupId).toBe(
    resourceKey('group', 'vps', 'group')
  )
})
it('does not pin a live server group', () => {
  const groupId = resourceKey('group', 'vps', 'group')
  mocks.state.sessions = pin().sessions.map(
    (s, index): Session => ({
      ...s,
      id: resourceKey('session', 'vps', String(index)),
      folderName: 'project',
      alive: true,
      activityStatus: 'idle',
      promptWaiting: null,
      claudeSessionId: null,
      sessionType: 'local',
      detectedUrl: null,
      serverStatus: null,
      serverCommand: null,
      hasUnseenActivity: false,
      userRenamed: false,
      planFilePath: null
    })
  )
  mocks.state.groups = [
    {
      id: groupId,
      name: 'Live server group',
      sessionIds: mocks.state.sessions.map((s) => s.id),
      collapsed: false,
      cwd: '/repo/project',
      terminals: [],
      workspaceId
    }
  ]
  pinned.pinGroupFromCurrent(groupId)
  expect(pinned.usePinnedStore.getState().pinnedGroups).toEqual([])
})
it('discovers default on the server, stamps keyed roots and prunes vanished files', async () => {
  const stale = { ...pin(), id: 'stale', filePath: file('/repo/gone.clave') }
  pinned.usePinnedStore.setState({ pinnedGroups: [stale] })
  const ws = workspace.useWorkspaceStore.getState().serverWorkspaces.vps[0]
  await pinned.refreshWorkspacePins(ws)
  expect(window.electronAPI.discoverClaveFiles).toHaveBeenCalledWith(file('/repo'))
  expect(window.electronAPI.readClaveFile).toHaveBeenCalledWith(
    file('/repo/default.clave'),
    file('/repo')
  )
  expect(pinned.usePinnedStore.getState().pinnedGroups).toMatchObject([
    {
      name: 'Fresh',
      filePath: file('/repo/default.clave'),
      rootDir: file('/repo'),
      workspaceRoot: '/repo',
      workspaceId,
      cwd: '/repo'
    }
  ])
  expect(window.electronAPI.unwatchClaveFile).toHaveBeenCalledWith(stale.filePath)
})
// PRDCT-5399: a reconnect to the server reads no file that already backs a
// pin of the workspace (its watch tells it again when its revision moved
// while the window was away); reading it asked the trust question again for
// an untrusted file at every reconnect. Files added are read, files gone pruned.
it('a reconnect reads only the files added meanwhile, and prunes the files gone', async () => {
  const ws = workspace.useWorkspaceStore.getState().serverWorkspaces.vps[0]
  vi.mocked(window.electronAPI.readAutoDiscoverConfig).mockResolvedValue({
    enabled: true
  } as never)
  const discovered = vi.fn(async () => [
    { name: 'repo-a', path: file('/repo/a/default.clave'), rootDir: file('/repo/a') }
  ])
  window.electronAPI.discoverClaveFilesRecursive = discovered as never
  await pinned.refreshWorkspacePins(ws)
  const read = vi.mocked(window.electronAPI.readClaveFile)
  expect(read.mock.calls.map((c) => c[0])).toEqual([
    file('/repo/default.clave'),
    file('/repo/a/default.clave')
  ])
  read.mockClear()
  // Meanwhile a repo was added, and nothing else changed.
  discovered.mockResolvedValue([
    { name: 'repo-a', path: file('/repo/a/default.clave'), rootDir: file('/repo/a') },
    { name: 'repo-b', path: file('/repo/b/default.clave'), rootDir: file('/repo/b') }
  ])
  await pinned.refreshWorkspacePins(ws, { readPinned: false })
  expect(read.mock.calls.map((c) => c[0])).toEqual([file('/repo/b/default.clave')])
  expect(pinned.usePinnedStore.getState().pinnedGroups.map((p) => p.filePath)).toEqual([
    file('/repo/default.clave'),
    file('/repo/a/default.clave'),
    file('/repo/b/default.clave')
  ])
  read.mockClear()
  // A repo gone meanwhile loses its pin; the others are still not read.
  discovered.mockResolvedValue([
    { name: 'repo-b', path: file('/repo/b/default.clave'), rootDir: file('/repo/b') }
  ])
  await pinned.refreshWorkspacePins(ws, { readPinned: false })
  expect(read).not.toHaveBeenCalled()
  expect(pinned.usePinnedStore.getState().pinnedGroups.map((p) => p.filePath)).toEqual([
    file('/repo/default.clave'),
    file('/repo/b/default.clave')
  ])
  // A file pinned in another workspace is no pin of this one: it is read.
  pinned.usePinnedStore.setState((state) => ({
    pinnedGroups: state.pinnedGroups.map((p) =>
      p.filePath === file('/repo/default.clave') ? { ...p, workspaceId: 'elsewhere' } : p
    )
  }))
  await pinned.refreshWorkspacePins(ws, { readPinned: false })
  expect(read.mock.calls.map((c) => c[0])).toEqual([file('/repo/default.clave')])
})

it('uses the explicit server profile and prunes when it disappears', async () => {
  const ws = {
    ...workspace.useWorkspaceStore.getState().serverWorkspaces.vps[0],
    profileFile: '/repo/chosen.clave'
  }
  await pinned.refreshWorkspacePins(ws)
  expect(window.electronAPI.discoverClaveFiles).not.toHaveBeenCalled()
  expect(window.electronAPI.readClaveFile).toHaveBeenCalledWith(
    file('/repo/chosen.clave'),
    file('/repo')
  )
  vi.mocked(window.electronAPI.claveFileExists).mockResolvedValue(false)
  await pinned.refreshWorkspacePins(ws)
  expect(pinned.usePinnedStore.getState().pinnedGroups).toEqual([])
})
it('continues after a failed server launch and groups only successful sessions', async () => {
  mocks.launch.mockRejectedValueOnce(new Error('offline'))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  pinned.usePinnedStore.getState().addPinnedGroup(pin())
  await pinned.togglePinnedGroup('pin')
  expect(mocks.state.createGroup).toHaveBeenCalledWith(
    [resourceKey('session', 'vps', '2')],
    'Server group',
    workspaceId
  )
  log.mockRestore()
})

it("judges a pinned session's account for the model its chat will run (PRDCT-4302), the server pin never", async () => {
  const localWorkspace = 'local-ws'
  workspace.useWorkspaceStore.setState({
    activeWorkspaceId: localWorkspace,
    workspaces: [
      { id: localWorkspace, name: 'Local', rootDir: '/repo', profileFile: null, createdAt: 1 }
    ],
    serverWorkspaces: {}
  })
  mocks.launchModel.mockImplementation(async (provider: string) =>
    provider === 'claude' ? 'claude-opus-5-5' : undefined
  )
  mocks.resolveAccount.mockReturnValue({ id: 'work', label: 'Work' })
  ;(window.electronAPI.spawnSession as ReturnType<typeof vi.fn>).mockImplementation(
    async (cwd: string) => ({ id: `s-${Math.random()}`, cwd, folderName: 'project', alive: true })
  )
  const p: PinnedGroup = {
    ...pin(),
    workspaceId: localWorkspace,
    filePath: '/repo/default.clave',
    rootDir: '/repo',
    sessions: [
      { ...pin().sessions[0], codexMode: false, claudeMode: true, account: 'Work' },
      { ...pin().sessions[0], account: 'Codex work' }
    ]
  }
  pinned.usePinnedStore.setState({ pinnedGroups: [p] })
  await pinned.togglePinnedGroup('pin')
  expect(mocks.launchModel).toHaveBeenCalledWith('claude', undefined, localWorkspace)
  expect(mocks.launchModel).toHaveBeenCalledWith('codex', undefined, localWorkspace)
  // The pin's workspace goes along: one naming a Claude account starts a
  // session naming none on it (PRDCT-6183).
  expect(mocks.resolveAccount).toHaveBeenCalledWith(
    'claude',
    'Work',
    'claude-opus-5-5',
    localWorkspace
  )
  expect(mocks.resolveAccount).toHaveBeenCalledWith(
    'codex',
    'Codex work',
    undefined,
    localWorkspace
  )
  expect(mocks.launch).not.toHaveBeenCalled()
})

// PRDCT-6183: a pinned session naming no account, in a workspace whose
// Claude account label no longer resolves, is refused in the group's
// notification and never starts on the Default.
it('refuses a pinned session naming no account when its workspace label no longer resolves, never the Default', async () => {
  const localWorkspace = 'local-ws'
  workspace.useWorkspaceStore.setState({
    activeWorkspaceId: localWorkspace,
    workspaces: [
      { id: localWorkspace, name: 'Local', rootDir: '/repo', profileFile: null, createdAt: 1 }
    ],
    serverWorkspaces: {}
  })
  mocks.launchModel.mockImplementation(async () => undefined)
  const refusal =
    'The workspace "Local" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
  mocks.resolveAccount.mockImplementation(() => {
    throw new Error(refusal)
  })
  const notify = vi.fn(async () => {})
  window.electronAPI.showNotification = notify as never
  const spawn = window.electronAPI.spawnSession as ReturnType<typeof vi.fn>
  spawn.mockImplementation(async (cwd: string) => ({
    id: `s-${spawn.mock.calls.length}`,
    cwd,
    folderName: 'project',
    alive: true
  }))
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const p: PinnedGroup = {
    ...pin(),
    workspaceId: localWorkspace,
    filePath: '/repo/default.clave',
    rootDir: '/repo',
    sessions: [
      { ...pin().sessions[0], codexMode: false, claudeMode: true, account: undefined },
      pin().sessions[1]
    ]
  }
  pinned.usePinnedStore.setState({ pinnedGroups: [p] })
  await pinned.togglePinnedGroup('pin')
  expect(mocks.resolveAccount).toHaveBeenCalledWith('claude', undefined, undefined, localWorkspace)
  expect(notify).toHaveBeenCalledWith({ title: 'Server group', body: refusal, sessionId: '' })
  // The Agent never started; the terminal beside it did.
  expect(spawn).toHaveBeenCalledTimes(1)
  expect(spawn.mock.calls[0][1]).toMatchObject({ claudeMode: false })
  expect(spawn.mock.calls[0][1]).not.toHaveProperty('claudeProfileId')
  error.mockRestore()
  mocks.resolveAccount.mockReset()
})

// PRDCT-6183, verifier F2: a pin saved with its workspace's label, once that
// label is gone, is refused with the workspace's sentence, never Default;
// outside such a workspace, the Default fallback and its notice stand.
it("refuses a saved label that is gone in a workspace naming an account, with the workspace's sentence; elsewhere the Default fallback stands", async () => {
  const localWorkspace = 'local-ws'
  workspace.useWorkspaceStore.setState({
    activeWorkspaceId: localWorkspace,
    workspaces: [
      { id: localWorkspace, name: 'Local', rootDir: '/repo', profileFile: null, createdAt: 1 }
    ],
    serverWorkspaces: {}
  })
  mocks.launchModel.mockImplementation(async () => undefined)
  mocks.workspaceNamesAccount.mockImplementation((id) => id === localWorkspace)
  // The saved label is no account; nothing named is the workspace's refusal.
  mocks.resolveAccount.mockImplementation((_provider: string, ref: string | undefined) => {
    throw new Error(
      ref
        ? `Unknown Claude account "${ref}". Available: "Default" (default)`
        : 'The workspace "Local" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
    )
  })
  const notify = vi.fn(async () => {})
  window.electronAPI.showNotification = notify as never
  const spawn = window.electronAPI.spawnSession as ReturnType<typeof vi.fn>
  spawn.mockImplementation(async (cwd: string) => ({
    id: `s-${spawn.mock.calls.length}`,
    cwd,
    folderName: 'project',
    alive: true
  }))
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const p: PinnedGroup = {
    ...pin(),
    workspaceId: localWorkspace,
    filePath: '/repo/default.clave',
    rootDir: '/repo',
    sessions: [
      { ...pin().sessions[0], codexMode: false, claudeMode: true, account: 'Gone login' },
      pin().sessions[1]
    ]
  }
  pinned.usePinnedStore.setState({ pinnedGroups: [p] })
  await pinned.togglePinnedGroup('pin')
  expect(notify).toHaveBeenCalledWith({
    title: 'Server group',
    body: 'The workspace "Local" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).',
    sessionId: ''
  })
  expect(spawn).toHaveBeenCalledTimes(1)
  expect(spawn.mock.calls[0][1]).not.toHaveProperty('claudeProfileId')
  // The same pin in a workspace naming no account: the Default, and the notice.
  const profiles = await import('./claude-profile-store')
  ;(profiles.getClaudeProfile as ReturnType<typeof vi.fn>).mockReturnValue({
    id: 'default',
    label: 'Default'
  })
  mocks.workspaceNamesAccount.mockImplementation(() => false)
  notify.mockClear()
  spawn.mockClear()
  pinned.usePinnedStore.setState({ pinnedGroups: [{ ...p, activeGroupId: null }] })
  await pinned.togglePinnedGroup('pin')
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({
      body: 'Account "Gone login" is not set up on this Mac: "Agent" starts on the Default account.'
    })
  )
  expect(spawn).toHaveBeenCalledTimes(2)
  expect(spawn.mock.calls[0][1]).toMatchObject({ claudeProfileId: 'default' })
  ;(profiles.getClaudeProfile as ReturnType<typeof vi.fn>).mockReset()
  error.mockRestore()
  mocks.resolveAccount.mockReset()
  mocks.workspaceNamesAccount.mockReset()
  mocks.workspaceNamesAccount.mockImplementation(() => false)
})

// ── Pinning a live group (PRDCT-4830) ──

const tab = (id: string, fields: Partial<Session>): Session => ({
  id,
  cwd: '/repo/project',
  folderName: 'project',
  name: id,
  alive: true,
  activityStatus: 'idle',
  promptWaiting: null,
  claudeMode: false,
  antigravityMode: false,
  codexMode: false,
  dangerousMode: false,
  claudeSessionId: null,
  sessionType: 'local',
  detectedUrl: null,
  serverStatus: null,
  serverCommand: null,
  hasUnseenActivity: false,
  userRenamed: false,
  planFilePath: null,
  ...fields
})

const liveGroup = (fields: Partial<SessionGroup> = {}): SessionGroup => ({
  id: 'group-live',
  name: 'Clave',
  sessionIds: ['plain', 'explore', 'fix', 'term-run'],
  collapsed: false,
  cwd: '/repo/clave',
  prompt: 'You are on Clave. Read @root_path. Wait for my instructions.',
  color: 'blue',
  terminals: [
    {
      id: 't1',
      command: 'npm run dev',
      commandMode: 'auto',
      color: 'green',
      icon: 'bolt',
      cwd: '/repo/clave/app',
      autoLaunchLocalhost: true,
      serverUrl: 'http://127.0.0.1:5173',
      groupView: true,
      sessionId: 'term-run'
    }
  ],
  workspaceId: 'local-ws',
  ...fields
})

const liveTabs = (): Session[] => [
  tab('plain', { name: '.antasphere' }),
  tab('explore', {
    name: 'explore group placement',
    codexMode: true,
    dangerousMode: true,
    codexAccountId: 'work',
    codexAccountLabel: 'Codex work'
  }),
  tab('fix', { name: 'fix clive group terminals', claudeMode: true }),
  tab('term-run', { name: 'npm run dev' })
]

const useLocalWorkspace = (): void => {
  workspace.useWorkspaceStore.setState({
    activeWorkspaceId: 'local-ws',
    workspaces: [
      { id: 'local-ws', name: 'Local', rootDir: '/repo', profileFile: null, createdAt: 1 }
    ],
    serverWorkspaces: {}
  })
}

it('pins a live group as the group and one chat tab, never a photograph of its tabs', () => {
  useLocalWorkspace()
  mocks.state.groups = [liveGroup()]
  mocks.state.sessions = liveTabs()
  pinned.pinGroupFromCurrent('group-live')
  const [pg] = pinned.usePinnedStore.getState().pinnedGroups
  expect(pinned.usePinnedStore.getState().pinnedGroups).toHaveLength(1)
  expect(pg).toMatchObject({
    name: 'Clave',
    cwd: '/repo/clave',
    color: 'blue',
    prompt: 'You are on Clave. Read @root_path. Wait for my instructions.',
    workspaceRoot: '/repo',
    // The pin belongs to the workspace its group lives in.
    workspaceId: 'local-ws',
    activeGroupId: 'group-live'
  })
  // ONE session: named after the group, on the first agent tab's harness,
  // permission mode and account label, starting on the group's prompt.
  expect(pg.sessions).toEqual([
    {
      name: 'Clave',
      cwd: '/repo/clave',
      claudeMode: false,
      antigravityMode: false,
      codexMode: true,
      piMode: false,
      opencodeMode: false,
      vibeMode: false,
      claudeAgentsMode: false,
      dangerousMode: true,
      prompt: 'You are on Clave. Read @root_path. Wait for my instructions.',
      account: 'Codex work'
    }
  ])
  // The group terminals keep every authored field.
  expect(pg.terminals).toEqual([
    {
      command: 'npm run dev',
      commandMode: 'auto',
      color: 'green',
      icon: 'bolt',
      cwd: '/repo/clave/app',
      autoLaunchLocalhost: true,
      serverUrl: 'http://127.0.0.1:5173',
      groupView: true
    }
  ])
})

// PRDCT-6183, verifier F2: a tab on the account its workspace names is no
// pick: the pin saves no `account`, and follows the workspace's account.
it("pins a tab on its workspace's own Claude account with no account; another account, and the same outside such a workspace, by label", () => {
  useLocalWorkspace()
  const onAccount = (id: string, label: string): Session[] => [
    tab('fix', {
      name: 'fix',
      claudeMode: true,
      claudeProfileId: id,
      claudeProfileLabel: label
    })
  ]
  const pinOf = (): PinnedGroup['sessions'][number] => {
    pinned.usePinnedStore.setState({ pinnedGroups: [] })
    mocks.state.groups = [liveGroup({ sessionIds: ['fix'] })]
    pinned.pinGroupFromCurrent('group-live')
    return pinned.usePinnedStore.getState().pinnedGroups[0].sessions[0]
  }
  mocks.workspaceAccountId.mockImplementation((id) => (id === 'local-ws' ? 'acc-build' : undefined))
  mocks.state.sessions = onAccount('acc-build', 'Build login')
  expect(pinOf()).not.toHaveProperty('account')
  // Another account, picked by a person: saved by label.
  mocks.state.sessions = onAccount('acc-2', 'Second')
  expect(pinOf()).toMatchObject({ account: 'Second' })
  // A workspace naming no account: the label as before.
  mocks.workspaceAccountId.mockImplementation(() => undefined)
  mocks.state.sessions = onAccount('acc-build', 'Build login')
  expect(pinOf()).toMatchObject({ account: 'Build login' })
})

it('pins a group Clave named as a declared one: no flag on the pin nor in its .clave, and the group named for good (PRDCT-5179)', async () => {
  useLocalWorkspace()
  mocks.state.groups = [{ ...liveGroup(), autoNamed: true }]
  mocks.state.sessions = liveTabs()
  const made = pinned.pinGroupFromCurrent('group-live')
  const [pg] = pinned.usePinnedStore.getState().pinnedGroups
  expect(JSON.stringify(pg)).not.toContain('autoNamed')
  expect(mocks.state.groups[0].autoNamed).toBeUndefined()
  expect(mocks.state.groups[0].templateId).toBe(made!.pinnedId)
  const writeClaveFile = vi.fn(async () => {})
  window.electronAPI = { ...window.electronAPI, writeClaveFile } as unknown as Window['electronAPI']
  await pinned.exportClaveFile(pg.id, '/repo/.clave', 'atlas.clave', false)
  expect(writeClaveFile).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(writeClaveFile.mock.calls[0])).not.toContain('autoNamed')
})

it("keeps a root-anchored group's anchor on the pin's one tab", () => {
  useLocalWorkspace()
  mocks.state.groups = [liveGroup({ rootSession: true })]
  mocks.state.sessions = liveTabs()
  pinned.pinGroupFromCurrent('group-live')
  const [pg] = pinned.usePinnedStore.getState().pinnedGroups
  expect(pg.sessions).toHaveLength(1)
  expect(pg.sessions[0]).toMatchObject({ cwd: '/repo/clave', rootSession: true })
  expect(pg.workspaceRoot).toBe('/repo')
})

it('gives a group with no agent tab a Claude tab', () => {
  useLocalWorkspace()
  mocks.state.groups = [liveGroup({ prompt: null, sessionIds: ['plain'], terminals: [] })]
  mocks.state.sessions = liveTabs()
  pinned.pinGroupFromCurrent('group-live')
  const [pg] = pinned.usePinnedStore.getState().pinnedGroups
  expect(pg.sessions).toEqual([
    {
      name: 'Clave',
      cwd: '/repo/clave',
      claudeMode: true,
      antigravityMode: false,
      codexMode: false,
      piMode: false,
      opencodeMode: false,
      vibeMode: false,
      claudeAgentsMode: false,
      dangerousMode: false
    }
  ])
})

// ── A new pin belongs to its workspace ──

it('stamps a new pin with the workspace of this Mac its group lives in, the active one for an unstamped group', () => {
  useLocalWorkspace()
  workspace.useWorkspaceStore.setState({
    workspaces: [
      { id: 'local-ws', name: 'Local', rootDir: '/repo', profileFile: null, createdAt: 1 },
      { id: 'other-ws', name: 'Other', rootDir: '/other', profileFile: null, createdAt: 2 }
    ]
  })
  mocks.state.sessions = liveTabs()
  // The group's own workspace wins over the one the window shows.
  mocks.state.groups = [liveGroup({ workspaceId: 'other-ws' })]
  expect(pinned.pinGroupFromCurrent('group-live')).toMatchObject({ created: true })
  expect(pinned.usePinnedStore.getState().pinnedGroups[0]).toMatchObject({
    workspaceId: 'other-ws',
    workspaceRoot: '/other'
  })
  // A group with no workspace of its own takes the active one.
  pinned.usePinnedStore.setState({ pinnedGroups: [] })
  mocks.state.groups = [liveGroup({ workspaceId: undefined })]
  pinned.pinGroupFromCurrent('group-live')
  expect(pinned.usePinnedStore.getState().pinnedGroups[0]).toMatchObject({
    workspaceId: 'local-ws',
    workspaceRoot: '/repo'
  })
})

it("leaves a pin unstamped on a server's workspace, where a saved pin would not survive a restart, and in no workspace at all", () => {
  // beforeEach leaves the window on the server's workspace.
  mocks.state.sessions = liveTabs()
  mocks.state.groups = [liveGroup({ workspaceId, rootSession: true })]
  pinned.pinGroupFromCurrent('group-live')
  const [onServer] = pinned.usePinnedStore.getState().pinnedGroups
  expect(onServer.workspaceId).toBeNull()
  // No root of this Mac to open a root-anchored tab in: the anchor is kept for
  // the group's `+`, and the tab opens in the group's folder.
  expect(onServer.workspaceRoot).toBeNull()
  expect(onServer.sessions[0]).toMatchObject({ cwd: '/repo/clave', rootSession: true })

  pinned.usePinnedStore.setState({ pinnedGroups: [] })
  workspace.useWorkspaceStore.setState({ activeWorkspaceId: null, serverWorkspaces: {} })
  mocks.state.groups = [liveGroup({ workspaceId: undefined })]
  pinned.pinGroupFromCurrent('group-live')
  expect(pinned.usePinnedStore.getState().pinnedGroups[0].workspaceId).toBeNull()
})

it('does not stamp a pin with a workspace this Mac no longer has: the boot would drop it', () => {
  useLocalWorkspace()
  mocks.state.sessions = liveTabs()
  mocks.state.groups = [liveGroup({ workspaceId: 'gone-ws' })]
  pinned.pinGroupFromCurrent('group-live')
  expect(pinned.usePinnedStore.getState().pinnedGroups[0].workspaceId).toBeNull()
})

// ── A group remembers the pin it came from ──

const savedPin = (fields: Partial<PinnedGroup> = {}): PinnedGroup => ({
  id: 'saved',
  name: 'Clave',
  cwd: '/repo/clave',
  color: null,
  sessions: [],
  terminals: [],
  createdAt: 1,
  activeGroupId: null,
  visible: false,
  workspaceId: null,
  ...fields
})
const filePin = (fields: Partial<PinnedGroup> = {}): PinnedGroup =>
  savedPin({
    id: 'file',
    filePath: '/repo/clave/.clave/workspaces/default.clave',
    workspaceId: 'local-ws',
    ...fields
  })

it('stamps the group with the pin made from it, so a restart that drops the link makes no second pin', () => {
  useLocalWorkspace()
  mocks.state.sessions = liveTabs()
  mocks.state.groups = [liveGroup()]
  const made = pinned.pinGroupFromCurrent('group-live')
  expect(made).toMatchObject({ created: true })
  expect(mocks.state.groups[0].templateId).toBe(made!.pinnedId)
  // The restart: the pin comes back unlinked, the group renamed and moved since.
  pinned.usePinnedStore.setState({
    pinnedGroups: pinned.usePinnedStore
      .getState()
      .pinnedGroups.map((p) => ({ ...p, activeGroupId: null, visible: false }))
  })
  mocks.state.groups = [{ ...mocks.state.groups[0], name: 'Renamed', cwd: '/repo/moved' }]
  expect(pinned.pinGroupFromCurrent('group-live')).toEqual({
    pinnedId: made!.pinnedId,
    created: false
  })
  expect(pinned.usePinnedStore.getState().pinnedGroups).toHaveLength(1)
})

it("opens the pin's tab at the workspace root for a group with no folder, where its + opens", () => {
  useLocalWorkspace()
  mocks.state.sessions = liveTabs()
  // A group an agent made: it has no folder of its own.
  mocks.state.groups = [liveGroup({ cwd: null, prompt: null })]
  pinned.pinGroupFromCurrent('group-live')
  const [pg] = pinned.usePinnedStore.getState().pinnedGroups
  expect(pg).toMatchObject({ cwd: '/repo', workspaceRoot: '/repo' })
  expect(pg.sessions).toHaveLength(1)
  expect(pg.sessions[0]).toMatchObject({ name: 'Clave', cwd: '/repo', rootSession: true })
})

it('stamps the group a pin launches with that pin, linked or not', async () => {
  // Linked: the toggle.
  const p = pin()
  pinned.usePinnedStore.getState().addPinnedGroup(p)
  await pinned.togglePinnedGroup(p.id)
  expect(mocks.state.groups[0].templateId).toBe('pin')
  // Unlinked: the group picker's launch, which is where the trace was lost.
  mocks.state.groups = []
  pinned.usePinnedStore.setState({ pinnedGroups: [{ ...pin(), id: 'picked' }] })
  await pinned.spawnTemplate('picked')
  expect(mocks.state.groups[0].templateId).toBe('picked')
  expect(pinned.usePinnedStore.getState().pinnedGroups[0].activeGroupId).toBeNull()
})

it('pins no copy of a group launched from a pin: the answer names the pin it came from', () => {
  useLocalWorkspace()
  mocks.state.sessions = liveTabs()
  // Renamed and moved since its launch, so only the stamp can tell.
  mocks.state.groups = [
    liveGroup({ name: 'Clave work', cwd: '/repo/elsewhere', templateId: 'file' })
  ]
  pinned.usePinnedStore.setState({ pinnedGroups: [filePin()] })
  expect(pinned.pinGroupFromCurrent('group-live')).toEqual({ pinnedId: 'file', created: false })
  expect(pinned.usePinnedStore.getState().pinnedGroups).toEqual([filePin()])
  expect(pinned.findPinOfGroup('group-live')?.id).toBe('file')
})

it('pins no copy of a group that has a pin of its name and folder, stamp or not', () => {
  useLocalWorkspace()
  mocks.state.sessions = liveTabs()
  // Launched before the stamp existed: nothing but the name and the folder.
  mocks.state.groups = [liveGroup()]
  pinned.usePinnedStore.setState({ pinnedGroups: [filePin()] })
  expect(pinned.pinGroupFromCurrent('group-live')).toEqual({ pinnedId: 'file', created: false })
  expect(pinned.usePinnedStore.getState().pinnedGroups).toHaveLength(1)
})

it('answers the linked pin for a group already pinned', () => {
  useLocalWorkspace()
  mocks.state.sessions = liveTabs()
  mocks.state.groups = [liveGroup({ name: 'Other name' })]
  pinned.usePinnedStore.setState({
    pinnedGroups: [savedPin({ id: 'linked', name: 'Was pinned', activeGroupId: 'group-live' })]
  })
  expect(pinned.pinGroupFromCurrent('group-live')).toEqual({ pinnedId: 'linked', created: false })
  expect(pinned.usePinnedStore.getState().pinnedGroups).toHaveLength(1)
})

it('recognises the pin a group came from only among the pins the picker lists', () => {
  const group = { name: 'Clave', cwd: '/repo/clave', templateId: 'file' }
  // The stamp wins over a pin that merely shares the name and the folder.
  const twin = savedPin({ id: 'twin', workspaceId: 'local-ws' })
  expect(pinned.findTemplateOfGroup(group, [twin, filePin()], 'local-ws')?.id).toBe('file')
  // A stamp naming a pin that is gone falls back to the name and the folder.
  expect(pinned.findTemplateOfGroup({ ...group, templateId: 'gone' }, [twin], 'local-ws')?.id).toBe(
    'twin'
  )
  // An unstamped pin shows in every workspace, so it counts in each.
  expect(pinned.findTemplateOfGroup(group, [savedPin()], 'any-ws')?.id).toBe('saved')
  // Another workspace's pin, and a toolbar's, have no card here: no pin.
  expect(
    pinned.findTemplateOfGroup(group, [filePin({ workspaceId: 'other-ws' })], 'local-ws')
  ).toBe(null)
  expect(pinned.findTemplateOfGroup(group, [filePin({ toolbar: true })], 'local-ws')).toBe(null)
  // The same name in another folder, or another name in the same folder, is another group.
  const unstamped = { name: 'Clave', cwd: '/repo/clave' }
  expect(pinned.findTemplateOfGroup(unstamped, [filePin({ cwd: '/repo/other' })], 'local-ws')).toBe(
    null
  )
  expect(pinned.findTemplateOfGroup(unstamped, [filePin({ name: 'Exos' })], 'local-ws')).toBe(null)
  expect(pinned.pinInPicker(filePin(), 'local-ws')).toBe(true)
  expect(pinned.pinInPicker(filePin({ toolbar: true }), 'local-ws')).toBe(false)
  expect(pinned.pinInPicker(filePin(), 'other-ws')).toBe(false)
})

// ── The saved copies of a file pin, cleared once ──

const memoryStorage = (): { store: Map<string, string>; restore: () => void } => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value)
  })
  return { store, restore: () => vi.stubGlobal('localStorage', { getItem: () => null }) }
}

it('names as copies the saved pins with the name and the folder of a file pin shown in the same workspace', () => {
  const clave = filePin()
  const pins = [
    clave,
    // The two copies of the real case: unstamped, so shown in every workspace.
    savedPin({ id: 'copy-august' }),
    savedPin({ id: 'copy-november' }),
    // A saved pin with no file pin of its name and folder is someone's own.
    savedPin({ id: 'own', name: 'ConnexAfrica', cwd: '/repo/connexafrica' }),
    // Same name, another folder; same folder, another name: not copies.
    savedPin({ id: 'other-folder', cwd: '/repo/clave-website' }),
    savedPin({ id: 'other-name', name: 'Clave site' }),
    // A copy stamped with another workspace is not shown beside this file pin.
    savedPin({ id: 'elsewhere', workspaceId: 'other-ws' }),
    // A copy stamped with this workspace is.
    savedPin({ id: 'copy-here', workspaceId: 'local-ws' }),
    // A file pin is never a copy, whatever it shares.
    filePin({ id: 'second-file', filePath: '/repo/clave/other.clave' }),
    // A toolbar's file pin is a row of buttons, not a card: the saved pin of
    // its name and folder is the only card that group has, and is kept.
    filePin({ id: 'toolbar', name: 'Tools', cwd: '/repo/tools', toolbar: true }),
    savedPin({ id: 'only-card', name: 'Tools', cwd: '/repo/tools' })
  ]
  expect(pinned.filePinTwins(pins, 'local-ws').map((p) => p.id)).toEqual([
    'copy-august',
    'copy-november',
    'copy-here'
  ])
  // In a workspace that does not show the file pin there is nothing to double.
  expect(pinned.filePinTwins(pins, 'other-ws')).toEqual([])
  // With no file pin at all, no saved pin is a copy.
  expect(
    pinned.filePinTwins(
      pins.filter((p) => !p.filePath),
      'local-ws'
    )
  ).toEqual([])
})

it("clears the saved copies of a workspace's file pins once its files are read, once, and keeps the rest", async () => {
  const storage = memoryStorage()
  try {
    // The server workspace's file answers one group, "Fresh" in /repo (beforeEach).
    const ws = workspace.useWorkspaceStore.getState().serverWorkspaces.vps[0]
    pinned.usePinnedStore.setState({
      pinnedGroups: [
        savedPin({ id: 'copy-1', name: 'Fresh', cwd: '/repo' }),
        savedPin({ id: 'copy-2', name: 'Fresh', cwd: '/repo' }),
        savedPin({ id: 'own', name: 'ConnexAfrica', cwd: '/repo/connexafrica' })
      ]
    })
    await pinned.refreshWorkspacePins(ws)
    expect(pinned.usePinnedStore.getState().pinnedGroups.map((p) => p.name)).toEqual([
      'ConnexAfrica',
      'Fresh'
    ])
    expect(pinned.usePinnedStore.getState().pinnedGroups[0].id).toBe('own')
    expect(pinned.usePinnedStore.getState().pinnedGroups[1].filePath).toBe(
      file('/repo/default.clave')
    )
    // Done for this workspace, and what was removed is kept to be put back by hand.
    expect(JSON.parse(storage.store.get('clave-pin-twins-cleared')!)).toEqual([workspaceId])
    expect(
      JSON.parse(storage.store.get('clave-pin-twins-removed')!).map((p: PinnedGroup) => p.id)
    ).toEqual(['copy-1', 'copy-2'])

    // Once: a saved pin of that name and folder made afterwards is someone's choice.
    pinned.usePinnedStore
      .getState()
      .addPinnedGroup(savedPin({ id: 'later', name: 'Fresh', cwd: '/repo' }))
    await pinned.refreshWorkspacePins(ws)
    expect(pinned.usePinnedStore.getState().pinnedGroups.map((p) => p.id)).toContain('later')
    expect(JSON.parse(storage.store.get('clave-pin-twins-cleared')!)).toEqual([workspaceId])
  } finally {
    storage.restore()
  }
})

it('keeps the one run of a workspace whose file could not be read', async () => {
  const storage = memoryStorage()
  try {
    const ws = {
      ...workspace.useWorkspaceStore.getState().serverWorkspaces.vps[0],
      profileFile: '/repo/chosen.clave'
    }
    vi.mocked(window.electronAPI.claveFileExists).mockResolvedValue(false)
    pinned.usePinnedStore.setState({
      pinnedGroups: [savedPin({ id: 'copy-1', name: 'Fresh', cwd: '/repo' })]
    })
    await pinned.refreshWorkspacePins(ws)
    expect(pinned.usePinnedStore.getState().pinnedGroups.map((p) => p.id)).toEqual(['copy-1'])
    expect(storage.store.has('clave-pin-twins-cleared')).toBe(false)
    // The file is back: the run happens now.
    vi.mocked(window.electronAPI.claveFileExists).mockResolvedValue(true)
    await pinned.refreshWorkspacePins(ws)
    expect(pinned.usePinnedStore.getState().pinnedGroups.map((p) => p.id)).not.toContain('copy-1')
    expect(JSON.parse(storage.store.get('clave-pin-twins-cleared')!)).toEqual([workspaceId])
  } finally {
    storage.restore()
  }
})

it('removes nothing when the run cannot be recorded as done', async () => {
  // beforeAll's storage reads and cannot write: a run here would repeat at every boot.
  const ws = workspace.useWorkspaceStore.getState().serverWorkspaces.vps[0]
  pinned.usePinnedStore.setState({
    pinnedGroups: [savedPin({ id: 'copy-1', name: 'Fresh', cwd: '/repo' })]
  })
  await pinned.refreshWorkspacePins(ws)
  expect(pinned.usePinnedStore.getState().pinnedGroups.map((p) => p.id)).toContain('copy-1')
})

// ── Re-sync follows the same rule ──

const linkedPin = (): PinnedGroup =>
  savedPin({
    id: 'linked',
    activeGroupId: 'group-live',
    visible: true,
    sessions: [{ ...pin().sessions[0], name: 'Clave' }],
    terminals: [{ command: 'npm run dev', commandMode: 'auto', color: 'green', icon: 'bolt' }]
  })

it('does not read a pinned group as out of sync because of its tabs, only its terminals', () => {
  mocks.state.sessions = liveTabs()
  mocks.state.groups = [liveGroup()]
  pinned.usePinnedStore.setState({ pinnedGroups: [linkedPin()] })
  // Three tabs open against the pin's one: still in sync.
  expect(pinned.isPinnedOutOfSync('group-live')).toBe(false)
  mocks.state.groups = [
    liveGroup({ terminals: [{ ...liveGroup().terminals[0], command: 'pnpm dev' }] })
  ]
  expect(pinned.isPinnedOutOfSync('group-live')).toBe(true)
})

it('re-syncs the group and its terminals, never the tabs: the pin keeps its one session as declared', () => {
  mocks.state.sessions = liveTabs()
  mocks.state.groups = [
    liveGroup({
      name: 'Clave app',
      cwd: '/repo/clave-app',
      color: 'red',
      terminals: [{ ...liveGroup().terminals[0], command: 'pnpm dev' }]
    })
  ]
  const before = linkedPin()
  pinned.usePinnedStore.setState({ pinnedGroups: [before] })
  pinned.resyncPinnedGroup('group-live')
  const [after] = pinned.usePinnedStore.getState().pinnedGroups
  expect(after).toMatchObject({ name: 'Clave app', cwd: '/repo/clave-app', color: 'red' })
  expect(after.terminals).toMatchObject([{ command: 'pnpm dev' }])
  // Three tabs are open in the group; the pin still holds its one session, on
  // the harness, the mode, the account and the prompt it declared. Only the
  // name follows the group's (the next test).
  expect(after.sessions).toEqual([{ ...before.sessions[0], name: 'Clave app' }])
})

it('says what a drop onto the pins does, and nothing for a drop that does nothing', () => {
  useLocalWorkspace()
  mocks.state.sessions = liveTabs()
  mocks.state.groups = [liveGroup()]
  // No pin yet: the drop pins the group.
  expect(pinned.pinDropAction('group-live')).toBe('pin')
  // It has a pin the picker lists: the drop shows it.
  pinned.usePinnedStore.setState({ pinnedGroups: [filePin()] })
  expect(pinned.pinDropAction('group-live')).toBe('show')
  // Its pin is a toolbar's, with no card to show: no gesture.
  pinned.usePinnedStore.setState({
    pinnedGroups: [filePin({ toolbar: true, activeGroupId: 'group-live' })]
  })
  expect(pinned.pinDropAction('group-live')).toBeNull()
  // A server's group is never pinned from here, whatever pin shares its name
  // and folder: the zone must not promise a drop that pinGroupFromCurrent refuses.
  const serverGroup = resourceKey('group', 'vps', 'group')
  mocks.state.groups = [liveGroup({ id: serverGroup })]
  pinned.usePinnedStore.setState({ pinnedGroups: [filePin()] })
  expect(pinned.findPinOfGroup(serverGroup)?.id).toBe('file')
  expect(pinned.pinGroupFromCurrent(serverGroup)).toBeNull()
  expect(pinned.pinDropAction(serverGroup)).toBeNull()
})

// ── The pin's tab follows its group's name and folder ──

it("renames the saved pin's tab with the pin, by Re-sync, by the name sync and by Rename", () => {
  useLocalWorkspace()
  mocks.state.sessions = liveTabs()
  mocks.state.groups = [liveGroup()]
  const made = pinned.pinGroupFromCurrent('group-live')!
  const tabOf = (): { name: string; cwd: string } =>
    pinned.usePinnedStore.getState().pinnedGroups.find((p) => p.id === made.pinnedId)!.sessions[0]
  expect(tabOf()).toMatchObject({ name: 'Clave', cwd: '/repo/clave' })

  // Re-sync after the group was renamed and moved: the tab is still the group's.
  mocks.state.groups = [
    { ...mocks.state.groups[0], name: 'Clave app', cwd: '/repo/clave-app' } as SessionGroup
  ]
  pinned.resyncPinnedGroup('group-live')
  expect(pinned.usePinnedStore.getState().pinnedGroups[0]).toMatchObject({
    name: 'Clave app',
    cwd: '/repo/clave-app'
  })
  expect(tabOf()).toMatchObject({ name: 'Clave app', cwd: '/repo/clave-app' })

  // The sync that follows a rename of the live group, with no Re-sync.
  const prev = { groups: mocks.state.groups }
  mocks.state.groups = [{ ...mocks.state.groups[0], name: 'Clave desktop' } as SessionGroup]
  expect(mocks.subscribers.length).toBeGreaterThan(0)
  for (const notify of mocks.subscribers) notify({ groups: mocks.state.groups }, prev)
  expect(pinned.usePinnedStore.getState().pinnedGroups[0].name).toBe('Clave desktop')
  expect(tabOf().name).toBe('Clave desktop')

  // Rename on the pin's own card.
  pinned.usePinnedStore.getState().renamePinnedGroup(made.pinnedId, 'Clave tools')
  expect(tabOf()).toMatchObject({ name: 'Clave tools', cwd: '/repo/clave-app' })
})

it("leaves a file pin's sessions as its file names them, and a saved pin's other tabs alone", () => {
  mocks.state.sessions = liveTabs()
  mocks.state.groups = [liveGroup({ name: 'Renamed', cwd: '/repo/moved' })]
  const declared = [
    { ...pin().sessions[0], name: 'Clave', cwd: '/repo/clave' },
    { ...pin().sessions[1], name: 'Logs', cwd: '/repo/logs' }
  ]
  // A file pin: every session stays what the file says.
  pinned.usePinnedStore.setState({
    pinnedGroups: [filePin({ activeGroupId: 'group-live', sessions: declared })]
  })
  pinned.resyncPinnedGroup('group-live')
  expect(pinned.usePinnedStore.getState().pinnedGroups[0].name).toBe('Renamed')
  expect(pinned.usePinnedStore.getState().pinnedGroups[0].sessions).toEqual(declared)
  // A saved pin: the tab named after the group and in its folder follows, the other does not.
  pinned.usePinnedStore.setState({
    pinnedGroups: [savedPin({ activeGroupId: 'group-live', sessions: declared })]
  })
  pinned.resyncPinnedGroup('group-live')
  expect(pinned.usePinnedStore.getState().pinnedGroups[0].sessions).toMatchObject([
    { name: 'Renamed', cwd: '/repo/moved' },
    { name: 'Logs', cwd: '/repo/logs' }
  ])
})

it("keeps the pin's folder, and its tab's, when Re-sync meets a group that has none", () => {
  useLocalWorkspace()
  mocks.state.sessions = liveTabs()
  // A group an agent made: no folder. Its pin gets the workspace root.
  mocks.state.groups = [liveGroup({ cwd: null, prompt: null })]
  const made = pinned.pinGroupFromCurrent('group-live')!
  const pinOf = (): PinnedGroup =>
    pinned.usePinnedStore.getState().pinnedGroups.find((p) => p.id === made.pinnedId)!
  expect(pinOf()).toMatchObject({ cwd: '/repo', sessions: [{ name: 'Clave', cwd: '/repo' }] })

  // Renamed, a terminal changed, still no folder: Re-sync.
  mocks.state.groups = [
    {
      ...mocks.state.groups[0],
      name: 'Clave 2',
      terminals: [{ ...liveGroup().terminals[0], command: 'pnpm dev' }]
    } as SessionGroup
  ]
  pinned.resyncPinnedGroup('group-live')
  // The group says nothing about a folder: the pin keeps its own, and the tab
  // keeps a folder to open in.
  expect(pinOf()).toMatchObject({ name: 'Clave 2', cwd: '/repo' })
  expect(pinOf().sessions).toMatchObject([{ name: 'Clave 2', cwd: '/repo' }])
  expect(pinOf().terminals).toMatchObject([{ command: 'pnpm dev' }])
})

it('moves the saved pin and its tab when Re-sync meets a group that moved and kept its name', () => {
  useLocalWorkspace()
  mocks.state.sessions = liveTabs()
  mocks.state.groups = [liveGroup()]
  const made = pinned.pinGroupFromCurrent('group-live')!
  const pinOf = (): PinnedGroup =>
    pinned.usePinnedStore.getState().pinnedGroups.find((p) => p.id === made.pinnedId)!
  expect(pinOf()).toMatchObject({ name: 'Clave', cwd: '/repo/clave' })

  // Same name, another folder: the name alone must not make Re-sync a no-op.
  mocks.state.groups = [{ ...mocks.state.groups[0], cwd: '/repo/moved' } as SessionGroup]
  pinned.resyncPinnedGroup('group-live')
  expect(pinOf()).toMatchObject({ name: 'Clave', cwd: '/repo/moved' })
  expect(pinOf().sessions).toMatchObject([{ name: 'Clave', cwd: '/repo/moved' }])
})

it("draws a toolbar page on no row of the project's own workspace, and on the row everywhere else (PRDCT-6340)", () => {
  workspace.useWorkspaceStore.setState({
    activeWorkspaceId: 'ws-project',
    workspaces: [
      {
        id: 'ws-project',
        name: 'Acme',
        rootDir: '/work/acme',
        profileFile: null,
        createdAt: 1,
        key: 'tasks.acme'
      },
      {
        id: 'ws-other-key',
        name: 'Beta',
        rootDir: '/work/beta',
        profileFile: null,
        createdAt: 1,
        key: 'tasks.beta'
      },
      { id: 'ws-many', name: 'Many', rootDir: '/work', profileFile: null, createdAt: 1 }
    ],
    serverWorkspaces: {}
  })
  const pin = (workspaceId: string): PinnedGroup => ({
    id: `pin-${workspaceId}`,
    name: 'Acme',
    cwd: '/work/acme',
    color: null,
    sessions: [],
    terminals: [],
    pages: [
      {
        id: 'board',
        title: 'Board',
        folder: '/out/board',
        key: 'tasks/acme/board',
        source: 'addon:tasks',
        placement: 'toolbar'
      },
      { id: 'notes', title: 'Notes', folder: '/out/notes', key: 'tasks/acme/notes' }
    ],
    addons: [{ id: 'tasks', slug: 'acme', recordPath: '/work/acme', workspace: 'tasks.acme' }],
    createdAt: 0,
    activeGroupId: null,
    visible: true,
    workspaceId
  })
  const rowKeys = (workspaceId: string): string[] =>
    pinned.livePagesOf(pin(workspaceId)).map((p) => p.key)
  // The project's own workspace: the Board is on its toolbar, so not on the row.
  expect(rowKeys('ws-project')).toEqual(['tasks/acme/notes'])
  // Another key, or none (many projects in one workspace): both on the row.
  expect(rowKeys('ws-other-key')).toEqual(['tasks/acme/board', 'tasks/acme/notes'])
  expect(rowKeys('ws-many')).toEqual(['tasks/acme/board', 'tasks/acme/notes'])
})

it("writes a group's own pages back to its file, never an add-on's nor the server's key (PRDCT-6246)", async () => {
  useLocalWorkspace()
  const pg: PinnedGroup = {
    id: 'pin-pages',
    name: 'Acme',
    cwd: '/repo/acme',
    color: null,
    sessions: [],
    terminals: [],
    pages: [
      { id: 'board', title: 'Board', icon: 'bolt', build: 'make board', key: 'file/abc/board' },
      {
        id: 'tasks',
        title: 'Tasks',
        folder: '/repo/acme/out',
        key: 'tasks/acme/tasks',
        source: 'addon:tasks'
      }
    ],
    addons: [{ id: 'tasks', slug: 'acme', recordPath: '/repo/acme' }],
    createdAt: 0,
    activeGroupId: null,
    visible: true
  }
  pinned.usePinnedStore.setState({ pinnedGroups: [pg] })
  const writeClaveFile = vi.fn(async () => {})
  window.electronAPI = { ...window.electronAPI, writeClaveFile } as unknown as Window['electronAPI']
  await pinned.exportClaveFile(pg.id, '/repo/.clave', 'acme.clave', false)
  const written = (writeClaveFile.mock.calls[0] as unknown[])[1] as { pages?: unknown }
  expect(written.pages).toEqual([
    { id: 'board', title: 'Board', icon: 'bolt', build: 'make board' }
  ])
  expect(JSON.stringify(writeClaveFile.mock.calls[0])).not.toContain('addon:')
  // The live group's buttons carry every page the server named, with their server.
  expect(pinned.livePagesOf(pg).map((p) => [p.key, p.serverId, p.source])).toEqual([
    ['file/abc/board', 'local', undefined],
    ['tasks/acme/tasks', 'local', 'addon:tasks']
  ])
})

// ── A Mistral Vibe session, through every road a .clave session takes ──

const vibeSession = {
  name: 'Vibe',
  cwd: '/repo/project',
  claudeMode: false,
  antigravityMode: false,
  codexMode: false,
  vibeMode: true,
  dangerousMode: false
}

it('keeps a Mistral Vibe session of a .clave file through the import and the watcher’s reload', async () => {
  useLocalWorkspace()
  const read = window.electronAPI.readClaveFile as ReturnType<typeof vi.fn>
  read.mockImplementation(async () => ({
    type: 'single',
    name: 'Fresh',
    cwd: '/repo',
    color: null,
    sessions: [vibeSession],
    terminals: []
  }))
  const imported = await pinned.importClaveFile('/repo/vibe.clave', {
    autoLaunch: false,
    workspaceId: 'local-ws'
  })
  const pin = (): PinnedGroup =>
    pinned.usePinnedStore.getState().pinnedGroups.find((p) => p.id === imported!.pinnedId)!
  expect(pin().sessions[0]).toMatchObject({ vibeMode: true, claudeMode: false })

  // The file changes on disk; the watcher reads it again.
  let changed: ((filePath: string) => Promise<void>) | undefined
  window.electronAPI = {
    ...window.electronAPI,
    onClaveFileChanged: (cb: (filePath: string) => Promise<void>) => {
      changed = cb
      return () => {}
    }
  } as unknown as Window['electronAPI']
  read.mockImplementation(async () => ({
    type: 'single',
    name: 'Fresh',
    cwd: '/repo',
    color: null,
    sessions: [{ ...vibeSession, name: 'Vibe again' }],
    terminals: []
  }))
  pinned.initClaveFileWatchers()
  await changed!('/repo/vibe.clave')
  expect(pin().sessions[0]).toMatchObject({ name: 'Vibe again', vibeMode: true })
})

it('writes a Mistral Vibe session back to its .clave file', async () => {
  const writeClaveFile = vi.fn(async () => {})
  window.electronAPI = { ...window.electronAPI, writeClaveFile } as unknown as Window['electronAPI']
  pinned.usePinnedStore.setState({
    pinnedGroups: [{ ...pin(), workspaceId: null, filePath: null, sessions: [vibeSession] }]
  })
  await pinned.exportClaveFile('pin', '/repo/.clave', 'vibe.clave', false)
  const data = (writeClaveFile.mock.calls[0] as unknown[])[1] as {
    sessions: Record<string, unknown>[]
  }
  expect(data.sessions[0]).toMatchObject({ vibeMode: true, claudeMode: false })
})

it('writes a pinned Mistral Vibe session edited in the app back to the .clave file it came from', async () => {
  const writeClaveFile = vi.fn(async () => {})
  window.electronAPI = { ...window.electronAPI, writeClaveFile } as unknown as Window['electronAPI']
  pinned.usePinnedStore.setState({
    pinnedGroups: [
      { ...pin(), workspaceId: null, filePath: '/repo/vibe.clave', sessions: [vibeSession] }
    ]
  })
  pinned.usePinnedStore.getState().renamePinnedGroup('pin', 'Renamed')
  await vi.advanceTimersByTimeAsync(300)
  expect(writeClaveFile).toHaveBeenCalledTimes(1)
  const [file, data] = writeClaveFile.mock.calls[0] as unknown as [
    string,
    { sessions: Record<string, unknown>[] }
  ]
  expect(file).toBe('/repo/vibe.clave')
  expect(data.sessions[0]).toMatchObject({ vibeMode: true, claudeMode: false })
})

it('pins a group whose agent tab runs Mistral Vibe as a Vibe session, never a Claude one', () => {
  useLocalWorkspace()
  mocks.state.groups = [liveGroup({ sessionIds: ['plain', 'vibe'] })]
  // A Vibe tab as the app holds one: the Claude flag off, the Vibe flag on.
  mocks.state.sessions = [
    tab('plain', { name: '.antasphere' }),
    tab('vibe', { name: 'vibe', claudeMode: false, vibeMode: true })
  ]
  pinned.pinGroupFromCurrent('group-live')
  const [pg] = pinned.usePinnedStore.getState().pinnedGroups
  expect(pg.sessions[0]).toMatchObject({ vibeMode: true, claudeMode: false })
})

it('launches a pinned Mistral Vibe session as a Vibe tab, on this Mac and on a server', async () => {
  useLocalWorkspace()
  const spawn = window.electronAPI.spawnSession as ReturnType<typeof vi.fn>
  spawn.mockImplementation(async (cwd: string) => ({
    id: 's-vibe',
    cwd,
    folderName: 'project',
    alive: true
  }))
  pinned.usePinnedStore.setState({
    pinnedGroups: [
      {
        ...pin(),
        workspaceId: 'local-ws',
        filePath: '/repo/default.clave',
        rootDir: '/repo',
        sessions: [{ ...vibeSession, claudeMode: true }]
      }
    ]
  })
  await pinned.togglePinnedGroup('pin')
  expect(spawn.mock.calls[0][1]).toMatchObject({ vibeMode: true, claudeMode: false })
  expect(mocks.resolveAccount).not.toHaveBeenCalled()
  expect(mocks.state.addSession.mock.calls[0][0]).toMatchObject({
    vibeMode: true,
    claudeMode: false
  })

  // The same pin on a server goes through the launch road as a Vibe setup.
  workspace.useWorkspaceStore.setState({
    activeWorkspaceId: workspaceId,
    serverWorkspaces: {
      vps: [{ id: workspaceId, name: 'Server', rootDir: '/repo', profileFile: null, createdAt: 1 }]
    }
  })
  pinned.usePinnedStore.setState({ pinnedGroups: [{ ...pin(), sessions: [vibeSession] }] })
  await pinned.togglePinnedGroup('pin')
  expect(mocks.launch.mock.calls.at(-1)![0]).toMatchObject({
    setup: { kind: 'vibe', dangerousMode: false }
  })
})
