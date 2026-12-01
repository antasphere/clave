import { describe, expect, it } from 'vitest'
import { windowSpawnOptions } from './window-spawn-options'

/** What a window may ask a spawn for over IPC: never main's own fields. */
describe('a window’s spawn options', () => {
  it('drops a resend, a carried definition, a work assignment and a limit report', () => {
    const asked = {
      claudeMode: true,
      model: 'claude-opus-5-5',
      initialInput: { type: 'user_message', text: 'resend me' },
      launchProfile: { id: 'p', name: 'P', family: 'claude', command: ['x'], additionalArgs: [] },
      work: {
        unit: 'u',
        kind: 'lane',
        label: 'L',
        role: 'lead',
        standing: 'current',
        joinedAt: 1,
        since: 1
      },
      limitReported: { scope: 'credits' }
    } as unknown as Parameters<typeof windowSpawnOptions>[0]
    const kept = windowSpawnOptions(asked)
    expect(kept).toMatchObject({ claudeMode: true, model: 'claude-opus-5-5' })
    for (const key of ['initialInput', 'launchProfile', 'work', 'limitReported'] as const)
      expect(kept?.[key]).toBeUndefined()
    expect(windowSpawnOptions(undefined)).toBeUndefined()
  })
})
