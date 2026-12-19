import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PtySpawnOptions } from '../pty-manager'
import { inMemorySessionWindows, installSessionWindows, type SessionWindowsPort } from './windows'

// The lifecycle must load and run without Electron (PRDCT-3293): the window
// is a key, and what reaches it goes through the session windows port.
vi.mock('electron', () => {
  throw new Error('the lifecycle imported electron')
})
const mocks = vi.hoisted(() => ({
  adoptable: [] as unknown[],
  loginShellEnvAsync: vi.fn(async () => ({}) as Record<string, string>),
  spawn: vi.fn(),
  kill: vi.fn<(id: string) => Promise<void>>(async () => {}),
  listeners: new Map<string, { onData: (d: string) => void; onExit: (c: number) => void }>(),
  // ── Wave 4: the restart and the state the shadow reads ──
  restartSpawn: vi.fn(),
  killAndWait: vi.fn(),
  tmuxNameOf: vi.fn((): string | null => null),
  discardSessionRecord: vi.fn(),
  getSessionRecord: vi.fn(() => undefined as unknown),
  setSessionDisplayName: vi.fn(),
  setSessionViewRecord: vi.fn(),
  transcript: true,
  // The terminal form of the family's selected profile (lane D, PRDCT-4427):
  // undefined when the selection is a terminal, left to the spawn.
  terminalProfile: vi.fn<(family: string) => string | undefined>(() => undefined),
  // Whether a saved profile still exists in the store (verifier round 2).
  profileExists: vi.fn<(family: string, id: string) => boolean>(() => true),
  writes: [] as [string, string][],
  states: new Map<string, { state: string; transport: string; viewId?: string }>(),
  preference: vi.fn<(key: string) => unknown>(() => undefined),
  lastWorkspace: vi.fn((): string | null => null),
  // PRDCT-6183: the Claude account a workspace names, and this host's accounts.
  workspaceAccount: vi.fn<(id: string) => string | undefined>(() => undefined),
  claudeAccounts: [] as { id: string; label: string; hasToken: boolean }[],
  scheduleTitle: vi.fn(),
  cleanupTitle: vi.fn(),
  clearState: vi.fn(),
  initializeWrites: vi.fn()
}))
vi.mock('../pty-manager', () => ({
  loginShellEnvAsync: mocks.loginShellEnvAsync,
  ptyManager: {
    spawn: mocks.spawn,
    kill: mocks.kill,
    attachListeners: (id: string, onData: (d: string) => void, onExit: (c: number) => void) =>
      mocks.listeners.set(id, { onData, onExit }),
    restartSpawn: mocks.restartSpawn,
    // The real kill ends the process, whose exit runs the listener the
    // lifecycle attached, before the kill resolves.
    killAndWait: async (id: string) => {
      mocks.killAndWait(id)
      mocks.listeners.get(id)?.onExit(0)
    },
    tmuxNameOf: mocks.tmuxNameOf,
    discardSessionRecord: mocks.discardSessionRecord,
    getSessionRecord: mocks.getSessionRecord,
    listAdoptableSessions: () => mocks.adoptable,
    setSessionDisplayName: mocks.setSessionDisplayName,
    setSessionViewRecord: mocks.setSessionViewRecord,
    hasConversation: () => mocks.transcript,
    terminalProfileFor: (family: string) => mocks.terminalProfile(family),
    profileExists: (family: string, id: string) => mocks.profileExists(family, id),
    getSession: (id: string) => (mocks.states.has(id) ? { id, alive: true } : undefined),
    write: (id: string, data: string) => void mocks.writes.push([id, data])
  }
}))
vi.mock('./session-manager', () => ({
  sessionManager: { get: (id: string) => mocks.states.get(id) }
}))
vi.mock('../workspace-manager', () => ({
  workspaceManager: {
    getLastActiveWorkspaceId: () => mocks.lastWorkspace(),
    claudeAccountOf: (id: string) => mocks.workspaceAccount(id),
    nameOf: (id: string) => (id === 'ws-1' ? 'Client A' : undefined)
  }
}))
vi.mock('../claude-accounts', () => ({
  claudeAccountsManager: { list: () => mocks.claudeAccounts }
}))
vi.mock('../title-generator', () => ({
  scheduleTitleGeneration: mocks.scheduleTitle,
  cleanup: mocks.cleanupTitle,
  notifyClear: vi.fn()
}))
vi.mock('../agent-state-manager', () => ({ clearState: mocks.clearState }))
// PRDCT-4448: the write ledger of a session this spawn creates starts complete.
vi.mock('../server/session-events', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/session-events')>()),
  initializeSessionWrites: (id: string) => mocks.initializeWrites(id)
}))
import {
  readScreen,
  restartSession,
  setTmuxPreferenceReader,
  spawnSession,
  stopSession,
  trackInput,
  typeIntoSession,
  withWorkspaceAccount
} from './lifecycle'
import { parentOf, resetLineageForTests, setParent } from './lineage'
import { hasScreen } from './terminal-screen'
import { getDraftShadow } from '../../shared/draft-shadow'

/** A windows port that records everything, with one live window `w1` on
 *  workspace `ws-1`. */
function windows(): {
  port: SessionWindowsPort
  sent: unknown[][]
  bound: Array<[string, string]>
  unbound: string[]
  stops: string[]
} {
  const sent: unknown[][] = []
  const bound: Array<[string, string]> = []
  const unbound: string[] = []
  const stops: string[] = []
  const memory = inMemorySessionWindows()
  const port: SessionWindowsPort = {
    workspaceOf: (key) => (key === 'w1' ? 'ws-1' : null),
    isLive: (key) => key === 'w1' || key === 'w2' || key === 'w7',
    primaryKey: () => 'w1',
    bind: (id, key) => {
      bound.push([id, key])
      memory.bind(id, key)
    },
    unbind: (id) => {
      unbound.push(id)
      memory.unbind(id)
    },
    windowOf: memory.windowOf,
    send: (key, channel, ...args) => {
      if (key === 'w1') sent.push([channel, ...args])
    },
    beforeStop: async (id) => {
      stops.push(`before:${id}`)
    }
  }
  installSessionWindows(port)
  return { port, sent, bound, unbound, stops }
}

let sequence = 0
const spawned = (id: string, extra: Partial<PtySpawnOptions> = {}): void => {
  mocks.spawn.mockImplementation(async (cwd: string, options: PtySpawnOptions) => ({
    id,
    cwd,
    folderName: cwd.split('/').pop(),
    alive: true,
    claudeSessionId: options.claudeMode === false ? null : `claude-${id}`,
    piSessionId: null,
    launchProfileId: options.launchProfileId,
    ...extra
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listeners.clear()
  mocks.preference.mockReturnValue(undefined)
  // The shell's reader of the tmux switch (the .clave handlers' file).
  setTmuxPreferenceReader(() => mocks.preference('tmuxMode'))
  mocks.lastWorkspace.mockReturnValue(null)
  mocks.workspaceAccount.mockReturnValue(undefined)
  mocks.claudeAccounts = []
})
afterEach(() => {
  installSessionWindows(null)
  setTmuxPreferenceReader(null)
  mocks.states.clear()
  mocks.writes.length = 0
  resetLineageForTests()
})

describe("a workspace's Claude account fills a spawn that picked none (PRDCT-6183)", () => {
  const accounts = [
    { id: 'default', label: 'Default', hasToken: false },
    { id: 'acct-build', label: 'Build login', hasToken: true },
    { id: 'acct-other', label: 'Other login', hasToken: true }
  ]
  const facts = (
    label: string | undefined,
    list = accounts
  ): {
    claudeAccountOf: () => string | undefined
    workspaceName: (id: string) => string | undefined
    accounts: () => typeof accounts
  } => ({
    claudeAccountOf: (): string | undefined => label,
    workspaceName: (id) => (id === 'ws-1' ? 'Client A' : undefined),
    accounts: () => list
  })
  it('a Claude spawn naming no account takes the one its workspace names', () => {
    expect(withWorkspaceAccount({ claudeMode: true }, 'ws-1', facts('Build login'))).toEqual({
      claudeMode: true,
      claudeProfileId: 'acct-build',
      claudeProfileLabel: 'Build login'
    })
    // `claude agents` runs on the Claude account too.
    expect(
      withWorkspaceAccount({ claudeAgentsMode: true }, 'ws-1', facts('Build login'))
    ).toMatchObject({ claudeProfileId: 'acct-build' })
  })
  it('an explicit account wins, the Default included', () => {
    const picked = { claudeMode: true, claudeProfileId: 'default', claudeProfileLabel: 'Default' }
    expect(withWorkspaceAccount(picked, 'ws-1', facts('Build login'))).toBe(picked)
  })
  it('a Resume or a record keeps what it had', () => {
    const resumed = { claudeMode: true, adoptSessionId: 'tab-1' }
    expect(withWorkspaceAccount(resumed, 'ws-1', facts('Build login'))).toBe(resumed)
  })
  it('another harness and a terminal are left alone', () => {
    for (const options of [
      { codexMode: true },
      { piMode: true },
      { opencodeMode: true },
      { antigravityMode: true },
      { vibeMode: true },
      { claudeMode: false }
    ] as PtySpawnOptions[])
      expect(withWorkspaceAccount(options, 'ws-1', facts('Build login'))).toBe(options)
  })
  it('no workspace, or one naming no account, changes nothing', () => {
    const options = { claudeMode: true }
    expect(withWorkspaceAccount(options, undefined, facts('Build login'))).toBe(options)
    expect(withWorkspaceAccount(options, 'ws-1', facts(undefined))).toBe(options)
  })
  it('a label that no longer resolves refuses the spawn in one sentence, never another account', () => {
    const options = { claudeMode: true }
    // Renamed or removed.
    expect(() => withWorkspaceAccount(options, 'ws-1', facts('Gone login'))).toThrow(
      'The workspace "Client A" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
    )
    // Now on two accounts.
    const twice = [...accounts, { id: 'acct-twin', label: 'Build login', hasToken: true }]
    expect(() => withWorkspaceAccount(options, 'ws-1', facts('Build login', twice))).toThrow(
      'The workspace "Client A" names the Claude account "Build login", which 2 accounts carry: rename one in Clave, then start again.'
    )
    // Matched by its exact label only.
    expect(() => withWorkspaceAccount(options, 'ws-1', facts('build login'))).toThrow(
      '"build login", which is no account of this machine'
    )
    // A workspace the registry has no name for is named by its id.
    expect(() => withWorkspaceAccount(options, 'ws-9', facts('Gone login'))).toThrow(
      'The workspace "ws-9" names'
    )
  })
  it('an account holding no sign-in is used all the same: the session shows its own sign-in message', () => {
    const signedOut = [
      { id: 'default', label: 'Default', hasToken: true },
      { id: 'acct-build', label: 'Build login', hasToken: false }
    ]
    expect(
      withWorkspaceAccount({ claudeMode: true }, 'ws-1', facts('Build login', signedOut))
    ).toEqual({
      claudeMode: true,
      claudeProfileId: 'acct-build',
      claudeProfileLabel: 'Build login'
    })
  })
  it("spawnSession runs a server window's launch with no pick on the workspace's account, before the title reads it", async () => {
    const id = `life-${++sequence}`
    windows()
    mocks.workspaceAccount.mockImplementation((ws) => (ws === 'ws-1' ? 'Build login' : undefined))
    mocks.claudeAccounts = accounts
    spawned(id)
    await spawnSession('w1', '/work/app', {})
    expect(mocks.spawn.mock.calls[0][1]).toMatchObject({
      workspaceId: 'ws-1',
      claudeProfileId: 'acct-build',
      claudeProfileLabel: 'Build login'
    })
    expect(mocks.scheduleTitle.mock.calls[0][4]).toMatchObject({ claudeProfileId: 'acct-build' })
  })
  it('spawnSession rejects with the sentence when the label no longer resolves, and spawns nothing', async () => {
    windows()
    mocks.workspaceAccount.mockReturnValue('Gone login')
    mocks.claudeAccounts = accounts
    await expect(spawnSession('w1', '/work/app', {})).rejects.toThrow(
      'The workspace "Client A" names the Claude account "Gone login", which is no account of this machine'
    )
    expect(mocks.spawn).not.toHaveBeenCalled()
  })
  it('spawnSession keeps an explicit account and a resumed one', async () => {
    windows()
    mocks.workspaceAccount.mockReturnValue('Build login')
    mocks.claudeAccounts = accounts
    const picked = `life-${++sequence}`
    spawned(picked)
    await spawnSession('w1', '/work/app', { claudeProfileId: 'acct-other' })
    expect(mocks.spawn.mock.calls[0][1]).toMatchObject({ claudeProfileId: 'acct-other' })
    const resumed = `life-${++sequence}`
    spawned(resumed)
    await spawnSession('w1', '/work/app', { adoptSessionId: resumed })
    expect(mocks.spawn.mock.calls[1][1]).not.toHaveProperty('claudeProfileId')
  })
})

describe('a session is spawned for a window named by its key', () => {
  it('stamps the workspace of the asking window and binds the session to it', async () => {
    const id = `life-${++sequence}`
    const { bound } = windows()
    spawned(id)
    const info = await spawnSession('w1', '/work/app', { claudeMode: false })
    expect(info).toMatchObject({ id, cwd: '/work/app', folderName: 'app', alive: true })
    expect(mocks.spawn).toHaveBeenCalledWith('/work/app', {
      claudeMode: false,
      tmuxMode: true,
      workspaceId: 'ws-1',
      windowKey: 'w1'
    })
    expect(bound).toEqual([[id, 'w1']])
  })
  it('waits for the login shell’s environment, never reading it synchronously (PRDCT-3527)', async () => {
    const id = `life-${++sequence}`
    windows()
    spawned(id)
    let release: (env: Record<string, string>) => void = () => {}
    mocks.loginShellEnvAsync.mockImplementationOnce(
      () => new Promise<Record<string, string>>((resolve) => (release = resolve))
    )
    const pending = spawnSession('w1', '/work/app', { claudeMode: false })
    await Promise.resolve()
    expect(mocks.spawn).not.toHaveBeenCalled()
    release({ PATH: '/opt/homebrew/bin' })
    await pending
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
  })
  it('a windowless caller falls back to the last active workspace and binds nothing', async () => {
    const id = `life-${++sequence}`
    const { bound } = windows()
    mocks.lastWorkspace.mockReturnValue('ws-last')
    spawned(id)
    await spawnSession(null, '/work/app', { claudeMode: false })
    expect(mocks.spawn.mock.calls[0][1]).toMatchObject({
      workspaceId: 'ws-last',
      windowKey: undefined
    })
    expect(bound).toEqual([])
  })
  it('honours the tmux preference and an explicit workspace over the window’s', async () => {
    const id = `life-${++sequence}`
    windows()
    mocks.preference.mockImplementation((key) => (key === 'tmuxMode' ? false : undefined))
    spawned(id)
    await spawnSession('w1', '/work/app', { claudeMode: false, workspaceId: 'ws-pinned' })
    expect(mocks.spawn.mock.calls[0][1]).toMatchObject({
      tmuxMode: false,
      workspaceId: 'ws-pinned'
    })
  })
  it('sends the terminal’s bytes and its exit to the window by key, and unbinds on exit', async () => {
    const id = `life-${++sequence}`
    const { sent, unbound } = windows()
    spawned(id)
    await spawnSession('w1', '/work/app', { claudeMode: false })
    const listeners = mocks.listeners.get(id)!
    listeners.onData('hello')
    listeners.onExit(3)
    expect(sent).toEqual([
      [`pty:data:${id}`, 'hello'],
      [`pty:exit:${id}`, 3]
    ])
    expect(unbound).toEqual([id])
    expect(mocks.cleanupTitle).toHaveBeenCalledWith(id)
    expect(mocks.clearState).toHaveBeenCalledWith(id)
  })
  it('names a fresh Claude session by its first message, on the asking window', async () => {
    const id = `life-${++sequence}`
    windows()
    spawned(id)
    await spawnSession('w1', '/work/app', { claudeProfileId: 'acct' })
    expect(mocks.scheduleTitle).toHaveBeenCalledWith(id, '/work/app', `claude-${id}`, 'w1', {
      workspaceId: 'ws-1',
      launchProfileId: undefined,
      claudeProfileId: 'acct',
      configDir: undefined
    })
  })
  it('answers the writing style the spawn applied, and no key for a tab on none (PRDCT-5166)', async () => {
    windows()
    const styled = `life-${++sequence}`
    spawned(styled, { writingStyle: 'quiet' } as Partial<PtySpawnOptions>)
    expect(await spawnSession('w1', '/work/app', {})).toMatchObject({
      id: styled,
      writingStyle: 'quiet'
    })
    const bare = `life-${++sequence}`
    spawned(bare)
    expect(await spawnSession('w1', '/work/app', {})).not.toHaveProperty('writingStyle')
  })
  it('a resumed Claude session keeps its name', async () => {
    const id = `life-${++sequence}`
    windows()
    spawned(id)
    await spawnSession('w1', '/work/app', { resumeSessionId: 'old' })
    expect(mocks.scheduleTitle).not.toHaveBeenCalled()
  })
  it('a windowless Claude session is still named, through the server’s events', async () => {
    const id = `life-${++sequence}`
    windows()
    spawned(id)
    await spawnSession(null, '/work/app', {})
    expect(mocks.scheduleTitle).toHaveBeenCalledWith(
      id,
      '/work/app',
      `claude-${id}`,
      null,
      expect.anything()
    )
  })
})

describe('a session is stopped', () => {
  it('lets the window finish first, then kills and unbinds', async () => {
    const id = `life-${++sequence}`
    const { stops, unbound } = windows()
    mocks.kill.mockImplementation(async (killed: string) => {
      stops.push(`kill:${killed}`)
    })
    await stopSession(id)
    expect(stops).toEqual([`before:${id}`, `kill:${id}`])
    expect(unbound).toEqual([id])
  })
})

// ── Wave 4, lane D: what the served agent tools stand on in the lifecycle ──

describe('what a terminal leaves for the served tools', () => {
  it('keeps what the terminal printed for a screen read, and forgets it at the exit', async () => {
    const id = `life-${++sequence}`
    windows()
    spawned(id)
    await spawnSession('w1', '/work/app', { claudeMode: false })
    mocks.states.set(id, { state: 'idle', transport: 'pty' })
    const listeners = mocks.listeners.get(id)!
    listeners.onData('$ make\r\nok\r\n')
    expect(hasScreen(id)).toBe(true)
    expect((await readScreen(id, 10)).lines).toEqual(['$ make', 'ok'])
    listeners.onExit(0)
    expect(hasScreen(id)).toBe(false)
    await expect(readScreen(id, 10)).rejects.toThrow('no terminal screen')
  })
  it('refuses a screen read of a chat tab', async () => {
    mocks.states.set('chat', { state: 'idle', transport: 'events' })
    await expect(readScreen('chat', 10)).rejects.toThrow('no terminal screen')
  })
  it('feeds the draft shadow from the keystrokes it writes, opaque while the agent is blocked', () => {
    const id = `life-${++sequence}`
    mocks.states.set(id, { state: 'idle', transport: 'pty' })
    trackInput(id, 'half')
    expect(getDraftShadow(id).snapshot()).toMatchObject({ text: 'half', confident: true })
    mocks.states.set(id, { state: 'blocked', transport: 'pty' })
    trackInput(id, 'y')
    expect(getDraftShadow(id).snapshot()).toMatchObject({ text: 'half', confident: false })
  })
  it('types into the terminal through the manager, never through the shadow', async () => {
    const id = `life-${++sequence}`
    mocks.states.set(id, { state: 'idle', transport: 'pty' })
    trackInput(id, 'draft')
    const out = await typeIntoSession(id, 'msg')
    expect(out).toEqual({ submitted: true, draftHandling: 'stashed-restored' })
    expect(mocks.writes.map(([, d]) => d)).toEqual([
      '\x7f'.repeat(5),
      '\x1b[200~msg\x1b[201~',
      '\r',
      '\x1b[200~draft\x1b[201~'
    ])
    expect(getDraftShadow(id).snapshot()).toMatchObject({ text: 'draft', confident: true })
    await expect(typeIntoSession('nobody', 'x')).rejects.toThrow('Unknown session: nobody')
  })
  it('forgets the parent link when the tab really ends', async () => {
    const id = `life-${++sequence}`
    windows()
    spawned(id)
    await spawnSession('w1', '/work/app', { claudeMode: false })
    setParent(id, 'coordinator')
    mocks.listeners.get(id)!.onExit(0)
    expect(parentOf(id)).toBeNull()
  })
})

describe('a restart on another account', () => {
  const plan = (id: string): void => {
    mocks.restartSpawn.mockReturnValue({
      cwd: '/work/app',
      options: { claudeMode: true, adoptSessionId: id, claudeProfileId: 'acc-2' },
      resumed: true,
      keepView: true
    })
  }
  it('keeps the tab in the window that holds it, with its parent link, its name and its page', async () => {
    const id = `life-${++sequence}`
    const { bound, unbound } = windows()
    spawned(id)
    await spawnSession('w1', '/work/app', { claudeMode: true })
    setParent(id, 'coordinator')
    plan(id)
    mocks.getSessionRecord.mockReturnValue({
      displayName: 'Lane D',
      userRenamed: true,
      view: { url: 'http://127.0.0.1:4814' }
    })
    spawned(id)
    const out = await restartSession(id, { claudeProfileId: 'acc-2' })
    expect(out).toMatchObject({ id, resumed: true })
    expect(mocks.spawn.mock.calls.at(-1)).toEqual([
      '/work/app',
      expect.objectContaining({ adoptSessionId: id, claudeProfileId: 'acc-2', windowKey: 'w1' })
    ])
    expect(unbound).toContain(id)
    expect(bound.at(-1)).toEqual([id, 'w1'])
    expect(parentOf(id)).toBe('coordinator')
    expect(mocks.setSessionDisplayName).toHaveBeenCalledWith(id, 'Lane D', true)
    expect(mocks.setSessionViewRecord).toHaveBeenCalledWith(id, { url: 'http://127.0.0.1:4814' })
  })
  it('brings the tab back in the view it was read in (PRDCT-4495)', async () => {
    const id = `life-${++sequence}`
    windows()
    spawned(id)
    await spawnSession('w1', '/work/app', { claudeMode: true })
    mocks.states.set(id, { state: 'idle', transport: 'events', viewId: 'clave.chat-view/terminal' })
    plan(id)
    spawned(id)
    await restartSession(id, { claudeProfileId: 'acc-2' })
    expect(mocks.spawn.mock.calls.at(-1)![1]).toMatchObject({
      claudeProfileId: 'acc-2',
      viewId: 'clave.chat-view/terminal'
    })
    // A tab with no view of its own takes the one a new tab opens in.
    mocks.states.set(id, { state: 'idle', transport: 'events' })
    plan(id)
    spawned(id)
    await restartSession(id, {})
    expect(mocks.spawn.mock.calls.at(-1)![1]).not.toHaveProperty('viewId')
    mocks.states.delete(id)
  })
  it('leaves the chat view behind when the tab moves to its terminal (lane D, PRDCT-4427)', async () => {
    const id = `life-${++sequence}`
    windows()
    spawned(id)
    await spawnSession('w1', '/work/app', { claudeMode: true })
    mocks.states.set(id, { state: 'idle', transport: 'events', viewId: 'clave.chat-view/lab' })
    mocks.restartSpawn.mockReturnValue({
      cwd: '/work/app',
      options: { claudeMode: true, adoptSessionId: id, resumeSessionId: 'conv-1' },
      resumed: true,
      keepView: false
    })
    spawned(id)
    await restartSession(id, { adapterId: 'pty' })
    expect(mocks.spawn.mock.calls.at(-1)![1]).not.toHaveProperty('viewId')
    // A move into a chat brings the view picked in its own plan.
    mocks.restartSpawn.mockReturnValue({
      cwd: '/work/app',
      options: { claudeMode: true, adoptSessionId: id, viewId: 'clave.chat-view/folio' },
      resumed: true,
      keepView: false
    })
    spawned(id)
    await restartSession(id, { adapterId: 'claude-chat', viewId: 'clave.chat-view/folio' })
    expect(mocks.spawn.mock.calls.at(-1)![1]).toMatchObject({ viewId: 'clave.chat-view/folio' })
    mocks.states.delete(id)
  })
  it('takes the key the caller names, and refuses a tab it did not spawn', async () => {
    const id = `life-${++sequence}`
    windows()
    spawned(id)
    await spawnSession('w1', '/work/app', { claudeMode: true })
    plan(id)
    spawned(id)
    await restartSession(id, {}, 'w2')
    expect(mocks.spawn.mock.calls.at(-1)![1]).toMatchObject({ windowKey: 'w2' })
    // A tab this process did not spawn and keeps no record of (PRDCT-4236:
    // with a record, the Resume rebuilds the spawn from it instead).
    mocks.restartSpawn.mockReturnValue(null)
    mocks.getSessionRecord.mockReturnValue(undefined)
    await expect(restartSession('other', {})).rejects.toThrow(
      'This session is not running and left no record to resume from.'
    )
  })
})

describe('a Resume of a running tab is refused on this Mac too (PRDCT-4193, round 3 C2)', () => {
  const plan = (id: string): void => {
    mocks.restartSpawn.mockReturnValue({
      cwd: '/work/app',
      options: { claudeMode: true, adoptSessionId: id, claudeProfileId: 'acc-2' },
      resumed: true,
      keepView: true
    })
  }
  it('resumes a session this process never spawned from its record, and refuses one with no record (PRDCT-4236)', async () => {
    const id = `life-${++sequence}`
    windows()
    mocks.restartSpawn.mockReturnValue(null)
    mocks.getSessionRecord.mockReturnValue({
      id,
      cwd: '/work/app',
      folderName: 'app',
      claudeMode: true,
      antigravityMode: false,
      codexMode: false,
      piMode: false,
      claudeAgentsMode: false,
      dangerousMode: true,
      claudeSessionId: 'conv-1',
      claudeProfileId: 'acct-gone',
      displayName: 'Account gone',
      userRenamed: true
    })
    spawned(id)
    await expect(restartSession(id, { onlyIfStopped: true })).resolves.toMatchObject({
      id,
      resumed: true
    })
    const [cwd, options] = mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions]
    expect(cwd).toBe('/work/app')
    expect(options).toMatchObject({
      adoptSessionId: id,
      resumeSessionId: 'conv-1',
      claudeMode: true,
      dangerousMode: true,
      claudeProfileId: 'acct-gone'
    })
    // The account the caller names lays over the record's.
    spawned(id)
    await restartSession(id, { claudeProfileId: 'acct-2', claudeProfileLabel: 'Two' })
    expect((mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions])[1]).toMatchObject({
      claudeProfileId: 'acct-2',
      resumeSessionId: 'conv-1'
    })
    mocks.getSessionRecord.mockReturnValue(undefined)
    mocks.adoptable = []
    await expect(restartSession(`life-${++sequence}`, {})).rejects.toThrow(
      'This session is not running and left no record to resume from.'
    )
  })
  // PRDCT-5399: a tab its server's restart left stopped is restarted from its
  // record. A move closes the limit report there, as a live tab's restart
  // does; a Resume leaves the record's, which the spawn reads back.
  it('a stopped record’s move closes its limit report, a Resume keeps it (PRDCT-5399)', async () => {
    const id = `life-${++sequence}`
    windows()
    mocks.restartSpawn.mockReturnValue(null)
    mocks.getSessionRecord.mockReturnValue({
      id,
      adapterId: 'claude-chat',
      cwd: '/work/app',
      folderName: 'app',
      claudeMode: true,
      antigravityMode: false,
      codexMode: false,
      piMode: false,
      claudeAgentsMode: false,
      dangerousMode: false,
      claudeSessionId: 'conv-1',
      claudeProfileId: 'work',
      limitReported: { scope: 'credits' }
    })
    const last = (): PtySpawnOptions =>
      (mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions])[1]
    spawned(id)
    await restartSession(id, { onlyIfStopped: true })
    expect(last().limitReported).toBeUndefined()
    expect(last().adoptSessionId).toBe(id)
    spawned(id)
    await restartSession(id, { claudeProfileId: 'work', claudeProfileLabel: 'Work' })
    expect(last().limitReported).toBeUndefined()
    spawned(id)
    await restartSession(id, { claudeProfileId: 'play', claudeProfileLabel: 'Play' })
    expect(last().limitReported).toBeNull()
    spawned(id)
    await restartSession(id, {
      adapterId: 'codex-chat',
      model: 'gpt-5.5',
      codexAccountId: 'c1'
    })
    expect(last().limitReported).toBeNull()
    spawned(id)
    await restartSession(id, { adapterId: 'pty' })
    expect(last().limitReported).toBeNull()
  })
  it('moves a stopped record to another provider the way a live tab moves (PRDCT-4300)', async () => {
    const id = `life-${++sequence}`
    windows()
    mocks.restartSpawn.mockReturnValue(null)
    mocks.getSessionRecord.mockReturnValue({
      id,
      adapterId: 'claude-chat',
      cwd: '/work/app',
      folderName: 'app',
      claudeMode: true,
      antigravityMode: false,
      codexMode: false,
      piMode: false,
      claudeAgentsMode: false,
      dangerousMode: false,
      claudeSessionId: 'conv-1',
      claudeProfileId: 'work'
    })
    spawned(id)
    await expect(
      restartSession(id, {
        adapterId: 'codex-chat',
        model: 'gpt-5.5',
        resume: 'thread-7',
        codexAccountId: 'c1',
        continuedFrom: { provider: 'claude', road: 'converted' }
      })
    ).resolves.toMatchObject({ id, resumed: true })
    const [, options] = mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions]
    expect(options).toMatchObject({
      adoptSessionId: id,
      codexMode: true,
      claudeMode: false,
      launchProfileId: 'codex-chat',
      resumeSessionId: 'thread-7',
      model: 'gpt-5.5',
      codexAccountId: 'c1',
      continuedFrom: { provider: 'claude', road: 'converted' }
    })
    expect(options.claudeSessionId).toBeUndefined()
    expect(options.claudeProfileId).toBeUndefined()
  })
  it('moves a stopped Claude terminal record into its chat on the same conversation, and a chat record back (lane D, PRDCT-4427)', async () => {
    const id = `life-${++sequence}`
    windows()
    mocks.restartSpawn.mockReturnValue(null)
    const terminal = {
      id,
      adapterId: 'pty',
      cwd: '/work/app',
      folderName: 'app',
      claudeMode: true,
      antigravityMode: false,
      codexMode: false,
      piMode: false,
      claudeAgentsMode: false,
      dangerousMode: false,
      claudeSessionId: 'conv-1',
      claudeProfileId: 'work',
      launchProfileId: 'claude-default'
    }
    mocks.getSessionRecord.mockReturnValue(terminal)
    spawned(id)
    await expect(
      restartSession(id, { adapterId: 'claude-chat', viewId: 'clave.chat-view/lab' })
    ).resolves.toMatchObject({ id, resumed: true })
    const [, chat] = mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions]
    expect(chat).toMatchObject({
      adoptSessionId: id,
      // The chat form of the saved profile the terminal ran (verifier round 1, Minor 3).
      launchProfileId: 'chat:claude:claude-default',
      resumeSessionId: 'conv-1',
      viewId: 'clave.chat-view/lab',
      claudeProfileId: 'work'
    })
    // Back to the terminal: resumed when the transcript exists, else under its id.
    mocks.getSessionRecord.mockReturnValue({
      ...terminal,
      adapterId: 'claude-chat',
      launchProfileId: 'claude-chat'
    })
    mocks.transcript = false
    spawned(id)
    await restartSession(id, { adapterId: 'pty' })
    const [, back] = mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions]
    expect(back.launchProfileId).toBeUndefined()
    expect(back.resumeSessionId).toBeUndefined()
    expect(back.claudeSessionId).toBe('conv-1')
    mocks.transcript = true
    // A terminal record with no conversation is refused, never opened fresh.
    mocks.getSessionRecord.mockReturnValue({
      ...terminal,
      claudeMode: false,
      codexMode: true,
      claudeSessionId: undefined
    })
    await expect(restartSession(id, { adapterId: 'codex-chat' })).rejects.toThrow(
      'This terminal has no conversation to carry into a chat yet.'
    )
  })
  // Lane D (PRDCT-4427, verifier round 1 Minor 2 and mutation 5).
  const stoppedChat = (id: string): Record<string, unknown> => ({
    id,
    adapterId: 'claude-chat',
    cwd: '/work/app',
    folderName: 'app',
    claudeMode: true,
    antigravityMode: false,
    codexMode: false,
    piMode: false,
    claudeAgentsMode: false,
    dangerousMode: false,
    claudeSessionId: 'conv-1',
    launchProfileId: 'claude-chat'
  })
  it("moves a stopped Claude chat to the terminal's profile when the workspace's selected profile is the chat one (lane D, PRDCT-4427)", async () => {
    const id = `life-${++sequence}`
    windows()
    mocks.restartSpawn.mockReturnValue(null)
    mocks.getSessionRecord.mockReturnValue(stoppedChat(id))
    // The selection is the chat: its terminal form is the built-in terminal.
    mocks.terminalProfile.mockImplementationOnce((family) => `builtin-${family}`)
    spawned(id)
    await restartSession(id, { adapterId: 'pty', onlyIfStopped: true })
    const [, options] = mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions]
    expect(options).toMatchObject({
      adoptSessionId: id,
      claudeMode: true,
      launchProfileId: 'builtin-claude',
      resumeSessionId: 'conv-1'
    })
    expect(mocks.terminalProfile).toHaveBeenCalledWith('claude')
  })
  it('a stopped chat moved to the terminal comes back with no view, even while its stopped handle is held (lane D, PRDCT-4427)', async () => {
    const id = `life-${++sequence}`
    windows()
    mocks.restartSpawn.mockReturnValue(null)
    mocks.getSessionRecord.mockReturnValue(stoppedChat(id))
    // The ended chat's handle still names the view it was read in.
    mocks.states.set(id, { state: 'ended', transport: 'events', viewId: 'clave.chat-view/lab' })
    spawned(id)
    await restartSession(id, { adapterId: 'pty', onlyIfStopped: true })
    const [, options] = mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions]
    expect(options.viewId).toBeUndefined()
    expect(options.resumeSessionId).toBe('conv-1')
    mocks.states.delete(id)
  })
  // Verifier round 2, the Gap (mutation 13) and the Major, on the stopped-record road.
  it("a stopped chat on a saved profile's chat form lands on that saved profile's terminal, or the selection's once it is deleted (lane D, PRDCT-4427)", async () => {
    const id = `life-${++sequence}`
    windows()
    mocks.restartSpawn.mockReturnValue(null)
    mocks.getSessionRecord.mockReturnValue({
      ...stoppedChat(id),
      launchProfileId: 'chat:claude:work'
    })
    mocks.terminalProfile.mockImplementation((family) => `builtin-${family}`)
    spawned(id)
    await restartSession(id, { adapterId: 'pty', onlyIfStopped: true })
    const [, live] = mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions]
    expect(live.launchProfileId).toBe('work')
    expect(mocks.profileExists).toHaveBeenCalledWith('claude', 'work')
    // `work` deleted since: the selection's terminal, never the gone id.
    mocks.profileExists.mockReturnValue(false)
    spawned(id)
    await restartSession(id, { adapterId: 'pty', onlyIfStopped: true })
    const [, gone] = mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions]
    expect(gone.launchProfileId).toBe('builtin-claude')
    mocks.profileExists.mockReturnValue(true)
    mocks.terminalProfile.mockImplementation(() => undefined)
  })
  it('a stopped terminal on a saved profile deleted since moves into the built-in chat (lane D, PRDCT-4427)', async () => {
    const id = `life-${++sequence}`
    windows()
    mocks.restartSpawn.mockReturnValue(null)
    mocks.getSessionRecord.mockReturnValue({
      ...stoppedChat(id),
      adapterId: 'pty',
      launchProfileId: 'work'
    })
    spawned(id)
    await restartSession(id, { adapterId: 'claude-chat', viewId: 'clave.chat-view/lab' })
    const [, live] = mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions]
    expect(live.launchProfileId).toBe('chat:claude:work')
    mocks.profileExists.mockReturnValue(false)
    spawned(id)
    await restartSession(id, { adapterId: 'claude-chat', viewId: 'clave.chat-view/lab' })
    const [, gone] = mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions]
    expect(gone).toMatchObject({ launchProfileId: 'claude-chat', resumeSessionId: 'conv-1' })
    mocks.profileExists.mockReturnValue(true)
  })
  // Verifier round 2, the Note: `resumed` says what the plan resumes.
  it('a stopped chat whose conversation has no transcript reports no resume when its terminal starts under the id (lane D, PRDCT-4427)', async () => {
    const id = `life-${++sequence}`
    windows()
    mocks.restartSpawn.mockReturnValue(null)
    mocks.getSessionRecord.mockReturnValue(stoppedChat(id))
    mocks.transcript = false
    spawned(id)
    const fresh = await restartSession(id, { adapterId: 'pty', onlyIfStopped: true })
    const [, options] = mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions]
    expect(options.claudeSessionId).toBe('conv-1')
    expect(fresh.resumed).toBe(false)
    mocks.transcript = true
    spawned(id)
    const resumed = await restartSession(id, { adapterId: 'pty', onlyIfStopped: true })
    expect(resumed.resumed).toBe(true)
  })

  it('finds a record keyed by its tmux name, spawns under the window that placed it, and offers the tmux name (round 2, N-F1, N-F2, N-F5)', async () => {
    const id = `life-${++sequence}`
    windows()
    mocks.restartSpawn.mockReturnValue(null)
    mocks.getSessionRecord.mockReturnValue(undefined)
    mocks.adoptable = [
      {
        id,
        tmuxName: 'clave-root-abc123',
        cwd: '/work/app',
        folderName: 'app',
        claudeMode: true,
        antigravityMode: false,
        codexMode: false,
        piMode: false,
        claudeAgentsMode: false,
        dangerousMode: false,
        claudeSessionId: 'conv-2',
        claudeProfileId: 'acct-kept',
        windowKey: 'w7',
        displayName: 'Old tmux tab'
      }
    ]
    spawned(id)
    // An account field the caller leaves undefined never erases the record's.
    await expect(
      restartSession(id, { onlyIfStopped: true, claudeProfileId: undefined })
    ).resolves.toMatchObject({ id, resumed: true })
    const [cwd, options] = mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions]
    expect(cwd).toBe('/work/app')
    expect(options).toMatchObject({
      adoptSessionId: id,
      adoptTmuxName: 'clave-root-abc123',
      resumeSessionId: 'conv-2',
      claudeProfileId: 'acct-kept',
      windowKey: 'w7'
    })
    mocks.adoptable = []
  })

  it('resumes a record-only tab without the kill that would discard its record, then drops a tmux-keyed record the spawn did not take', async () => {
    // A restart places stopped tabs without a process (PRDCT-4236); their
    // close for good discards the record, and a Resume must not go that way.
    const id = `life-${++sequence}`
    windows()
    mocks.restartSpawn.mockReturnValue(null)
    mocks.getSessionRecord.mockReturnValue(undefined)
    mocks.tmuxNameOf.mockReturnValue(null)
    mocks.adoptable = [
      {
        id,
        tmuxName: 'clave-root-chat01',
        cwd: '/work/app',
        folderName: 'app',
        claudeMode: true,
        antigravityMode: false,
        codexMode: false,
        piMode: false,
        claudeAgentsMode: false,
        dangerousMode: false,
        claudeSessionId: 'conv-3',
        windowKey: 'w7'
      }
    ]
    spawned(id)
    await restartSession(id, { onlyIfStopped: true })
    expect(mocks.killAndWait).not.toHaveBeenCalled()
    expect(mocks.discardSessionRecord).toHaveBeenCalledWith('clave-root-chat01')

    // The spawn that took the tmux name keeps its record.
    mocks.discardSessionRecord.mockClear()
    mocks.tmuxNameOf.mockReturnValue('clave-root-chat01')
    await restartSession(id, { onlyIfStopped: true })
    expect(mocks.discardSessionRecord).not.toHaveBeenCalled()
    mocks.tmuxNameOf.mockReturnValue(null)
    mocks.adoptable = []
  })

  it('a Resume from a tmux-keyed record carries the work the tab does (PRDCT-4123)', async () => {
    const id = `life-${++sequence}`
    windows()
    const work = {
      unit: 'stable-wave/lane-a',
      kind: 'lane',
      label: 'Lane A',
      role: 'lead',
      standing: 'current',
      joinedAt: 1,
      since: 1
    }
    mocks.restartSpawn.mockReturnValue(null)
    mocks.getSessionRecord.mockReturnValue(undefined)
    mocks.adoptable = [
      {
        id,
        tmuxName: 'clave-root-work01',
        cwd: '/work/app',
        folderName: 'app',
        claudeMode: true,
        antigravityMode: false,
        codexMode: false,
        piMode: false,
        claudeAgentsMode: false,
        dangerousMode: false,
        claudeSessionId: 'conv-4',
        windowKey: 'w7',
        work
      }
    ]
    spawned(id)
    await restartSession(id, { onlyIfStopped: true })
    const [, options] = mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions]
    expect(options.work).toEqual(work)
    mocks.adoptable = []
  })

  it('a record naming a window that no longer exists resumes under the primary window (round 3, R3-F1)', async () => {
    const id = `life-${++sequence}`
    windows()
    mocks.restartSpawn.mockReturnValue(null)
    mocks.getSessionRecord.mockReturnValue({
      id,
      cwd: '/work/app',
      folderName: 'app',
      claudeMode: true,
      antigravityMode: false,
      codexMode: false,
      piMode: false,
      claudeAgentsMode: false,
      dangerousMode: false,
      claudeSessionId: 'conv-3',
      windowKey: 'gone-window'
    })
    spawned(id)
    await expect(restartSession(id, { onlyIfStopped: true })).resolves.toMatchObject({ id })
    expect((mocks.spawn.mock.calls.at(-1) as [string, PtySpawnOptions])[1]).toMatchObject({
      windowKey: 'w1'
    })
  })

  it('rejects with onlyIfStopped while the session runs, and restarts an ended one', async () => {
    const id = `life-${++sequence}`
    windows()
    spawned(id)
    await spawnSession('w1', '/work/app', { claudeMode: true })
    plan(id)
    spawned(id)
    mocks.states.set(id, { id, state: 'working' } as never)
    await expect(restartSession(id, { onlyIfStopped: true })).rejects.toThrow(
      'This session is running; there is nothing to resume.'
    )
    expect(mocks.restartSpawn).not.toHaveBeenCalled()
    mocks.states.set(id, { id, state: 'ended' } as never)
    await expect(restartSession(id, { onlyIfStopped: true })).resolves.toMatchObject({ id })
    // A move to another account restarts a running session, as before.
    mocks.states.set(id, { id, state: 'working' } as never)
    plan(id)
    spawned(id)
    await expect(restartSession(id, { claudeProfileId: 'acc-2' })).resolves.toMatchObject({ id })
  })
})

describe('a new session starts with a complete write ledger (PRDCT-4448)', () => {
  it('initializes the ledger of a session this spawn creates, never of one it adopts', async () => {
    windows()
    const fresh = `life-${++sequence}`
    spawned(fresh)
    mocks.initializeWrites.mockClear()
    await spawnSession('w1', '/work/app', { claudeMode: false })
    // A session nobody could have written to: an id it never saw is absent, not unknown.
    expect(mocks.initializeWrites.mock.calls).toEqual([[fresh]])
    const adopted = `life-${++sequence}`
    spawned(adopted)
    mocks.initializeWrites.mockClear()
    await spawnSession('w1', '/work/app', { claudeMode: false, adoptSessionId: adopted })
    // An adopted session may have been written to before: its ledger is never declared complete.
    expect(mocks.initializeWrites).not.toHaveBeenCalled()
  })
})
