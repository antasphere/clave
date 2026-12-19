import { describe, expect, it } from 'vitest'
import { agentUpdateIdOf } from './agent-updates'

/**
 * The agent a tab runs, read off its mode flags: the update a tab is offered
 * is that agent's. A flag missing from the chain makes a tab of that harness
 * read as a plain terminal, which is offered no update at all.
 */
describe('agentUpdateIdOf', () => {
  it('names each harness by its own flag', () => {
    expect(agentUpdateIdOf({ claudeMode: true })).toBe('claude')
    expect(agentUpdateIdOf({ claudeMode: false, claudeAgentsMode: true })).toBe('claude')
    expect(agentUpdateIdOf({ claudeMode: false, codexMode: true })).toBe('codex')
    expect(agentUpdateIdOf({ claudeMode: false, antigravityMode: true })).toBe('antigravity')
    expect(agentUpdateIdOf({ claudeMode: false, piMode: true })).toBe('pi')
    expect(agentUpdateIdOf({ claudeMode: false, opencodeMode: true })).toBe('opencode')
    expect(agentUpdateIdOf({ claudeMode: false, vibeMode: true })).toBe('vibe')
  })

  it('names no agent for a plain terminal', () => {
    expect(agentUpdateIdOf({ claudeMode: false })).toBeNull()
    expect(agentUpdateIdOf({ claudeMode: false, vibeMode: false })).toBeNull()
  })
})
