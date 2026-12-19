import { describe, expect, it } from 'vitest'
import { holdsRung, isRung, strictestRung, type ModeLadder } from './mode-ladder'
import { ANTIGRAVITY_LADDER } from './antigravity-mode'
import { VIBE_LADDER } from './vibe'

/** A ladder of this file's own, its Ask in the middle: an unknown word that
 *  read as the strictest or the loosest rung would show. */
const LADDER: ModeLadder = { rungs: ['locked', 'careful', 'free'], ask: 'careful', unsaid: 'free' }

describe('isRung', () => {
  it('takes the rungs of the ladder and nothing else', () => {
    for (const rung of LADDER.rungs) expect(isRung(LADDER, rung)).toBe(true)
    for (const value of ['', 'Careful', 'plan', null, undefined, 1])
      expect(isRung(LADDER, value)).toBe(false)
    expect(isRung(ANTIGRAVITY_LADDER, 'plan')).toBe(true)
    expect(isRung(VIBE_LADDER, 'plan')).toBe(false)
    expect(isRung(VIBE_LADDER, 'smart-approve')).toBe(true)
  })
})

describe('strictestRung', () => {
  it('answers the strictest of several, whatever their order', () => {
    expect(strictestRung(LADDER, 'free', 'careful')).toBe('careful')
    expect(strictestRung(LADDER, 'careful', 'locked', 'free')).toBe('locked')
    expect(strictestRung(ANTIGRAVITY_LADDER, 'auto', 'plan', 'default')).toBe('plan')
    expect(strictestRung(VIBE_LADDER, 'auto-approve', 'smart-approve', 'accept-edits')).toBe(
      'accept-edits'
    )
  })

  it('skips what was not said, and answers undefined when nothing was', () => {
    expect(strictestRung(LADDER, undefined, 'free', null)).toBe('free')
    expect(strictestRung(LADDER, undefined, null)).toBeUndefined()
    expect(strictestRung(LADDER)).toBeUndefined()
    expect(strictestRung(VIBE_LADDER, null)).toBeUndefined()
  })

  it('reads a word it does not know as the Ask, and answers the Ask rung for it', () => {
    expect(strictestRung(LADDER, 'nonsense')).toBe('careful')
    expect(strictestRung(LADDER, 'nonsense', 'free')).toBe('careful')
    expect(strictestRung(LADDER, 'nonsense', 'locked')).toBe('locked')
    expect(strictestRung(ANTIGRAVITY_LADDER, 'bypassPermissions', 'auto')).toBe('default')
    expect(strictestRung(VIBE_LADDER, 'default', 'auto-approve')).toBe('ask')
  })
})

describe('holdsRung', () => {
  it('holds on the rung wanted, and on a stricter one', () => {
    expect(holdsRung(LADDER, 'careful', 'careful')).toBe(true)
    expect(holdsRung(LADDER, 'locked', 'free')).toBe(true)
    expect(holdsRung(VIBE_LADDER, 'ask', 'auto-approve')).toBe(true)
    expect(holdsRung(ANTIGRAVITY_LADDER, 'plan', 'default')).toBe(true)
  })

  it('does not hold on a looser one', () => {
    expect(holdsRung(LADDER, 'free', 'careful')).toBe(false)
    expect(holdsRung(VIBE_LADDER, 'auto-approve', 'ask')).toBe(false)
    expect(holdsRung(VIBE_LADDER, 'smart-approve', 'accept-edits')).toBe(false)
    expect(holdsRung(ANTIGRAVITY_LADDER, 'auto', 'accept-edits')).toBe(false)
  })

  it('never holds on a current mode it does not know, even against the loosest rung', () => {
    expect(holdsRung(LADDER, 'nonsense', 'free')).toBe(false)
    expect(holdsRung(LADDER, 'nonsense', 'careful')).toBe(false)
    expect(holdsRung(VIBE_LADDER, 'yolo', 'auto-approve')).toBe(false)
    expect(holdsRung(ANTIGRAVITY_LADDER, 'bypassPermissions', 'auto')).toBe(false)
  })
})
