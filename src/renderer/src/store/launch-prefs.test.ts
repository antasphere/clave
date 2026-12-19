/**
 * The launcher's memory: the mapping between an `AgentSetup` and the four spawn
 * booleans, which agents can take a launch prompt, and the validation that
 * decides what a persisted preference file is allowed to say.
 *
 * All pure. The persistence itself (`rememberAgentSetup` / `loadLaunchPrefs`)
 * talks to the main process and is covered by the Electron specs instead — as is
 * the thing `agentAcceptsPrompt` exists to prevent: the group `+` row promising
 * a prompt the launch then drops. No unit test can see both the tooltip and the
 * spawn, so that guard lives in tests/e2e/group-prompt.spec.mjs where it can.
 */

import { describe, expect, it } from 'vitest'
import { resourceKey } from '@clave/contract/fleet'
import {
  agentAcceptsPrompt,
  agentSetupToModes,
  parseSetup,
  getLastAgentSetup,
  useLaunchPrefsStore,
  DEFAULT_AGENT_SETUP,
  type AgentKind
} from './launch-prefs'
import { useAccountPolicyStore } from './account-policy-store'
import { useWorkspaceStore } from './workspace-store'
import { useClaudeProfileStore } from './claude-profile-store'

const KINDS: AgentKind[] = [
  'claude',
  'claude-agents',
  'antigravity',
  'codex',
  'pi',
  'opencode',
  'vibe'
]

describe('agentSetupToModes', () => {
  it('sets exactly one boolean, whichever kind it is', () => {
    for (const kind of KINDS) {
      const modes = agentSetupToModes({ kind, dangerousMode: false })
      const on = Object.values(modes).filter(Boolean)
      expect({ kind, on: on.length }).toEqual({ kind, on: 1 })
    }
  })

  it('maps each kind to its own boolean', () => {
    expect(agentSetupToModes({ kind: 'claude', dangerousMode: false }).claudeMode).toBe(true)
    expect(
      agentSetupToModes({ kind: 'claude-agents', dangerousMode: false }).claudeAgentsMode
    ).toBe(true)
    expect(agentSetupToModes({ kind: 'antigravity', dangerousMode: false }).antigravityMode).toBe(
      true
    )
    expect(agentSetupToModes({ kind: 'codex', dangerousMode: false }).codexMode).toBe(true)
    expect(agentSetupToModes({ kind: 'vibe', dangerousMode: false }).vibeMode).toBe(true)
  })

  it('never sets claudeMode alongside another provider', () => {
    for (const kind of KINDS.filter((k) => k !== 'claude')) {
      expect(agentSetupToModes({ kind, dangerousMode: false }).claudeMode).toBe(false)
    }
  })
})

describe('agentAcceptsPrompt', () => {
  it('is false for a plain terminal — typed text would run as a shell command', () => {
    expect(agentAcceptsPrompt(null)).toBe(false)
  })

  it('is false for claude agents — the subcommand rejects a positional prompt', () => {
    expect(agentAcceptsPrompt({ kind: 'claude-agents', dangerousMode: false })).toBe(false)
  })

  it('is true for the agents that take one', () => {
    for (const kind of ['claude', 'antigravity', 'codex'] as AgentKind[]) {
      expect(agentAcceptsPrompt({ kind, dangerousMode: false })).toBe(true)
    }
  })
})

describe('DEFAULT_AGENT_SETUP', () => {
  it('is a safe default — Claude, permissions on', () => {
    expect(DEFAULT_AGENT_SETUP).toEqual({ kind: 'claude', dangerousMode: false })
  })
})

describe('parseSetup — what a persisted preference file is allowed to say', () => {
  it('accepts a well-formed setup', () => {
    expect(parseSetup({ kind: 'codex', dangerousMode: true })).toEqual({
      kind: 'codex',
      dangerousMode: true
    })
  })

  it('accepts a Mistral Vibe setup', () => {
    expect(parseSetup({ kind: 'vibe', dangerousMode: true, model: 'devstral-2' })).toEqual({
      kind: 'vibe',
      dangerousMode: true,
      model: 'devstral-2'
    })
  })

  it('rejects an unknown kind rather than launching nothing', () => {
    // A hand-edited file, or one written by a build that had a kind this one
    // dropped. Trusting it would leave the agent button unable to launch at all.
    expect(parseSetup({ kind: 'gemini', dangerousMode: false })).toBeNull()
  })

  it('rejects anything that is not an object', () => {
    for (const bad of [null, undefined, 'claude', 42, []]) {
      expect(parseSetup(bad)).toBeNull()
    }
  })

  it('treats a missing or non-true dangerousMode as false', () => {
    expect(parseSetup({ kind: 'claude' })?.dangerousMode).toBe(false)
    expect(parseSetup({ kind: 'claude', dangerousMode: 'yes' })?.dangerousMode).toBe(false)
  })

  it('keeps a Claude account id, and drops one that cannot apply', () => {
    expect(parseSetup({ kind: 'claude', claudeProfileId: 'work' })?.claudeProfileId).toBe('work')
    // Antigravity and Codex never take a Claude account; carrying one would be
    // a value the spawn path silently ignores.
    expect(parseSetup({ kind: 'codex', claudeProfileId: 'work' })?.claudeProfileId).toBeUndefined()
  })

  it('keeps the launcher model (PRDCT-4423) and drops one no CLI flag could take', () => {
    expect(parseSetup({ kind: 'claude', model: 'claude-fable-5-1[1m]' })?.model).toBe(
      'claude-fable-5-1[1m]'
    )
    expect(parseSetup({ kind: 'codex', model: 'gpt-5.5' })?.model).toBe('gpt-5.5')
    expect(parseSetup({ kind: 'claude', model: '--dangerously-skip' })?.model).toBeUndefined()
    expect(parseSetup({ kind: 'claude', model: 7 })?.model).toBeUndefined()
  })

  it('ignores a non-string account id', () => {
    expect(parseSetup({ kind: 'claude', claudeProfileId: 7 })?.claudeProfileId).toBeUndefined()
  })

  it('keeps a provider connection for Pi and OpenCode alone (PRDCT-4496)', () => {
    expect(
      parseSetup({ kind: 'pi', connectionId: 'c1', connectionLabel: 'DeepSeek' })
    ).toMatchObject({ connectionId: 'c1', connectionLabel: 'DeepSeek' })
    expect(parseSetup({ kind: 'opencode', connectionId: 'c1' })?.connectionId).toBe('c1')
    expect(parseSetup({ kind: 'claude', connectionId: 'c1' })?.connectionId).toBeUndefined()
    expect(parseSetup({ kind: 'vibe', connectionId: 'c1' })?.connectionId).toBeUndefined()
    expect(parseSetup({ kind: 'pi', connectionId: 7 })?.connectionId).toBeUndefined()
  })
})

describe('getLastAgentSetup and the recommended account', () => {
  const remembered = {
    kind: 'claude' as const,
    dangerousMode: true,
    claudeProfileId: 'work',
    launchProfileId: 'chat',
    model: 'claude-opus-5-5'
  }

  it('replays the remembered account while the setting is off', () => {
    useLaunchPrefsStore.setState({ byWorkspace: { ws: remembered } })
    useAccountPolicyStore.setState({ useRecommendedAccount: false })
    expect(getLastAgentSetup('ws')).toEqual(remembered)
  })

  it('drops only the account once the setting is on, so the pool picks the recommendation', () => {
    useLaunchPrefsStore.setState({
      byWorkspace: {
        ws: remembered,
        cx: { kind: 'codex', dangerousMode: false, codexAccountId: 'a' }
      }
    })
    useAccountPolicyStore.setState({ useRecommendedAccount: true })
    expect(getLastAgentSetup('ws')).toEqual({
      kind: 'claude',
      dangerousMode: true,
      launchProfileId: 'chat',
      model: 'claude-opus-5-5'
    })
    expect(getLastAgentSetup('cx')).toEqual({ kind: 'codex', dangerousMode: false })
    // A provider connection goes the same way as an account (PRDCT-4496).
    useLaunchPrefsStore.setState({
      byWorkspace: {
        ws: remembered,
        pi: { kind: 'pi', dangerousMode: false, connectionId: 'c1', connectionLabel: 'DeepSeek' }
      }
    })
    expect(getLastAgentSetup('pi')).toEqual({ kind: 'pi', dangerousMode: false })
    // The stored memory is untouched: turning the setting off brings it back.
    expect(useLaunchPrefsStore.getState().byWorkspace.ws).toEqual(remembered)
    useAccountPolicyStore.setState({ useRecommendedAccount: false })
  })

  it('drops the remembered Claude account in a workspace naming one, and keeps it in one naming none (PRDCT-6183)', () => {
    const profiles = useClaudeProfileStore.getState().profiles
    const workspace = (id: string, claudeAccount?: string): Record<string, unknown> => ({
      id,
      name: id,
      rootDir: `/work/${id}`,
      profileFile: null,
      createdAt: 1,
      ...(claudeAccount !== undefined && { claudeAccount })
    })
    useClaudeProfileStore.setState({
      profiles: [...profiles, { ...profiles[0], id: 'build', label: 'Build login', hasToken: true }]
    })
    useWorkspaceStore.setState({
      workspaces: [
        workspace('acme', 'Build login'),
        workspace('gone', 'Gone login'),
        workspace('bare'),
        // A Codex setup in a workspace naming a Claude account keeps its account.
        workspace('cx', 'Build login')
      ] as never
    })
    useLaunchPrefsStore.setState({
      byWorkspace: {
        acme: remembered,
        gone: remembered,
        bare: remembered,
        cx: { kind: 'codex', dangerousMode: false, codexAccountId: 'a' }
      }
    })
    useAccountPolicyStore.setState({ useRecommendedAccount: false })
    try {
      const rest: Partial<typeof remembered> = { ...remembered }
      delete rest.claudeProfileId
      expect(getLastAgentSetup('acme')).toEqual(rest)
      // A label that no longer resolves still names one: the launch says so.
      expect(getLastAgentSetup('gone')).toEqual(rest)
      expect(getLastAgentSetup('bare')).toEqual(remembered)
      expect(getLastAgentSetup('cx')).toEqual({
        kind: 'codex',
        dangerousMode: false,
        codexAccountId: 'a'
      })
      // The stored memory is untouched.
      expect(useLaunchPrefsStore.getState().byWorkspace.acme).toEqual(remembered)
    } finally {
      useWorkspaceStore.setState({ workspaces: [] })
      useClaudeProfileStore.setState({ profiles })
    }
  })

  it("drops the remembered Claude account in a server's workspace naming one, and keeps it in one naming none (PRDCT-6183)", () => {
    const remote = (id: string): string => resourceKey('workspace', 'srv', id)
    const workspace = (id: string, claudeAccount?: string): Record<string, unknown> => ({
      id: remote(id),
      name: id,
      rootDir: `/work/${id}`,
      profileFile: null,
      createdAt: 1,
      ...(claudeAccount !== undefined && { claudeAccount })
    })
    // No list of the server's accounts is read: the label set is enough.
    useWorkspaceStore.setState({
      serverWorkspaces: {
        srv: [workspace('acme', 'Build login'), workspace('bare')] as never
      }
    })
    const onServer = { kind: 'claude' as const, dangerousMode: false, claudeProfileId: 'srv-other' }
    useLaunchPrefsStore.setState({
      byWorkspace: { [remote('acme')]: onServer, [remote('bare')]: onServer }
    })
    useAccountPolicyStore.setState({ useRecommendedAccount: false })
    try {
      expect(getLastAgentSetup(remote('acme'))).toEqual({ kind: 'claude', dangerousMode: false })
      expect(getLastAgentSetup(remote('bare'))).toEqual(onServer)
    } finally {
      useWorkspaceStore.setState({ serverWorkspaces: {} })
    }
  })

  it("drops a Pi or OpenCode setup's catalogue model with its connection: the model belongs to it (PRDCT-4496)", () => {
    useLaunchPrefsStore.setState({
      byWorkspace: {
        pi: {
          kind: 'pi',
          dangerousMode: false,
          model: 'kimi-k2',
          connectionId: 'c1',
          connectionLabel: 'Kimi'
        },
        oc: { kind: 'opencode', dangerousMode: false, model: 'deepseek-chat', connectionId: 'c2' },
        // A model with no connection is the harness's own login's: it stays.
        own: { kind: 'pi', dangerousMode: false, model: 'own-model' }
      }
    })
    useAccountPolicyStore.setState({ useRecommendedAccount: true })
    try {
      expect(getLastAgentSetup('pi')).toEqual({ kind: 'pi', dangerousMode: false })
      expect(getLastAgentSetup('oc')).toEqual({ kind: 'opencode', dangerousMode: false })
      expect(getLastAgentSetup('own')).toEqual({
        kind: 'pi',
        dangerousMode: false,
        model: 'own-model'
      })
    } finally {
      useAccountPolicyStore.setState({ useRecommendedAccount: false })
    }
    // With the setting off, the setup replays as remembered.
    expect(getLastAgentSetup('pi')).toMatchObject({ model: 'kimi-k2', connectionId: 'c1' })
  })
})

describe('parseSetup — a remembered launch profile (PRDCT-4423, verifier round 2)', () => {
  it('keeps a saved profile picked under Advanced and drops a built-in or chat-form transport', () => {
    expect(parseSetup({ kind: 'claude', dangerousMode: false, launchProfileId: 'work' })).toEqual({
      kind: 'claude',
      dangerousMode: false,
      launchProfileId: 'work'
    })
    for (const stale of ['builtin-claude', 'claude-chat', 'codex-chat', 'chat:claude:work']) {
      expect(parseSetup({ kind: 'claude', dangerousMode: false, launchProfileId: stale })).toEqual({
        kind: 'claude',
        dangerousMode: false
      })
    }
  })
})
