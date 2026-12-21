import { describe, expect, it } from 'vitest'
import type { LaunchProfilePreferences } from '../../shared/agent-launch'
import { type LaunchFacts, REPORTING_AGENTS, cannotReportReason, resolveLaunch } from './launch'
import { HARNESS_BY_ID } from '../../shared/harness'
import type { ConnectionPoolId } from '../../shared/connection'
import type { ProviderConnectionView } from '@clave/contract/settings/connections'
import { MACHINE_ROUTINE_WORKSPACE } from '@clave/contract/server-name'

const prefs: LaunchProfilePreferences = {
  version: 1,
  customProfiles: [
    {
      id: 'work',
      name: 'Work',
      family: 'claude',
      command: ['claude'],
      additionalArgs: ['--add-dir', '/tmp'],
      builtIn: false
    },
    // The chat form the host lists beside a saved profile (one definition, two forms).
    {
      id: 'chat:claude:work',
      name: 'Work (chat)',
      family: 'claude',
      command: ['claude'],
      additionalArgs: ['--add-dir', '/tmp'],
      builtIn: false,
      sourceProfileId: 'work'
    }
  ],
  globalDefaults: {},
  workspaceOverrides: { ws: { claude: 'work' } }
}

const facts = (overrides: Partial<LaunchFacts> = {}): LaunchFacts => ({
  preferences: () => prefs,
  accounts: (provider) =>
    provider === 'claude'
      ? [
          { id: 'default', label: 'Default', usable: true },
          { id: 'acc-2', label: 'Antasphere', usable: true }
        ]
      : [{ id: 'default', label: 'Default', usable: true }],
  selectedAccountId: () => undefined,
  ...overrides
})

const routine = (
  launch: Record<string, unknown>
): { name: string; workspaceId: string; launch: Record<string, unknown> } => ({
  name: 'r',
  workspaceId: 'ws',
  launch
})

describe('resolveLaunch', () => {
  it('judges the pool’s account for the model the routine runs: a spent Fable week skips the account on Fable only', () => {
    const week = { kind: 'weekly_all', scope: null, usedPercentage: 40, severity: 'normal' }
    const fable = {
      kind: 'weekly_scoped',
      scope: 'Fable',
      usedPercentage: 100,
      severity: 'critical'
    }
    const open = { kind: 'weekly_all', scope: null, usedPercentage: 10, severity: 'normal' }
    const withUsage = facts({
      accounts: (provider) =>
        provider === 'claude'
          ? [
              {
                id: 'default',
                label: 'Default',
                usable: true,
                usage: { tightest: week, windows: [week, fable] }
              },
              {
                id: 'acc-2',
                label: 'Antasphere',
                usable: true,
                usage: { tightest: open, windows: [open] }
              }
            ]
          : [{ id: 'default', label: 'Default', usable: true }]
    })
    const onFable = resolveLaunch(routine({ model: 'claude-fable-5-1' }), withUsage)
    expect(onFable.ok && onFable.spawn.claudeProfileId).toBe('acc-2')
    const onOpus = resolveLaunch(routine({ model: 'claude-opus-5-5' }), withUsage)
    expect(onOpus.ok && onOpus.spawn.claudeProfileId).toBe('default')
    const noModel = resolveLaunch(routine({}), withUsage)
    expect(noModel.ok && noModel.spawn.claudeProfileId).toBe('default')
    // A routine naming no model runs the chat model main remembers for its
    // profile: the account is judged for THAT one, the spawn still told none.
    const asked: unknown[] = []
    const remembersFable = facts({
      ...withUsage,
      launchModel: (family, launchProfileId, workspaceId) => {
        asked.push([family, launchProfileId, workspaceId])
        return 'claude-fable-5-1'
      }
    })
    const onRemembered = resolveLaunch(routine({}), remembersFable)
    expect(onRemembered.ok && onRemembered.spawn.claudeProfileId).toBe('acc-2')
    expect(onRemembered.ok && onRemembered.spawn.model).toBeUndefined()
    expect(asked).toEqual([['claude', 'chat:claude:work', 'ws']])
    // A model named wins over the remembered one.
    const named = resolveLaunch(routine({ model: 'claude-opus-5-5' }), remembersFable)
    expect(named.ok && named.spawn.claudeProfileId).toBe('default')
  })

  it('falls back to the workspace defaults: a Claude chat on the workspace profile, the pool account', () => {
    const r = resolveLaunch(routine({}), facts())
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.agent).toBe('claude')
    expect(r.form).toBe('chat')
    // The workspace's default Claude profile is "Work"; its chat form is what the launcher opens.
    expect(r.spawn.launchProfileId).toBe('chat:claude:work')
    expect(r.spawn.claudeMode).toBe(true)
    expect(r.spawn.dangerousMode).toBe(false)
    expect(r.spawn.claudeProfileId).toBe('default')
    expect(r.account).toBe('Default')
    expect(r.model).toBeNull()
  })

  // PRDCT-6183: a routine naming no account, in a workspace naming one. A
  // fixture of its own, with a neutral label for the second account.
  const buildLogin: Pick<LaunchFacts, 'accounts'> = {
    accounts: (provider) =>
      provider === 'claude'
        ? [
            { id: 'default', label: 'Default', usable: true },
            { id: 'acc-2', label: 'Build login', usable: true }
          ]
        : [{ id: 'default', label: 'Default', usable: true }]
  }
  it("runs a routine naming no account on its workspace's Claude account; one naming an account, on that", () => {
    const named = facts({
      ...buildLogin,
      workspaceClaudeAccount: (id) => (id === 'ws' ? 'Build login' : undefined)
    })
    const r = resolveLaunch(routine({}), named)
    expect(r.ok && r.spawn).toMatchObject({
      claudeProfileId: 'acc-2',
      claudeProfileLabel: 'Build login'
    })
    expect(r.ok && r.account).toBe('Build login')
    const explicit = resolveLaunch(routine({ account: 'Default' }), named)
    expect(explicit.ok && explicit.spawn.claudeProfileId).toBe('default')
    // `any` is not a pick: in such a workspace it stays on its account (F4).
    const pooled = resolveLaunch(routine({ account: 'any' }), named)
    expect(pooled.ok && pooled.spawn.claudeProfileId).toBe('acc-2')
    const pooledElsewhere = resolveLaunch(
      { ...routine({ account: 'any' }), workspaceId: 'other' },
      named
    )
    expect(pooledElsewhere.ok && pooledElsewhere.spawn.claudeProfileId).toBe('default')
    // A routine of another workspace keeps the selection.
    const elsewhere = resolveLaunch({ ...routine({}), workspaceId: 'other' }, named)
    expect(elsewhere.ok && elsewhere.spawn.claudeProfileId).toBe('default')
  })
  it('reads no workspace setting for a machine routine (PRDCT-6246): the reserved id, or an older server’s empty one', () => {
    for (const workspaceId of [MACHINE_ROUTINE_WORKSPACE, '']) {
      const asked: unknown[] = []
      const looked: string[] = []
      const machineFacts = facts({
        ...buildLogin,
        workspaceClaudeAccount: (id) => {
          looked.push(id)
          return 'Build login'
        },
        launchModel: (_family, _launchProfileId, id) => {
          asked.push(id)
          return undefined
        }
      })
      const r = resolveLaunch({ ...routine({}), workspaceId }, machineFacts)
      expect(r.ok && r.spawn.claudeProfileId).toBe('default')
      expect(looked).toEqual([])
      expect(asked).toEqual([undefined])
    }
  })
  it('fails a routine naming no account when its workspace names a label that no longer resolves, in the sentence', () => {
    const gone = facts({
      ...buildLogin,
      workspaceClaudeAccount: (id) => (id === 'ws' ? 'Gone login' : undefined),
      workspaceName: (id) => (id === 'ws' ? 'Client A' : undefined)
    })
    const r = resolveLaunch(routine({}), gone)
    expect(r.ok ? '' : r.reason).toBe(
      'The workspace "Client A" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
    )
    // An explicit account still runs.
    const explicit = resolveLaunch(routine({ account: 'Build login' }), gone)
    expect(explicit.ok && explicit.spawn.claudeProfileId).toBe('acc-2')
  })

  it('starts exactly as declared: model, effort, profile by name, account by label, permissions off', () => {
    const r = resolveLaunch(
      routine({
        model: 'claude-opus-5-5',
        effort: 'high',
        profile: 'work',
        account: 'antasphere',
        dangerousMode: true,
        permissionMode: 'plan'
      }),
      facts()
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.spawn).toMatchObject({
      model: 'claude-opus-5-5',
      effort: 'high',
      launchProfileId: 'chat:claude:work',
      claudeProfileId: 'acc-2',
      claudeProfileLabel: 'Antasphere',
      dangerousMode: true
    })
    // The skip flag wins: no permission mode beside it.
    expect(r.spawn.permissionMode).toBeUndefined()
    expect(r.model).toBe('claude-opus-5-5')
    expect(r.account).toBe('Antasphere')
  })

  it('a terminal form keeps the profile itself, and a permission mode without the skip flag', () => {
    const r = resolveLaunch(
      routine({ form: 'terminal', profile: 'Work', permissionMode: 'acceptEdits' }),
      facts()
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.form).toBe('terminal')
    expect(r.spawn.launchProfileId).toBe('work')
    expect(r.spawn.permissionMode).toBe('acceptEdits')
  })

  it('resolves Codex, Pi and Antigravity as the open-session tool does', () => {
    const codex = resolveLaunch(
      routine({ agent: 'codex', dangerousMode: true, model: 'gpt-5' }),
      facts()
    )
    expect(codex.ok && codex.spawn).toMatchObject({
      codexMode: true,
      dangerousMode: true,
      model: 'gpt-5',
      launchProfileId: 'codex-chat',
      codexAccountId: 'default'
    })
    const pi = resolveLaunch(
      routine({ agent: 'pi', thinking: 'high', provider: 'anthropic' }),
      facts()
    )
    expect(pi.ok && pi).toMatchObject({
      // Pi has a chat view since PRDCT-4427: a routine naming no form runs in it.
      form: 'chat',
      spawn: { piMode: true, piThinking: 'high', piProvider: 'anthropic' }
    })
    // Antigravity has a chat view too (`agy acp`): a routine naming no form runs in it.
    const agy = resolveLaunch(routine({ agent: 'antigravity' }), facts())
    expect(agy.ok && agy).toMatchObject({
      form: 'chat',
      spawn: { antigravityMode: true, launchProfileId: 'antigravity-chat' }
    })
    const agyTerminal = resolveLaunch(routine({ agent: 'antigravity', form: 'terminal' }), facts())
    expect(agyTerminal.ok && agyTerminal).toMatchObject({
      form: 'terminal',
      spawn: { antigravityMode: true }
    })
  })

  it('resolves a Vibe run in its chat, and as a terminal on its own flag, the skip flag its auto-approve', () => {
    // Vibe has a chat view (`vibe-acp`): a routine naming no form runs in it.
    const chat = resolveLaunch(routine({ agent: 'vibe', dangerousMode: true }), facts())
    expect(chat.ok && chat).toMatchObject({
      form: 'chat',
      spawn: {
        vibeMode: true,
        claudeMode: false,
        dangerousMode: true,
        launchProfileId: 'vibe-chat'
      }
    })
    const vibe = resolveLaunch(
      routine({ agent: 'vibe', form: 'terminal', dangerousMode: true, model: 'devstral-2' }),
      facts()
    )
    expect(vibe.ok && vibe).toMatchObject({
      form: 'terminal',
      spawn: { vibeMode: true, claudeMode: false, dangerousMode: true, model: 'devstral-2' }
    })
    expect(vibe.ok && vibe.spawn.launchProfileId).not.toBe('vibe-chat')
    // Its options stay Claude's and Codex's: a mode or an effort is refused.
    const moded = resolveLaunch(routine({ agent: 'vibe', permissionMode: 'plan' }), facts())
    expect(moded.ok ? '' : moded.reason).toBe('permissionMode is for claude; vibe takes none')
    const effort = resolveLaunch(routine({ agent: 'vibe', effort: 'high' }), facts())
    expect(effort.ok ? '' : effort.reason).toBe(
      'effort is for claude and codex; vibe takes none here'
    )
  })

  it('passes a model to Antigravity, which takes one', () => {
    const launch = resolveLaunch(routine({ agent: 'antigravity', model: 'gemini-4-neon' }), facts())
    expect(launch.ok).toBe(true)
    expect(JSON.stringify(launch)).toContain('"model":"gemini-4-neon"')
  })

  it('fails the run on an invalid value, naming it, never a silent fallback', () => {
    const reasons = [
      resolveLaunch(routine({ agent: 'gemini' }), facts()),
      resolveLaunch(routine({ form: 'window' }), facts()),
      resolveLaunch(routine({ agent: 'pi', dangerousMode: true }), facts()),
      resolveLaunch(routine({ agent: 'codex', permissionMode: 'plan' }), facts()),
      resolveLaunch(routine({ effort: 'Very High' }), facts()),
      resolveLaunch(routine({ agent: 'pi', thinking: 'ultra' }), facts()),
      resolveLaunch(routine({ profile: 'Nope' }), facts()),
      resolveLaunch(routine({ account: 'Nobody' }), facts()),
      resolveLaunch(routine({ agent: 'antigravity', account: 'any' }), facts())
    ]
    for (const r of reasons) expect(r.ok).toBe(false)
    expect(reasons.map((r) => (r.ok ? '' : r.reason))).toEqual([
      'agent "gemini" is not one of claude, codex, antigravity, pi, opencode, vibe',
      'form "window" is not chat or terminal',
      'dangerousMode is for Claude Code, Codex, OpenCode, Mistral Vibe; pi has no such flag',
      'permissionMode is for claude; codex takes none',
      'effort "Very High" is not a level Claude knows',
      'thinking "ultra" is not one of off, minimal, low, medium, high, xhigh, max',
      'launch profile "Nope" is not a claude profile here ("Claude", "Work", "Work (chat)")',
      'Unknown Claude account "Nobody". Available: "Default" (default), "Antasphere" (acc-2)',
      'The account argument applies to harnesses with a connection pool (Claude Code, Codex, Pi, OpenCode); Antigravity runs on the login inside the harness.'
    ])
  })

  it('takes an effort on Codex as on Claude (the launch fields rule), and refuses it on Pi', () => {
    const codex = resolveLaunch(routine({ agent: 'codex', effort: 'xhigh' }), facts())
    expect(codex.ok && codex.spawn).toMatchObject({ codexMode: true, effort: 'xhigh' })
    const pi = resolveLaunch(routine({ agent: 'pi', effort: 'high' }), facts())
    expect(pi.ok ? '' : pi.reason).toBe('effort is for claude and codex; pi takes none here')
  })

  it('resolves an OpenCode launch from the harness table: no pool, no model, its skip flag kept', () => {
    const oc = resolveLaunch(routine({ agent: 'opencode', dangerousMode: true }), facts())
    expect(oc.ok && oc).toMatchObject({
      // OpenCode has a chat view since PRDCT-4427: a routine naming no form runs in it.
      form: 'chat',
      account: null,
      spawn: { opencodeMode: true, dangerousMode: true }
    })
  })

  it("keeps an OpenCode launch's model, the daemon's clave_open_session road included (PRDCT-4496)", () => {
    for (const model of ['deepseek-chat', 'deepseek/deepseek-chat']) {
      const oc = resolveLaunch(routine({ agent: 'opencode', model }), facts())
      expect(oc.ok && oc.model).toBe(model)
      expect(oc.ok && oc.spawn).toMatchObject({ opencodeMode: true, model })
    }
  })
})

// Lane C of the harness wave (PRDCT-4496): Pi and OpenCode on the provider pools
describe('a routine naming an account on a harness whose pools are stored keys', () => {
  const view = (
    id: string,
    company: ProviderConnectionView['company'],
    label: string,
    hasKey = true
  ): ProviderConnectionView => ({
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
  const stored = [
    view('c-ds', 'deepseek', 'No key yet', false),
    view('c-kimi-home', 'moonshot', 'Kimi home', false),
    view('c-kimi-work', 'moonshot', 'Kimi work')
  ]
  const withStored = (views: ProviderConnectionView[]): LaunchFacts =>
    facts({ providerConnectionsFor: () => views })

  it('runs on the stored connection named by label, any case, or by id', () => {
    for (const agent of ['pi', 'opencode'] as const) {
      for (const ref of ['Kimi work', 'kimi WORK', 'c-kimi-work']) {
        const run = resolveLaunch(routine({ agent, account: ref }), withStored(stored))
        expect(run.ok && run.account).toBe('Kimi work')
        expect(run.ok && run.spawn).toMatchObject({
          connectionId: 'c-kimi-work',
          connectionLabel: 'Kimi work'
        })
      }
    }
  })
  it('runs "any" on the first stored connection with a key, in the listing order', () => {
    const run = resolveLaunch(routine({ agent: 'pi', account: 'any' }), withStored(stored))
    expect(run.ok && run.spawn).toMatchObject({ connectionId: 'c-kimi-work' })
  })
  it('fails the run on an unknown name, with the list', () => {
    const run = resolveLaunch(routine({ agent: 'opencode', account: 'Nobody' }), withStored(stored))
    expect(run.ok ? '' : run.reason).toBe(
      'Unknown OpenCode connection "Nobody". Available: "Kimi home" (c-kimi-home), "Kimi work" (c-kimi-work), "No key yet" (c-ds)'
    )
  })
  it('fails the run when no stored connection serves it, or none has its key', () => {
    const none = resolveLaunch(routine({ agent: 'pi', account: 'any' }), facts())
    expect(none.ok ? '' : none.reason).toBe(
      'No stored connection serves Pi yet: add one in Settings → Connections.'
    )
    const unkeyed = resolveLaunch(routine({ agent: 'pi', account: 'any' }), withStored([stored[0]]))
    expect(unkeyed.ok ? '' : unkeyed.reason).toBe(
      'No stored connection of Pi has its key yet: set one in Settings → Connections.'
    )
  })
  it('runs on the login inside the harness when no account is named', () => {
    const plain = resolveLaunch(routine({ agent: 'pi' }), withStored(stored))
    expect(plain.ok && plain.account).toBeNull()
    expect(plain.ok && plain.spawn).not.toHaveProperty('connectionId')
  })
})

// ── Lane B (harness wave): provider connections ──
describe('resolveLaunch on a harness whose first pool is a provider pool (PRDCT-4426)', () => {
  it('resolves no account, as for a harness on no pool', () => {
    const claude = HARNESS_BY_ID.claude as { connectionPools: readonly ConnectionPoolId[] }
    const pools = claude.connectionPools
    claude.connectionPools = ['moonshot']
    try {
      const run = resolveLaunch(routine({ agent: 'claude' }), facts())
      expect(run.ok && run.account).toBeNull()
      expect(run.ok && run.spawn).not.toHaveProperty('claudeProfileId')
      expect(run.ok && run.spawn).not.toHaveProperty('codexAccountId')
    } finally {
      claude.connectionPools = pools
    }
  })
})

describe('why a routine cannot report on an agent (PRDCT-4507)', () => {
  it('says what Pi lacks, now that it has the tools, and what Antigravity lacks', () => {
    expect(REPORTING_AGENTS.has('pi')).toBe(false)
    expect(cannotReportReason('pi')).toBe(
      "this agent cannot report: Pi has Clave's tools, but a routine does not hand its report to Pi yet"
    )
    expect(cannotReportReason('antigravity')).toBe(
      'this agent cannot report: Antigravity has no Clave tools'
    )
    expect(REPORTING_AGENTS.has('vibe')).toBe(false)
    expect(cannotReportReason('vibe')).toBe(
      'this agent cannot report: Mistral Vibe has no Clave tools'
    )
  })
})
