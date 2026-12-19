import { describe, expect, it } from 'vitest'
import type { Session } from '../store/session-types'
import { sessionMode } from './exchange-capture'

/**
 * The mode a captured exchange is stamped with, read off the tab's flags. A
 * harness missing from the chain stamps its tab with the next flag that is on,
 * or as a plain terminal.
 */
const tab = (flags: Partial<Session>): Session =>
  ({ id: 's1', name: 'tab', cwd: '/project', claudeMode: false, ...flags }) as Session

describe('sessionMode', () => {
  it('names each harness by its own flag', () => {
    expect(sessionMode(tab({ claudeMode: true }))).toBe('claude')
    expect(sessionMode(tab({ claudeAgentsMode: true }))).toBe('claude-agents')
    expect(sessionMode(tab({ codexMode: true }))).toBe('codex')
    expect(sessionMode(tab({ antigravityMode: true }))).toBe('antigravity')
    expect(sessionMode(tab({ piMode: true }))).toBe('pi')
    expect(sessionMode(tab({ opencodeMode: true }))).toBe('opencode')
    expect(sessionMode(tab({ vibeMode: true }))).toBe('vibe')
  })

  it('reads a Vibe tab as Vibe even with the Claude flag left on', () => {
    expect(sessionMode(tab({ claudeMode: true, vibeMode: true }))).toBe('vibe')
  })

  it('names a tab with no harness flag a terminal', () => {
    expect(sessionMode(tab({}))).toBe('terminal')
  })
})
