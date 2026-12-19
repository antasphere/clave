import { describe, expect, it } from 'vitest'
import { launchesWithoutClaudeMode, runsAgent, runsNonClaudeHarness } from './harness-flags'

const plain = { claudeMode: false }
const others = [
  { antigravityMode: true },
  { codexMode: true },
  { piMode: true },
  { opencodeMode: true },
  { vibeMode: true }
].map((flag) => ({ claudeMode: false, ...flag }))

describe('runsAgent: the agent tabs, never a plain terminal', () => {
  it('counts a tab of every harness, Mistral Vibe among them', () => {
    expect(runsAgent({ claudeMode: true })).toBe(true)
    expect(runsAgent({ claudeMode: false, claudeAgentsMode: true })).toBe(true)
    for (const flags of others) expect(runsAgent(flags), JSON.stringify(flags)).toBe(true)
  })

  it('leaves a plain terminal out', () => {
    expect(runsAgent(plain)).toBe(false)
    expect(runsAgent({})).toBe(false)
  })
})

describe('runsNonClaudeHarness: another vendor’s harness', () => {
  it('is every non-Claude harness, Mistral Vibe among them', () => {
    for (const flags of others)
      expect(runsNonClaudeHarness(flags), JSON.stringify(flags)).toBe(true)
    expect(runsNonClaudeHarness({ claudeMode: true, vibeMode: true })).toBe(true)
  })

  it('is never Claude Code, of either kind, nor a plain terminal', () => {
    expect(runsNonClaudeHarness({ claudeMode: true })).toBe(false)
    expect(runsNonClaudeHarness({ claudeMode: false, claudeAgentsMode: true })).toBe(false)
    expect(runsNonClaudeHarness(plain)).toBe(false)
  })
})

describe('launchesWithoutClaudeMode: the launches whose claudeMode goes out off', () => {
  it('is every non-Claude harness and the agents view, Mistral Vibe among them', () => {
    for (const flags of others)
      expect(launchesWithoutClaudeMode(flags), JSON.stringify(flags)).toBe(true)
    expect(launchesWithoutClaudeMode({ claudeMode: true, vibeMode: true })).toBe(true)
    expect(launchesWithoutClaudeMode({ claudeMode: true, claudeAgentsMode: true })).toBe(true)
  })

  it('is not a Claude tab nor a plain terminal', () => {
    expect(launchesWithoutClaudeMode({ claudeMode: true })).toBe(false)
    expect(launchesWithoutClaudeMode(plain)).toBe(false)
  })
})
