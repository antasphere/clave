/**
 * The launch sources' provider half (PRDCT-4496): no stored provider
 * connection until lane B's store lands (PRDCT-4426), and the catalogue and
 * usage lines read from the machine's own entry of the models-catalog store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The module reaches the stores, which read the browser's storage at import.
vi.hoisted(() => {
  const memory = new Map<string, string>()
  Object.assign(globalThis, {
    localStorage: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => memory.set(key, value),
      removeItem: (key: string) => memory.delete(key)
    }
  })
})

import { LOCAL_SERVER_ID, resourceKey } from '@clave/contract/fleet'
import type { ModelsCatalogView } from '@clave/contract/settings/models-catalog-view'
import { localLaunchSource, serverLaunchSource } from './launch-source'
import {
  ensureModelsCatalog,
  ensureUsageLine,
  resetModelsCatalogStores
} from '../store/models-catalog-store'
import { useServerSettingsStore, type ServerSettings } from '../store/server-settings-store'

const VIEW: ModelsCatalogView = { fetchedAt: 1, stale: false, providers: [] }
const SETTINGS = {
  status: 'ready',
  error: null,
  claude: [],
  codex: [],
  migrated: [],
  profiles: null,
  usage: { claude: {}, codex: {} }
} as unknown as ServerSettings

beforeEach(() => resetModelsCatalogStores())

describe('the provider half of a launch source', () => {
  it('lists no provider connection on either machine yet', () => {
    expect(localLaunchSource(null).providerConnections('pi')).toEqual([])
    expect(serverLaunchSource('s1', 'Box', SETTINGS).providerConnections('opencode')).toEqual([])
  })

  it('reads its own machine’s catalogue: loading before a read, then the view', async () => {
    const local = localLaunchSource(null)
    const server = serverLaunchSource('s1', 'Box', SETTINGS)
    expect(local.catalog()).toBe('loading')
    await ensureModelsCatalog(LOCAL_SERVER_ID, async () => VIEW)
    expect(local.catalog()).toBe(VIEW)
    expect(server.catalog()).toBe('loading')
    await ensureModelsCatalog('s1', async () => {
      throw new Error('offline')
    })
    expect(server.catalog()).toBeNull()
  })

  it('reads a connection’s usage line from its own machine', async () => {
    const local = localLaunchSource(null)
    expect(local.usageLine('c1')).toBeNull()
    await ensureUsageLine(LOCAL_SERVER_ID, 'c1', async () => ({ kind: 'plan' }))
    expect(local.usageLine('c1')).toBe('Coding plan')
    expect(serverLaunchSource('s1', 'Box', SETTINGS).usageLine('c1')).toBeNull()
  })
})

describe("this Mac's connections in a workspace naming a Claude account (PRDCT-6183)", () => {
  it("suggest the workspace's account, where a plain launch lands", async () => {
    const { useClaudeProfileStore } = await import('../store/claude-profile-store')
    const { useWorkspaceStore } = await import('../store/workspace-store')
    const profiles = useClaudeProfileStore.getState().profiles
    useClaudeProfileStore.setState({
      profiles: [...profiles, { ...profiles[0], id: 'build', label: 'Build login', hasToken: true }]
    })
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: 'acme',
          name: 'acme',
          rootDir: '/work/acme',
          profileFile: null,
          createdAt: 1,
          claudeAccount: 'Build login'
        }
      ]
    })
    try {
      const suggested = (workspaceId: string | null): string[] =>
        localLaunchSource(workspaceId)
          .connections('claude', undefined)
          .filter((c) => c.suggested)
          .map((c) => c.id)
      expect(suggested('acme')).toEqual(['build'])
      expect(suggested(null)).toEqual(['default'])
    } finally {
      useWorkspaceStore.setState({ workspaces: [] })
      useClaudeProfileStore.setState({ profiles })
    }
  })
})

describe("a server's connections in a workspace of that server naming a Claude account (PRDCT-6183)", () => {
  const remote = (id: string): string => resourceKey('workspace', 'srv', id)
  const account = (id: string, label: string): ServerSettings['claude'][number] =>
    ({
      id,
      label,
      hasToken: true,
      tokenSetAt: null,
      tokenExpiresAt: null,
      tokenInvalid: false
    }) as ServerSettings['claude'][number]
  const spent = {
    status: 'ready',
    error: null,
    windows: [],
    tightest: {
      key: 'all',
      label: 'Overall',
      kind: 'weekly_all',
      scope: null,
      usedPercentage: 100,
      severity: 'critical',
      resetsAt: null
    }
  }
  const settings = {
    ...SETTINGS,
    claude: [
      { ...account('default', 'Default'), hasToken: false },
      account('srv-build', 'Build login'),
      account('srv-other', 'Other login')
    ],
    listed: { claude: true, codex: true },
    // "Build login" is spent: the server pool's own pick is another.
    usage: { claude: { 'srv-build': { ...spent, windows: [spent.tightest] } }, codex: {} }
  } as unknown as ServerSettings
  const suggested = (workspaceId: string | null): string[] =>
    serverLaunchSource('srv', 'Box', settings, workspaceId)
      .connections('claude', undefined)
      .filter((c) => c.suggested)
      .map((c) => c.id)
  afterEach(async () => {
    const { useWorkspaceStore } = await import('../store/workspace-store')
    useWorkspaceStore.setState({ workspaces: [], serverWorkspaces: {} })
    useServerSettingsStore.setState({ byServer: {} })
  })
  const setUp = async (): Promise<void> => {
    const { useWorkspaceStore } = await import('../store/workspace-store')
    useServerSettingsStore.setState({ byServer: { srv: settings } })
    const ws = (id: string, claudeAccount?: string): Record<string, unknown> => ({
      id: remote(id),
      name: id,
      rootDir: `/work/${id}`,
      profileFile: null,
      createdAt: 1,
      ...(claudeAccount !== undefined && { claudeAccount })
    })
    useWorkspaceStore.setState({
      serverWorkspaces: {
        srv: [ws('acme', 'Build login'), ws('gone', 'Gone login'), ws('bare')] as never
      }
    })
  }

  it("suggest that server's account of the label, at its limit too; none when it is gone", async () => {
    await setUp()
    expect(suggested(remote('acme'))).toEqual(['srv-build'])
    expect(suggested(remote('gone'))).toEqual([])
  })

  it("leave a Codex launch's suggestion alone in a server workspace naming a Claude account", async () => {
    await setUp()
    const withCodex = {
      ...settings,
      codex: [
        { id: 'default', label: 'Default', kind: 'chatgpt', hasCredential: true },
        { id: 'k2', label: 'Second key', kind: 'apiKey', hasCredential: true }
      ]
    } as unknown as ServerSettings
    useServerSettingsStore.setState({ byServer: { srv: withCodex } })
    const codex = (workspaceId: string | null): string[] =>
      serverLaunchSource('srv', 'Box', withCodex, workspaceId)
        .connections('codex', undefined)
        .filter((c) => c.suggested)
        .map((c) => c.id)
    expect(codex(null)).toHaveLength(1)
    expect(codex(remote('acme'))).toEqual(codex(null))
  })

  it("suggest the server pool's pick, as before, in a server workspace naming none", async () => {
    await setUp()
    const pick = suggested(null)
    expect(pick).not.toContain('srv-build')
    expect(suggested(remote('bare'))).toEqual(pick)
    // Another server's menu, the workspace being this server's: its own pick.
    useServerSettingsStore.setState({ byServer: { srv: settings, other: settings } })
    const elsewhere = (workspaceId: string | null): string[] =>
      serverLaunchSource('other', 'Other box', settings, workspaceId)
        .connections('claude', undefined)
        .filter((c) => c.suggested)
        .map((c) => c.id)
    expect(elsewhere(remote('acme'))).toEqual(elsewhere(null))
  })
})
