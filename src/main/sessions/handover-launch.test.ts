import { describe, expect, it } from 'vitest'
import { modeOf } from './handover-launch'
import type { SessionRecord } from './adapters/pty-backend'

const record = (over: Partial<SessionRecord>): SessionRecord => ({
  id: 's1',
  cwd: '/w',
  folderName: 'w',
  claudeMode: false,
  antigravityMode: false,
  codexMode: false,
  piMode: false,
  claudeAgentsMode: false,
  dangerousMode: false,
  ...over
})

describe('modeOf', () => {
  it('reads a Vibe tab from its record, never as Claude', () => {
    expect(modeOf(record({ vibeMode: true }), 'claude')).toBe('vibe')
    expect(modeOf(record({ vibeMode: true, claudeMode: true }), 'claude')).toBe('vibe')
  })

  it('reads it from the provider when the host keeps no record', () => {
    expect(modeOf(undefined, 'vibe')).toBe('vibe')
    expect(modeOf(undefined, 'emacs')).toBe('terminal')
  })
})
