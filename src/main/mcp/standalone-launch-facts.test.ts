import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionRecord } from '@clave/contract/sessions'
import type {
  CatalogModelView,
  ModelsCatalogView
} from '@clave/contract/settings/models-catalog-view'
import type { AgentUpdateStatus } from '../../shared/agent-updates'
import type { LaunchProfilePreferences } from '../../shared/agent-launch'
import { usageSummaryOf } from '../../shared/usage-summary'
import type { LaunchFacts } from '../routines/launch'
import type { ProviderConnectionView } from '@clave/contract/settings/connections'
import { providerConnection } from '../../shared/provider-connection'
import { launchOptions } from '../../shared/launch-options'
import { BUILT_IN_STYLES } from '../../shared/writing-styles'
import { setWritingStylesSource } from '../writing-styles/source'
import { HARNESS_BY_ID } from '../../shared/harness'
import { resolveProviderConnection } from '../../shared/provider-connection-pick'
import {
  accountOf,
  launchOptionsInput,
  modelsOfHarnesses,
  standaloneLaunchFacts,
  type StandaloneLaunchDeps
} from './standalone-launch-facts'

const fableOut = usageSummaryOf({
  windows: [
    { kind: 'weekly_all', scope: null, usedPercentage: 30, severity: null, resetsAt: null },
    {
      kind: 'weekly_scoped',
      scope: 'Fable',
      usedPercentage: 100,
      severity: 'critical',
      resetsAt: null
    }
  ]
})

const prefs: LaunchProfilePreferences = {
  version: 1,
  customProfiles: [
    {
      id: 'pi-kimi',
      name: 'Pi on Kimi',
      family: 'pi',
      command: ['pi'],
      additionalArgs: [],
      pi: { model: 'kimi-k2' }
    },
    {
      id: 'pi-kimi-2',
      name: 'Pi again',
      family: 'pi',
      command: ['pi'],
      additionalArgs: [],
      pi: { model: 'kimi-k2' }
    },
    {
      id: 'pi-glm',
      name: 'Pi on GLM',
      family: 'pi',
      command: ['pi'],
      additionalArgs: [],
      pi: { model: 'glm-5' }
    }
  ],
  globalDefaults: {},
  workspaceOverrides: {}
}

const facts: LaunchFacts = {
  preferences: () => prefs,
  accounts: (provider) =>
    provider === 'claude'
      ? [{ id: 'default', label: 'Romain', usable: true, ...(fableOut ? { usage: fableOut } : {}) }]
      : [{ id: 'key', label: 'API key', usable: true, fallback: true }],
  selectedAccountId: () => undefined
}

const deps = (over: Partial<StandaloneLaunchDeps> = {}): StandaloneLaunchDeps => ({
  facts,
  detection: { detect: async () => [] },
  identity: () => ({ id: 'srv', name: 'box' }),
  preferences: () => undefined,
  codexModels: async () => [{ id: 'gpt-6', label: 'GPT-6' }],
  homeDir: '/home/me',
  defaultProfile: (family) => ({ id: `builtin-${family}` }),
  now: () => 1,
  ...over
})

const record = (over: Partial<SessionRecord>): SessionRecord =>
  ({ id: 's1', cwd: '/tmp', ...over }) as SessionRecord

describe('accountOf', () => {
  it('names a Claude tab’s connection and judges it on the tab’s own model', () => {
    expect(accountOf(facts, record({ claudeMode: true, model: 'claude-fable-5-1[1m]' }))).toEqual({
      id: 'default',
      label: 'Romain',
      exhausted: true
    })
    expect(accountOf(facts, record({ claudeMode: true, model: 'claude-opus-5-5' }))).toEqual({
      id: 'default',
      label: 'Romain',
      exhausted: false
    })
  })
  it('names a Codex tab’s connection, a removed one by the record’s label or the fallback word', () => {
    expect(accountOf(facts, record({ codexMode: true, codexAccountId: 'key' }))).toEqual({
      id: 'key',
      label: 'API key',
      exhausted: false
    })
    expect(
      accountOf(
        facts,
        record({ codexMode: true, codexAccountId: 'gone', codexAccountLabel: 'Old' })
      )
    ).toMatchObject({ id: 'gone', label: 'Old' })
    expect(accountOf(facts, record({ claudeMode: true, claudeProfileId: 'gone' }))).toMatchObject({
      id: 'gone',
      label: 'Removed account'
    })
  })
  it('answers null for a tab on a harness with no pool', () => {
    expect(accountOf(facts, record({ piMode: true }))).toBeNull()
  })
})

describe('standaloneLaunchFacts', () => {
  it('answers Codex’s models as the launcher maps them, unavailable on a rejection or an empty list', async () => {
    expect(await standaloneLaunchFacts(deps()).models('codex')).toEqual([
      { id: 'gpt-6', label: 'GPT-6', family: 'GPT-6' }
    ])
    const failing = standaloneLaunchFacts(
      deps({ codexModels: async () => Promise.reject(new Error('no app-server')) })
    )
    expect(await failing.models('codex')).toBe('unavailable')
    expect(await standaloneLaunchFacts(deps({ codexModels: async () => [] })).models('codex')).toBe(
      'unavailable'
    )
  })
  describe('Antigravity and Vibe, each from its own CLI within a budget', () => {
    const VIBE = [
      {
        id: 'devstral-2',
        label: 'Devstral 2',
        efforts: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High' },
          { id: 'max', label: 'Max' }
        ]
      },
      {
        id: 'mistral-medium',
        label: 'Mistral Medium',
        efforts: [
          { id: 'off', label: 'Off' },
          { id: 'high', label: 'High' }
        ]
      }
    ]
    const AGY = [{ id: 'gemini-4-pro', label: 'Gemini 4 Pro' }]
    const settlesIn = <T>(ms: number, value: T): Promise<T> =>
      new Promise((resolve) => setTimeout(() => resolve(value), ms))
    afterEach(() => {
      vi.useRealTimers()
    })

    it('offers Vibe’s Default, then each model it lists by its alias', async () => {
      const vibeModels = vi.fn(async () => VIBE)
      expect(await standaloneLaunchFacts(deps({ vibeModels })).models('vibe')).toEqual([
        { id: null, label: 'Default', family: 'Default' },
        { id: 'devstral-2', label: 'Devstral 2', family: 'Devstral 2' },
        { id: 'mistral-medium', label: 'Mistral Medium', family: 'Mistral Medium' }
      ])
      expect(vibeModels).toHaveBeenCalledWith('/home/me')
    })

    it('says Vibe’s models are unavailable when the server reads none, the read fails or lists nothing', async () => {
      expect(await standaloneLaunchFacts(deps()).models('vibe')).toBe('unavailable')
      const failing = deps({ vibeModels: async () => Promise.reject(new Error('signed out')) })
      expect(await standaloneLaunchFacts(failing).models('vibe')).toBe('unavailable')
      expect(await standaloneLaunchFacts(deps({ vibeModels: async () => [] })).models('vibe')).toBe(
        'unavailable'
      )
    })

    it('waits three seconds for Vibe’s list as for Antigravity’s, then says unavailable', async () => {
      vi.useFakeTimers()
      const both = (ms: number): StandaloneLaunchDeps =>
        deps({
          vibeModels: () => settlesIn(ms, VIBE),
          antigravityModels: () => settlesIn(ms, AGY)
        })
      // At 2.9 seconds both lists are in time.
      const early = standaloneLaunchFacts(both(2_900))
      const vibeEarly = early.models('vibe')
      const agyEarly = early.models('antigravity')
      await vi.advanceTimersByTimeAsync(2_900)
      expect(await vibeEarly).toHaveLength(3)
      expect(await agyEarly).toHaveLength(2)
      // At 3.1 seconds both are late.
      const late = standaloneLaunchFacts(both(3_100))
      const vibeLate = late.models('vibe')
      const agyLate = late.models('antigravity')
      await vi.advanceTimersByTimeAsync(3_100)
      expect(await vibeLate).toBe('unavailable')
      expect(await agyLate).toBe('unavailable')
    })

    it('keeps Antigravity’s row on its own list, whatever Vibe lists', async () => {
      const vibeModels = vi.fn(async () => VIBE)
      const antigravityModels = vi.fn(async () => AGY)
      const launch = standaloneLaunchFacts(deps({ vibeModels, antigravityModels }))
      expect(await launch.models('antigravity')).toEqual([
        { id: null, label: 'Default', family: 'Default' },
        { id: 'gemini-4-pro', label: 'Gemini 4 Pro', family: 'Gemini 4 Pro' }
      ])
      expect(vibeModels).not.toHaveBeenCalled()
      await launch.models('vibe')
      expect(antigravityModels).toHaveBeenCalledTimes(1)
      expect(await standaloneLaunchFacts(deps({ vibeModels })).models('antigravity')).toBe(
        'unavailable'
      )
    })
  })
  it('answers Pi’s Default and the distinct models its profiles pin', async () => {
    expect(await standaloneLaunchFacts(deps()).models('pi')).toEqual([
      { id: null, label: 'Default', family: 'Default' },
      { id: 'kimi-k2', label: 'kimi-k2', family: 'kimi-k2' },
      { id: 'glm-5', label: 'glm-5', family: 'glm-5' }
    ])
  })
  describe('Pi and OpenCode on stored connections', () => {
    const catalogModel = (id: string, deprecated = false): CatalogModelView => ({
      id,
      name: `${id} name`,
      reasoning: true,
      toolCall: true,
      ...(deprecated ? { status: 'deprecated' as const } : {})
    })
    const VIEW: ModelsCatalogView = {
      fetchedAt: 1,
      stale: false,
      providers: [
        {
          id: 'mistral',
          name: 'Mistral',
          models: [catalogModel('devstral'), catalogModel('old', true)]
        },
        { id: 'deepseek', name: 'DeepSeek', models: [catalogModel('deepseek-chat')] }
      ]
    }
    const connections = [
      { id: 'c-mi', label: 'Mistral work', company: 'mistral' as const },
      { id: 'c-ol', label: 'Local', company: 'ollama' as const },
      { id: 'c-ds', label: 'DeepSeek', company: 'deepseek' as const }
    ]
    const asked: (readonly string[])[] = []
    const stubbed = (catalog: StandaloneLaunchDeps['catalog']): StandaloneLaunchDeps =>
      deps({ catalog, providerConnections: () => connections })
    const reads = async (ids: readonly string[]): Promise<ModelsCatalogView> => {
      asked.push(ids)
      return VIEW
    }
    const DEFAULT = { id: null, label: 'Default', family: 'Default' }

    it('lists Pi’s default, each connection’s catalogue models in order, then the pinned', async () => {
      asked.length = 0
      expect(await standaloneLaunchFacts(stubbed(reads)).models('pi')).toEqual([
        DEFAULT,
        { id: 'devstral', label: 'devstral name', family: 'Mistral' },
        { id: 'deepseek-chat', label: 'deepseek-chat name', family: 'DeepSeek' },
        { id: 'kimi-k2', label: 'kimi-k2', family: 'kimi-k2' },
        { id: 'glm-5', label: 'glm-5', family: 'glm-5' }
      ])
      // Only the catalogue ids of the connections' companies are read.
      expect(asked).toEqual([['mistral', 'deepseek']])
    })
    it('lists OpenCode’s default and the catalogue models, no pinned model', async () => {
      expect(await standaloneLaunchFacts(stubbed(reads)).models('opencode')).toEqual([
        DEFAULT,
        { id: 'devstral', label: 'devstral name', family: 'Mistral' },
        { id: 'deepseek-chat', label: 'deepseek-chat name', family: 'DeepSeek' }
      ])
    })
    it('answers the default and the pinned when the catalogue read fails or is empty', async () => {
      const failing = standaloneLaunchFacts(
        stubbed(async () => Promise.reject(new Error('offline')))
      )
      expect(await failing.models('pi')).toEqual([
        DEFAULT,
        { id: 'kimi-k2', label: 'kimi-k2', family: 'kimi-k2' },
        { id: 'glm-5', label: 'glm-5', family: 'glm-5' }
      ])
      expect(await failing.models('opencode')).toEqual([DEFAULT])
      const empty = standaloneLaunchFacts(
        stubbed(async () => ({ fetchedAt: null, stale: true, providers: [] }))
      )
      expect(await empty.models('opencode')).toEqual([DEFAULT])
    })
    it('carries the rows into the shared function’s input', async () => {
      const launch = standaloneLaunchFacts(stubbed(reads))
      const input = launchOptionsInput(launch, undefined, await modelsOfHarnesses(launch))
      expect(input.models('opencode')).toEqual([
        DEFAULT,
        { id: 'devstral', label: 'devstral name', family: 'Mistral' },
        { id: 'deepseek-chat', label: 'deepseek-chat name', family: 'DeepSeek' }
      ])
    })
  })
  it('reads the launch settings and the switch mode from the preferences, with their defaults', () => {
    const read = standaloneLaunchFacts(
      deps({
        preferences: (key) =>
          ({
            interactionMode: 'terminal',
            harnessSettings: { claude: { preferredModel: 'claude-opus-5-5' } },
            accountSwitchMode: 'automatic'
          })[key]
      })
    )
    expect(read.interactionMode()).toBe('terminal')
    expect(read.harnessSettings()).toEqual({ claude: { preferredModel: 'claude-opus-5-5' } })
    expect(read.switchMode()).toBe('automatic')
    const none = standaloneLaunchFacts(deps())
    expect(none.interactionMode()).toBe('chat')
    expect(none.switchMode()).toBe('propose')
  })
  it('answers no default profile when the resolution throws', () => {
    const throwing = standaloneLaunchFacts(
      deps({
        defaultProfile: () => {
          throw new Error('gone')
        }
      })
    )
    expect(throwing.defaultProfileId('claude')).toBeUndefined()
  })
})

describe('launchOptionsInput', () => {
  // PRDCT-5166: the server's writing styles, from the source its spawn reads.
  it("carries this server's writing styles as its styles' source answers them", () => {
    const launch = standaloneLaunchFacts(deps())
    const view = {
      styles: [...BUILT_IN_STYLES],
      defaultStyleId: 'brief',
      claudeOutputStyle: null
    }
    setWritingStylesSource({ view: () => view })
    try {
      const input = launchOptionsInput(launch, undefined, {})
      expect(input.writingStyles).toEqual(view)
      expect(launchOptions(input).defaultStyle).toBe('brief')
    } finally {
      setWritingStylesSource(null)
    }
  })
  // PRDCT-6183: the caller's workspace naming a Claude account is what an
  // open naming none lands on, so it is the connection suggested.
  it("suggests the Claude account the caller's workspace names, and the selection elsewhere", () => {
    const launch = standaloneLaunchFacts(
      deps({
        facts: {
          ...facts,
          accounts: (provider) =>
            provider === 'claude'
              ? [
                  { id: 'default', label: 'Default', usable: true },
                  { id: 'build', label: 'Build login', usable: true }
                ]
              : [],
          workspaceClaudeAccount: (id) => (id === 'ws-acme' ? 'Build login' : undefined)
        }
      })
    )
    const suggested = (workspaceId?: string): string | undefined =>
      launchOptions(launchOptionsInput(launch, undefined, {}, undefined, null, workspaceId))
        .harnesses.find((h) => h.id === 'claude')
        ?.connections.find((c) => c.suggested)?.id
    expect(suggested('ws-acme')).toBe('build')
    expect(suggested('ws-other')).toBe('default')
    expect(suggested()).toBe('default')
  })
  it("is strict: the workspace's account at its limit is still the one suggested, and a label that no longer resolves is said, with nothing suggested", () => {
    const full = { kind: 'weekly_all', scope: null, usedPercentage: 100, severity: 'critical' }
    const launch = (label: string): ReturnType<typeof standaloneLaunchFacts> =>
      standaloneLaunchFacts(
        deps({
          facts: {
            ...facts,
            accounts: (provider) =>
              provider === 'claude'
                ? [
                    { id: 'default', label: 'Default', usable: true },
                    {
                      id: 'build',
                      label: 'Build login',
                      usable: false,
                      usage: { tightest: full, windows: [full] }
                    }
                  ]
                : [],
            useRecommendedAccount: () => true,
            workspaceClaudeAccount: (id) => (id === 'ws-acme' ? label : undefined),
            workspaceName: (id) => (id === 'ws-acme' ? 'Client A' : undefined)
          }
        })
      )
    const claude = (label: string): ReturnType<typeof launchOptions>['harnesses'][number] =>
      launchOptions(
        launchOptionsInput(launch(label), undefined, {}, undefined, null, 'ws-acme')
      ).harnesses.find((h) => h.id === 'claude')!
    const atLimit = claude('Build login')
    expect(atLimit.connections.filter((c) => c.suggested).map((c) => c.id)).toEqual(['build'])
    expect(atLimit.connectionNote).toBeNull()
    const gone = claude('Gone login')
    expect(gone.connections.some((c) => c.suggested)).toBe(false)
    expect(gone.connectionNote).toBe(
      'The workspace "Client A" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
    )
    // Codex has its own pool: the Claude account's refusal is not its note.
    const codex = launchOptions(
      launchOptionsInput(launch('Gone login'), undefined, {}, undefined, null, 'ws-acme')
    ).harnesses.find((h) => h.id === 'codex')
    expect(codex).toBeDefined()
    expect(String(codex?.connectionNote)).not.toContain('Gone login')
  })
  it('maps detection’s statuses to presence, and none when there are no statuses', async () => {
    const launch = standaloneLaunchFacts(deps())
    const statuses = [
      { id: 'codex', installed: true, currentVersion: '0.80.0', lastCheckedAt: 5 },
      { id: 'pi', installed: false, currentVersion: null, lastCheckedAt: 6 }
    ] as AgentUpdateStatus[]
    const input = launchOptionsInput(launch, statuses, await modelsOfHarnesses(launch))
    expect(input.presence('codex')).toEqual({ installed: true, version: '0.80.0', checkedAt: 5 })
    expect(input.presence('pi')).toEqual({ installed: false, version: null, checkedAt: 6 })
    expect(input.presence('claude')).toBeUndefined()
    expect(launchOptionsInput(launch, undefined, {}).presence('codex')).toBeUndefined()
    expect(input.machine).toEqual({ id: 'srv', name: 'box' })
    expect(input.profiles('pi').map((p) => p.id)).toEqual([
      'builtin-pi',
      'pi-kimi',
      'pi-kimi-2',
      'pi-glm'
    ])
    expect(input.defaultProfileId('codex')).toBe('builtin-codex')
    expect(input.connections('codex', HARNESS_BY_ID.codex)).toEqual([
      { id: 'key', label: 'API key', usable: true, fallback: true }
    ])
  })

  it("answers a provider pool with the server's stored connections of that company (PRDCT-4496)", async () => {
    const view = (
      id: string,
      company: ProviderConnectionView['company'],
      hasKey = true
    ): ProviderConnectionView => ({
      id,
      label: `${id} label`,
      company,
      kind: 'key',
      pool: company,
      endpoints: [{ wireFormat: 'openai-chat', baseUrl: 'https://made-up.invalid/v1' }],
      needsKey: company !== 'ollama',
      hasKey,
      keySetAt: hasKey ? 1 : null,
      createdAt: 1
    })
    const views = [view('k1', 'moonshot'), view('k2', 'moonshot', false), view('o1', 'ollama')]
    const launch = standaloneLaunchFacts(deps({ providerConnectionViews: () => views }))
    const input = launchOptionsInput(launch, undefined, await modelsOfHarnesses(launch))
    const piRow = HARNESS_BY_ID.pi
    expect(input.connections('moonshot', piRow)).toEqual([
      providerConnection(views[0]),
      providerConnection(views[1])
    ])
    expect(input.connections('moonshot', piRow).map((c) => c.usable)).toEqual([true, false])
    expect(input.connections('ollama', piRow).map((c) => c.id)).toEqual(['o1'])
    expect(input.connections('deepseek', piRow)).toEqual([])
    expect(input.selectedConnectionId('moonshot')).toBeUndefined()
    // The shared function lists them under Pi and OpenCode.
    const pi = launchOptions(input).harnesses.find((h) => h.id === 'pi')!
    expect(pi.connections.map((c) => [c.pool, c.id])).toEqual([
      ['moonshot', 'k1'],
      ['moonshot', 'k2'],
      ['ollama', 'o1']
    ])
    // Without the store plugged in, no provider connection at all.
    const bare = standaloneLaunchFacts(deps())
    expect(launchOptionsInput(bare, undefined, {}).connections('moonshot', piRow)).toEqual([])
  })

  it('lists a stored connection under no pool of a harness that speaks none of its wire formats, as the open never lands on it (PRDCT-4496)', async () => {
    const view = (
      id: string,
      wireFormat: 'openai-chat' | 'anthropic-messages'
    ): ProviderConnectionView =>
      ({
        id,
        label: `${id} label`,
        company: 'moonshot',
        kind: 'key',
        pool: 'moonshot',
        endpoints: [{ wireFormat, baseUrl: 'https://made-up.invalid/v1' }],
        needsKey: true,
        hasKey: true,
        keySetAt: 1,
        createdAt: 1
      }) as ProviderConnectionView
    const views = [view('chat-only', 'openai-chat'), view('messages', 'anthropic-messages')]
    const launch = standaloneLaunchFacts(deps({ providerConnectionViews: () => views }))
    const input = launchOptionsInput(launch, undefined, await modelsOfHarnesses(launch))
    // A Pi row speaking Anthropic's messages only.
    const narrow = { ...HARNESS_BY_ID.pi, wireFormats: ['anthropic-messages'] as const }
    const pi = launchOptions({ ...input, harnesses: [narrow] }).harnesses[0]!
    expect(pi.connections.map((c) => c.id)).toEqual(['messages'])
    expect(pi.connections.find((c) => c.suggested)?.id).toBe('messages')
    // The open's own pick over the same views agrees.
    const picked = resolveProviderConnection(narrow, views, 'any')
    expect(picked.ok && picked.connection.id).toBe('messages')
  })
})
