import { describe, it, expect } from 'vitest'
import {
  launchOptions,
  suggestedConnection,
  poolsOf,
  accountPoolsOf,
  type HarnessOptions,
  type HarnessPresence,
  type LaunchOptions,
  type LaunchModel,
  type LaunchOptionsInput,
  type PooledConnection
} from './launch-options'
import { HARNESSES, HARNESS_BY_ID, type HarnessId } from './harness'
import { BUILT_IN_LAUNCH_PROFILES, type LaunchProfile } from './agent-launch'
import { CLAUDE_MODELS } from './claude-models'
import { BUILT_IN_STYLES, type WritingStyle } from './writing-styles'
import { usageSummaryOf } from './usage-summary'
import type { PoolUsageWindow } from './account-pool'
import { codexConnection, poolAccountOf, type Connection } from './connection'
import { providerConnection } from './provider-connection'
import { resolveProviderConnection } from './provider-connection-pick'
import {
  PROVIDER_COMPANY_IDS,
  type ProviderCompanyId
} from '@clave/contract/settings/provider-catalogue'
import type { ProviderConnectionView } from '@clave/contract/settings/connections'

/** A stored provider connection as lane B's store lists it. */
const view = (
  id: string,
  company: ProviderCompanyId,
  label: string,
  needsKey = true,
  hasKey = true
): ProviderConnectionView => ({
  id,
  label,
  company,
  kind: 'key',
  pool: company,
  endpoints: [{ wireFormat: 'openai-chat', baseUrl: 'https://made-up.invalid/v1' }],
  needsKey,
  hasKey,
  keySetAt: hasKey ? 1 : null,
  createdAt: 1
})

/**
 * What an agent reads of the launcher (`clave_launch_options`). Silent when
 * wrong: a model offered that no connection can pay for, a suggested
 * connection the launch would not take, a harness listed that is not there.
 */
const w = (over: Partial<PoolUsageWindow> & { kind: string }): PoolUsageWindow => ({
  scope: null,
  usedPercentage: 0,
  severity: null,
  resetsAt: null,
  ...over
})

const DAY = 86_400_000
const H = 3_600_000
const now = Date.UTC(2026, 10, 13, 12, 0, 0)
const FABLE = 'claude-fable-5-1[1m]'
const OPUS = 'claude-opus-5-5'

/** Romain's own: the week at 40%, the Fable week spent. */
const fableOut: PooledConnection = {
  id: 'default',
  label: 'Romain',
  usable: true,
  usage: usageSummaryOf({
    windows: [
      w({ kind: 'session', usedPercentage: 20, resetsAt: now + 2 * H }),
      w({ kind: 'weekly_all', usedPercentage: 40, resetsAt: now + 2 * DAY + 5 * H }),
      w({
        kind: 'weekly_scoped',
        scope: 'Fable',
        usedPercentage: 100,
        severity: 'critical',
        resetsAt: now + 3 * DAY
      })
    ]
  })
}
/** A second subscription, open on every family. */
const open = (fableUsed = 30): PooledConnection => ({
  id: 'work',
  label: 'Work',
  usable: true,
  usage: usageSummaryOf({
    windows: [
      w({ kind: 'weekly_all', usedPercentage: 10, resetsAt: now + 4 * DAY }),
      w({
        kind: 'weekly_scoped',
        scope: 'Fable',
        usedPercentage: fableUsed,
        severity: fableUsed >= 100 ? 'critical' : null,
        resetsAt: now + 4 * DAY
      })
    ]
  })
})
const codexKey: PooledConnection = { id: 'key', label: 'API key', usable: true, fallback: true }

const piCustom: LaunchProfile = {
  id: 'pi-kimi',
  name: 'Pi on Kimi',
  family: 'pi',
  command: ['pi'],
  additionalArgs: [],
  pi: { model: 'kimi-k2' }
}
const claudeCustom: LaunchProfile = {
  id: 'claude-yolo',
  name: 'Claude yolo',
  family: 'claude',
  command: ['claude'],
  additionalArgs: ['--verbose']
}
const claudeChat: LaunchProfile = {
  id: 'claude-chat',
  name: 'Claude (chat)',
  family: 'claude',
  command: ['claude'],
  additionalArgs: [],
  builtIn: true
}
const claudeCustomChat: LaunchProfile = {
  ...claudeCustom,
  id: 'chat:claude:claude-yolo',
  name: 'Claude yolo (chat)',
  sourceProfileId: 'claude-yolo'
}

const PROFILES: LaunchProfile[] = [
  ...BUILT_IN_LAUNCH_PROFILES,
  claudeChat,
  claudeCustom,
  claudeCustomChat,
  piCustom
]

const PRESENCE: Partial<Record<HarnessId, HarnessPresence>> = {
  codex: { installed: true, version: '0.80.0', checkedAt: now - H },
  antigravity: { installed: false, version: null, checkedAt: now - H },
  pi: { installed: false, version: null, checkedAt: now - H },
  opencode: { installed: true, version: '2.0.1', checkedAt: now - H }
}

const claudeModels: LaunchModel[] = CLAUDE_MODELS.map((m) => ({
  id: m.id,
  label: m.name,
  family: m.alias.charAt(0).toUpperCase() + m.alias.slice(1)
}))

function input(over: Partial<LaunchOptionsInput> = {}): LaunchOptionsInput {
  return {
    machine: { id: 'local', name: 'This Mac' },
    harnesses: HARNESSES,
    presence: (id) => PRESENCE[id],
    profiles: (id) => PROFILES.filter((p) => p.family === id),
    // The default profile is the built-in terminal, as on a fresh install;
    // the open (chat mode) resolves the chat default, a profile apart.
    defaultProfileId: (id) => `builtin-${id}`,
    openProfileId: (id) => (id === 'claude' ? 'claude-chat' : `builtin-${id}`),
    models: (id) => {
      if (id === 'claude') return claudeModels
      if (id === 'codex') return 'unavailable'
      if (id === 'pi') {
        return [
          { id: null, label: 'Default', family: 'Default' },
          { id: 'kimi-k2', label: 'kimi-k2', family: 'kimi-k2' }
        ]
      }
      // OpenCode gets the Default row from both listing roads, as Pi does (PRDCT-4496).
      if (id === 'opencode') return [{ id: null, label: 'Default', family: 'Default' }]
      return []
    },
    harnessSettings: { claude: { preferredModel: FABLE } },
    interactionMode: 'chat',
    connections: (pool) =>
      pool === 'claude' ? [fableOut, open()] : pool === 'codex' ? [codexKey] : [],
    selectedConnectionId: (pool) => (pool === 'claude' ? 'default' : undefined),
    preferRecommended: false,
    // The remembered chat model: what an open passing no model lands on.
    launchModel: (pool) => (pool === 'claude' ? FABLE : undefined),
    writingStyles: null,
    now,
    ...over
  }
}

const harness = (options: LaunchOptions, id: HarnessId): HarnessOptions =>
  options.harnesses.find((h) => h.id === id)!

describe('which harnesses are listed', () => {
  it('lists every harness but the one a check found absent, in table order', () => {
    const options = launchOptions(input())
    expect(options.notInstalled).toEqual(['Antigravity'])
    expect(options.harnesses.map((h) => h.id)).toEqual([
      'claude',
      'codex',
      'pi',
      'opencode',
      'vibe'
    ])
    expect(options.machine).toEqual({ id: 'local', name: 'This Mac' })
    expect(options.interactionMode).toBe('chat')
  })
  it('says unknown when this road never checks, and the version when it does', () => {
    const options = launchOptions(input())
    expect(harness(options, 'claude').installed).toBeNull()
    expect(harness(options, 'claude').version).toBeNull()
    expect(harness(options, 'opencode').installed).toBe(true)
    expect(harness(options, 'opencode').version).toBe('2.0.1')
  })
  it('lists a harness detection says is absent when the person saved a profile for it', () => {
    const pi = harness(launchOptions(input()), 'pi')
    expect(pi.installed).toBe(false)
    // Without the saved profile it goes to notInstalled.
    const bare = launchOptions(
      input({ profiles: (id) => PROFILES.filter((p) => p.family === id && p !== piCustom) })
    )
    expect(bare.notInstalled).toEqual(['Antigravity', 'Pi'])
  })
  it('lists a harness not checked yet', () => {
    const options = launchOptions(
      input({
        presence: (id) =>
          id === 'antigravity' ? { installed: false, version: null, checkedAt: null } : PRESENCE[id]
      })
    )
    expect(options.notInstalled).toEqual([])
  })
})

describe('the models and the default one', () => {
  it('takes the default model from the remembered launch model, what an open with no model lands on', () => {
    const asked: [string, string | undefined][] = []
    // The launcher's preferred model is NOT what an open with no model runs.
    const remembered = launchOptions(
      input({
        harnessSettings: { claude: { preferredModel: FABLE } },
        launchModel: (pool, profileId) => {
          asked.push([pool, profileId])
          return OPUS
        }
      })
    )
    expect(harness(remembered, 'claude').defaultModel).toBe(OPUS)
    expect(asked).toContainEqual(['claude', 'claude-chat'])
  })
  it('judges the default model on the profile the open resolves, not on the default profile (verifier, round 2)', () => {
    // The default profile is the terminal one; an open with no profile and
    // no chat flag, under a chat interaction mode, resolves the chat default,
    // whose remembered model is Fable. The default connection's Fable week
    // is spent and Work is open: the open lands on Work.
    const chatModel = (pool: string, profileId: string | undefined): string | undefined =>
      pool === 'claude' && profileId === 'claude-chat' ? FABLE : undefined
    const onChat = harness(
      launchOptions(
        input({
          defaultProfileId: (id) => `builtin-${id}`,
          openProfileId: (id) => (id === 'claude' ? 'claude-chat' : `builtin-${id}`),
          launchModel: chatModel
        })
      ),
      'claude'
    )
    expect(onChat.defaultModel).toBe(FABLE)
    expect(onChat.connections.find((c) => c.suggested)?.id).toBe('work')
    expect(onChat.profiles.find((p) => p.default)?.id).toBe('builtin-claude')
    // A terminal open resolves the terminal profile: no remembered model.
    const onTerminal = harness(
      launchOptions(
        input({
          defaultProfileId: (id) => `builtin-${id}`,
          openProfileId: (id) => `builtin-${id}`,
          launchModel: chatModel
        })
      ),
      'claude'
    )
    expect(onTerminal.defaultModel).toBeNull()
    expect(onTerminal.connections.find((c) => c.suggested)?.id).toBe('default')
  })
  it('says null, the harness’s own default, when no launch model is remembered', () => {
    const none = launchOptions(
      input({
        harnessSettings: { claude: { preferredModel: FABLE } },
        launchModel: () => undefined
      })
    )
    expect(harness(none, 'claude').defaultModel).toBeNull()
    // Judged on the harness's own default: the account view, nothing out.
    expect(harness(none, 'claude').connections.map((c) => [c.id, c.suggested])).toEqual([
      ['default', true],
      ['work', false]
    ])
  })
  it('gives the launcher’s row model as launcherModel, from the settings', () => {
    const options = launchOptions(input({ harnessSettings: { claude: { preferredModel: OPUS } } }))
    expect(harness(options, 'claude').launcherModel).toBe(OPUS)
    expect(harness(options, 'claude').defaultModel).toBe(FABLE)
    expect(harness(options, 'codex').launcherModel).toBeNull()
    expect(
      harness(launchOptions(input({ harnessSettings: {} })), 'claude').launcherModel
    ).toBeNull()
  })
  it('serves Fable while one connection is open on it, and says why not when none is', () => {
    const claude = harness(launchOptions(input()), 'claude')
    const fableRow = claude.models.find((m) => m.id === FABLE)!
    expect(fableRow).toMatchObject({ served: true, reason: null, family: 'Fable' })
    const spent = launchOptions(
      input({ connections: (pool) => (pool === 'claude' ? [fableOut, open(100)] : []) })
    )
    const spentClaude = harness(spent, 'claude')
    expect(spentClaude.models.find((m) => m.id === FABLE)).toMatchObject({
      served: false,
      reason: 'No connection with Fable credits'
    })
    expect(spentClaude.models.find((m) => m.id === OPUS)).toMatchObject({
      served: true,
      reason: null
    })
  })
  it('offers Default and the pinned model on Pi, the Default row when the list could not be read', () => {
    const options = launchOptions(input())
    expect(harness(options, 'pi').models.map((m) => m.id)).toEqual([null, 'kimi-k2'])
    expect(harness(options, 'pi').models.every((m) => m.served)).toBe(true)
    expect(harness(options, 'pi').defaultModel).toBeNull()
    expect(harness(options, 'codex').models).toEqual([
      {
        id: null,
        label: 'Default',
        family: 'Default',
        served: true,
        reason: null,
        note: 'Pass no model and Codex starts on its own default.'
      }
    ])
  })
  it('says what the row with no id means, and on Pi with stored connections that the row of the connection names it', () => {
    const plain = harness(launchOptions(input()), 'pi').models[0]
    expect(plain).toMatchObject({
      id: null,
      note: 'Pass no model and Pi starts on its own default.'
    })
    const kimi = providerConnection(view('c-kimi', 'moonshot', 'Kimi work'))
    const onConnections = launchOptions(
      input({
        connections: (pool) =>
          pool === 'claude' ? [fableOut, open()] : pool === 'moonshot' ? [kimi] : []
      })
    )
    expect(harness(onConnections, 'pi').models[0].note).toBe(
      "Pass no model and Pi starts on its own default. On a stored connection, it starts on the model that connection's row names (startModel)."
    )
    // OpenCode picks its own on a connection too.
    expect(harness(onConnections, 'opencode').models[0].note).toBe(
      'Pass no model and OpenCode starts on its own default.'
    )
    // A row with an id carries no note.
    expect(harness(onConnections, 'pi').models[1]).not.toHaveProperty('note')
  })
  // PRDCT-4551: what an agent reads is what a person sees.
  it('says what each connection and each sign-in used today, in the line a person reads', () => {
    const kimi = providerConnection(view('c-kimi', 'moonshot', 'Kimi work'))
    const kimi2 = providerConnection(view('c-kimi-2', 'moonshot', 'Kimi home'))
    const row = (over: Record<string, unknown>): Record<string, unknown> => ({
      harness: 'pi',
      connectionId: null,
      label: 'x',
      billing: 'plan',
      removed: false,
      requests: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: 0,
      sessions: 0,
      ...over
    })
    const options = launchOptions(
      input({
        connections: (pool) => (pool === 'moonshot' ? [kimi, kimi2] : []),
        harnessUsage: {
          rows: [
            row({ connectionId: 'c-kimi', requests: 2, totalTokens: 1500, cost: 0.4 }),
            row({ harness: 'opencode', connectionId: 'c-kimi', requests: 1, totalTokens: 500 }),
            row({ connectionId: 'c-kimi-2', requests: 1, totalTokens: 7 }),
            row({ billing: 'signIn', requests: 3, totalTokens: 10400, cost: 0.0137 })
          ]
        } as never
      })
    )
    const pi = harness(options, 'pi')
    // A connection's Pi and OpenCode tabs together; a plan says no cost.
    expect(pi.connections.find((c) => c.id === 'c-kimi')?.usedToday).toEqual({
      line: '3 requests · 2K tokens today',
      requests: 3,
      tokens: 2000,
      cost: null
    })
    expect(pi.connections.find((c) => c.id === 'c-kimi-2')?.usedToday?.line).toBe(
      '1 request · 7 tokens today'
    )
    // A sign-in not known to be billed per use: no cost (PRDCT-4551).
    expect(pi.signInUsedToday).toEqual({
      line: '3 requests · 10.4K tokens today',
      requests: 3,
      tokens: 10400,
      cost: null
    })
    // OpenCode's sign-in is its own row; none was read, none is said.
    expect(harness(options, 'opencode')).not.toHaveProperty('signInUsedToday')
    expect(harness(options, 'claude')).not.toHaveProperty('signInUsedToday')
    // A road that read nothing says nothing.
    const silent = harness(
      launchOptions(input({ connections: (pool) => (pool === 'moonshot' ? [kimi] : []) })),
      'pi'
    )
    expect(silent.connections[0]).not.toHaveProperty('usedToday')
  })
  // The verifier's N1: "Other sessions" carries a null connectionId too; the
  // sign-in's figure must not depend on the sign-in being listed first.
  it('never says "Other sessions" as the sign-in, whichever row comes first (PRDCT-4551)', () => {
    const row = (over: Record<string, unknown>): Record<string, unknown> => ({
      harness: 'pi',
      connectionId: null,
      label: 'Pi sign-in',
      billing: 'signIn',
      removed: false,
      requests: 1,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 7,
      cost: 0,
      sessions: 1,
      ...over
    })
    const other = row({ label: 'Other sessions', other: true, requests: 9, totalTokens: 999 })
    const pi = (rows: Record<string, unknown>[]): HarnessOptions =>
      harness(launchOptions(input({ harnessUsage: { rows } as never })), 'pi')
    expect(pi([other, row({})]).signInUsedToday).toEqual({
      line: '1 request · 7 tokens today',
      requests: 1,
      tokens: 7,
      cost: null
    })
    expect(pi([other])).not.toHaveProperty('signInUsedToday')
  })
  it('says a start model decided elsewhere in a sentence, never a model', () => {
    const kimi = providerConnection(view('c-kimi', 'moonshot', 'Kimi work'))
    const options = launchOptions(
      input({
        connections: (pool) => (pool === 'moonshot' ? [kimi] : []),
        providerStartNote: (id) => (id === 'pi' ? 'Decided there.' : undefined)
      })
    )
    expect(harness(options, 'pi').connections[0]).toMatchObject({
      startModelNote: 'Decided there.'
    })
    expect(harness(options, 'pi').connections[0]).not.toHaveProperty('startModel')
    expect(harness(options, 'opencode').connections[0]).not.toHaveProperty('startModelNote')
  })
  it('offers OpenCode the models its listing gives, now that it takes one', () => {
    const opencode = harness(launchOptions(input()), 'opencode')
    // OpenCode takes a model through its config since PRDCT-4496, so its listed rows reach the launcher.
    expect(opencode.takesModel).toBe(true)
    expect(opencode.models).toEqual([
      {
        id: null,
        label: 'Default',
        family: 'Default',
        served: true,
        reason: null,
        note: 'Pass no model and OpenCode starts on its own default.'
      }
    ])
    expect(opencode.defaultModel).toBeNull()
    // OpenCode has a chat view since PRDCT-4427.
    expect(opencode.chatView).toBe(true)
    expect(harness(launchOptions(input()), 'claude').chatView).toBe(true)
  })
})

describe('the connections that pay', () => {
  it('marks exactly the pick as suggested, judged on the default model', () => {
    const claude = harness(launchOptions(input()), 'claude')
    expect(claude.connections.map((c) => [c.id, c.suggested, c.exhausted])).toEqual([
      ['default', false, true],
      ['work', true, false]
    ])
    // On Opus the selected one keeps the launch, and is open.
    const onOpus = harness(
      launchOptions(input({ launchModel: (pool) => (pool === 'claude' ? OPUS : undefined) })),
      'claude'
    )
    expect(onOpus.connections.map((c) => [c.id, c.suggested, c.exhausted])).toEqual([
      ['default', true, false],
      ['work', false, false]
    ])
  })
  it('reads the headroom in the launcher words, and every cap of the account', () => {
    const claude = harness(launchOptions(input()), 'claude')
    const [romain, work] = claude.connections
    expect(romain.headroom).toBe('60% left · Overall · Fable out · back in 3d')
    expect(work.headroom).toBe('90% left · Overall')
    expect(romain.label).toBe('Romain')
    expect(romain.pool).toBe('claude')
    expect(romain.windows).toEqual([
      {
        name: '5h',
        kind: 'session',
        scope: null,
        leftPercent: 80,
        resetsAt: now + 2 * H,
        resetIn: 'in 2h'
      },
      {
        name: 'Overall',
        kind: 'weekly_all',
        scope: null,
        leftPercent: 60,
        resetsAt: now + 2 * DAY + 5 * H,
        resetIn: 'in 2d 5h'
      },
      {
        name: 'Fable',
        kind: 'weekly_scoped',
        scope: 'Fable',
        leftPercent: 0,
        resetsAt: now + 3 * DAY,
        resetIn: 'in 3d'
      }
    ])
  })
  it('suggests the API key when it is the only connection, with no headroom to read', () => {
    const codex = harness(launchOptions(input()), 'codex')
    expect(codex.connections).toHaveLength(1)
    expect(codex.connections[0]).toMatchObject({
      id: 'key',
      fallback: true,
      suggested: true,
      exhausted: false,
      headroom: null,
      windows: []
    })
    expect(codex.connectionNote).toBeNull()
  })
  it('answers no connection, and says why, for a harness Clave holds none for', () => {
    const pi = harness(launchOptions(input()), 'pi')
    expect(pi.connections).toEqual([])
    expect(pi.connectionNote).toBe(
      'Clave holds no connection for Pi: it runs on the login inside the harness.'
    )
    const antigravity = launchOptions(input({ presence: () => undefined })).harnesses.find(
      (h) => h.id === 'antigravity'
    )!
    expect(antigravity.connectionNote).toBe(
      'Clave holds no connection for Antigravity: it runs on the login inside the harness.'
    )
    expect(poolsOf(HARNESS_BY_ID.antigravity)).toEqual([])
    expect(poolsOf(HARNESS_BY_ID.claude)).toEqual(['claude'])
  })
  it("lists Pi's and OpenCode's stored connections under their provider pools (PRDCT-4496)", () => {
    const kimi = providerConnection(view('c-kimi', 'moonshot', 'Kimi work'))
    const ollama = providerConnection(view('c-ollama', 'ollama', 'Local', false))
    const unkeyed = providerConnection(view('c-ds', 'deepseek', 'No key yet', true, false))
    const options = launchOptions(
      input({
        connections: (pool) =>
          pool === 'claude'
            ? [fableOut, open()]
            : [kimi, ollama, unkeyed].filter((c) => c.pool === pool)
      })
    )
    for (const id of ['pi', 'opencode'] as const) {
      const h = harness(options, id)
      expect(h.connections.map((c) => [c.pool, c.id, c.label, c.usable])).toEqual([
        ['moonshot', 'c-kimi', 'Kimi work', true],
        ['deepseek', 'c-ds', 'No key yet', false],
        ['ollama', 'c-ollama', 'Local', true]
      ])
      // How an agent names one, in the voice of the note for a harness with none.
      expect(h.connectionNote).toBe(
        `Clave holds stored connections for ${HARNESS_BY_ID[id].name}: name one as account (a label, an id, or "any" for the suggested one, the first with a key); with no account, it runs on the login inside the harness.`
      )
      // The harness's own login still runs a launch that names none: no
      // remembered model, every model served.
      expect(h.defaultModel).toBeNull()
      expect(h.models.every((m) => m.served)).toBe(true)
    }
    expect(poolsOf(HARNESS_BY_ID.pi)).toEqual([...PROVIDER_COMPANY_IDS])
    expect(accountPoolsOf(HARNESS_BY_ID.pi)).toEqual([])
    expect(accountPoolsOf(HARNESS_BY_ID.claude)).toEqual(['claude'])
  })
  it("says what a Pi tab on each stored connection opens on with no model named, the open's own rule (PRDCT-4496)", () => {
    const kimi = providerConnection(view('c-kimi', 'moonshot', 'Kimi work'))
    const ollama = providerConnection(view('c-ollama', 'ollama', 'Local', false))
    const refusal = 'No model is listed for the connection "Local": name one to open Pi on it.'
    const asked: string[] = []
    const options = launchOptions(
      input({
        connections: (pool) =>
          pool === 'claude' ? [fableOut, open()] : [kimi, ollama].filter((c) => c.pool === pool),
        providerStartModel: (id, connectionId) => {
          asked.push(`${id}:${connectionId}`)
          if (id !== 'pi') return undefined
          return connectionId === 'c-kimi'
            ? { ok: true, model: 'k-second', from: 'own-default' }
            : { ok: false, reason: refusal }
        }
      })
    )
    const pi = harness(options, 'pi').connections
    expect(pi.find((c) => c.id === 'c-kimi')).toMatchObject({ startModel: 'k-second' })
    expect(pi.find((c) => c.id === 'c-kimi')).not.toHaveProperty('startRefusal')
    expect(pi.find((c) => c.id === 'c-ollama')).toMatchObject({
      startModel: null,
      startRefusal: refusal
    })
    // OpenCode's rows say nothing of it; an account pool is never asked.
    for (const c of harness(options, 'opencode').connections)
      expect(c).not.toHaveProperty('startModel')
    for (const c of harness(options, 'claude').connections)
      expect(c).not.toHaveProperty('startModel')
    expect(asked.some((a) => a.startsWith('claude:'))).toBe(false)
    // A road that cannot know it says nothing.
    const silent = launchOptions(
      input({ connections: (pool) => (pool === 'moonshot' ? [kimi] : []) })
    )
    expect(harness(silent, 'pi').connections[0]).not.toHaveProperty('startModel')
  })
  it('suggests, across the provider pools, the first stored connection with a key, an account pool still its own (PRDCT-4496)', () => {
    const unkeyed = providerConnection(view('c-kimi-unkeyed', 'moonshot', 'Kimi', true, false))
    const work = providerConnection(view('c-kimi-work', 'moonshot', 'Kimi work'))
    const home = providerConnection(view('c-kimi-home', 'moonshot', 'Kimi home'))
    const ollama = providerConnection(view('c-ollama', 'ollama', 'Local', false))
    const options = launchOptions(
      input({
        connections: (pool) =>
          pool === 'claude'
            ? [fableOut, open()]
            : pool === 'moonshot'
              ? [unkeyed, work, home]
              : pool === 'ollama'
                ? [ollama]
                : []
      })
    )
    expect(harness(options, 'pi').connections.map((c) => [c.id, c.suggested])).toEqual([
      ['c-kimi-unkeyed', false],
      ['c-kimi-work', true],
      ['c-kimi-home', false],
      ['c-ollama', false]
    ])
    expect(harness(options, 'claude').connections.filter((c) => c.suggested)).toHaveLength(1)
    // None usable: none suggested.
    const none = launchOptions(
      input({ connections: (pool) => (pool === 'moonshot' ? [unkeyed] : []) })
    )
    expect(harness(none, 'pi').connections.map((c) => [c.id, c.suggested])).toEqual([
      ['c-kimi-unkeyed', false]
    ])
  })
  it('marks suggested the very connection an open\'s "any" picks from the same rows (PRDCT-4496)', () => {
    const views = [
      view('c-ollama', 'ollama', 'Local', false),
      view('c-ds', 'deepseek', 'No key yet', true, false),
      view('c-kimi', 'moonshot', 'Kimi work'),
      view('c-zai', 'zai', 'GLM')
    ]
    const rows = views.map(providerConnection)
    const options = launchOptions(
      input({ connections: (pool) => rows.filter((c) => c.pool === pool) })
    )
    for (const id of ['pi', 'opencode'] as const) {
      const listed = harness(options, id).connections.filter((c) => c.suggested)
      const opened = resolveProviderConnection(HARNESS_BY_ID[id], views, 'any')
      expect(listed).toHaveLength(1)
      expect(opened.ok && opened.connection.id).toBe(listed[0].id)
      expect(listed[0].id).toBe('c-kimi')
    }
  })
  it('follows the recommendation when the person opted in', () => {
    // Work renews later than Romain's week: the recommendation is Romain's on Opus.
    expect(suggestedConnection([fableOut, open()], 'work', true, OPUS)).toBe('default')
    expect(suggestedConnection([fableOut, open()], 'work', false, OPUS)).toBe('work')
  })
})

describe("a key that reports no usage (lane P's Connection rows)", () => {
  /** A row as the facts give it on both roads: the Connection, with the pool
   *  rule's view spread over it. */
  const row = (connection: Connection): PooledConnection & Connection => ({
    ...connection,
    ...poolAccountOf(connection)
  })
  const chatgpt = (usedPercentage: number): PooledConnection & Connection =>
    row(
      codexConnection(
        { id: 'default', label: 'ChatGPT', kind: 'chatgpt', hasCredential: true },
        usageSummaryOf({
          windows: [
            w({
              kind: 'session',
              usedPercentage,
              severity: usedPercentage >= 100 ? 'critical' : null,
              resetsAt: now + 2 * H
            }),
            w({
              kind: 'weekly_all',
              usedPercentage,
              severity: usedPercentage >= 100 ? 'critical' : null,
              resetsAt: now + 4 * DAY
            })
          ]
        })
      )
    )
  const apiKey = row(
    codexConnection({ id: 'key', label: 'API key', kind: 'apiKey', hasCredential: true })
  )
  const codexWith = (subscription: PooledConnection & Connection): HarnessOptions =>
    harness(
      launchOptions(
        input({ connections: (pool) => (pool === 'codex' ? [subscription, apiKey] : []) })
      ),
      'codex'
    )

  it('answers a key as never exhausted, no headroom, no windows, its kind and reportsUsage carried through', () => {
    const [, key] = codexWith(chatgpt(10)).connections
    expect(key).toMatchObject({
      id: 'key',
      pool: 'codex',
      company: 'openai',
      kind: 'key',
      reportsUsage: false,
      fallback: true,
      exhausted: false,
      headroom: null,
      windows: []
    })
    expect(key.usage).toBeUndefined()
  })
  it('suggests the subscription while it is open, the key only once every subscription is out', () => {
    const open = codexWith(chatgpt(10)).connections
    expect(
      open.map((c) => [c.id, (c as typeof c & Connection).kind, c.suggested, c.exhausted])
    ).toEqual([
      ['default', 'subscription', true, false],
      ['key', 'key', false, false]
    ])
    const out = codexWith(chatgpt(100)).connections
    expect(out.map((c) => [c.id, c.suggested, c.exhausted])).toEqual([
      ['default', false, true],
      ['key', true, false]
    ])
  })
  it('suggests an open subscription over a SELECTED key, the key once the subscription is out', () => {
    expect(suggestedConnection([apiKey, chatgpt(10)], 'key', false, undefined)).toBe('default')
    expect(suggestedConnection([apiKey, chatgpt(100)], 'key', false, undefined)).toBe('key')
  })
})

describe('the profiles', () => {
  it('reads each profile form and the default one', () => {
    const claude = harness(launchOptions(input()), 'claude')
    expect(claude.profiles).toEqual([
      { id: 'builtin-claude', name: 'Claude', form: 'terminal', default: true },
      { id: 'claude-chat', name: 'Claude (chat)', form: 'chat', default: false },
      { id: 'claude-yolo', name: 'Claude yolo', form: 'terminal', default: false },
      { id: 'chat:claude:claude-yolo', name: 'Claude yolo (chat)', form: 'chat', default: false }
    ])
  })
})

/** The machine's writing styles an agent chooses from (PRDCT-5166). */
describe('the writing styles', () => {
  const own: WritingStyle = {
    id: 'terse',
    name: 'Terse',
    description: 'One line per answer.',
    text: 'Answer in one line.',
    statusCard: false,
    builtIn: false
  }

  it('lists each style with what it is for and whether it asks for the card, the default marked', () => {
    const options = launchOptions(
      input({ writingStyles: { styles: [...BUILT_IN_STYLES, own], defaultStyleId: 'quiet' } })
    )
    expect(options.styles).toEqual([
      {
        id: 'brief',
        name: 'Brief',
        description: BUILT_IN_STYLES[0].description,
        statusCard: true,
        default: false
      },
      {
        id: 'quiet',
        name: 'Quiet',
        description: BUILT_IN_STYLES[1].description,
        statusCard: true,
        default: true
      },
      {
        id: 'terse',
        name: 'Terse',
        description: 'One line per answer.',
        statusCard: false,
        default: false
      }
    ])
    expect(options.defaultStyle).toBe('quiet')
    // The instructions stay out of the listing: the tab is given them, not the chooser.
    expect(JSON.stringify(options.styles)).not.toContain('Answer in one line.')
  })

  it('says no default when the machine has none, names none, or names a style it lost', () => {
    for (const defaultStyleId of [null, 'none', 'deleted-one']) {
      const options = launchOptions(input({ writingStyles: { styles: [own], defaultStyleId } }))
      expect(options.defaultStyle).toBeNull()
      expect(options.styles.map((style) => style.default)).toEqual([false])
    }
  })

  it('lists none where the road could not read them', () => {
    const options = launchOptions(input({ writingStyles: null }))
    expect(options.styles).toEqual([])
    expect(options.defaultStyle).toBeNull()
  })
})
