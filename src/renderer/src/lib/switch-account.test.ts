import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '../store/session-types'
import {
  useClaudeAccountsUsage,
  useCodexAccountsUsage,
  type AccountUsageSummary
} from '../store/usage-store'
import {
  useAccountPolicyStore,
  loadAccountPolicy,
  subscribeAccountLaunchPolicy
} from '../store/account-policy-store'
import { useCodexAccountStore } from '../store/codex-account-store'
import { useClaudeProfileStore } from '../store/claude-profile-store'
import { useWorkspaceStore } from '../store/workspace-store'
import { LOCAL_SERVER_ID, resourceKey } from '@clave/contract/fleet'
import {
  sessionAccountExhausted,
  sessionAccountUsage,
  sessionSwitchTargets,
  accountForLaunch,
  nextAccountFor,
  landingForSession,
  resolveAccountRef,
  connectionsForModel,
  heldByWorkspaceAccount,
  resolveSessionAccountRef,
  switchSessionAccount,
  workspaceClaudeAccountId
} from './switch-account'
import { useSessionStore } from '../store/session-store'
import { useServerSettingsStore, type ServerSettings } from '../store/server-settings-state'

vi.mock('../store/session-store', () => ({ useSessionStore: {} }))

const windows = [
  {
    key: 'all',
    label: 'Overall',
    kind: 'weekly_all',
    scope: null,
    usedPercentage: 25,
    severity: null,
    resetsAt: null
  },
  {
    key: 'fable',
    label: 'Fable',
    kind: 'weekly_scoped',
    scope: 'Fable',
    usedPercentage: 100,
    severity: 'critical' as const,
    resetsAt: null
  }
]
const summary: AccountUsageSummary = { status: 'ready', error: null, windows, tightest: windows[1] }
const session = (model?: string): Session =>
  ({ sessionType: 'local', claudeMode: true, model, claudeProfileId: 'default' }) as Session
const originalProfiles = useClaudeProfileStore.getState().profiles

afterEach(() => {
  useClaudeAccountsUsage.setState({ byAccount: {} })
  useCodexAccountsUsage.setState({ byAccount: {} })
  useClaudeProfileStore.setState({ profiles: originalProfiles })
})

describe('session account quota', () => {
  it('uses model context for the exhaustion flag shared by MCP and account policy', () => {
    useClaudeAccountsUsage.setState({ byAccount: { default: summary } })
    expect(sessionAccountExhausted(session('opus'))).toBe(false)
    expect(sessionAccountExhausted(session('sonnet'))).toBe(false)
    expect(sessionAccountExhausted(session())).toBe(false)
    expect(sessionAccountExhausted(session('claude-fable-5'))).toBe(true)
    expect(sessionAccountUsage(session('opus'))?.tightest?.key).toBe('all')
    expect(useClaudeAccountsUsage.getState().byAccount.default).toBe(summary)
  })

  it('keeps an account with exhausted Fable quota available to an Opus switch', () => {
    const spare = { ...originalProfiles[0], id: 'spare', label: 'Spare', hasToken: true }
    useClaudeProfileStore.setState({ profiles: [...originalProfiles, spare] })
    useClaudeAccountsUsage.setState({ byAccount: { spare: summary } })
    const target = sessionSwitchTargets(session('opus')).find((t) => t.id === 'spare')
    expect(target?.exhausted).toBe(false)
    expect(target?.suggested).toBe(true)
    expect(target?.summary?.tightest?.key).toBe('all')
    expect(nextAccountFor(session('opus'))).toBe('spare')
    expect(sessionSwitchTargets(session('fable')).find((t) => t.id === 'spare')?.exhausted).toBe(
      true
    )
  })

  it('still applies shared exhaustion to Claude, and the family rule to Codex’s model buckets', () => {
    const shared = { ...windows[0], usedPercentage: 99 }
    useClaudeAccountsUsage.setState({
      byAccount: { default: { ...summary, windows: [shared, windows[1]] } }
    })
    expect(sessionAccountExhausted(session('opus'))).toBe(true)
    // Codex: Spark's own block is a family cap; a session on another model
    // is judged on the shared week alone, one on Spark on both.
    const week = { ...windows[0], key: 'week', usedPercentage: 30 }
    const spark = {
      ...windows[1],
      key: 'spark',
      kind: 'session',
      scope: 'Spark',
      label: 'Spark 5h'
    }
    useCodexAccountsUsage.setState({
      byAccount: { default: { ...summary, windows: [week, spark], tightest: week } }
    })
    const codex = { ...session('gpt-5.3-codex'), claudeMode: false, codexMode: true }
    expect(sessionAccountUsage(codex)?.windows).toEqual([week])
    expect(sessionAccountExhausted(codex)).toBe(false)
    const onSpark = { ...codex, model: 'gpt-5.3-codex-spark' }
    expect(sessionAccountUsage(onSpark)?.tightest?.key).toBe('spark')
    expect(sessionAccountExhausted(onSpark)).toBe(true)
  })
})

describe('the launch picks its account for the model it will run', () => {
  afterEach(() => {
    useClaudeProfileStore.setState({ selectedProfileId: 'default' })
  })
  it('lands a launch on Opus on an account whose Fable cap is out, and skips it for Fable', () => {
    const spare = { ...originalProfiles[0], id: 'spare', label: 'Spare', hasToken: true }
    useClaudeProfileStore.setState({
      profiles: [...originalProfiles, spare],
      selectedProfileId: 'default'
    })
    // The selected account: its Fable week spent, 75% of its week left.
    // The spare: open everywhere.
    const open = { ...windows[0], usedPercentage: 10 }
    useClaudeAccountsUsage.setState({
      byAccount: {
        default: summary,
        spare: { status: 'ready', error: null, windows: [open], tightest: open }
      }
    })
    expect(accountForLaunch('claude', undefined, 'claude-opus-5-5').id).toBe('default')
    expect(accountForLaunch('claude', undefined, 'claude-fable-5-1').id).toBe('spare')
    // No model: the shared caps alone decide, and they have room.
    expect(accountForLaunch('claude').id).toBe('default')
    // A named account is an instruction, whatever its caps.
    expect(accountForLaunch('claude', 'default', 'claude-fable-5-1').id).toBe('default')
    // The agent road: "any" (and no account) resolves through the same pick
    // for the same model.
    expect(resolveAccountRef('claude', 'any', 'claude-fable-5-1').id).toBe('spare')
    expect(resolveAccountRef('claude', undefined, 'claude-fable-5-1').id).toBe('spare')
    expect(resolveAccountRef('claude', 'any', 'claude-opus-5-5').id).toBe('default')
  })
  it('moves a tab to the open account with the most of its week left, not the next in the ring', () => {
    const second = { ...originalProfiles[0], id: 'second', label: 'Second', hasToken: true }
    const third = { ...originalProfiles[0], id: 'third', label: 'Third', hasToken: true }
    useClaudeProfileStore.setState({ profiles: [...originalProfiles, second, third] })
    const week = (used: number): AccountUsageSummary => {
      const w = { ...windows[0], usedPercentage: used }
      return { status: 'ready', error: null, windows: [w], tightest: w }
    }
    // Leaving default: the ring says Second next, but Third has far more week.
    useClaudeAccountsUsage.setState({
      byAccount: { default: week(97), second: week(80), third: week(10) }
    })
    expect(nextAccountFor(session('opus'))).toBe('third')
  })
  it('judges a Codex launch and a Codex move for the model too: Spark’s bucket is a family', () => {
    useCodexAccountStore.setState({
      accounts: [
        { id: 'default', label: 'Default', kind: 'chatgpt', hasCredential: true },
        { id: 'spare', label: 'Spare', kind: 'chatgpt', hasCredential: true }
      ],
      selectedAccountId: 'default'
    })
    const week = { ...windows[0], key: 'week', usedPercentage: 30 }
    const spark = {
      ...windows[1],
      key: 'spark',
      kind: 'session',
      scope: 'Spark',
      label: 'Spark 5h'
    }
    const open = { ...windows[0], key: 'open', usedPercentage: 10 }
    useCodexAccountsUsage.setState({
      byAccount: {
        default: { status: 'ready', error: null, windows: [week, spark], tightest: week },
        spare: { status: 'ready', error: null, windows: [open], tightest: open }
      }
    })
    expect(accountForLaunch('codex', undefined, 'gpt-5.3-codex-spark').id).toBe('spare')
    expect(accountForLaunch('codex', undefined, 'gpt-5.3-codex').id).toBe('default')
    expect(accountForLaunch('codex').id).toBe('default')
    const onSpark = {
      ...session('gpt-5.3-codex-spark'),
      claudeMode: false,
      codexMode: true,
      codexAccountId: 'default'
    }
    expect(nextAccountFor(onSpark)).toBe('spare')
    expect(sessionSwitchTargets(onSpark).find((t) => t.id === 'spare')?.suggested).toBe(true)
    useCodexAccountStore.setState({
      accounts: [{ id: 'default', label: 'Default', kind: 'chatgpt', hasCredential: true }],
      selectedAccountId: 'default'
    })
  })
  it('skips an account whose SHARED cap is out for every model', () => {
    const spare = { ...originalProfiles[0], id: 'spare', label: 'Spare', hasToken: true }
    useClaudeProfileStore.setState({
      profiles: [...originalProfiles, spare],
      selectedProfileId: 'default'
    })
    const spent = { ...windows[0], usedPercentage: 97 }
    const open = { ...windows[0], usedPercentage: 10 }
    useClaudeAccountsUsage.setState({
      byAccount: {
        default: { status: 'ready', error: null, windows: [spent], tightest: spent },
        spare: { status: 'ready', error: null, windows: [open], tightest: open }
      }
    })
    expect(accountForLaunch('claude', undefined, 'claude-opus-5-5').id).toBe('spare')
    expect(accountForLaunch('claude').id).toBe('spare')
  })
})

// PRDCT-6183: a workspace of this Mac names the Claude account its sessions
// run on when none is picked.
describe("the window's launch in a workspace naming a Claude account", () => {
  const workspace = (id: string, claudeAccount?: string): Record<string, unknown> => ({
    id,
    name: id === 'acme' ? 'Client A' : id,
    rootDir: `/work/${id}`,
    profileFile: null,
    createdAt: 1,
    ...(claudeAccount !== undefined && { claudeAccount })
  })
  const build = { ...originalProfiles[0], id: 'build', label: 'Build login', hasToken: true }
  const spare = { ...originalProfiles[0], id: 'spare', label: 'Spare', hasToken: true }
  afterEach(() => {
    useWorkspaceStore.setState({ workspaces: [], serverWorkspaces: {} })
    useClaudeProfileStore.setState({ selectedProfileId: 'default' })
    useAccountPolicyStore.setState({ useRecommendedAccount: false })
  })
  const setUp = (
    label: string | undefined,
    profiles = [...originalProfiles, build, spare]
  ): void => {
    useClaudeProfileStore.setState({ profiles, selectedProfileId: 'default' })
    useWorkspaceStore.setState({
      workspaces: [workspace('acme', label), workspace('bare')] as never
    })
  }
  it('nothing picked starts on its account; another workspace on the selection', () => {
    setUp('Build login')
    expect(accountForLaunch('claude', undefined, undefined, 'acme').id).toBe('build')
    expect(accountForLaunch('claude', undefined, undefined, 'bare').id).toBe('default')
    expect(accountForLaunch('claude').id).toBe('default')
    // The pinned groups' and the agents' road: nothing named, the workspace's.
    expect(resolveAccountRef('claude', undefined, undefined, 'acme').id).toBe('build')
  })
  it('an explicit pick wins, the Default included; "any" is not a pick and stays on it (F4)', () => {
    setUp('Build login')
    expect(accountForLaunch('claude', 'spare', undefined, 'acme').id).toBe('spare')
    expect(accountForLaunch('claude', 'default', undefined, 'acme').id).toBe('default')
    expect(resolveAccountRef('claude', 'Spare', undefined, 'acme').id).toBe('spare')
    expect(resolveAccountRef('claude', 'any', undefined, 'acme').id).toBe('build')
    // Elsewhere, `any` is the pool's pick as before.
    expect(resolveAccountRef('claude', 'any', undefined, 'bare').id).toBe('default')
  })
  it("a remembered pick that is no account any more is nothing picked: the workspace's account (verifier F3)", () => {
    // The verifier's case: "acme" naming "Spare login", a remembered id gone.
    setUp('Spare login', [...originalProfiles, build, { ...spare, label: 'Spare login' }])
    expect(accountForLaunch('claude', 'removed-account-id', undefined, 'acme').id).toBe('spare')
    expect(accountForLaunch('claude', undefined, undefined, 'acme').id).toBe('spare')
    // Outside such a workspace, the pool's pick as before (the verifier saw build).
    expect(accountForLaunch('claude', 'removed-account-id', undefined, 'bare').id).toBe('build')
    // An account on this Mac picked by a person is kept, even with no sign-in.
    setUp('Spare login', [
      ...originalProfiles,
      { ...build, hasToken: false },
      { ...spare, label: 'Spare login' }
    ])
    expect(accountForLaunch('claude', 'build', undefined, 'acme').id).toBe('build')
  })
  it("the launcher suggests the workspace's account, at its limit too; none when its label is gone; elsewhere as before", () => {
    setUp('Build login')
    useClaudeAccountsUsage.setState({ byAccount: { build: summary } })
    const suggested = (workspaceId?: string): string[] =>
      connectionsForModel('claude', 'claude-fable-5', LOCAL_SERVER_ID, workspaceId)
        .filter((c) => c.suggested)
        .map((c) => c.id)
    // Its Fable week spent, "Build login" is still where a plain launch goes.
    expect(suggested('acme')).toEqual(['build'])
    expect(suggested('bare')).toEqual(suggested())
    expect(suggested('bare')).not.toContain('build')
    setUp('Gone login')
    expect(suggested('acme')).toEqual([])
  })
  it("a move to Claude lands on the workspace's account; a gone label is refused; elsewhere and for Codex, as before", () => {
    setUp('Build login')
    const tab = (workspaceId?: string): Session =>
      ({ ...session('opus'), id: 'tab-1', ...(workspaceId && { workspaceId }) }) as Session
    const before = landingForSession(tab(), 'claude')?.account.id
    expect(before).not.toBe('build')
    expect(landingForSession(tab('acme'), 'claude')?.account.id).toBe('build')
    expect(landingForSession(tab('bare'), 'claude')?.account.id).toBe(before)
    expect(landingForSession(tab('acme'), 'codex')?.account.id).toEqual(
      landingForSession(tab(), 'codex')?.account.id
    )
    setUp('Gone login')
    expect(() => landingForSession(tab('acme'), 'claude')).toThrow(
      'The workspace "Client A" names the Claude account "Gone login", which is no account of this machine'
    )
  })
  it("a Codex launch's suggestion ignores the workspace's Claude account", () => {
    setUp('Build login')
    const codex = (workspaceId?: string): string[] =>
      connectionsForModel('codex', undefined, LOCAL_SERVER_ID, workspaceId)
        .filter((c) => c.suggested)
        .map((c) => c.id)
    expect(codex('acme')).toEqual(codex())
    expect(codex('acme')).toHaveLength(1)
  })
  it("a pin saved with no account follows the workspace's account when it changes", () => {
    setUp('Build login')
    expect(resolveAccountRef('claude', undefined, undefined, 'acme').id).toBe('build')
    // `clave workspace add --account Spare` changed it.
    setUp('Spare')
    expect(resolveAccountRef('claude', undefined, undefined, 'acme').id).toBe('spare')
  })
  it('holds a Claude tab of such a workspace against the policy, not a Codex one, not elsewhere (F1)', () => {
    setUp('Build login')
    const tabIn = (workspaceId: string, over: Partial<Session> = {}): Session =>
      ({ ...session('opus'), workspaceId, ...over }) as Session
    expect(heldByWorkspaceAccount(tabIn('acme'))).toBe(true)
    expect(heldByWorkspaceAccount(tabIn('bare'))).toBe(false)
    expect(heldByWorkspaceAccount(tabIn('acme', { claudeMode: false, codexMode: true }))).toBe(
      false
    )
    // A label that no longer resolves still names one: the tab is held.
    setUp('Gone login')
    expect(heldByWorkspaceAccount(tabIn('acme'))).toBe(true)
  })
  it("a person's pick from the tab's menu moves a held tab: it is not the policy's road (F1)", async () => {
    setUp('Build login')
    const tab = {
      ...session('opus'),
      id: 'tab-acme',
      workspaceId: 'acme',
      claudeProfileId: 'build'
    } as Session
    expect(heldByWorkspaceAccount(tab)).toBe(true)
    const restarts: unknown[][] = []
    const store = {
      sessions: [tab],
      activeView: 'terminals',
      selectedSessionIds: [tab.id],
      setSessionRestarting: () => {},
      applySessionRestart: () => {}
    }
    Object.assign(useSessionStore, { getState: () => store })
    vi.stubGlobal('window', {
      electronAPI: {
        restartSession: async (...args: unknown[]) => {
          restarts.push(args)
          return { resumed: true, requestId: args[2], claudeSessionId: null }
        }
      }
    })
    try {
      // The Sidebar's menu calls this directly (Sidebar.tsx), never through
      // `accountPinned` or the policy: the held tab moves.
      expect(await switchSessionAccount(tab.id, 'spare')).toEqual({ ok: true, resumed: true })
      expect(restarts).toHaveLength(1)
      expect(restarts[0][1]).toMatchObject({
        claudeProfileId: 'spare',
        claudeProfileLabel: 'Spare'
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('an agent\'s "any" on a tab of such a workspace is its account; a label is that label (F1, F4)', () => {
    setUp('Build login')
    const tab = { ...session('opus'), workspaceId: 'acme', claudeProfileId: 'spare' } as Session
    expect(resolveSessionAccountRef(tab, 'claude', 'any').id).toBe('build')
    expect(resolveSessionAccountRef(tab, 'claude', 'Spare').id).toBe('spare')
    setUp('Gone login')
    expect(() => resolveSessionAccountRef(tab, 'claude', 'any')).toThrow(
      'names the Claude account "Gone login"'
    )
  })
  it("a Codex launch ignores the workspace's Claude account (verifier F3)", () => {
    setUp('Build login')
    // The Claude account's id is a Codex account's too: a Codex launch must
    // still land on its own selection, never on the Claude account's id.
    const codexBefore = useCodexAccountStore.getState()
    useCodexAccountStore.setState({
      accounts: [
        { id: 'default', label: 'Default', kind: 'chatgpt', hasCredential: true },
        { id: 'build', label: 'Codex build', kind: 'chatgpt', hasCredential: true }
      ],
      selectedAccountId: 'default'
    })
    try {
      expect(accountForLaunch('codex', undefined, undefined, 'acme').id).toBe('default')
      expect(resolveAccountRef('codex', undefined, undefined, 'acme').id).toBe('default')
      // Even a Claude label that no longer resolves refuses no Codex launch.
      setUp('Gone login')
      expect(accountForLaunch('codex', undefined, undefined, 'acme').id).toBe('default')
    } finally {
      useCodexAccountStore.setState({
        accounts: codexBefore.accounts,
        selectedAccountId: codexBefore.selectedAccountId
      })
    }
  })
  it('is strict at its limit: kept, with the recommendation on as well', () => {
    const full = { ...windows[0], usedPercentage: 100, severity: 'critical' as const }
    const spent: AccountUsageSummary = {
      status: 'ready',
      error: null,
      windows: [full],
      tightest: full
    }
    setUp('Build login')
    useAccountPolicyStore.setState({ useRecommendedAccount: true })
    useClaudeAccountsUsage.setState({ byAccount: { build: spent } })
    expect(accountForLaunch('claude', undefined, undefined, 'acme').id).toBe('build')
    expect(accountForLaunch('claude', undefined, 'claude-opus-5-5', 'acme').id).toBe('build')
    expect(resolveAccountRef('claude', undefined, undefined, 'acme').id).toBe('build')
    // Out of the workspace, the pool still rotates off a spent selection.
    useClaudeProfileStore.setState({ selectedProfileId: 'build' })
    expect(accountForLaunch('claude', undefined, 'claude-opus-5-5').id).not.toBe('build')
  })
  it("a label that no longer resolves refuses the launch in one sentence; a server workspace is its server's", () => {
    setUp('Gone login')
    expect(() => accountForLaunch('claude', undefined, undefined, 'acme')).toThrow(
      'The workspace "Client A" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
    )
    expect(() => resolveAccountRef('claude', undefined, undefined, 'acme')).toThrow(
      'names the Claude account "Gone login"'
    )
    // An explicit pick still launches; `any` is no pick, and is refused too.
    expect(accountForLaunch('claude', 'spare', undefined, 'acme').id).toBe('spare')
    expect(() => resolveAccountRef('claude', 'any', undefined, 'acme')).toThrow(
      'names the Claude account "Gone login"'
    )
    setUp('Build login', [...originalProfiles, build, { ...spare, label: 'Build login' }])
    expect(() => workspaceClaudeAccountId('acme')).toThrow(
      'The workspace "Client A" names the Claude account "Build login", which 2 accounts carry: rename one in Clave, then start again.'
    )
    setUp('build login')
    expect(() => workspaceClaudeAccountId('acme')).toThrow('"build login", which is no account')
    // A server's workspace names an account of THAT server, never this Mac's pool.
    setUp(undefined)
    const remote = resourceKey('workspace', 'srv', 'acme')
    useWorkspaceStore.setState({
      serverWorkspaces: { srv: [{ ...workspace(remote, 'Build login') }] as never }
    })
    expect(workspaceClaudeAccountId(remote)).toBeUndefined()
  })
})

describe('an agent\'s "any" on a server tab of a server workspace naming a Claude account', () => {
  const SERVER = 'srv'
  const remote = resourceKey('workspace', SERVER, 'acme')
  const week = (used: number): AccountUsageSummary => {
    const w = { ...windows[0], usedPercentage: used }
    return { status: 'ready', error: null, windows: [w], tightest: w }
  }
  const account = (id: string, label: string): ServerSettings['claude'][number] =>
    ({
      id,
      label,
      hasToken: true,
      tokenSetAt: null,
      tokenExpiresAt: null,
      tokenInvalid: false
    }) as ServerSettings['claude'][number]
  const setUp = (claudeAccount: string | undefined): Session => {
    useServerSettingsStore.setState({
      byServer: {
        [SERVER]: {
          status: 'ready',
          error: null,
          claude: [
            { ...account('default', 'Default'), hasToken: false },
            account('srv-build', 'Build login'),
            account('srv-spare', 'Spare login'),
            account('srv-other', 'Other login')
          ],
          codex: [
            { id: 'default', label: 'Default', kind: 'chatgpt', hasCredential: true }
          ] as never,
          migrated: [],
          profiles: { customProfiles: [] } as unknown as ServerSettings['profiles'],
          listed: { claude: true, codex: true },
          // The pool's next from "Build login" is "Other login", the most headroom.
          usage: {
            claude: { 'srv-build': week(97), 'srv-spare': week(90), 'srv-other': week(10) },
            codex: {}
          }
        } as ServerSettings
      }
    })
    useWorkspaceStore.setState({
      workspaces: [],
      serverWorkspaces: {
        [SERVER]: [
          {
            id: remote,
            name: 'Client A',
            rootDir: '/work/acme',
            profileFile: null,
            createdAt: 1,
            ...(claudeAccount !== undefined && { claudeAccount })
          }
        ]
      }
    })
    return {
      ...session('opus'),
      id: resourceKey('session', SERVER, 'tab-1'),
      workspaceId: remote,
      claudeProfileId: 'srv-build'
    } as Session
  }
  afterEach(() => {
    useServerSettingsStore.setState({ byServer: {} })
    useWorkspaceStore.setState({ workspaces: [], serverWorkspaces: {} })
  })
  it("gets the server's account of that label, not the pool's next", () => {
    const tab = setUp('Spare login')
    expect(resolveSessionAccountRef(tab, 'claude', 'any')).toMatchObject({ id: 'srv-spare' })
  })
  it('throws the refusal when the label is no account of that server', () => {
    const tab = setUp('Gone login')
    expect(() => resolveSessionAccountRef(tab, 'claude', 'any')).toThrow(
      'The workspace "Client A" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
    )
  })
  it("a server tab's move to Claude lands on that server's account of the label, never its Default", () => {
    const tab = setUp('Spare login')
    expect(landingForSession(tab, 'claude')?.account.id).toBe('srv-spare')
    expect(() => landingForSession(setUp('Gone login'), 'claude')).toThrow(
      'The workspace "Client A" names the Claude account "Gone login", which is no account'
    )
    // Naming none: the old pick, the server's Default preferred.
    const bare = setUp(undefined)
    const old = landingForSession({ ...bare, workspaceId: undefined } as Session, 'claude')
    expect(landingForSession(bare, 'claude')?.account.id).toBe(old?.account.id)
    // A move to Codex in a workspace naming a Claude account: as before.
    const named = setUp('Spare login')
    expect(landingForSession(named, 'codex')?.account.id).toBe('default')
  })
  it("a server workspace naming none goes to the pool's next, as before", () => {
    const tab = setUp(undefined)
    expect(resolveSessionAccountRef(tab, 'claude', 'any')).toMatchObject({ id: 'srv-other' })
  })
})

describe('the connections the launcher offers for a model (PRDCT-4423)', () => {
  afterEach(() => {
    useClaudeProfileStore.setState({ selectedProfileId: 'default' })
  })
  it('judges each connection for the model and marks the one a plain launch lands on', () => {
    const spare = { ...originalProfiles[0], id: 'spare', label: 'Spare', hasToken: true }
    useClaudeProfileStore.setState({
      profiles: [...originalProfiles, spare],
      selectedProfileId: 'default'
    })
    const open = { ...windows[0], usedPercentage: 10 }
    useClaudeAccountsUsage.setState({
      byAccount: {
        default: summary,
        spare: { status: 'ready', error: null, windows: [open], tightest: open }
      }
    })
    const onOpus = connectionsForModel('claude', 'claude-opus-5-5')
    expect(onOpus.map((c) => [c.id, c.usable, c.suggested])).toEqual([
      ['default', true, true],
      ['spare', true, false]
    ])
    expect(onOpus[1].label).toBe('Spare')
    expect(onOpus[1].headroom).toContain('90% left')
    // Fable: the selected account's Fable week is spent, so the spare is
    // the pick, and the spent one is not usable for it.
    const onFable = connectionsForModel('claude', 'claude-fable-5-1')
    expect(onFable.map((c) => [c.id, c.usable, c.suggested])).toEqual([
      ['default', false, false],
      ['spare', true, true]
    ])
    expect(onFable[0].headroom).toContain('Fable')
  })
  it('has no usable connection when every account is spent for the model', () => {
    useClaudeAccountsUsage.setState({ byAccount: { default: summary } })
    const onFable = connectionsForModel('claude', 'claude-fable-5-1')
    expect(onFable.length).toBeGreaterThan(0)
    expect(onFable.some((c) => c.usable)).toBe(false)
    expect(onFable.some((c) => c.suggested)).toBe(false)
  })
})

describe('recommended account setting', () => {
  afterEach(() => {
    useAccountPolicyStore.setState({ useRecommendedAccount: false })
    useClaudeProfileStore.setState({ selectedProfileId: 'default' })
    useCodexAccountStore.setState({
      accounts: [{ id: 'default', label: 'Default', kind: 'chatgpt', hasCredential: true }],
      selectedAccountId: 'default'
    })
    vi.unstubAllGlobals()
  })
  it.each(['claude', 'codex'] as const)('applies only to implicit %s launches', (provider) => {
    useClaudeProfileStore.setState({
      profiles: [
        ...originalProfiles,
        { ...originalProfiles[0], id: 'spare', label: 'Spare', hasToken: true }
      ]
    })
    useCodexAccountStore.setState({
      accounts: [
        { id: 'default', label: 'Default', kind: 'chatgpt', hasCredential: true },
        { id: 'spare', label: 'Spare', kind: 'chatgpt', hasCredential: true }
      ]
    })
    const window = { ...windows[0], resetsAt: 1000 }
    const usage = {
      default: { ...summary, windows: [{ ...window, resetsAt: 5000 }], tightest: window },
      spare: { ...summary, windows: [window], tightest: window }
    }
    useClaudeAccountsUsage.setState({ byAccount: usage })
    useCodexAccountsUsage.setState({ byAccount: usage })
    const launch = (id?: string): { id: string } =>
      provider === 'claude' ? accountForLaunch('claude', id) : accountForLaunch('codex', id)
    expect(launch().id).toBe('default')
    useAccountPolicyStore.setState({ useRecommendedAccount: true })
    expect(launch().id).toBe('spare')
    expect(launch('default').id).toBe('default')
    useAccountPolicyStore.setState({ useRecommendedAccount: false })
    expect(launch().id).toBe('default')
  })
  it('updates an already-open window and releases its listener', () => {
    let notify: (enabled: boolean) => void = () => {}
    const unsubscribe = vi.fn()
    vi.stubGlobal('window', {
      electronAPI: {
        onRecommendedAccountChanged: (callback: typeof notify) => {
          notify = callback
          return unsubscribe
        }
      }
    })
    const stop = subscribeAccountLaunchPolicy()
    notify(true)
    expect(useAccountPolicyStore.getState().useRecommendedAccount).toBe(true)
    notify(false)
    expect(useAccountPolicyStore.getState().useRecommendedAccount).toBe(false)
    stop()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })
  it('loads the persisted opt-in and rejects non-boolean values', async () => {
    const get = vi.fn(async () => true)
    const set = vi.fn(async () => {})
    vi.stubGlobal('window', { electronAPI: { preferencesGet: get, preferencesSet: set } })
    await loadAccountPolicy()
    expect(useAccountPolicyStore.getState().useRecommendedAccount).toBe(true)
    useAccountPolicyStore.getState().setUseRecommendedAccount(false)
    expect(set).toHaveBeenCalledWith('useRecommendedAccount', false)
    get.mockResolvedValue('true' as unknown as boolean)
    await loadAccountPolicy()
    expect(useAccountPolicyStore.getState().useRecommendedAccount).toBe(false)
  })
})
