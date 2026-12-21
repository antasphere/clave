import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
/* The stores the dispatcher imports read localStorage and window as they load
   (the unit suite runs in node, with no DOM package), so both exist before the
   first import; the preload bridge is the one thing a test supplies. */
const globals = vi.hoisted(() => {
  const store = new Map<string, string>()
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
    key: () => null,
    get length() {
      return store.size
    }
  }
  const window = { localStorage, electronAPI: {} as Record<string, unknown> }
  Object.assign(globalThis, { localStorage, window })
  return { window }
})
import { useLaunchProfileStore } from '../store/launch-profile-store'
import type { LaunchProfile, LaunchProfilePreferences } from '../../../shared/agent-launch'
import { nestRefusalMessage } from '../../../shared/nest-tools'
import {
  HANDOVER_LAUNCH_UNREAD,
  HANDOVER_DIFFERENT_MACHINES,
  HANDOVER_WITH_ATTACH,
  HANDOVER_WITH_GROUP,
  HANDOVER_WITH_RESUME,
  HANDOVER_WITH_WORKSPACE,
  handoverRefusalMessage
} from '../../../shared/handover-tools'
import { ownerOf } from './fleet-identity'

/* The window road of clave_open_session: the renderer's own executor, the one
   a Mac with a saved server connection runs every open through (and the only
   one FileTree reaches). It is reached by no end-to-end spec (the per-tab
   endpoint serves the open in main unless a fleet server is saved), so the
   chat it picks is pinned here: the chat the launcher would open, the
   workspace's or global default's chat form, read from the Mac's own store. */

const switchAccount = vi.hoisted(() => ({
  restartSessionProcess: vi.fn(async (id: string) => ({ ok: id !== '', resumed: true })),
  resolveAccountRef: vi.fn(() => ({ id: 'default', label: 'Default' })),
  // The server's account an agent's ref resolves to on a server tab.
  resolveSessionAccountRef: vi.fn(() => ({ id: 'srv-two', label: 'Play' })),
  switchSessionAccount: vi.fn(async () => ({ ok: true, resumed: true }))
}))
vi.mock('./switch-account', () => ({
  restartSessionProcess: switchAccount.restartSessionProcess,
  resolveAccountRef: switchAccount.resolveAccountRef,
  claudeProfileSpawnFields: () => ({}),
  codexAccountSpawnFields: () => ({ codexAccountId: 'default', codexAccountLabel: 'Default' }),
  sessionAccountExhausted: () => false,
  accountProviderOf: (s: { claudeMode?: boolean; codexMode?: boolean }) =>
    s.claudeMode ? 'claude' : s.codexMode ? 'codex' : null,
  resolveSessionAccountRef: switchAccount.resolveSessionAccountRef,
  sessionAccountId: (s: { claudeProfileId?: string; codexAccountId?: string }, p: string) =>
    (p === 'codex' ? s.codexAccountId : s.claudeProfileId) ?? 'default',
  switchSessionAccount: switchAccount.switchSessionAccount
}))
vi.mock('./session-accounts', () => ({
  sessionOwnAccount: () => ({ id: 'default', label: 'Default', removed: false })
}))
/* clave_launch_options loads these on the call (the usage store polls on
   import): the window's input is recorded, the server settings never read. */
const launchInput = vi.hoisted(() => ({
  local: vi.fn(),
  server: vi.fn(),
  loadServerSettings: vi.fn(async () => undefined),
  serverSettingsFor: vi.fn(() => ({ status: 'ready' }))
}))
vi.mock('./launch-options-input', () => ({
  localLaunchOptionsInput: launchInput.local,
  serverLaunchOptionsInput: launchInput.server
}))
vi.mock('../store/server-settings-store', () => ({
  loadServerSettings: launchInput.loadServerSettings,
  serverSettingsFor: launchInput.serverSettingsFor
}))
import { openSessionProgrammatically, initMcpDispatcher, followOpener } from './mcp-dispatcher'
import { usePinnedStore } from '../store/pinned-store'
import { LOCAL_SERVER_ID, resourceKey } from '@clave/contract/fleet'
import { useProviderConnectionsStore } from '../store/provider-connections-store'

import { useWorkspaceStore } from '../store/workspace-store'
import { useSessionStore } from '../store/session-store'
import { useFleetStore } from '../store/fleet-store'
import { usePairingStore } from '../store/pairing-store'
import { useAccountPolicyStore } from '../store/account-policy-store'
import { DEFAULT_INTERACTION_MODE, HARNESSES } from '../../../shared/harness'
import { useLaunchSettingsStore } from '../store/launch-settings-store'
import { launchOptions, type LaunchOptionsInput } from '../../../shared/launch-options'
import { servesHarnessPool } from '../../../shared/provider-connection-pick'
import { providerConnection } from '../../../shared/provider-connection'
import type { ProviderConnectionView } from '@clave/contract/settings/connections'
const codex = (id: string, name: string, flags: string[] = []): LaunchProfile => ({
  id,
  name,
  family: 'codex' as const,
  command: ['codex', ...flags],
  additionalArgs: []
})
/** The preferences as the host lists them: the saved profiles and their
 *  chat forms, the built-in chat beside them. */
const preferences = (over: Partial<LaunchProfilePreferences>): LaunchProfilePreferences => ({
  version: 1,
  customProfiles: [
    codex('yolo', 'yolo codex', ['--yolo']),
    { ...codex('chat:codex:yolo', 'yolo codex (chat)', ['--yolo']), sourceProfileId: 'yolo' },
    { ...codex('codex-chat', 'Codex (chat)'), builtIn: true }
  ],
  globalDefaults: {},
  workspaceOverrides: {},
  ...over
})

let spawnSession: ReturnType<typeof vi.fn>
beforeEach(() => {
  spawnSession = vi.fn(async (cwd: string, options: Record<string, unknown>) => ({
    id: `tab-${spawnSession.mock.calls.length}`,
    cwd,
    folderName: 'repo',
    alive: true,
    launchProfileId: options.launchProfileId
  }))
  globals.window.electronAPI = {
    spawnSession,
    captureTabSpawn: vi.fn(),
    launchRememberedModel: vi.fn(async () => null)
  }
})
afterEach(() => {
  globals.window.electronAPI = {}
  useWorkspaceStore.setState({ workspaces: [], serverWorkspaces: {}, activeWorkspaceId: null })
  useSessionStore.setState({ sessions: [], groups: [] })
  usePinnedStore.setState({ pinnedGroups: [] })
  useLaunchProfileStore.setState({ preferences: preferences({}), loaded: true })
})

const spawned = (): Record<string, unknown> => spawnSession.mock.calls.at(-1)![1]

describe('clave_open_session on the window road', () => {
  it('opens a nested tab right after its caller, in the caller’s group, with no undo step (PRDCT-5484)', async () => {
    // At the top of the sidebar it would come out of the caller's group as a
    // row of its own each time the group folds.
    useSessionStore.setState({
      sessions: [
        { id: 'caller', cwd: '/repo', sessionType: 'local' } as never,
        { id: 'mate', cwd: '/repo', sessionType: 'local' } as never
      ],
      groups: [
        {
          id: 'g',
          name: 'Wave',
          sessionIds: ['caller', 'mate'],
          terminals: [],
          collapsed: false,
          cwd: null
        } as never
      ],
      displayOrder: ['g'],
      sidebarUndoStack: []
    })
    try {
      const nested = await openSessionProgrammatically({
        cwd: '/repo',
        mode: 'codex',
        callerSessionId: 'caller',
        attachToParent: true
      })
      expect(nested).toMatchObject({ sessionId: 'tab-1', groupId: 'g' })
      expect(useSessionStore.getState().groups[0].sessionIds).toEqual(['caller', 'tab-1', 'mate'])
      expect(useSessionStore.getState().displayOrder).toEqual(['g'])
      expect(useSessionStore.getState().sidebarUndoStack).toEqual([])
      // Opened apart, a tab keeps the first row of the sidebar.
      const apart = await openSessionProgrammatically({
        cwd: '/repo',
        mode: 'codex',
        callerSessionId: 'caller'
      })
      expect(apart).toMatchObject({ sessionId: 'tab-2', groupId: null })
      expect(useSessionStore.getState().displayOrder).toEqual(['tab-2', 'g'])
    } finally {
      useSessionStore.setState({ displayOrder: [], sidebarUndoStack: [] })
    }
  })
  it('uses a legacy background caller workspace on the fleet window road', async () => {
    useWorkspaceStore.setState({
      activeWorkspaceId: 'other',
      workspaces: [
        { id: 'home', name: 'Home', rootDir: '/home-project', profileFile: null, createdAt: 1 },
        { id: 'other', name: 'Other', rootDir: '/other', profileFile: null, createdAt: 1 }
      ]
    })
    useSessionStore.setState({ sessions: [{ id: 'caller', cwd: '/home-project/work' } as never] })
    try {
      await openSessionProgrammatically({
        cwd: '/outside',
        mode: 'codex',
        callerSessionId: 'caller'
      })
      expect(spawned()).toMatchObject({ workspaceId: 'home' })
    } finally {
      useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: null })
      useSessionStore.setState({ sessions: [] })
    }
  })

  // PRDCT-5166: the writing style an open names, handed to the spawn.
  it('hands the style to the spawn untouched, refuses it on a terminal, and says a refused start', async () => {
    await openSessionProgrammatically({ cwd: '/repo', mode: 'claude', style: 'brief' })
    expect(spawned()).toMatchObject({ writingStyle: 'brief' })
    await openSessionProgrammatically({ cwd: '/repo', mode: 'claude' })
    expect(spawned()).not.toHaveProperty('writingStyle')
    const before = spawnSession.mock.calls.length
    await expect(
      openSessionProgrammatically({ cwd: '/repo', mode: 'terminal', style: 'brief' })
    ).rejects.toThrow('The style argument applies to agent modes only (got mode "terminal")')
    expect(spawnSession.mock.calls.length).toBe(before)
    const reason = 'Unknown writing style "loud". This machine has: none, brief, quiet.'
    spawnSession.mockRejectedValueOnce({ _tag: 'SessionStartFailed', message: reason })
    await expect(
      openSessionProgrammatically({ cwd: '/repo', mode: 'claude', style: 'loud' })
    ).rejects.toThrow(new Error(reason))
  })

  // PRDCT-5166: the tab carries the style its spawn says it applied, which
  // is what this window's clave_list reads.
  it('puts the style the spawn applied on the tab, and none when it applied none', async () => {
    spawnSession.mockImplementationOnce(async (cwd: string) => ({
      id: 'styled',
      cwd,
      folderName: 'repo',
      alive: true,
      writingStyle: 'quiet'
    }))
    await openSessionProgrammatically({ cwd: '/repo', mode: 'claude', style: 'Quiet' })
    const tab = (id: string): Record<string, unknown> | undefined =>
      useSessionStore.getState().sessions.find((s) => s.id === id) as never
    expect(tab('styled')?.writingStyle).toBe('quiet')
    spawnSession.mockImplementationOnce(async (cwd: string) => ({
      id: 'plain',
      cwd,
      folderName: 'repo',
      alive: true
    }))
    await openSessionProgrammatically({ cwd: '/repo', mode: 'claude', style: 'none' })
    expect(tab('plain')?.writingStyle).toBeUndefined()
  })

  it("opens a chat on the global default's chat form, the one the launcher would open", async () => {
    useLaunchProfileStore.setState({
      preferences: preferences({ globalDefaults: { codex: 'yolo' } }),
      loaded: true
    })
    await openSessionProgrammatically({ cwd: '/repo', mode: 'codex', chat: true })
    expect(spawned()).toMatchObject({
      codexMode: true,
      dangerousMode: false,
      launchProfileId: 'chat:codex:yolo'
    })
  })
  it('opens the built-in chat when nothing is set, and an explicit chat profile wins', async () => {
    useLaunchProfileStore.setState({ preferences: preferences({}), loaded: true })
    await openSessionProgrammatically({ cwd: '/repo', mode: 'codex', chat: true })
    expect(spawned()).toMatchObject({ launchProfileId: 'codex-chat' })
    useLaunchProfileStore.setState({
      preferences: preferences({ globalDefaults: { codex: 'yolo' } }),
      loaded: true
    })
    await openSessionProgrammatically({
      cwd: '/repo',
      mode: 'codex',
      chat: true,
      profile: 'codex-chat',
      dangerous: true
    })
    expect(spawned()).toMatchObject({ launchProfileId: 'codex-chat', dangerousMode: true })
  })
  it('a past conversation reopened carries its id to the spawn, and only then (PRDCT-4236)', async () => {
    await openSessionProgrammatically({ cwd: '/repo', mode: 'claude', resumeSessionId: 'abc' })
    expect(spawned().resumeSessionId).toBe('abc')
    await openSessionProgrammatically({ cwd: '/repo', mode: 'claude' })
    expect(spawned()).not.toHaveProperty('resumeSessionId')
  })
  it('forwards the permission mode and the effort to the spawn; bypass is the flag (PRDCT-4236)', async () => {
    await openSessionProgrammatically({
      cwd: '/repo',
      mode: 'claude',
      permissionMode: 'acceptEdits',
      allowDangerous: true,
      effort: 'max'
    })
    expect(spawned()).toMatchObject({
      permissionMode: 'acceptEdits',
      allowDangerous: true,
      effort: 'max',
      dangerousMode: false
    })
    await openSessionProgrammatically({
      cwd: '/repo',
      mode: 'claude',
      dangerous: true,
      permissionMode: 'plan',
      effort: 'Bad Effort'
    })
    expect(spawned()).toMatchObject({ dangerousMode: true })
    expect(spawned()).not.toHaveProperty('permissionMode')
    expect(spawned()).not.toHaveProperty('effort')
  })
  it('opens a Mistral Vibe tab: a named policy kept, Claude’s words mapped, an unknown word asking, dangerous kept', async () => {
    await openSessionProgrammatically({
      cwd: '/repo',
      mode: 'vibe',
      permissionMode: 'smart-approve',
      effort: 'high'
    })
    expect(spawned()).toMatchObject({
      vibeMode: true,
      claudeMode: false,
      permissionMode: 'smart-approve',
      effort: 'high'
    })
    await openSessionProgrammatically({ cwd: '/repo', mode: 'vibe', permissionMode: 'acceptEdits' })
    expect(spawned()).toMatchObject({ vibeMode: true, permissionMode: 'accept-edits' })
    await openSessionProgrammatically({ cwd: '/repo', mode: 'vibe', permissionMode: 'plan' })
    expect(spawned()).toMatchObject({ vibeMode: true, permissionMode: 'ask' })
    await openSessionProgrammatically({
      cwd: '/repo',
      mode: 'vibe',
      dangerous: true,
      permissionMode: 'ask'
    })
    expect(spawned()).toMatchObject({ vibeMode: true, dangerousMode: true })
    expect(spawned()).not.toHaveProperty('permissionMode')
    expect(spawned()).not.toHaveProperty('permissionDefault')
  })
  it('refuses an account for a Mistral Vibe open: it has no pool', async () => {
    await expect(
      openSessionProgrammatically({ cwd: '/repo', mode: 'vibe', account: 'x' })
    ).rejects.toThrow()
  })
  it('hands an Antigravity open the mode it named', async () => {
    await openSessionProgrammatically({ cwd: '/repo', mode: 'antigravity', permissionMode: 'plan' })
    expect(spawned()).toMatchObject({ permissionMode: 'plan' })
  })
  it('refuses a terminal profile beside chat, and leaves a terminal open untouched by the chat rule', async () => {
    useLaunchProfileStore.setState({
      preferences: preferences({ globalDefaults: { codex: 'yolo' } }),
      loaded: true
    })
    await expect(
      openSessionProgrammatically({ cwd: '/repo', mode: 'codex', chat: true, profile: 'yolo' })
    ).rejects.toThrow(/drop profile/)
    await openSessionProgrammatically({ cwd: '/repo', mode: 'codex', profile: 'yolo' })
    expect(spawned()).toMatchObject({ launchProfileId: 'yolo', codexMode: true })
  })
})

const legacyCaller = (): void => {
  useWorkspaceStore.setState({
    activeWorkspaceId: 'other',
    workspaces: [
      { id: 'home', name: 'Home', rootDir: '/home-project', profileFile: null, createdAt: 1 },
      { id: 'other', name: 'Other', rootDir: '/other', profileFile: null, createdAt: 1 }
    ]
  })
  useSessionStore.setState({
    sessions: [{ id: 'caller', cwd: '/home-project/work' } as never],
    groups: [
      {
        id: 'g-home',
        name: 'Build',
        workspaceId: 'home',
        sessionIds: [],
        terminals: [],
        collapsed: false,
        cwd: null
      },
      {
        id: 'g-other',
        name: 'Build',
        workspaceId: 'other',
        sessionIds: [],
        terminals: [],
        collapsed: false,
        cwd: null
      }
    ]
  })
}
it('chooses the legacy caller group when group names match across workspaces', async () => {
  legacyCaller()
  await openSessionProgrammatically({
    cwd: '/outside',
    mode: 'codex',
    callerSessionId: 'caller',
    groupId: 'Build'
  })
  expect(useSessionStore.getState().groups.find((g) => g.id === 'g-home')?.sessionIds).toContain(
    'tab-1'
  )
  expect(spawned()).toMatchObject({ workspaceId: 'home' })
})
it('does not infer a local caller workspace from a server path', async () => {
  legacyCaller()
  const serverWs = resourceKey('workspace', 'server', 'same-path')
  useWorkspaceStore.setState({
    serverWorkspaces: {
      server: [
        {
          id: serverWs,
          name: 'Remote',
          rootDir: '/home-project/work',
          profileFile: null,
          createdAt: 1
        }
      ]
    }
  })
  await openSessionProgrammatically({ cwd: '/outside', mode: 'codex', callerSessionId: 'caller' })
  expect(spawned()).toMatchObject({ workspaceId: 'home' })
})
it('launches the legacy caller pinned group when pinned names match across workspaces', async () => {
  legacyCaller()
  usePinnedStore.setState({
    pinnedGroups: [
      {
        id: 'pin-home',
        name: 'Build',
        workspaceId: 'home',
        activeGroupId: 'g-home',
        visible: true
      } as never,
      {
        id: 'pin-other',
        name: 'Build',
        workspaceId: 'other',
        activeGroupId: 'g-other',
        visible: true
      } as never
    ]
  })
  let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
  const response = new Promise<{ result?: unknown; ok: boolean }>((resolve) => {
    globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
      receive = handler
      return () => {}
    }
    globals.window.electronAPI.mcpRespond = resolve
  })
  const unsubscribe = initMcpDispatcher()
  receive({
    requestId: 'pin',
    command: 'launchGroup',
    payload: { group: 'Build', callerSessionId: 'caller' }
  })
  expect(await response).toMatchObject({ ok: true, result: { pinnedId: 'pin-home' } })
  unsubscribe()
})

// PRDCT-4507: an open from ANY tab to ANY harness succeeds whole on the
// window road. The capture is the harness table's (`exchangeCapture`): a Pi
// or OpenCode end is not captured, and never fails an open whose tab exists.
describe('an open between harnesses the capture does not cover (PRDCT-4507)', () => {
  const callerOf = (fields: Record<string, unknown>): void =>
    useSessionStore.setState({
      sessions: [{ id: 'caller', cwd: '/repo', sessionType: 'local', ...fields } as never],
      groups: []
    })
  const listed = async (): Promise<Array<{ id: string; parentId?: string }>> => {
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const response = new Promise<{ result?: unknown; ok: boolean }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    const unsubscribe = initMcpDispatcher()
    receive({ requestId: 'list', command: 'list', payload: {} })
    const answer = (await response) as { result: { sessions: Array<{ id: string }> } }
    unsubscribe()
    return answer.result.sessions
  }
  for (const [caller, fields] of [
    ['an OpenCode chat', { opencodeMode: true }],
    ['a Pi chat', { piMode: true }],
    ['a Claude tab', { claudeMode: true }]
  ] as const)
    for (const mode of ['opencode', 'pi', 'claude'] as const)
      it(`${caller} opens a ${mode} tab: answered its id, its parent listed, captured only when both ends are`, async () => {
        callerOf(fields)
        const opened = (await openSessionProgrammatically({
          cwd: '/repo',
          mode,
          callerSessionId: 'caller'
        })) as { sessionId: string }
        expect(opened.sessionId).toBe('tab-1')
        expect(spawnSession).toHaveBeenCalledTimes(1)
        expect(spawned()).toMatchObject({ openedBy: 'caller' })
        const captured = mode === 'claude' && 'claudeMode' in fields
        expect(globals.window.electronAPI.captureTabSpawn).toHaveBeenCalledTimes(captured ? 1 : 0)
        expect((await listed()).find((s) => s.id === 'tab-1')).toMatchObject({
          parentId: 'caller'
        })
      })
})

/* The work tools on the window road (PRDCT-4123): a call the server does not
   serve reads its arguments as the server's road does, keeps this store's
   reach rule, and sends the change through the preload. The served road is
   pinned in served-work-tools.test.ts; this road had no test. */
describe('clave_set_work and clave_hand_over on the window road', () => {
  const work = {
    unit: 'lane-a',
    kind: 'lane',
    label: 'Pair the phone',
    role: 'lead',
    standing: 'current',
    joinedAt: 10,
    since: 10
  }
  let sessionsChangeWork: ReturnType<typeof vi.fn>
  /** One command as main sends it to this window, and the window's answer. */
  const dispatch = async (
    command: string,
    payload: Record<string, unknown>
  ): Promise<{ ok: boolean; result?: unknown; error?: string }> => {
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const response = new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    const unsubscribe = initMcpDispatcher()
    receive({ requestId: command, command, payload })
    try {
      return await response
    } finally {
      unsubscribe()
    }
  }
  beforeEach(() => {
    sessionsChangeWork = vi.fn(async () => ({ changed: [], renamed: [] }))
    globals.window.electronAPI.sessionsChangeWork = sessionsChangeWork
    // The caller leads lane A; a mate shares its group; a stranger shares
    // nothing with it: no parent link, no group.
    useSessionStore.setState({
      sessions: [
        { id: 'caller', name: 'Lead', sessionType: 'local', work } as never,
        { id: 'mate', name: 'Mate', sessionType: 'local' } as never,
        { id: 'stranger', name: 'Stranger', sessionType: 'local' } as never
      ],
      groups: [
        {
          id: 'g-lane',
          name: 'Lane A',
          sessionIds: ['caller', 'mate'],
          terminals: [],
          collapsed: false,
          cwd: null
        }
      ]
    })
  })

  it('assigns a tab the caller is not related to (PRDCT-4236)', async () => {
    const answer = await dispatch('setWork', {
      callerSessionId: 'caller',
      sessionId: 'stranger',
      role: 'verifier'
    })
    expect(answer.ok).toBe(true)
    expect(sessionsChangeWork).toHaveBeenCalledTimes(1)
    expect(sessionsChangeWork.mock.calls[0][0]).toBe('stranger')
  })

  it('refuses a work change with no tab identity, before any change', async () => {
    const answer = await dispatch('setWork', { sessionId: 'stranger', role: 'verifier' })
    expect(answer.ok).toBe(false)
    expect(answer.error).toMatch(/no tab identity/)
    expect(sessionsChangeWork).not.toHaveBeenCalled()
  })

  it("assigns a tab of the caller's group to the caller's own unit when none is named", async () => {
    const answer = await dispatch('setWork', {
      callerSessionId: 'caller',
      sessionId: 'mate',
      role: 'verifier'
    })
    expect(answer).toMatchObject({ ok: true, result: { sessionId: 'mate' } })
    expect(sessionsChangeWork).toHaveBeenCalledTimes(1)
    expect(sessionsChangeWork).toHaveBeenCalledWith('mate', {
      type: 'assign',
      work: { unit: 'lane-a', role: 'verifier' }
    })
  })

  it("offers the caller's role to a tab of its group", async () => {
    const answer = await dispatch('handOver', { callerSessionId: 'caller', to: 'mate' })
    expect(answer).toMatchObject({ ok: true, result: { sessionId: 'caller' } })
    expect(sessionsChangeWork).toHaveBeenCalledTimes(1)
    expect(sessionsChangeWork).toHaveBeenCalledWith('caller', { type: 'offer', to: 'mate' })
  })

  it("offers the caller's role to a tab it is not related to (PRDCT-4236, round 1 M24)", async () => {
    const answer = await dispatch('handOver', { callerSessionId: 'caller', to: 'stranger' })
    expect(answer).toMatchObject({ ok: true, result: { sessionId: 'caller' } })
    expect(sessionsChangeWork).toHaveBeenCalledWith('caller', { type: 'offer', to: 'stranger' })
  })

  it('refuses a hand over that both names a successor and accepts', async () => {
    const answer = await dispatch('handOver', {
      callerSessionId: 'caller',
      to: 'mate',
      accept: true
    })
    expect(answer.ok).toBe(false)
    expect(answer.error).toMatch(/exactly one of/)
    expect(sessionsChangeWork).not.toHaveBeenCalled()
  })
})

describe('clave_attach_session on the window road (PRDCT-4997)', () => {
  const srv = (id: string): string => resourceKey('session', 'srv-1', id)
  const lead = srv('lead')
  const old = srv('old')
  const helper = srv('helper')
  let sessionsNest: ReturnType<typeof vi.fn>
  let moveItems: ReturnType<typeof vi.fn>
  const dispatch = async (
    command: string,
    payload: Record<string, unknown>
  ): Promise<{ ok: boolean; result?: unknown; error?: string }> => {
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const response = new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    const unsubscribe = initMcpDispatcher()
    receive({ requestId: command, command, payload })
    try {
      return await response
    } finally {
      unsubscribe()
    }
  }
  beforeEach(() => {
    sessionsNest = vi.fn(async (id: string, under: string | null) => ({
      id,
      under,
      changed: true
    }))
    globals.window.electronAPI.sessionsNest = sessionsNest
    moveItems = vi.fn()
    // Three tabs of one Clave server, the helper nested under the old tab,
    // and a tab of this Mac.
    useSessionStore.setState({
      sessions: [
        { id: lead, name: 'Lead', sessionType: 'local' } as never,
        { id: old, name: 'Old', sessionType: 'local' } as never,
        { id: helper, name: 'Helper', sessionType: 'local', spawnedBy: old } as never,
        { id: 'mac-tab', name: 'Mac', sessionType: 'local' } as never
      ],
      groups: [],
      moveItems
    } as never)
  })

  it('nests a tab under another, then places it and its nested tabs after the parent', async () => {
    const answer = await dispatch('attachSession', {
      callerSessionId: lead,
      sessionId: old,
      to: 'mine'
    })
    expect(answer).toMatchObject({
      ok: true,
      result: { sessionId: old, nestedUnder: lead, changed: true }
    })
    expect(sessionsNest).toHaveBeenCalledExactlyOnceWith(old, lead)
    // Placed without an undo step: the undo is the person's, never an agent's.
    expect(moveItems).toHaveBeenCalledExactlyOnceWith([old, helper], lead, 'after', {
      undo: false
    })
  })

  it('takes a tab out with detach, and moves nothing', async () => {
    const answer = await dispatch('attachSession', {
      callerSessionId: lead,
      sessionId: helper,
      detach: true
    })
    expect(answer).toMatchObject({
      ok: true,
      result: { sessionId: helper, nestedUnder: null, changed: true }
    })
    expect(sessionsNest).toHaveBeenCalledExactlyOnceWith(helper, null)
    expect(moveItems).not.toHaveBeenCalled()
  })

  it('refuses two tabs of different machines before the server is asked', async () => {
    const answer = await dispatch('attachSession', {
      callerSessionId: lead,
      sessionId: 'mac-tab',
      to: lead
    })
    expect(answer.ok).toBe(false)
    expect(answer.error).toBe(
      'The two tabs are on different machines: a tab is nested under a tab of its own machine'
    )
    expect(sessionsNest).not.toHaveBeenCalled()
  })

  it('answers the server’s refusal in its words, and refuses a call with no tab', async () => {
    // The refusal crosses the bridge marked: the agent reads the sentence alone.
    sessionsNest.mockRejectedValueOnce(
      new Error(nestRefusalMessage('A tab cannot be nested under itself'))
    )
    const refused = await dispatch('attachSession', { callerSessionId: lead, to: 'mine' })
    expect(refused).toMatchObject({ ok: false, error: 'A tab cannot be nested under itself' })
    expect(moveItems).not.toHaveBeenCalled()
    // A call that was never answered is said as it came.
    sessionsNest.mockRejectedValueOnce(new Error("Clave's server did not answer."))
    const silent = await dispatch('attachSession', { callerSessionId: lead, to: 'mine' })
    expect(silent).toMatchObject({ ok: false, error: "Clave's server did not answer." })
    const anonymous = await dispatch('attachSession', { sessionId: old, to: lead })
    expect(anonymous.ok).toBe(false)
    expect(anonymous.error).toMatch(/no tab identity/)
  })

  it('a placement that fails never fails the tool', async () => {
    moveItems.mockImplementation(() => {
      throw new Error('the layout is gone')
    })
    const answer = await dispatch('attachSession', {
      callerSessionId: lead,
      sessionId: old,
      to: lead
    })
    expect(answer).toMatchObject({ ok: true, result: { nestedUnder: lead } })
  })

  it('lists where each tab is nested', async () => {
    const answer = (await dispatch('list', { callerSessionId: lead })) as {
      result: { sessions: { id: string; nestedUnder: string | null }[] }
    }
    const rows = answer.result.sessions
    expect(rows.find((s) => s.id === helper)?.nestedUnder).toBe(old)
    expect(rows.find((s) => s.id === old)?.nestedUnder).toBeNull()
  })

  // PRDCT-5179: an app attached to a server of its own answers clave_list on
  // this road; the projects a tab was read on are said here as the served
  // road says them, and a tab never read says none.
  // PRDCT-5399: a server tab's open limit report, read at every snapshot.
  it('lists the limit each tab’s CLI reported while no turn has served since, null for none', async () => {
    useSessionStore.setState({
      sessions: [
        {
          id: lead,
          name: 'Lead',
          sessionType: 'local',
          limitReported: { scope: 'shared', resetsAt: 5 }
        },
        { id: old, name: 'Old', sessionType: 'local', limitReported: null },
        { id: helper, name: 'Helper', sessionType: 'local' }
      ] as never
    })
    const answer = (await dispatch('list', { callerSessionId: lead })) as {
      result: { sessions: Array<{ id: string; limit?: unknown }> }
    }
    const rows = answer.result.sessions
    expect(rows.find((s) => s.id === lead)?.limit).toEqual({ scope: 'shared', resetsAt: 5 })
    expect(rows.find((s) => s.id === old)?.limit).toBeNull()
    expect(rows.find((s) => s.id === helper)?.limit).toBeNull()
  })

  it('lists the projects each tab was read on, with their shares', async () => {
    const file = '/w/.clave/workspaces/default.clave'
    const reading = (status: string, picks: Array<[string, number]>): unknown => ({
      status,
      picks: picks.map(([name, p]) => ({ file, name, p })),
      fits: 0.95,
      readAt: 1,
      model: 'jev-1.14.0',
      basis: `basis-${status}`
    })
    useSessionStore.setState({
      sessions: [
        {
          id: lead,
          name: 'Lead',
          sessionType: 'local',
          projects: reading('decided', [['Quill', 0.97]])
        },
        {
          id: old,
          name: 'Old',
          sessionType: 'local',
          projects: reading('undecided', [
            ['Lumen', 0.63],
            ['Atlas', 0.23]
          ])
        },
        { id: helper, name: 'Helper', sessionType: 'local', projects: reading('none', []) },
        { id: 'mac-tab', name: 'Mac', sessionType: 'local' }
      ] as never
    })
    const answer = (await dispatch('list', { callerSessionId: lead })) as {
      result: { sessions: Array<{ id: string; projects?: unknown }> }
    }
    const rows = answer.result.sessions
    expect(rows.find((s) => s.id === lead)?.projects).toEqual({
      status: 'decided',
      names: [{ name: 'Quill', share: 0.97 }]
    })
    expect(rows.find((s) => s.id === old)?.projects).toEqual({
      status: 'undecided',
      names: [
        { name: 'Lumen', share: 0.63 },
        { name: 'Atlas', share: 0.23 }
      ]
    })
    expect(rows.find((s) => s.id === helper)?.projects).toEqual({ status: 'none', names: [] })
    expect(rows.find((s) => s.id === 'mac-tab')).not.toHaveProperty('projects')
  })

  // PRDCT-5166: the style a tab was opened with, as the store carries its record's field.
  it('lists the writing style each tab was opened with, and no style key for a tab on none', async () => {
    useSessionStore.setState({
      sessions: [
        { id: lead, name: 'Lead', sessionType: 'local', writingStyle: 'quiet' } as never,
        { id: old, name: 'Old', sessionType: 'local' } as never
      ]
    })
    const answer = (await dispatch('list', { callerSessionId: lead })) as {
      result: { sessions: Record<string, unknown>[] }
    }
    const rows = answer.result.sessions
    expect(rows.find((s) => s.id === lead)?.style).toBe('quiet')
    expect(rows.find((s) => s.id === old)).not.toHaveProperty('style')
  })
})

/* A stopped tab, on the window's road (PRDCT-4193): clave_resume_session and
   resume: true on clave_send_to_session bring it back through the same
   restart the tab's Resume button makes, never silently; the reach rule keeps
   main's lineage across a window reload; a server tab's serving terminal is
   started on that server. */
describe('resume and reach on the window road (PRDCT-4193)', () => {
  const agent = (id: string, over: Record<string, unknown> = {}): never =>
    ({
      id,
      name: id,
      cwd: '/repo',
      sessionType: 'local',
      alive: true,
      claudeMode: true,
      ...over
    }) as never
  let sessionsWrite: ReturnType<typeof vi.fn>
  let fleetSnapshot: ReturnType<typeof vi.fn>
  /** One command through a freshly initialised dispatcher, after main's
   *  lineage (when given) has been read. */
  const dispatch = async (
    command: string,
    payload: Record<string, unknown>,
    lineage: Record<string, string> = {}
  ): Promise<{ ok: boolean; result?: unknown; error?: string }> => {
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const response = new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    globals.window.electronAPI.lineageParents = vi.fn(async () => lineage)
    const unsubscribe = initMcpDispatcher()
    await new Promise((r) => setTimeout(r, 0))
    receive({ requestId: command, command, payload })
    try {
      return await response
    } finally {
      unsubscribe()
    }
  }
  beforeEach(() => {
    switchAccount.restartSessionProcess.mockReset()
    // The restart marks the tab alive, as the real one does once the
    // process is back, so a delivery after it sees a live target.
    switchAccount.restartSessionProcess.mockImplementation(async (id: string) => {
      useSessionStore.setState((state) => ({
        sessions: state.sessions.map((s) => (s.id === id ? { ...s, alive: true } : s))
      }))
      return { ok: true, resumed: true } as const
    })
    sessionsWrite = vi.fn(async () => undefined)
    fleetSnapshot = vi.fn(async () => undefined)
    Object.assign(globals.window.electronAPI, {
      sessionsWrite,
      fleetSnapshot,
      sessionsList: vi.fn(async () =>
        useSessionStore.getState().sessions.map((s) => ({ id: s.id, transport: 'events' }))
      ),
      captureExchangeMessage: vi.fn()
    })
  })

  it('refuses to resume a running tab, before any restart', async () => {
    useSessionStore.setState({
      sessions: [agent('r-lead'), agent('r-child', { spawnedBy: 'r-lead' })]
    })
    const answer = await dispatch('resumeSession', {
      callerSessionId: 'r-lead',
      sessionId: 'r-child'
    })
    expect(answer).toMatchObject({
      ok: false,
      error: 'Session "r-child" is running; there is nothing to resume.'
    })
    expect(switchAccount.restartSessionProcess).not.toHaveBeenCalled()
  })

  it('resumes a stopped tab the caller opened, and answers what came back', async () => {
    useSessionStore.setState({
      sessions: [agent('r-lead'), agent('r-child', { spawnedBy: 'r-lead', alive: false })]
    })
    const answer = await dispatch('resumeSession', {
      callerSessionId: 'r-lead',
      sessionId: 'r-child'
    })
    expect(switchAccount.restartSessionProcess).toHaveBeenCalledWith('r-child', {
      onlyIfStopped: true
    })
    expect(answer).toMatchObject({ ok: true })
    expect(answer.result).toEqual({
      resumed: true,
      sessionId: 'r-child',
      name: 'r-child',
      mode: 'claude',
      alive: true,
      conversation: true
    })
    // A Mac tab: no server snapshot to read again.
    expect(fleetSnapshot).not.toHaveBeenCalled()
  })

  it('reads the server again after resuming a tab of a Clave server', async () => {
    const remote = resourceKey('session', 'srv', 'child')
    useSessionStore.setState({
      sessions: [agent('r-lead'), agent(remote, { spawnedBy: 'r-lead', alive: false })]
    })
    const answer = await dispatch('resumeSession', { callerSessionId: 'r-lead', sessionId: remote })
    expect(answer.ok).toBe(true)
    expect(switchAccount.restartSessionProcess).toHaveBeenCalledWith(remote, {
      onlyIfStopped: true
    })
    expect(fleetSnapshot).toHaveBeenCalledWith('srv')
  })

  it('resumes a tab the caller is not related to (PRDCT-4236)', async () => {
    useSessionStore.setState({ sessions: [agent('r-lead'), agent('r-other', { alive: false })] })
    const answer = await dispatch('resumeSession', {
      callerSessionId: 'r-lead',
      sessionId: 'r-other'
    })
    expect(answer).toMatchObject({ ok: true, result: { resumed: true, sessionId: 'r-other' } })
    expect(switchAccount.restartSessionProcess).toHaveBeenCalledWith('r-other', {
      onlyIfStopped: true
    })
  })

  it('refuses a resume with no tab identity, and restarts nothing', async () => {
    useSessionStore.setState({ sessions: [agent('r-lead'), agent('r-other', { alive: false })] })
    const answer = await dispatch('resumeSession', { sessionId: 'r-other' })
    expect(answer).toMatchObject({
      ok: false,
      error:
        'clave_resume_session must be called from inside a Clave agent tab — this request has no tab identity.'
    })
    expect(switchAccount.restartSessionProcess).not.toHaveBeenCalled()
  })

  it('refuses a message to an ended tab with the way to resume it, and never restarts it', async () => {
    useSessionStore.setState({
      sessions: [agent('s-lead'), agent('s-child', { spawnedBy: 's-lead', alive: false })]
    })
    const answer = await dispatch('sendToSession', {
      callerSessionId: 's-lead',
      sessionId: 's-child',
      message: 'hello'
    })
    expect(answer).toMatchObject({
      ok: false,
      error:
        'Session "s-child" has ended; resume it with clave_resume_session, or pass resume: true to resume it and deliver.'
    })
    expect(switchAccount.restartSessionProcess).not.toHaveBeenCalled()
    expect(sessionsWrite).not.toHaveBeenCalled()
  })

  it('with resume: true, resumes the ended tab first and then delivers', async () => {
    useSessionStore.setState({
      sessions: [agent('s-lead'), agent('s-child', { spawnedBy: 's-lead', alive: false })]
    })
    const answer = await dispatch('sendToSession', {
      callerSessionId: 's-lead',
      sessionId: 's-child',
      message: 'hello',
      resume: true
    })
    expect(answer).toMatchObject({ ok: true, result: { delivered: true, sessionId: 's-child' } })
    expect(switchAccount.restartSessionProcess).toHaveBeenCalledWith('s-child', {
      onlyIfStopped: true
    })
    expect(sessionsWrite).toHaveBeenCalledTimes(1)
    expect(sessionsWrite.mock.calls[0][0]).toBe('s-child')
    expect(sessionsWrite.mock.calls[0][1]).toMatchObject({ type: 'user_message' })
    expect(sessionsWrite.mock.calls[0][1].text).toContain('hello')
    expect(switchAccount.restartSessionProcess.mock.invocationCallOrder[0]).toBeLessThan(
      sessionsWrite.mock.invocationCallOrder[0]
    )
  })

  it('reaches a tab before and after a window reload, and never without a tab identity', async () => {
    // A reloaded window: no live messaging link, no spawnedBy or openedBy on
    // the child; only main's lineage knows who opened it. Since PRDCT-4236
    // the lineage no longer decides the reach: the send goes through either way.
    useSessionStore.setState({ sessions: [agent('l-lead'), agent('l-child')] })
    const before = await dispatch('sendToSession', {
      callerSessionId: 'l-lead',
      sessionId: 'l-child',
      message: 'status?'
    })
    expect(before).toMatchObject({ ok: true, result: { delivered: true, sessionId: 'l-child' } })
    const anonymous = await dispatch('sendToSession', { sessionId: 'l-child', message: 'status?' })
    expect(anonymous).toMatchObject({
      ok: false,
      error:
        'clave_send_to_session must be called from inside a Clave agent tab — this request has no tab identity.'
    })
    const after = await dispatch(
      'sendToSession',
      { callerSessionId: 'l-lead', sessionId: 'l-child', message: 'status?' },
      { 'l-child': 'l-lead' }
    )
    expect(after).toMatchObject({ ok: true, result: { delivered: true, sessionId: 'l-child' } })
  })

  it('reaches a tab through the opener on its record when the lineage has none', async () => {
    useSessionStore.setState({
      sessions: [agent('o-lead'), agent('o-child', { openedBy: 'o-lead' })]
    })
    const answer = await dispatch('sendToSession', {
      callerSessionId: 'o-lead',
      sessionId: 'o-child',
      message: 'status?'
    })
    expect(answer).toMatchObject({ ok: true, result: { delivered: true } })
  })

  it("starts a server tab's serving terminal on that server, not on the Mac", async () => {
    const remote = resourceKey('session', 'srv', 'viewed')
    const fleetStart = vi.fn(async (_server: string, cwd: string) => ({
      id: resourceKey('session', 'srv', 'serving'),
      cwd,
      folderName: 'repo',
      alive: true
    }))
    Object.assign(globals.window.electronAPI, { fleetStart, startSession: vi.fn() })
    useSessionStore.setState({ sessions: [agent(remote)] })
    const answer = await dispatch('setSessionView', {
      callerSessionId: remote,
      sessionId: remote,
      url: 'http://localhost:4000',
      command: 'npm run dev'
    })
    expect(answer.ok).toBe(true)
    expect(fleetStart).toHaveBeenCalledTimes(1)
    expect(fleetStart).toHaveBeenCalledWith(
      'srv',
      '/repo',
      expect.objectContaining({
        initialCommand: 'npm run dev',
        link: { kind: 'session-view', ownerId: remote }
      })
    )
    expect(spawnSession).not.toHaveBeenCalled()
  })

  it("keeps the ports a page names on the tab's view (PRDCT-4500)", async () => {
    const remote = resourceKey('session', 'srv', 'viewed')
    useSessionStore.setState({ sessions: [agent(remote)] })
    const answer = await dispatch('setSessionView', {
      callerSessionId: remote,
      sessionId: remote,
      url: 'http://localhost:4000',
      ports: [4001]
    })
    expect(answer.ok).toBe(true)
    expect(useSessionStore.getState().sessions.find((s) => s.id === remote)?.view).toMatchObject({
      url: 'http://localhost:4000',
      ports: [4001]
    })
  })
})

/* Round 1 of the lane's verifier: a stopped terminal asked to resume and
   deliver must be refused before any restart (C1), and the paired-workspace
   placement must reach the fleet open from the dispatcher (C6). */
describe('round 1: the window road refuses before resuming, and places by the pairing', () => {
  const dispatchOnce = async (
    command: string,
    payload: Record<string, unknown>
  ): Promise<{ ok: boolean; result?: unknown; error?: string }> => {
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const response = new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    globals.window.electronAPI.lineageParents = vi.fn(async () => ({}))
    const unsubscribe = initMcpDispatcher()
    await new Promise((r) => setTimeout(r, 0))
    receive({ requestId: command, command, payload })
    try {
      return await response
    } finally {
      unsubscribe()
    }
  }
  beforeEach(() => {
    switchAccount.restartSessionProcess.mockReset()
    switchAccount.restartSessionProcess.mockImplementation(async () => ({
      ok: true,
      resumed: true
    }))
    Object.assign(globals.window.electronAPI, {
      sessionsWrite: vi.fn(async () => undefined),
      sessionsList: vi.fn(async () => []),
      captureExchangeMessage: vi.fn(),
      fleetSnapshot: vi.fn(async () => undefined)
    })
  })

  it('refuses a stopped plain terminal with resume: true, restarting nothing (C1)', async () => {
    useSessionStore.setState({
      sessions: [
        {
          id: 'c1-lead',
          name: 'Lead',
          cwd: '/r',
          sessionType: 'local',
          alive: true,
          claudeMode: true
        },
        {
          id: 'c1-term',
          name: 'Dev server',
          cwd: '/r',
          sessionType: 'local',
          alive: false,
          claudeMode: false,
          spawnedBy: 'c1-lead'
        }
      ] as never
    })
    const answer = await dispatchOnce('sendToSession', {
      callerSessionId: 'c1-lead',
      sessionId: 'c1-term',
      message: 'npm run dev',
      resume: true
    })
    expect(answer.ok).toBe(false)
    expect(answer.error).toContain('Refusing to send to a plain terminal')
    expect(switchAccount.restartSessionProcess).not.toHaveBeenCalled()
  })

  it('refuses a stopped claude agents menu with resume: true, restarting nothing (round 2, R05)', async () => {
    useSessionStore.setState({
      sessions: [
        {
          id: 'r5-lead',
          name: 'Lead',
          cwd: '/r',
          sessionType: 'local',
          alive: true,
          claudeMode: true
        },
        {
          id: 'r5-menu',
          name: 'Agents',
          cwd: '/r',
          sessionType: 'local',
          alive: false,
          claudeMode: true,
          claudeAgentsMode: true,
          spawnedBy: 'r5-lead'
        }
      ] as never
    })
    const answer = await dispatchOnce('sendToSession', {
      callerSessionId: 'r5-lead',
      sessionId: 'r5-menu',
      message: 'pick one',
      resume: true
    })
    expect(answer.ok).toBe(false)
    expect(answer.error).toContain('Refusing to send to a `claude agents` tab')
    expect(switchAccount.restartSessionProcess).not.toHaveBeenCalled()
  })

  it('reads a chat, on this Mac or on a server, as lines of its history (PRDCT-4199)', async () => {
    const remote = resourceKey('session', 'srv', 'chat')
    useSessionStore.setState({
      sessions: [
        {
          id: 'rd-lead',
          name: 'Lead',
          cwd: '/r',
          sessionType: 'local',
          alive: true,
          claudeMode: true
        },
        {
          id: remote,
          name: 'Server chat',
          cwd: '/srv/r',
          sessionType: 'local',
          alive: true,
          claudeMode: true,
          agentState: 'idle',
          spawnedBy: 'rd-lead'
        }
      ] as never
    })
    const sessionsHistory = vi.fn(async () => ({
      items: [
        { event: { type: 'user_message', text: 'hello server' }, at: 1 },
        // A streamed answer, one event per delta (PRDCT-4666).
        { event: { type: 'assistant_text', delta: 'stub heard: ', final: false }, at: 2 },
        { event: { type: 'assistant_text', delta: 'hello server', final: true }, at: 3 },
        // PRDCT-5166: a later answer that ends on a status card, then the person's reply.
        {
          event: {
            type: 'assistant_text',
            delta: 'Done.\n\n```clave-status\ndoing: the greeting\nnext: nothing\n```',
            final: true
          },
          at: 4
        },
        { event: { type: 'user_message', text: 'thanks' }, at: 5 }
      ],
      before: null
    }))
    Object.assign(globals.window.electronAPI, {
      sessionsList: vi.fn(async () => [{ id: remote, transport: 'events' }]),
      sessionsHistory,
      fleetScreen: vi.fn(async () => {
        throw new Error('no terminal screen')
      })
    })
    const answer = await dispatchOnce('readSession', {
      callerSessionId: 'rd-lead',
      sessionId: remote,
      lines: 50
    })
    expect(answer.ok).toBe(true)
    expect(answer.result).toMatchObject({
      sessionId: remote,
      name: 'Server chat',
      mode: 'claude',
      alive: true,
      agentState: 'idle',
      lines: 6,
      text: 'You: hello server\nAgent: stub heard: hello server\nAgent: Done.\n  Doing: the greeting\n  Next: nothing\nYou: thanks',
      status: {
        doing: 'the greeting',
        where: null,
        decide: [],
        next: null,
        needsYou: false,
        answered: true
      }
    })
    // The raw events stay out of an agent's context (PRDCT-4666).
    expect(answer.result).not.toHaveProperty('history')
    expect(sessionsHistory).toHaveBeenCalledWith(remote, undefined, 200)
  })

  it('names the reachable tab when a Mac tab and a server tab share a name (round 3, C4)', async () => {
    const remote = resourceKey('session', 'srv', 'lane-a')
    useSessionStore.setState({
      sessions: [
        {
          id: 'c4-lead',
          name: 'Lead',
          cwd: '/r',
          sessionType: 'local',
          alive: true,
          claudeMode: true
        },
        // The Mac's own "Lane A", unrelated to the caller, listed first.
        {
          id: 'c4-local',
          name: 'Lane A',
          cwd: '/r',
          sessionType: 'local',
          alive: true,
          claudeMode: true
        },
        {
          id: remote,
          name: 'Lane A',
          cwd: '/srv/r',
          sessionType: 'local',
          alive: true,
          claudeMode: true,
          spawnedBy: 'c4-lead'
        }
      ] as never
    })
    Object.assign(globals.window.electronAPI, {
      sessionsList: vi.fn(async () => [{ id: remote, transport: 'events' }]),
      sessionsWrite: vi.fn(async () => undefined)
    })
    const answer = await dispatchOnce('sendToSession', {
      callerSessionId: 'c4-lead',
      sessionId: 'Lane A',
      message: 'hello'
    })
    expect(answer.ok).toBe(true)
    expect(answer.result).toMatchObject({ sessionId: remote, delivered: true })
  })

  it('opens a server tab in the server workspace paired with the caller’s (C6)', async () => {
    const paired = resourceKey('workspace', 'srv', 'ws-raw')
    useWorkspaceStore.setState({
      activeWorkspaceId: 'ws-local',
      workspaces: [
        { id: 'ws-local', name: 'Local', rootDir: '/local', profileFile: null, createdAt: 1 }
      ],
      serverWorkspaces: {
        srv: [{ id: paired, name: 'Studio', rootDir: '/srv/repo', profileFile: null, createdAt: 1 }]
      }
    })
    useSessionStore.setState({
      sessions: [
        {
          id: 'c6-lead',
          cwd: '/local/x',
          sessionType: 'local',
          alive: true,
          workspaceId: 'ws-local'
        }
      ] as never
    })
    useFleetStore.setState({
      connections: [{ id: 'srv', name: 'Studio Mac', url: 'http://srv', enabled: true }] as never,
      statuses: { srv: { serverId: 'srv', state: 'connected' } } as never
    })
    usePairingStore.setState({
      servers: { srv: { combine: true, pairs: { 'ws-raw': 'ws-local' }, declined: [] } }
    } as never)
    const fleetStart = vi.fn(async (serverId: string, cwd: string) => ({
      id: resourceKey('session', serverId, 'new'),
      cwd,
      folderName: 'elsewhere',
      alive: true,
      claudeSessionId: null,
      piSessionId: null
    }))
    Object.assign(globals.window.electronAPI, {
      fleetStart,
      resizeSession: vi.fn(),
      setSessionDisplayName: vi.fn(async () => undefined)
    })
    try {
      // The directory is under no root of the server: only the pairing places it.
      const result = (await openSessionProgrammatically({
        cwd: '/srv/elsewhere',
        server: 'srv',
        mode: 'terminal',
        command: 'ls',
        callerSessionId: 'c6-lead'
      })) as { workspaceId: string | null }
      expect(fleetStart).toHaveBeenCalledWith(
        'srv',
        '/srv/elsewhere',
        expect.objectContaining({ workspaceId: paired })
      )
      expect(result.workspaceId).toBe(paired)
    } finally {
      usePairingStore.setState({ servers: {} } as never)
      useFleetStore.setState({ connections: [], statuses: {} } as never)
    }
  })
})

// Lane C of the harness wave (PRDCT-4496): Pi and OpenCode on this Mac's stored connections
describe('the account of a window-road Pi or OpenCode open', () => {
  const stored = (id: string, company: string, label: string, hasKey = true): unknown => ({
    id,
    label,
    company,
    pool: company,
    kind: 'key',
    endpoints: [{ wireFormat: 'openai-chat', baseUrl: 'https://e2e-made-up.example/v1' }],
    needsKey: true,
    hasKey,
    keySetAt: null,
    createdAt: 0
  })
  it('runs on this Mac\'s stored connection named by id, label or "any", and refuses an unknown one with the list', async () => {
    globals.window.electronAPI.fleetProviderConnections = vi.fn(async () => [
      stored('c-ds', 'deepseek', 'No key yet', false),
      stored('c-kimi', 'moonshot', 'Kimi work')
    ])
    useProviderConnectionsStore.setState({ byMachine: {} })
    await openSessionProgrammatically({ cwd: '/repo', mode: 'pi', account: 'c-kimi' })
    expect(globals.window.electronAPI.fleetProviderConnections).toHaveBeenCalledWith(
      LOCAL_SERVER_ID
    )
    expect(spawned()).toMatchObject({
      piMode: true,
      connectionId: 'c-kimi',
      connectionLabel: 'Kimi work'
    })
    await openSessionProgrammatically({ cwd: '/repo', mode: 'opencode', account: 'kimi work' })
    expect(spawned()).toMatchObject({ opencodeMode: true, connectionId: 'c-kimi' })
    // PRDCT-4496: an agent's model reaches the OpenCode tab on the window's
    // road; main puts it under the connection's provider (`opencodeModelRef`).
    await openSessionProgrammatically({
      cwd: '/repo',
      mode: 'opencode',
      account: 'kimi work',
      model: 'k-first'
    })
    expect(spawned()).toMatchObject({
      opencodeMode: true,
      connectionId: 'c-kimi',
      model: 'k-first'
    })
    await openSessionProgrammatically({ cwd: '/repo', mode: 'pi', account: 'any' })
    expect(spawned()).toMatchObject({ connectionId: 'c-kimi' })
    // The window's tab names the connection it runs on.
    expect(
      useSessionStore
        .getState()
        .sessions.find((s) => s.id === `tab-${spawnSession.mock.calls.length}`)
    ).toMatchObject({ connectionId: 'c-kimi', connectionLabel: 'Kimi work' })
    await openSessionProgrammatically({ cwd: '/repo', mode: 'pi' })
    expect(spawned()).not.toHaveProperty('connectionId')
    const before = spawnSession.mock.calls.length
    await expect(
      openSessionProgrammatically({ cwd: '/repo', mode: 'pi', account: 'Nobody' })
    ).rejects.toThrow(
      'Unknown Pi connection "Nobody". Available: "Kimi work" (c-kimi), "No key yet" (c-ds)'
    )
    useProviderConnectionsStore.setState({
      byMachine: { [LOCAL_SERVER_ID]: { connections: [], loading: false, error: null } }
    })
    await expect(
      openSessionProgrammatically({ cwd: '/repo', mode: 'pi', account: 'any' })
    ).rejects.toThrow('No stored connection serves Pi yet: add one in Settings → Connections.')
    // A harness with no pool: the sentence every other road says.
    await expect(
      openSessionProgrammatically({ cwd: '/repo', mode: 'antigravity', account: 'x' })
    ).rejects.toThrow(
      'The account argument applies to harnesses with a connection pool (Claude Code, Codex, Pi, OpenCode); Antigravity runs on the login inside the harness.'
    )
    expect(spawnSession.mock.calls.length).toBe(before)
  })
})

describe('the account of a window-road open', () => {
  // PRDCT-6183: the open's workspace goes to the pick, which takes the
  // Claude account that workspace names when the open names none.
  it("is asked in the open's workspace", async () => {
    useWorkspaceStore.setState({
      activeWorkspaceId: 'acme',
      workspaces: [
        { id: 'acme', name: 'Client A', rootDir: '/acme', profileFile: null, createdAt: 1 }
      ]
    })
    try {
      switchAccount.resolveAccountRef.mockClear()
      await openSessionProgrammatically({ cwd: '/acme/repo', mode: 'claude', workspace: 'acme' })
      expect(switchAccount.resolveAccountRef).toHaveBeenLastCalledWith(
        'claude',
        undefined,
        undefined,
        'acme'
      )
    } finally {
      useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: null })
    }
  })
  it('is judged for the model the tab will run (PRDCT-4253)', async () => {
    switchAccount.resolveAccountRef.mockClear()
    await openSessionProgrammatically({ cwd: '/repo', mode: 'claude', model: 'claude-fable-5-1' })
    // The fourth is the open's workspace (PRDCT-6183): none here.
    expect(switchAccount.resolveAccountRef).toHaveBeenLastCalledWith(
      'claude',
      undefined,
      'claude-fable-5-1',
      undefined
    )
    await openSessionProgrammatically({ cwd: '/repo', mode: 'claude', account: 'Work' })
    expect(switchAccount.resolveAccountRef).toHaveBeenLastCalledWith(
      'claude',
      'Work',
      undefined,
      undefined
    )
    await openSessionProgrammatically({ cwd: '/repo', mode: 'codex', model: 'gpt-5.3-codex-spark' })
    expect(switchAccount.resolveAccountRef).toHaveBeenLastCalledWith(
      'codex',
      undefined,
      'gpt-5.3-codex-spark'
    )
  })
  it('with no model named, is judged for the chat model main will start it on', async () => {
    // Main starts a chat that names no model on the one last picked in a chat
    // composer of its adapter (`pty-manager.ts`); the account must be judged
    // for that one, or a spent Fable week lands a Fable tab on it.
    globals.window.electronAPI.launchRememberedModel = vi.fn(
      async (adapterId: string) =>
        ({ 'claude-chat': 'claude-fable-5-1', 'codex-chat': 'gpt-5.5' })[adapterId] ?? null
    )
    const base = preferences({})
    useLaunchProfileStore.setState({
      preferences: {
        ...base,
        customProfiles: [
          ...base.customProfiles,
          {
            id: 'claude-chat',
            name: 'Claude (chat)',
            family: 'claude',
            command: ['claude'],
            additionalArgs: [],
            builtIn: true
          }
        ]
      },
      loaded: true
    })
    switchAccount.resolveAccountRef.mockClear()
    await openSessionProgrammatically({ cwd: '/repo', mode: 'claude', chat: true })
    expect(switchAccount.resolveAccountRef).toHaveBeenLastCalledWith(
      'claude',
      undefined,
      'claude-fable-5-1',
      undefined
    )
    expect(spawned().model).toBeUndefined()
    await openSessionProgrammatically({ cwd: '/repo', mode: 'codex', chat: true })
    expect(switchAccount.resolveAccountRef).toHaveBeenLastCalledWith('codex', undefined, 'gpt-5.5')
    // A named model wins; a resumed conversation keeps its own, unknown here.
    await openSessionProgrammatically({
      cwd: '/repo',
      mode: 'claude',
      chat: true,
      model: 'claude-opus-5-5'
    })
    expect(switchAccount.resolveAccountRef).toHaveBeenLastCalledWith(
      'claude',
      undefined,
      'claude-opus-5-5',
      undefined
    )
    await openSessionProgrammatically({
      cwd: '/repo',
      mode: 'claude',
      chat: true,
      resumeSessionId: '11111111-1111-4111-8111-111111111111'
    })
    expect(switchAccount.resolveAccountRef).toHaveBeenLastCalledWith(
      'claude',
      undefined,
      undefined,
      undefined
    )
  })
})

/* clave_switch_account on a tab of another server (PRDCT-4328): the account
   is resolved in the SERVER's list (the seam, `resolveSessionAccountRef`),
   and the tab gets the same consent as one on this Mac: its pin refuses the
   move, propose mode proposes it, automatic mode makes it. */
describe('an agent switches the account of a server tab', () => {
  const SERVER_TAB = resourceKey('session', 'srv-b', 'abc')
  const dispatch = async (
    payload: Record<string, unknown>
  ): Promise<{ ok: boolean; result?: unknown; error?: string }> => {
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const response = new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    const unsubscribe = initMcpDispatcher()
    receive({ requestId: 'switch', command: 'switchAccount', payload })
    try {
      return await response
    } finally {
      unsubscribe()
    }
  }
  const tab = (over: Record<string, unknown> = {}): void =>
    useSessionStore.setState({
      sessions: [
        {
          id: SERVER_TAB,
          name: 'Served',
          sessionType: 'local',
          claudeMode: true,
          alive: true,
          claudeProfileId: 'srv-one',
          ...over
        } as never
      ]
    })
  beforeEach(() => {
    switchAccount.resolveSessionAccountRef.mockClear()
    switchAccount.switchSessionAccount.mockClear()
    switchAccount.resolveAccountRef.mockClear()
  })

  it('"any" resolves in the server’s list, and automatic mode moves the tab there', async () => {
    tab({ accountSwitchMode: 'automatic' })
    const answer = await dispatch({ sessionId: SERVER_TAB, account: 'any' })
    expect(answer).toMatchObject({
      ok: true,
      result: { switched: true, account: { id: 'srv-two', label: 'Play' } }
    })
    expect(switchAccount.resolveSessionAccountRef).toHaveBeenCalledWith(
      expect.objectContaining({ id: SERVER_TAB }),
      'claude',
      'any'
    )
    expect(switchAccount.resolveAccountRef).not.toHaveBeenCalled()
    expect(switchAccount.switchSessionAccount).toHaveBeenCalledWith(SERVER_TAB, 'srv-two')
  })

  it('a pinned server tab is refused, with the words a tab on this Mac gets', async () => {
    tab({ accountPinned: true, accountSwitchMode: 'automatic' })
    const answer = await dispatch({ sessionId: SERVER_TAB, account: 'Play' })
    expect(answer.ok).toBe(false)
    expect(answer.error).toMatch(/pinned to its account/)
    expect(switchAccount.switchSessionAccount).not.toHaveBeenCalled()
  })

  it('in propose mode the move is proposed in the tab, not made', async () => {
    tab({ accountSwitchMode: 'propose' })
    const answer = await dispatch({ sessionId: SERVER_TAB, account: 'Play' })
    expect(answer).toMatchObject({ ok: true, result: { proposed: true, switched: false } })
    expect(switchAccount.switchSessionAccount).not.toHaveBeenCalled()
    expect(
      useSessionStore.getState().sessions.find((s) => s.id === SERVER_TAB)?.accountProposal
    ).toMatchObject({ rungs: [{ kind: 'account', accountId: 'srv-two', label: 'Play' }] })
  })
})

/* PRDCT-6183, verifier F1 and F4: an agent's clave_switch_account on a tab of
   a workspace of this Mac naming a Claude account: `any` is that account, so
   a tab already on it stays and the answer says why; a label still moves it. */
describe('an agent switches the account of a tab of a workspace naming one', () => {
  const dispatch = async (
    payload: Record<string, unknown>
  ): Promise<{ ok: boolean; result?: unknown; error?: string }> => {
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const response = new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    const unsubscribe = initMcpDispatcher()
    receive({ requestId: 'switch', command: 'switchAccount', payload })
    try {
      return await response
    } finally {
      unsubscribe()
    }
  }
  beforeEach(() => {
    switchAccount.resolveSessionAccountRef.mockReset()
    switchAccount.switchSessionAccount.mockClear()
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: 'acme',
          name: 'Client A',
          rootDir: '/acme',
          profileFile: null,
          createdAt: 1,
          claudeAccount: 'Build login'
        }
      ]
    })
    useSessionStore.setState({
      sessions: [
        {
          id: 'tab-acme',
          name: 'Agent',
          sessionType: 'local',
          claudeMode: true,
          alive: true,
          workspaceId: 'acme',
          accountSwitchMode: 'automatic',
          claudeProfileId: 'acc-build'
        } as never
      ]
    })
  })
  afterEach(() => {
    useWorkspaceStore.setState({ workspaces: [] })
    useSessionStore.setState({ sessions: [] })
    switchAccount.resolveSessionAccountRef.mockReset()
    switchAccount.resolveSessionAccountRef.mockImplementation(() => ({
      id: 'srv-two',
      label: 'Play'
    }))
  })

  it('"any" stays on the workspace\'s account, and says why', async () => {
    switchAccount.resolveSessionAccountRef.mockReturnValue({
      id: 'acc-build',
      label: 'Build login'
    })
    const answer = await dispatch({ sessionId: 'tab-acme', account: 'any' })
    expect(answer).toMatchObject({
      ok: true,
      result: {
        sessionId: 'tab-acme',
        account: { id: 'acc-build', label: 'Build login' },
        resumed: false,
        switched: false,
        proposed: false,
        reason:
          'The workspace "Client A" names the Claude account "Build login": "any" stays on it. Name another account to move this tab.'
      }
    })
    expect(switchAccount.switchSessionAccount).not.toHaveBeenCalled()
  })

  it('"any" on a server tab of a server workspace naming its account stays too', async () => {
    const remote = resourceKey('workspace', 'srv', 'acme')
    const tab = resourceKey('session', 'srv', 'tab-1')
    useWorkspaceStore.setState({
      serverWorkspaces: {
        srv: [
          {
            id: remote,
            name: 'Client A',
            rootDir: '/acme',
            profileFile: null,
            createdAt: 1,
            claudeAccount: 'Spare login'
          }
        ]
      }
    })
    useSessionStore.setState({
      sessions: [
        {
          id: tab,
          name: 'Agent',
          sessionType: 'local',
          claudeMode: true,
          alive: true,
          workspaceId: remote,
          accountSwitchMode: 'automatic',
          claudeProfileId: 'srv-spare'
        } as never
      ]
    })
    // The server's own account of that label, as resolveSessionAccountRef finds it.
    switchAccount.resolveSessionAccountRef.mockReturnValue({
      id: 'srv-spare',
      label: 'Spare login'
    })
    try {
      const answer = await dispatch({ sessionId: tab, account: 'any' })
      expect(answer).toMatchObject({
        ok: true,
        result: {
          account: { id: 'srv-spare' },
          switched: false,
          reason:
            'The workspace "Client A" names the Claude account "Spare login": "any" stays on it. Name another account to move this tab.'
        }
      })
      expect(switchAccount.switchSessionAccount).not.toHaveBeenCalled()
    } finally {
      useWorkspaceStore.setState({ serverWorkspaces: {} })
    }
  })

  it('an explicit label still moves it', async () => {
    switchAccount.resolveSessionAccountRef.mockReturnValue({ id: 'acc-2', label: 'Second' })
    const answer = await dispatch({ sessionId: 'tab-acme', account: 'Second' })
    expect(answer).toMatchObject({ ok: true, result: { switched: true, account: { id: 'acc-2' } } })
    expect(switchAccount.switchSessionAccount).toHaveBeenCalledWith('tab-acme', 'acc-2')
  })
})

/* An open whose tab exists never answers an error (PRDCT-4507): on the window
   road, a step after the spawn that fails (the tab entered in the store, its
   name, its group; on a server, the name, the snapshot, the group, the size)
   leaves the answer the tab's id and one sentence, never a thrown call. */
describe('an open whose tab exists never answers an error on the window road (PRDCT-4507)', () => {
  const failing = (): never => {
    throw new Error('made-up failure')
  }
  const actions = (() => {
    const s = useSessionStore.getState()
    return { addSession: s.addSession, renameSession: s.renameSession, moveItems: s.moveItems }
  })()
  beforeEach(() => {
    globals.window.electronAPI.setSessionDisplayName = vi.fn(async () => undefined)
    useSessionStore.setState({
      sessions: [],
      groups: [
        {
          id: 'g1',
          name: 'Build',
          sessionIds: [],
          terminals: [],
          collapsed: false,
          cwd: null
        } as never
      ]
    })
  })
  afterEach(() => useSessionStore.setState(actions))

  it.each([
    ['addSession', 'The tab started but was not placed in the sidebar: made-up failure'],
    ['renameSession', 'The tab started but was not renamed: made-up failure'],
    ['moveItems', 'The tab started but was not placed in its group: made-up failure']
  ] as const)('this Mac: a failed %s answers the id and one sentence', async (action, sentence) => {
    useSessionStore.setState({ [action]: failing } as never)
    const answer = (await openSessionProgrammatically({
      cwd: '/repo',
      mode: 'terminal',
      name: 'Lane',
      groupId: 'g1'
    })) as { sessionId: string; warnings?: string[] }
    expect(answer.sessionId).toBe('tab-1')
    expect(answer.warnings).toEqual([sentence])
    expect(spawnSession).toHaveBeenCalledTimes(1)
  })

  it('this Mac: an open where everything ran carries no warnings', async () => {
    const answer = await openSessionProgrammatically({
      cwd: '/repo',
      mode: 'terminal',
      name: 'Lane',
      groupId: 'g1'
    })
    expect(answer).toEqual({ sessionId: 'tab-1', groupId: 'g1' })
  })

  describe('on a saved server', () => {
    const SERVER_TAB = resourceKey('session', 'srv', 'new-tab')
    let fleetStart: ReturnType<typeof vi.fn>
    beforeEach(() => {
      useFleetStore.setState({
        connections: [{ id: 'srv', name: 'Studio box', url: 'http://srv', enabled: true }] as never,
        statuses: { srv: { serverId: 'srv', state: 'connected' } } as never
      })
      fleetStart = vi.fn(async () => ({ id: SERVER_TAB, cwd: '/srv', folderName: 'srv' }))
      Object.assign(globals.window.electronAPI, {
        fleetStart,
        fleetSnapshot: vi.fn(async () => undefined),
        resizeSession: vi.fn(async () => undefined),
        setSessionDisplayName: vi.fn(async () => undefined)
      })
    })
    afterEach(() => useFleetStore.setState({ connections: [], statuses: {} } as never))
    const openOnServer = (): Promise<unknown> =>
      openSessionProgrammatically({ cwd: '/srv', server: 'srv', mode: 'terminal', name: 'Lane' })

    it.each([
      ['setSessionDisplayName', 'The tab started but was not renamed: made-up failure'],
      ['fleetSnapshot', 'The tab started but its record was not read again: made-up failure'],
      [
        'resizeSession',
        'The tab started but its terminal could not be sized to start: made-up failure'
      ]
    ] as const)('a failed %s answers the id and one sentence', async (call, sentence) => {
      globals.window.electronAPI[call] = vi.fn(async () => failing())
      const answer = (await openOnServer()) as { sessionId: string; warnings?: string[] }
      expect(answer.sessionId).toBe(SERVER_TAB)
      expect(answer.warnings).toEqual([sentence])
      expect(fleetStart).toHaveBeenCalledTimes(1)
    })

    it('a failed move into its group answers the id and one sentence', async () => {
      useSessionStore.setState({
        groups: [
          {
            id: resourceKey('group', 'srv', 'g-srv'),
            name: 'Far',
            sessionIds: [],
            terminals: [],
            collapsed: false,
            cwd: null
          } as never
        ],
        moveItems: failing
      } as never)
      const answer = (await openSessionProgrammatically({
        cwd: '/srv',
        server: 'srv',
        mode: 'terminal',
        groupId: resourceKey('group', 'srv', 'g-srv')
      })) as { sessionId: string; groupId: string | null; warnings?: string[] }
      expect(answer).toMatchObject({
        sessionId: SERVER_TAB,
        groupId: null,
        warnings: ['The tab started but was not placed in its group: made-up failure']
      })
    })
  })
})

/* "mine" is the calling tab on every session tool of the window road
   (PRDCT-4507): a Pi and an OpenCode tab were told `No session with id
   "mine"` by clave_rename, and listed the tabs to learn their own id. */
describe('"mine" on the window road (PRDCT-4507)', () => {
  const dispatch = async (
    command: string,
    payload: Record<string, unknown>
  ): Promise<{ ok: boolean; result?: unknown; error?: string }> => {
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const response = new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    const unsubscribe = initMcpDispatcher()
    receive({ requestId: command, command, payload })
    try {
      return await response
    } finally {
      unsubscribe()
    }
  }
  beforeEach(() => {
    globals.window.electronAPI.setSessionDisplayName = vi.fn(async () => undefined)
    useSessionStore.setState({
      sessions: [
        { id: 'caller', name: 'Pi tab', folderName: 'repo', sessionType: 'local' } as never,
        { id: 'other', name: 'Other', folderName: 'repo', sessionType: 'local' } as never
      ],
      groups: []
    })
  })

  it('renames the calling tab, and no other', async () => {
    const answer = await dispatch('rename', {
      target: 'session',
      id: 'mine',
      name: 'Renamed by itself',
      callerSessionId: 'caller'
    })
    expect(answer).toEqual({
      requestId: 'rename',
      ok: true,
      result: { renamed: 'caller', name: 'Renamed by itself' }
    })
    const names = useSessionStore.getState().sessions.map((s) => [s.id, s.name])
    expect(names).toEqual([
      ['caller', 'Renamed by itself'],
      ['other', 'Other']
    ])
  })

  it('refuses "mine" with no tab identity in one sentence, on every session tool', async () => {
    const calls: [string, Record<string, unknown>, string][] = [
      ['rename', { target: 'session', id: 'mine', name: 'x' }, 'id'],
      ['focus', { sessionId: 'mine' }, 'sessionId'],
      ['moveSession', { sessionId: 'mine', groupId: 'root' }, 'sessionId'],
      ['closeSession', { sessionId: 'mine' }, 'sessionId'],
      ['setSessionView', { sessionId: 'mine', url: null }, 'sessionId'],
      ['readSession', { sessionId: 'mine' }, 'sessionId'],
      ['resumeSession', { sessionId: 'mine' }, 'sessionId'],
      ['sendToSession', { sessionId: 'mine', message: 'hi' }, 'sessionId'],
      ['switchAccount', { sessionId: 'mine', account: 'any' }, 'sessionId']
    ]
    for (const [command, payload, field] of calls) {
      const answer = await dispatch(command, payload)
      expect({ command, ok: answer.ok, error: answer.error }).toEqual({
        command,
        ok: false,
        error: `${field} "mine" needs a calling tab — this request has no tab identity`
      })
    }
    expect(useSessionStore.getState().sessions.map((s) => s.name)).toEqual(['Pi tab', 'Other'])
  })
})

describe('clave_launch_options on the window road (PRDCT-4485)', () => {
  /** This Mac as the input names it: one Claude connection, a remembered model. */
  const input: LaunchOptionsInput = {
    machine: { id: 'local', name: 'This Mac' },
    harnesses: HARNESSES,
    presence: () => undefined,
    profiles: () => [],
    defaultProfileId: () => undefined,
    openProfileId: () => undefined,
    models: () => 'unavailable',
    harnessSettings: {},
    interactionMode: 'chat',
    connections: (pool) =>
      pool === 'claude' ? [{ id: 'default', label: 'Me', usable: true }] : [],
    selectedConnectionId: () => 'default',
    preferRecommended: true,
    launchModel: (pool) => (pool === 'claude' ? 'opus' : undefined),
    writingStyles: null,
    now: 1
  }
  beforeEach(() => {
    launchInput.local.mockReset().mockReturnValue(input)
    launchInput.server.mockReset()
    useAccountPolicyStore.setState({ useRecommendedAccount: true })
    // A full id: a bare default alias is the CLI's own default, read as none.
    // Only the chat adapter remembers a model; a terminal has none.
    globals.window.electronAPI.launchRememberedModel = vi.fn(async (adapterId: string) =>
      adapterId === 'claude-chat' ? 'claude-opus-5-5' : undefined
    )
    // The default profile is the built-in TERMINAL one, as on a fresh
    // install; the chat default is a profile apart (the built-in chat). An
    // open in a chat interaction mode lands on the chat default, so the
    // remembered model is read there (verifier, round 2: a default profile
    // set to the chat hid the difference).
    useLaunchProfileStore.setState({ preferences: preferences({}), loaded: true })
    useLaunchSettingsStore.setState({ interactionMode: 'chat' })
  })
  afterEach(() => {
    useAccountPolicyStore.setState({ useRecommendedAccount: false })
    useLaunchSettingsStore.setState({ interactionMode: DEFAULT_INTERACTION_MODE })
  })

  it('reads the remembered model on the chat default in a chat mode, none in a terminal mode', async () => {
    expect(useLaunchProfileStore.getState().preferences.globalDefaults.claude).toBeUndefined()
    const ask = async (): Promise<unknown> => {
      let receive: (msg: {
        requestId: string
        command: string
        payload: unknown
      }) => void = () => {}
      const response = new Promise<{ ok: boolean; result?: unknown }>((resolve) => {
        globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
          receive = handler
          return () => {}
        }
        globals.window.electronAPI.mcpRespond = resolve
      })
      const unsubscribe = initMcpDispatcher()
      receive({ requestId: 'options', command: 'launchOptions', payload: { server: undefined } })
      try {
        return await response
      } finally {
        unsubscribe()
      }
    }
    await ask()
    expect(globals.window.electronAPI.launchRememberedModel).toHaveBeenCalledWith('claude-chat')
    expect(launchInput.local).toHaveBeenLastCalledWith(
      expect.objectContaining({
        launchModels: expect.objectContaining({ claude: 'claude-opus-5-5' })
      })
    )
    useLaunchSettingsStore.setState({ interactionMode: 'terminal' })
    await ask()
    expect(launchInput.local).toHaveBeenLastCalledWith(
      expect.objectContaining({ launchModels: expect.objectContaining({ claude: undefined }) })
    )
  })

  it('answers this Mac with the shared function, from the stores the window keeps', async () => {
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const response = new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    const unsubscribe = initMcpDispatcher()
    receive({ requestId: 'options', command: 'launchOptions', payload: { server: undefined } })
    try {
      const answer = await response
      expect(answer).toMatchObject({ requestId: 'options', ok: true })
      expect(answer.result).toEqual(launchOptions(input))
      expect(launchInput.server).not.toHaveBeenCalled()
      expect(launchInput.local).toHaveBeenCalledWith(
        expect.objectContaining({
          preferRecommended: true,
          codexModels: 'unavailable',
          launchModels: expect.objectContaining({ claude: 'claude-opus-5-5' })
        })
      )
    } finally {
      unsubscribe()
    }
  })
})

// PRDCT-6766: Vibe's models on the window road, beside Antigravity's, both asked
// before Codex's answer is awaited and handed to the input as the window read them.
describe("clave_launch_options on the window road lists Vibe's models", () => {
  const input: LaunchOptionsInput = {
    machine: { id: 'local', name: 'This Mac' },
    harnesses: HARNESSES,
    presence: () => undefined,
    profiles: () => [],
    defaultProfileId: () => undefined,
    openProfileId: () => undefined,
    models: () => 'unavailable',
    harnessSettings: {},
    interactionMode: 'chat',
    connections: () => [],
    selectedConnectionId: () => undefined,
    preferRecommended: false,
    launchModel: () => undefined,
    writingStyles: null,
    now: 1
  }
  const vibeList = [
    { id: 'devstral-2', label: 'Devstral 2' },
    { id: 'mistral-medium-3', label: 'Mistral Medium 3' }
  ]
  /** The model lists the window's `adaptersModels` answers, by adapter. */
  let lists: Record<string, () => Promise<unknown>>
  let adaptersModels: ReturnType<typeof vi.fn>
  beforeEach(() => {
    launchInput.local.mockReset().mockReturnValue(input)
    launchInput.server.mockReset()
    lists = {}
    adaptersModels = vi.fn((adapterId: string) => (lists[adapterId] ?? (async () => []))())
    globals.window.electronAPI.adaptersModels = adaptersModels
    globals.window.electronAPI.launchRememberedModel = vi.fn(async () => undefined)
  })
  afterEach(() => {
    delete globals.window.electronAPI.adaptersModels
  })
  /** One `clave_launch_options` call on this Mac; its answer. */
  const ask = (): { answer: Promise<{ ok: boolean }>; unsubscribe: () => void } => {
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const answer = new Promise<{ ok: boolean }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    const unsubscribe = initMcpDispatcher()
    receive({ requestId: 'options', command: 'launchOptions', payload: { server: undefined } })
    return { answer, unsubscribe }
  }
  const asked = (): string[] => adaptersModels.mock.calls.map((call) => call[0] as string)

  it("hands the input Vibe's list as the window's read answered it, asked in the same folder", async () => {
    lists['vibe-chat'] = async () => vibeList
    const { answer, unsubscribe } = ask()
    try {
      expect(await answer).toMatchObject({ ok: true })
      expect(launchInput.local).toHaveBeenCalledWith(
        expect.objectContaining({ vibeModels: vibeList, antigravityModels: 'unavailable' })
      )
      const folder = (id: string): unknown =>
        adaptersModels.mock.calls.find((c) => c[0] === id)?.[1]
      expect(folder('vibe-chat')).toBe(folder('codex-chat'))
    } finally {
      unsubscribe()
    }
  })

  it("hands the input an unavailable Vibe list when Vibe's read fails", async () => {
    lists['vibe-chat'] = async () => {
      throw new Error('Sign in to Mistral to continue.')
    }
    const { answer, unsubscribe } = ask()
    try {
      expect(await answer).toMatchObject({ ok: true })
      expect(launchInput.local).toHaveBeenCalledWith(
        expect.objectContaining({ vibeModels: 'unavailable' })
      )
    } finally {
      unsubscribe()
    }
  })

  it("asks Vibe's and Antigravity's lists while Codex's is still being read", async () => {
    // Codex's read never settles within this test.
    lists['codex-chat'] = () => new Promise(() => {})
    const { unsubscribe } = ask()
    try {
      await vi.waitFor(() => expect(asked()).toContain('codex-chat'))
      await vi.waitFor(() => {
        expect(asked()).toContain('vibe-chat')
        expect(asked()).toContain('antigravity-chat')
      })
      expect(launchInput.local).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })
})

// PRDCT-5166: the window's listing carries the machine's writing styles, read
// from the machine that keeps them: this Mac's settings, or the server's.
describe('clave_launch_options on the window road lists the writing styles', () => {
  const view = {
    styles: [
      {
        id: 'quiet',
        name: 'Quiet',
        description: 'For work nobody watches.',
        text: 'Write nothing until the end.',
        statusCard: true,
        builtIn: true
      }
    ],
    defaultStyleId: 'quiet',
    claudeOutputStyle: null
  }
  /** A machine's input carrying the styles its facts were given. */
  const machineInput = (id: string, name: string, writingStyles: unknown): LaunchOptionsInput => ({
    machine: { id, name },
    harnesses: [],
    presence: () => undefined,
    profiles: () => [],
    defaultProfileId: () => undefined,
    openProfileId: () => undefined,
    models: () => 'unavailable',
    harnessSettings: {},
    interactionMode: 'chat',
    connections: () => [],
    selectedConnectionId: () => undefined,
    preferRecommended: false,
    launchModel: () => undefined,
    writingStyles: (writingStyles ?? null) as LaunchOptionsInput['writingStyles'],
    now: 1
  })
  const ask = async (server: string | undefined): Promise<unknown> => {
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const response = new Promise<{ ok: boolean; result?: unknown }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    const unsubscribe = initMcpDispatcher()
    receive({ requestId: 'options', command: 'launchOptions', payload: { server } })
    try {
      return await response
    } finally {
      unsubscribe()
    }
  }
  afterEach(() => {
    delete globals.window.electronAPI.writingStylesList
    delete globals.window.electronAPI.fleetWritingStyles
    launchInput.local.mockReset()
    launchInput.server.mockReset()
    useFleetStore.setState({ connections: [], statuses: {} } as never)
  })

  it("hands this Mac's styles to the input, and the answer lists them with the default", async () => {
    const writingStylesList = vi.fn(async () => view)
    const fleetWritingStyles = vi.fn(async () => view)
    Object.assign(globals.window.electronAPI, { writingStylesList, fleetWritingStyles })
    // The real input builder loads the usage store, which cannot load here:
    // this one passes the facts' styles on, as it does.
    launchInput.local.mockImplementation(
      (facts: { writingStyles?: unknown }): LaunchOptionsInput =>
        machineInput('local', 'This Mac', facts.writingStyles)
    )
    const answer = (await ask(undefined)) as { ok: boolean; result: Record<string, unknown> }
    expect(answer.ok).toBe(true)
    expect(writingStylesList).toHaveBeenCalledTimes(1)
    expect(fleetWritingStyles).not.toHaveBeenCalled()
    expect(launchInput.local).toHaveBeenCalledWith(expect.objectContaining({ writingStyles: view }))
    expect(answer.result.styles).toEqual([
      {
        id: 'quiet',
        name: 'Quiet',
        description: 'For work nobody watches.',
        statusCard: true,
        default: true
      }
    ])
    expect(answer.result.defaultStyle).toBe('quiet')
  })

  it("reads a server's styles from that server, and none when it cannot answer", async () => {
    const fleetWritingStyles = vi.fn(async (serverId: string) => {
      void serverId
      throw new Error('This server needs an update to show its writing styles.')
    })
    Object.assign(globals.window.electronAPI, { fleetWritingStyles })
    useFleetStore.setState({
      connections: [{ id: 'srv', name: 'Studio box', url: 'http://srv', enabled: true }] as never,
      statuses: { srv: { serverId: 'srv', state: 'connected' } } as never
    })
    launchInput.server.mockImplementation(
      (serverId: string, name: string, settings: unknown, facts: { writingStyles?: unknown }) => {
        void settings
        return machineInput(serverId, name, facts.writingStyles)
      }
    )
    const answer = (await ask('srv')) as { ok: boolean; result: Record<string, unknown> }
    expect(answer.ok).toBe(true)
    expect(fleetWritingStyles).toHaveBeenCalledWith('srv')
    expect(launchInput.server.mock.calls[0][3]).toMatchObject({ writingStyles: null })
    expect(answer.result).toMatchObject({ styles: [], defaultStyle: null })
  })
})

describe("clave_launch_options for a server reads the caller's workspace (PRDCT-6183)", () => {
  const remote = resourceKey('workspace', 'srv', 'acme')
  const askAs = async (payload: Record<string, unknown>): Promise<unknown> => {
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const response = new Promise<{ ok: boolean; result?: unknown }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    const unsubscribe = initMcpDispatcher()
    receive({ requestId: 'options', command: 'launchOptions', payload })
    try {
      return await response
    } finally {
      unsubscribe()
    }
  }
  beforeEach(() => {
    useFleetStore.setState({
      connections: [{ id: 'srv', name: 'Studio box', url: 'http://srv', enabled: true }] as never,
      statuses: { srv: { serverId: 'srv', state: 'connected' } } as never
    })
    launchInput.server.mockReset()
    launchInput.server.mockImplementation((serverId: string, name: string) => ({
      machine: { id: serverId, name },
      harnesses: [],
      presence: () => undefined,
      profiles: () => [],
      defaultProfileId: () => undefined,
      openProfileId: () => undefined,
      models: () => 'unavailable',
      harnessSettings: {},
      interactionMode: 'chat',
      connections: () => [],
      selectedConnectionId: () => undefined,
      preferRecommended: false,
      launchModel: () => undefined,
      writingStyles: null,
      now: 1
    }))
  })
  afterEach(() => {
    useFleetStore.setState({ connections: [], statuses: {} } as never)
    useSessionStore.setState({ sessions: [] })
    useWorkspaceStore.setState({ activeWorkspaceId: null })
    launchInput.server.mockReset()
  })
  const workspaceArg = (): unknown => launchInput.server.mock.calls.at(-1)?.[4]

  it("hands the calling tab's workspace to the server's input", async () => {
    useSessionStore.setState({
      sessions: [{ id: 'caller', name: 'Agent', workspaceId: remote } as never]
    })
    await askAs({ server: 'srv', callerSessionId: 'caller' })
    expect(workspaceArg()).toBe(remote)
  })

  it("with no calling tab, the active workspace only when it is that server's", async () => {
    useWorkspaceStore.setState({ activeWorkspaceId: remote })
    await askAs({ server: 'srv' })
    expect(workspaceArg()).toBe(remote)
    useWorkspaceStore.setState({ activeWorkspaceId: 'acme' })
    await askAs({ server: 'srv' })
    expect(workspaceArg()).toBeUndefined()
  })
})

// Lane C of the harness wave (PRDCT-4496), verifier's F1: the window's listing
// and its open read the same list of a server's stored connections.
describe("clave_launch_options and clave_open_session agree on a server's stored connection", () => {
  afterEach(() => {
    useFleetStore.setState({ connections: [], statuses: {} } as never)
    useProviderConnectionsStore.setState({ byMachine: {} })
    launchInput.server.mockReset()
  })

  it('reads the list the window does not hold yet, and suggests the connection `any` lands on', async () => {
    const kimi = {
      id: 'c-kimi',
      label: 'Kimi work',
      company: 'moonshot',
      pool: 'moonshot',
      kind: 'key',
      endpoints: [{ wireFormat: 'openai-chat', baseUrl: 'https://e2e-made-up.example/v1' }],
      needsKey: true,
      hasKey: true,
      keySetAt: 1,
      createdAt: 0
    }
    // The fake machine: one keyed Kimi connection on `srv`, none held by the window.
    const fleetProviderConnections = vi.fn(async (machine: string) =>
      machine === 'srv' ? [kimi] : []
    )
    useProviderConnectionsStore.setState({ byMachine: {} })
    useFleetStore.setState({
      connections: [{ id: 'srv', name: 'Studio box', url: 'http://srv', enabled: true }] as never,
      statuses: { srv: { serverId: 'srv', state: 'connected' } } as never
    })
    const fleetStart = vi.fn(async (serverId: string, cwd: string, options: unknown) => ({
      id: resourceKey('session', serverId, 'pi-tab'),
      cwd,
      options,
      folderName: 'repo',
      alive: true,
      claudeSessionId: null,
      piSessionId: null
    }))
    Object.assign(globals.window.electronAPI, {
      fleetProviderConnections,
      fleetStart,
      fleetSnapshot: vi.fn(async () => undefined),
      fleetLaunchSettings: vi.fn(async () => ({
        profiles: preferences({}),
        claudeAccounts: [],
        codexAccounts: []
      })),
      resizeSession: vi.fn(),
      setSessionDisplayName: vi.fn(async () => undefined)
    })
    // The server's input as the window builds it (`poolConnections`, whose
    // module loads the usage store and cannot load here): its provider pools
    // read from lane B's store at listing time; no account pool here.
    launchInput.server.mockImplementation(
      (serverId: string): LaunchOptionsInput => ({
        machine: { id: serverId, name: 'Studio box' },
        harnesses: HARNESSES,
        presence: () => undefined,
        profiles: () => [],
        defaultProfileId: () => undefined,
        openProfileId: () => undefined,
        models: () => 'unavailable',
        harnessSettings: {},
        interactionMode: 'chat',
        connections: (pool, harness) =>
          pool === 'claude' || pool === 'codex'
            ? []
            : (
                (useProviderConnectionsStore.getState().byMachine[serverId]?.connections ??
                  []) as unknown as ProviderConnectionView[]
              )
                .filter((view) => servesHarnessPool(view, pool, harness))
                .map(providerConnection),
        selectedConnectionId: () => undefined,
        preferRecommended: false,
        launchModel: () => undefined,
        writingStyles: null,
        now: 1
      })
    )
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const response = new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    const unsubscribe = initMcpDispatcher()
    let listed: { id: string; suggested: boolean }[] = []
    try {
      receive({ requestId: 'options', command: 'launchOptions', payload: { server: 'srv' } })
      const answer = await response
      expect(answer).toMatchObject({ ok: true })
      const pi = (
        answer.result as {
          harnesses: { id: string; connections: { id: string; suggested: boolean }[] }[]
        }
      ).harnesses.find((h) => h.id === 'pi')!
      listed = pi.connections
    } finally {
      unsubscribe()
    }
    expect(fleetProviderConnections).toHaveBeenCalledWith('srv')
    expect(listed.map((c) => [c.id, c.suggested])).toEqual([['c-kimi', true]])
    await openSessionProgrammatically({
      cwd: '/srv/repo',
      server: 'srv',
      mode: 'pi',
      account: 'any'
    })
    const started = fleetStart.mock.calls.at(-1)![2] as Record<string, unknown>
    expect(started.connectionId).toBe(listed.find((c) => c.suggested)?.id)
    // Read once: the open found the list the listing read.
    expect(fleetProviderConnections).toHaveBeenCalledTimes(1)
  })
})

/* Valentin's report #423 (PRDCT-5504): his Mac's clave_list named no
   workspace for any tab of his server, while the server stamps each with its
   own; and he saw a Codex tab missing and no group on the server's tabs.
   The snapshot below is what the preload hands the window for such a server:
   the ids keyed by the server, the records' workspace keyed the same way, a
   Codex chat started from the phone at the top level and a Claude chat in a
   group of the server's layout. */
describe('clave_list lists a server’s tabs as the server has them (#423, PRDCT-5504)', () => {
  // A server of its own for each test: the fleet store keeps what it last
  // took from a server (its layout's revision), which a reset of the session
  // store does not take back.
  let serial = 0
  let server = ''
  let ws = ''
  let phone = ''
  let grouped = ''
  let group = ''
  const dispatch = async (
    command: string,
    payload: Record<string, unknown>
  ): Promise<{ ok: boolean; result?: unknown; error?: string }> => {
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const response = new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    const unsubscribe = initMcpDispatcher()
    receive({ requestId: command, command, payload })
    try {
      return await response
    } finally {
      unsubscribe()
    }
  }
  const record = (id: string, adapterId: string, provider: string): Record<string, unknown> => ({
    id,
    kind: 'chat',
    cwd: '/home/ubuntu',
    name: null,
    createdAt: 1,
    alive: true,
    windowKey: 'server',
    adapterId,
    provider,
    workspaceId: ws
  })
  beforeEach(async () => {
    server = `srv-nitnelav-${++serial}`
    ws = resourceKey('workspace', server, 'ubuntu-ws')
    phone = resourceKey('session', server, 'phone-codex')
    grouped = resourceKey('session', server, 'grouped-claude')
    group = resourceKey('group', server, 'g-1')
    const { applyFleetSnapshot } = await import('../store/fleet-store')
    useWorkspaceStore.setState({
      workspaces: [{ id: 'mac-ws', name: 'Mac', rootDir: '/Users/me', createdAt: 1 }] as never,
      serverWorkspaces: {
        [server]: [{ id: ws, name: 'Ubuntu', rootDir: '/home/ubuntu', createdAt: 1 }] as never
      },
      activeWorkspaceId: null
    })
    useSessionStore.setState({ sessions: [], groups: [], displayOrder: [] } as never)
    applyFleetSnapshot({
      serverId: server,
      sessions: [
        {
          id: phone,
          provider: 'codex',
          transport: 'events',
          cwd: '/home/ubuntu',
          windowKey: 'server',
          state: 'idle',
          createdAt: 1,
          adapterId: 'codex-chat',
          title: 'ubuntu'
        },
        {
          id: grouped,
          provider: 'claude',
          transport: 'events',
          cwd: '/home/ubuntu',
          windowKey: 'server',
          state: 'idle',
          createdAt: 2,
          adapterId: 'claude-chat',
          title: 'memoire'
        }
      ],
      records: [
        record(phone, 'codex-chat', 'codex'),
        record(grouped, 'claude-chat', 'claude')
      ] as never,
      layout: {
        windowKey: 'server',
        revision: 1,
        groups: [
          {
            id: group,
            name: 'Memoire',
            cwd: '/home/ubuntu',
            sessionIds: [grouped],
            terminals: [],
            collapsed: false
          }
        ],
        displayOrder: [phone, group]
      }
    } as never)
  })
  afterEach(() => {
    useSessionStore.setState({ sessions: [], groups: [], displayOrder: [] } as never)
  })

  const listed = async (): Promise<Array<Record<string, unknown>>> => {
    const answer = (await dispatch('list', {})) as {
      result: { sessions: Array<Record<string, unknown>>; groups: Array<Record<string, unknown>> }
    }
    return answer.result.sessions
  }

  it('names the server workspace of each server tab, as it names a workspace of this Mac', async () => {
    const rows = await listed()
    expect(rows.find((s) => s.id === phone)).toMatchObject({
      workspaceId: ws,
      workspaceName: 'Ubuntu'
    })
    expect(rows.find((s) => s.id === grouped)).toMatchObject({
      workspaceId: ws,
      workspaceName: 'Ubuntu'
    })
  })

  it('names the server workspace of a server group too', async () => {
    useSessionStore.setState((state) => ({
      groups: state.groups.map((g) => (g.id === group ? { ...g, workspaceId: ws } : g))
    }))
    const answer = (await dispatch('list', {})) as {
      result: { groups: Array<Record<string, unknown>> }
    }
    expect(answer.result.groups.find((g) => g.id === group)).toMatchObject({
      workspaceId: ws,
      workspaceName: 'Ubuntu'
    })
  })

  it('lists the Codex tab the phone started (#423: one was missing)', async () => {
    const rows = await listed()
    expect(rows.find((s) => s.id === phone)).toMatchObject({ mode: 'codex', alive: true })
  })

  it('names the group of a server tab in a group, and none for one at the top level (#423)', async () => {
    const rows = await listed()
    expect(rows.find((s) => s.id === grouped)?.groupId).toBe(group)
    expect(rows.find((s) => s.id === phone)?.groupId).toBeNull()
  })
})

/* PRDCT-5678: a handover re-points openers on the records and the server says
   so (`session.opener_changed`); the window's own memory of the opens, which
   answers "parent" before the record, follows it. */
describe('the window’s memory of the opens follows the server’s opener event', () => {
  const listParents = async (
    lineage: Record<string, string>
  ): Promise<Map<string, string | undefined>> => {
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const response = new Promise<{ result?: unknown }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    globals.window.electronAPI.lineageParents = vi.fn(async () => lineage)
    const unsubscribe = initMcpDispatcher()
    await new Promise((r) => setTimeout(r, 0))
    receive({ requestId: 'list', command: 'list', payload: {} })
    const answer = (await response) as {
      result: { sessions: Array<{ id: string; parentId?: string }> }
    }
    unsubscribe()
    return new Map(answer.result.sessions.map((s) => [s.id, s.parentId]))
  }

  it('answers the new opener after the event, and the record’s once it is cleared', async () => {
    useSessionStore.setState({
      sessions: [
        { id: 'heir-5678', cwd: '/repo', sessionType: 'local', openedBy: 'record-opener' } as never
      ],
      groups: []
    })
    // Main's seeded memory says the lead opened it: a tab of this Mac reads
    // its record instead, which every handover re-points.
    expect((await listParents({ 'heir-5678': 'lead-5678' })).get('heir-5678')).toBe('record-opener')
    followOpener('heir-5678', 'coord-5678')
    expect((await listParents({})).get('heir-5678')).toBe('coord-5678')
    followOpener('heir-5678', null)
    expect((await listParents({})).get('heir-5678')).toBe('record-opener')
  })

  it('never reads main’s seeded memory for a tab of this Mac: the record answers', async () => {
    useSessionStore.setState({
      sessions: [
        { id: 'k-5678', cwd: '/repo', sessionType: 'local', openedBy: 'b-5678' } as never,
        { id: 't-5678', cwd: '/repo', sessionType: 'local' } as never
      ],
      groups: []
    })
    const parents = await listParents({ 'k-5678': 'a-5678', 't-5678': 'r-5678' })
    expect(parents.get('k-5678')).toBe('b-5678')
    expect(parents.get('t-5678')).toBeUndefined()
    followOpener('k-5678', null)
    followOpener('t-5678', null)
  })

  it('still reads main’s seeded memory for a tab of another machine', async () => {
    const k = resourceKey('session', 'srv-5678', 'k')
    const a = resourceKey('session', 'srv-5678', 'a')
    const b = resourceKey('session', 'srv-5678', 'b')
    useSessionStore.setState({
      sessions: [{ id: k, cwd: '/repo', sessionType: 'local', openedBy: b } as never],
      groups: []
    })
    expect((await listParents({ [k]: a })).get(k)).toBe(a)
    followOpener(k, null)
  })
})

/* PRDCT-5678: the handover on the window's road, which serves every open on a
   Mac with a Clave server connection and every call on a tab of a connected
   server: the same arguments, the same words and the same answer as roads A
   and B, through the server's command behind the bridge. */
describe('a handover on the window road (PRDCT-5678)', () => {
  const NAME = 'Lane · Invoice export'
  const srv = (id: string): string => resourceKey('session', 'srv-1', id)
  let sessionsHandOver: ReturnType<typeof vi.fn>
  let sessionsPreviewHandOver: ReturnType<typeof vi.fn>
  let sessionsChangeWork: ReturnType<typeof vi.fn>
  /** The plan the rule writes for a fold of `from` under `to`, its helper
   *  re-pointed to `to`. */
  const foldPlan = (from: string, to: string, name = NAME, helper = 'helper'): unknown => ({
    from,
    to,
    kind: 'fold',
    name,
    changed: true,
    renamed: [
      { id: from, name: `(1/2) ${name}` },
      { id: to, name }
    ],
    nested: [
      { id: helper, under: to },
      { id: from, under: to }
    ],
    // The successor answers the tab's opener; the helper answers the successor.
    openers: [
      { id: to, openedBy: ownerOf(from) === LOCAL_SERVER_ID ? 'coord' : srv('coord') },
      { id: helper, openedBy: to }
    ],
    work: [],
    fold: [from],
    placeSuccessor: 'before'
  })
  const dispatch = async (
    command: string,
    payload: Record<string, unknown>
  ): Promise<{ ok: boolean; result?: unknown; error?: string }> => {
    let receive: (msg: { requestId: string; command: string; payload: unknown }) => void = () => {}
    const response = new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
      globals.window.electronAPI.onMcpCommand = (handler: typeof receive) => {
        receive = handler
        return () => {}
      }
      globals.window.electronAPI.mcpRespond = resolve
    })
    const unsubscribe = initMcpDispatcher()
    receive({ requestId: command, command, payload })
    try {
      return await response
    } finally {
      unsubscribe()
    }
  }
  const rows = (): readonly string[] =>
    useSessionStore.getState().groups.find((g) => g.id === 'g1')?.sessionIds ?? []
  /** The caller, a Codex chat named NAME opened by a coordinator, in group g1
   *  with its helper nested under it and another tab; the same three on a
   *  Clave server, in group g2. */
  beforeEach(() => {
    sessionsHandOver = vi.fn(async (from: string, to: string, name?: string) =>
      foldPlan(from, to, name, ownerOf(from) === LOCAL_SERVER_ID ? 'helper' : srv('helper'))
    )
    sessionsPreviewHandOver = vi.fn(async (from: string) => ({
      name: NAME,
      under: null,
      openedBy: ownerOf(from) === LOCAL_SERVER_ID ? 'coord' : srv('coord'),
      workspaceId:
        ownerOf(from) === LOCAL_SERVER_ID ? 'ws2' : resourceKey('workspace', 'srv-1', 'ws'),
      kind: 'fold',
      // The launch its machine read off its record (step 17).
      launch: {
        cwd: '/lane',
        mode: 'codex',
        model: 'gpt-6.1-sol',
        profile: 'yolo',
        dangerous: false,
        style: 'quiet'
      }
    }))
    sessionsChangeWork = vi.fn(async () => ({ changed: [], renamed: [], openers: [] }))
    useLaunchProfileStore.setState({ preferences: preferences({}), loaded: true })
    Object.assign(globals.window.electronAPI, {
      sessionsHandOver,
      sessionsPreviewHandOver,
      sessionsChangeWork,
      platform: 'darwin'
    })
    const chat = (id: string, over: Record<string, unknown> = {}): never =>
      ({ id, name: id, cwd: '/lane', sessionType: 'local', alive: true, ...over }) as never
    const caller = {
      name: NAME,
      codexMode: true,
      model: 'gpt-6.1-sol',
      launchProfileId: 'yolo',
      writingStyle: 'quiet',
      workspaceId: 'ws2'
    }
    useSessionStore.setState({
      sessions: [
        chat('coord'),
        chat('caller', { ...caller, openedBy: 'coord' }),
        chat('helper', { spawnedBy: 'caller', openedBy: 'caller' }),
        chat('other'),
        chat(srv('coord')),
        chat(srv('caller'), { ...caller, openedBy: srv('coord') }),
        chat(srv('helper'), { spawnedBy: srv('caller') }),
        chat(srv('other'))
      ],
      groups: [
        {
          id: 'g1',
          name: 'Billing',
          sessionIds: ['caller', 'helper', 'other'],
          terminals: [],
          collapsed: false,
          cwd: null
        },
        {
          id: 'g2',
          name: 'Server billing',
          sessionIds: [srv('caller'), srv('helper'), srv('other')],
          terminals: [],
          collapsed: false,
          cwd: null
        }
      ] as never,
      displayOrder: ['coord', 'g1', 'g2'],
      sidebarUndoStack: []
    })
  })
  afterEach(() => {
    useSessionStore.setState({ displayOrder: [], sidebarUndoStack: [] })
  })

  it('opens the successor in the tab’s place, folds the tab under it, and answers as roads A and B', async () => {
    const answer = await dispatch('openSession', {
      handover: 'mine',
      name: 'Lane · Billing',
      callerSessionId: 'caller'
    })
    expect({ ...answer, requestId: undefined }).toEqual({
      ok: true,
      result: {
        sessionId: 'tab-1',
        groupId: 'g1',
        handover: {
          from: 'caller',
          name: 'Lane · Billing',
          kind: 'fold',
          changed: true,
          renamed: [
            { sessionId: 'caller', name: '(1/2) Lane · Billing' },
            { sessionId: 'tab-1', name: 'Lane · Billing' }
          ],
          nested: ['helper', 'caller'],
          parentId: 'coord'
        }
      }
    })
    // Started on the tab's launch and in its workspace, answering its opener,
    // never nested under nor linked to the caller, and not named by the open.
    expect(spawned()).toMatchObject({
      codexMode: true,
      model: 'gpt-6.1-sol',
      launchProfileId: 'yolo',
      writingStyle: 'quiet',
      workspaceId: 'ws2',
      openedBy: 'coord'
    })
    expect(spawned().spawnedBy).toBeUndefined()
    expect(sessionsPreviewHandOver).toHaveBeenCalledExactlyOnceWith('caller')
    expect(sessionsHandOver).toHaveBeenCalledExactlyOnceWith('caller', 'tab-1', 'Lane · Billing')
    expect(useSessionStore.getState().sessions.find((s) => s.id === 'tab-1')?.name).toBe('repo')
    // Placed in road B's order, the folded tab with its helper after the
    // successor, and no undo step: the person did not make this move.
    expect(rows()).toEqual(['tab-1', 'caller', 'helper', 'other'])
    expect(useSessionStore.getState().sidebarUndoStack).toEqual([])
  })

  it('opens a server tab’s successor on that server, its links that server’s tabs', async () => {
    const fleetStart = vi.fn(async (...call: [string, string, Record<string, unknown>?]) => ({
      id: srv('next'),
      cwd: call[1],
      folderName: 'lane',
      alive: true
    }))
    Object.assign(globals.window.electronAPI, {
      fleetStart,
      fleetSnapshot: vi.fn(async () => undefined),
      resizeSession: vi.fn(async () => undefined),
      fleetLaunchSettings: vi.fn(async () => ({
        profiles: preferences({}),
        claudeAccounts: [],
        codexAccounts: []
      }))
    })
    const answer = await dispatch('openSession', {
      handover: srv('caller'),
      callerSessionId: 'coord'
    })
    expect(answer).toMatchObject({
      ok: true,
      result: {
        sessionId: srv('next'),
        serverId: 'srv-1',
        handover: { from: srv('caller'), kind: 'fold', parentId: srv('coord') }
      }
    })
    expect(fleetStart).toHaveBeenCalledTimes(1)
    expect(fleetStart.mock.calls[0][0]).toBe('srv-1')
    expect(fleetStart.mock.calls[0][2]).toMatchObject({
      codexMode: true,
      workspaceId: resourceKey('workspace', 'srv-1', 'ws'),
      openedBy: srv('coord')
    })
    expect(fleetStart.mock.calls[0][2]).not.toHaveProperty('spawnedBy')
    expect(sessionsHandOver).toHaveBeenCalledExactlyOnceWith(srv('caller'), srv('next'), undefined)
  })

  describe('the launch the tab was RUNNING on, as its machine read it (step 17)', () => {
    /** The window holds the launch: a Claude chat started with the skip
     *  flag. Its record says the person left it for plan, at an effort. */
    const running = {
      cwd: '/lane',
      mode: 'claude',
      model: 'claude-opus-5-5',
      dangerous: false,
      permissionMode: 'plan',
      allowDangerous: true,
      effort: 'high'
    }
    const asLaunched = { codexMode: false, claudeMode: true, dangerousMode: true }
    afterEach(() => {
      useLaunchSettingsStore.setState({ interactionMode: DEFAULT_INTERACTION_MODE })
    })
    beforeEach(() => {
      // A terminal opens: no chat profile to resolve on either machine.
      useLaunchSettingsStore.setState({ interactionMode: 'terminal' })
      useSessionStore.setState({
        sessions: useSessionStore.getState().sessions.map((s) =>
          s.id === 'caller' || s.id === srv('caller')
            ? ({
                ...s,
                ...asLaunched,
                model: 'claude-sonnet-5',
                launchProfileId: undefined
              } as never)
            : s
        )
      })
      const preview = sessionsPreviewHandOver.getMockImplementation()!
      sessionsPreviewHandOver.mockImplementation(async (from: string) => ({
        ...(await preview(from)),
        launch: running
      }))
    })

    it('opens a successor of a tab of this Mac in plan, not skipping permissions', async () => {
      const answer = await dispatch('openSession', { handover: 'mine', callerSessionId: 'caller' })
      expect(answer).toMatchObject({ ok: true, result: { sessionId: 'tab-1' } })
      expect((answer.result as { warnings?: unknown }).warnings).toBeUndefined()
      expect(spawned()).toMatchObject({
        claudeMode: true,
        codexMode: false,
        model: 'claude-opus-5-5',
        dangerousMode: false,
        permissionMode: 'plan',
        allowDangerous: true,
        effort: 'high'
      })
    })

    it('takes neither the tab’s mode nor its way back when the call names its own', async () => {
      await dispatch('openSession', {
        handover: 'mine',
        callerSessionId: 'caller',
        permissionMode: 'acceptEdits'
      })
      expect(spawned()).toMatchObject({ dangerousMode: false, permissionMode: 'acceptEdits' })
      expect(spawned().allowDangerous).toBeUndefined()
    })

    it('opens a successor of a tab of a connected server the same way', async () => {
      const fleetStart = vi.fn(async (...call: [string, string, Record<string, unknown>?]) => ({
        id: srv('next'),
        cwd: call[1],
        folderName: 'lane',
        alive: true
      }))
      Object.assign(globals.window.electronAPI, {
        fleetStart,
        fleetSnapshot: vi.fn(async () => undefined),
        resizeSession: vi.fn(async () => undefined),
        fleetLaunchSettings: vi.fn(async () => ({
          profiles: preferences({}),
          claudeAccounts: [],
          codexAccounts: []
        }))
      })
      const answer = await dispatch('openSession', {
        handover: srv('caller'),
        callerSessionId: 'coord'
      })
      expect(answer).toMatchObject({ ok: true, result: { sessionId: srv('next') } })
      expect(fleetStart.mock.calls[0][2]).toMatchObject({
        claudeMode: true,
        codexMode: false,
        model: 'claude-opus-5-5',
        dangerousMode: false,
        permissionMode: 'plan',
        allowDangerous: true,
        effort: 'high'
      })
    })

    it('falls back on what this window holds when the server sends no launch, and says so', async () => {
      const preview = sessionsPreviewHandOver.getMockImplementation()!
      sessionsPreviewHandOver.mockImplementation(async (from: string) => {
        const older = { ...((await preview(from)) as Record<string, unknown>) }
        delete older.launch
        return older
      })
      const answer = await dispatch('openSession', { handover: 'mine', callerSessionId: 'caller' })
      expect(answer).toMatchObject({
        ok: true,
        result: { sessionId: 'tab-1', warnings: [HANDOVER_LAUNCH_UNREAD] }
      })
      expect(spawned()).toMatchObject({
        claudeMode: true,
        model: 'claude-sonnet-5',
        dangerousMode: true
      })
      expect(spawned().permissionMode).toBeUndefined()
    })
  })

  it('refuses attachToParent, groupId, resume and workspace, and another machine, starting nothing', async () => {
    for (const [extra, words] of [
      [{ attachToParent: true }, HANDOVER_WITH_ATTACH],
      [{ groupId: 'g1' }, HANDOVER_WITH_GROUP],
      [{ resumeSessionId: 'conv-1' }, HANDOVER_WITH_RESUME],
      [{ workspace: 'Other' }, HANDOVER_WITH_WORKSPACE],
      [{ server: 'local' }, HANDOVER_DIFFERENT_MACHINES]
    ] as const) {
      const handover = 'server' in extra ? srv('caller') : 'mine'
      const answer = await dispatch('openSession', {
        handover,
        callerSessionId: 'caller',
        ...extra
      })
      expect(answer).toMatchObject({ ok: false, error: words })
    }
    expect(spawnSession).not.toHaveBeenCalled()
    expect(sessionsPreviewHandOver).not.toHaveBeenCalled()
  })

  it('answers the rule’s refusal in its words before any tab starts', async () => {
    sessionsPreviewHandOver.mockRejectedValueOnce(
      new Error(
        handoverRefusalMessage('This session is not a tab of the sidebar: only a tab hands over')
      )
    )
    const answer = await dispatch('openSession', { handover: 'mine', callerSessionId: 'caller' })
    expect(answer).toMatchObject({
      ok: false,
      error: 'This session is not a tab of the sidebar: only a tab hands over'
    })
    expect(spawnSession).not.toHaveBeenCalled()
  })

  it('names the open tab when the handover itself fails after the start', async () => {
    sessionsHandOver.mockRejectedValueOnce(
      new Error(handoverRefusalMessage('The session tab-1 keeps no record'))
    )
    const answer = await dispatch('openSession', { handover: 'mine', callerSessionId: 'caller' })
    expect({ ...answer, requestId: undefined }).toEqual({
      ok: true,
      result: {
        sessionId: 'tab-1',
        groupId: null,
        warnings: [
          'The tab is open but the handover was not made: The session tab-1 keeps no record. Make it with clave_hand_over.'
        ]
      }
    })
  })

  it('clave_hand_over folds a plain tab at once, the subject named by sessionId, to "mine" the caller', async () => {
    const answer = await dispatch('handOver', {
      callerSessionId: 'other',
      sessionId: 'caller',
      to: 'mine'
    })
    expect({ ...answer, requestId: undefined }).toEqual({
      ok: true,
      result: {
        sessionId: 'caller',
        to: 'other',
        groupId: 'g1',
        handover: {
          from: 'caller',
          name: NAME,
          kind: 'fold',
          changed: true,
          renamed: [
            { sessionId: 'caller', name: `(1/2) ${NAME}` },
            { sessionId: 'other', name: NAME }
          ],
          nested: ['helper', 'caller'],
          parentId: 'coord'
        }
      }
    })
    expect(sessionsHandOver).toHaveBeenCalledExactlyOnceWith('caller', 'other', undefined)
    expect(sessionsChangeWork).not.toHaveBeenCalled()
    expect(rows()).toEqual(['other', 'caller', 'helper'])
    expect(useSessionStore.getState().sidebarUndoStack).toEqual([])
  })
  it('answers a second handover of a server tab once the server stores the rows in rank order', async () => {
    // A connected server whose layout this window saves through its pipeline,
    // each save answered a moment later, as a real server's is.
    const { startDesktopFleet, applyFleetSnapshot } = await import('../store/fleet-store')
    const s9 = (id: string): string => resourceKey('session', 'srv-9', id)
    const g9 = resourceKey('group', 'srv-9', 'wave')
    let revision = 1
    const stored: string[][] = []
    const fleetSaveLayout = vi.fn(
      async (_server: string, layout: { groups: Array<{ id: string; sessionIds: string[] }> }) => {
        await new Promise((r) => setTimeout(r, 20))
        stored.push([...(layout.groups.find((g) => g.id === g9)?.sessionIds ?? [])])
        return { revision: ++revision }
      }
    )
    Object.assign(globals.window.electronAPI, {
      fleetSaveLayout,
      fleetList: vi.fn(async () => []),
      onFleetSnapshot: vi.fn(() => () => {}),
      onFleetRequests: vi.fn(() => () => {}),
      onFleetStatus: vi.fn(() => () => {}),
      onFleetConnectionsChanged: vi.fn(() => () => {})
    })
    startDesktopFleet()
    useFleetStore.setState((s) => ({
      statuses: { ...s.statuses, 'srv-9': { serverId: 'srv-9', state: 'connected' } as never }
    }))
    const chat = (id: string): Record<string, unknown> => ({
      id: s9(id),
      provider: 'codex',
      transport: 'events',
      cwd: '/lane',
      windowKey: 'server',
      state: 'idle',
      createdAt: 1,
      adapterId: 'codex-chat',
      title: id
    })
    applyFleetSnapshot({
      serverId: 'srv-9',
      sessions: ['first', 'second', 'third', 'lane'].map(chat),
      records: [],
      layout: {
        windowKey: 'server',
        revision: 1,
        groups: [
          {
            id: g9,
            name: 'Wave',
            cwd: null,
            sessionIds: [s9('first'), s9('lane'), s9('second'), s9('third')],
            terminals: [],
            collapsed: false
          }
        ],
        displayOrder: [g9]
      }
    } as never)
    const fold = (from: string, to: string, earlier: string[]): unknown => ({
      from,
      to,
      kind: 'fold',
      name: 'Wave',
      changed: true,
      renamed: [],
      nested: [...earlier, from].map((id) => ({ id, under: to })),
      openers: [],
      work: [],
      fold: [...earlier, from],
      placeSuccessor: 'before'
    })
    try {
      sessionsHandOver.mockImplementationOnce(async (from: string, to: string) =>
        fold(from, to, [])
      )
      await dispatch('handOver', {
        callerSessionId: s9('first'),
        sessionId: 'mine',
        to: s9('second')
      })
      expect(stored.at(-1)).toEqual([s9('second'), s9('first'), s9('lane'), s9('third')])
      sessionsHandOver.mockImplementationOnce(async (from: string, to: string) =>
        fold(from, to, [s9('first')])
      )
      const answer = await dispatch('handOver', {
        callerSessionId: s9('second'),
        sessionId: 'mine',
        to: s9('third')
      })
      expect(answer).toMatchObject({ ok: true })
      // As the tool answers, the server already holds the newest, then (1/3),
      // then (2/3): never the first move's layout alone.
      expect(stored.at(-1)).toEqual([s9('third'), s9('first'), s9('second'), s9('lane')])
    } finally {
      useFleetStore.setState((s) => ({
        statuses: { ...s.statuses, 'srv-9': { serverId: 'srv-9', state: 'disconnected' } as never }
      }))
    }
  })

  it('moves no row when the handover was already made, and still says the group', async () => {
    await dispatch('handOver', { callerSessionId: 'other', sessionId: 'caller', to: 'mine' })
    const rowsBefore = rows()
    // Made already: the rule answers the facts as they stand, nothing to write.
    sessionsHandOver.mockImplementationOnce(async (from: string, to: string) => ({
      from,
      to,
      kind: 'fold',
      name: NAME,
      changed: false,
      renamed: [],
      nested: [],
      openers: [],
      work: [],
      fold: [],
      placeSuccessor: 'before'
    }))
    const moveItems = useSessionStore.getState().moveItems
    const moved = vi.fn(moveItems)
    useSessionStore.setState({ moveItems: moved })
    try {
      const again = await dispatch('handOver', {
        callerSessionId: 'other',
        sessionId: 'caller',
        to: 'mine'
      })
      expect(again).toMatchObject({
        ok: true,
        result: { groupId: 'g1', handover: { changed: false } }
      })
      expect(moved).not.toHaveBeenCalled()
      expect(rows()).toEqual(rowsBefore)
    } finally {
      useSessionStore.setState({ moveItems })
    }
  })

  it('brings the window’s memory of the opens in line, as main’s is on road B', async () => {
    useSessionStore.setState((state) => ({
      sessions: [...state.sessions, { id: 'memo', name: 'memo', sessionType: 'local' } as never]
    }))
    // Only this window's memory says the caller opened memo, and other.
    followOpener('memo', 'caller')
    followOpener('other', 'caller')
    await dispatch('handOver', { callerSessionId: 'caller', to: 'other' })
    const listed = await dispatch('list', {})
    const parents = new Map(
      (listed.result as { sessions: Array<{ id: string; parentId?: string }> }).sessions.map(
        (s) => [s.id, s.parentId]
      )
    )
    expect(parents.get('memo')).toBe('other')
    expect(parents.get('helper')).toBe('other')
    // other answered the caller in that memory alone: it takes the caller's opener.
    expect(parents.get('other')).toBe('coord')
    followOpener('memo', null)
    followOpener('other', null)
    followOpener('helper', null)
    // An open with handover keeps the same memory in line.
    followOpener('memo', 'other')
    await dispatch('openSession', { handover: 'other', callerSessionId: 'coord' })
    const after = await dispatch('list', {})
    const parent = (
      after.result as { sessions: Array<{ id: string; parentId?: string }> }
    ).sessions.find((s) => s.id === 'memo')?.parentId
    expect(parent).toBe('tab-1')
    followOpener('memo', null)
  })

  it('clave_hand_over offers a role a tab holds, and refuses two machines', async () => {
    const lane = { unit: 'lane-a', kind: 'lane', label: 'A', role: 'lead', standing: 'current' }
    useSessionStore.setState((state) => ({
      sessions: state.sessions.map((s) => (s.id === 'caller' ? { ...s, work: lane as never } : s))
    }))
    const offered = await dispatch('handOver', { callerSessionId: 'caller', to: 'other' })
    expect(offered).toMatchObject({ ok: true, result: { sessionId: 'caller' } })
    expect(sessionsChangeWork).toHaveBeenCalledExactlyOnceWith('caller', {
      type: 'offer',
      to: 'other'
    })
    expect(sessionsHandOver).not.toHaveBeenCalled()
    const split = await dispatch('handOver', { callerSessionId: 'other', to: srv('other') })
    expect(split).toMatchObject({ ok: false, error: HANDOVER_DIFFERENT_MACHINES })
    expect(sessionsHandOver).not.toHaveBeenCalled()
  })
})
