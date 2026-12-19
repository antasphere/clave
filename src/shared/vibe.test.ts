import { describe, expect, it } from 'vitest'
import {
  VIBE_MODES,
  isVibeMode,
  stricterVibeMode,
  vibeMode,
  vibeModeArgv,
  vibeProfileFlags,
  vibeSessionDir
} from './vibe'

describe("Vibe's approval policies", () => {
  it('lists them the strictest first', () => {
    expect(VIBE_MODES).toEqual(['ask', 'accept-edits', 'smart-approve', 'auto-approve'])
  })

  it('reads its own words, and the two Claude spells differently', () => {
    for (const mode of VIBE_MODES) expect(vibeMode(mode)).toBe(mode)
    expect(vibeMode('acceptEdits')).toBe('accept-edits')
    expect(vibeMode('default')).toBe('ask')
  })

  it('asks on a word it does not know, and never on nothing', () => {
    for (const word of ['plan', 'auto', 'bypassPermissions', 'dontAsk', 'workspace-write', ''])
      expect(vibeMode(word)).toBe('ask')
    expect(vibeMode(undefined)).toBeUndefined()
    expect(vibeMode(null)).toBeUndefined()
    expect(isVibeMode('auto')).toBe(false)
  })

  it('keeps the strictest of several', () => {
    expect(stricterVibeMode('auto-approve', 'accept-edits')).toBe('accept-edits')
    expect(stricterVibeMode('smart-approve', 'accept-edits', 'ask')).toBe('ask')
    expect(stricterVibeMode('smart-approve', undefined)).toBe('smart-approve')
    expect(stricterVibeMode('auto-approve', 'nonsense')).toBe('ask')
    expect(stricterVibeMode(undefined, null)).toBeUndefined()
  })
})

describe('the policy flags of a Vibe profile', () => {
  it('reads every spelling, the last one winning', () => {
    expect(vibeProfileFlags(['--approval-policy', 'ask'])).toEqual({ policy: 'ask', rest: [] })
    expect(vibeProfileFlags(['--approval-policy=smart-approve'])).toEqual({
      policy: 'smart-approve',
      rest: []
    })
    expect(vibeProfileFlags(['--auto-approve']).policy).toBe('auto-approve')
    expect(vibeProfileFlags(['--yolo']).policy).toBe('auto-approve')
    expect(vibeProfileFlags(['--smart-approve']).policy).toBe('smart-approve')
    expect(vibeProfileFlags(['--yolo', '--approval-policy', 'ask']).policy).toBe('ask')
    expect(vibeProfileFlags(['--approval-policy', 'ask', '--yolo']).policy).toBe('auto-approve')
  })

  it('takes an agent flag for a policy only when it names one', () => {
    expect(vibeProfileFlags(['--agent', 'accept-edits'])).toEqual({
      policy: 'accept-edits',
      rest: []
    })
    expect(vibeProfileFlags(['--agent=auto-approve']).policy).toBe('auto-approve')
    expect(vibeProfileFlags(['--agent', 'reviewer', '--add-dir', '/tmp'])).toEqual({
      rest: ['--agent', 'reviewer', '--add-dir', '/tmp']
    })
    expect(vibeProfileFlags(['--agent=reviewer'])).toEqual({ rest: ['--agent=reviewer'] })
  })

  it('keeps every other token in order, and a policy with no value as written', () => {
    expect(vibeProfileFlags(['--trust', '--approval-policy', 'ask', '--add-dir', '/x'])).toEqual({
      policy: 'ask',
      rest: ['--trust', '--add-dir', '/x']
    })
    expect(vibeProfileFlags(['--approval-policy'])).toEqual({ policy: '', rest: [] })
    expect(vibeProfileFlags([])).toEqual({ rest: [] })
  })
})

describe('the policy a Vibe terminal tab runs on', () => {
  it('passes nothing when nothing was said: the profile, else the CLI, decides', () => {
    expect(vibeModeArgv([], {})).toEqual([])
    expect(vibeModeArgv(['--yolo', '--trust'], {})).toEqual(['--yolo', '--trust'])
    expect(vibeModeArgv(['--agent', 'reviewer'], { mode: undefined })).toEqual([
      '--agent',
      'reviewer'
    ])
  })

  it('passes the mode that was named', () => {
    for (const mode of VIBE_MODES)
      expect(vibeModeArgv([], { mode })).toEqual(['--approval-policy', mode])
    expect(vibeModeArgv(['--trust'], { mode: 'acceptEdits' })).toEqual([
      '--trust',
      '--approval-policy',
      'accept-edits'
    ])
  })

  it('asks when the mode named is not one of its own', () => {
    for (const mode of ['plan', 'auto', 'bypassPermissions', 'nonsense'])
      expect(vibeModeArgv([], { mode })).toEqual(['--approval-policy', 'ask'])
  })

  it('never runs a named mode looser than the profile, nor the profile looser than it', () => {
    // A pick that asks more than the profile wins, and the profile's own
    // flag goes: two flags would leave the choice to the CLI's parsing.
    expect(vibeModeArgv(['--yolo', '--trust'], { mode: 'ask' })).toEqual([
      '--trust',
      '--approval-policy',
      'ask'
    ])
    expect(vibeModeArgv(['--approval-policy=auto-approve'], { mode: 'accept-edits' })).toEqual([
      '--approval-policy',
      'accept-edits'
    ])
    // A pick that asks less than the profile does not loosen it.
    expect(vibeModeArgv(['--approval-policy', 'ask'], { mode: 'auto-approve' })).toEqual([
      '--approval-policy',
      'ask'
    ])
    expect(vibeModeArgv(['--agent', 'accept-edits'], { mode: 'smart-approve' })).toEqual([
      '--approval-policy',
      'accept-edits'
    ])
    // A profile policy that is no policy counts as Ask.
    expect(vibeModeArgv(['--approval-policy', 'nonsense'], { mode: 'smart-approve' })).toEqual([
      '--approval-policy',
      'ask'
    ])
  })

  it('runs on auto-approve when the launch is dangerous, whatever else is said', () => {
    expect(vibeModeArgv([], { dangerous: true })).toEqual(['--approval-policy', 'auto-approve'])
    expect(vibeModeArgv(['--approval-policy', 'ask', '--trust'], { dangerous: true })).toEqual([
      '--trust',
      '--approval-policy',
      'auto-approve'
    ])
    expect(vibeModeArgv([], { dangerous: true, mode: 'ask' })).toEqual([
      '--approval-policy',
      'auto-approve'
    ])
    expect(vibeModeArgv([], { dangerous: false, mode: 'ask' })).toEqual([
      '--approval-policy',
      'ask'
    ])
  })
})

describe("where Vibe keeps a session's folder", () => {
  it('is under its home, by the session id', () => {
    expect(vibeSessionDir('/home/a/.vibe', '0000330c-58c6-42d1-b4f8-03bb5d19466a')).toBe(
      '/home/a/.vibe/logs/session/unified/0000330c-58c6-42d1-b4f8-03bb5d19466a'
    )
    expect(vibeSessionDir('/home/a/.vibe/', 'x')).toBe('/home/a/.vibe/logs/session/unified/x')
  })
})
