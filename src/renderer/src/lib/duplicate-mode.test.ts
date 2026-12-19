import { describe, expect, it } from 'vitest'
import { vibeDuplicateMode } from './duplicate-mode'

describe('the mode a duplicate of a Vibe tab starts on', () => {
  it("is its source's, read off the record: the mode that was said, and the level", () => {
    expect(vibeDuplicateMode({ dangerousMode: false, permissionMode: 'ask' })).toEqual({
      dangerousMode: false,
      permissionMode: 'ask'
    })
    expect(
      vibeDuplicateMode({ dangerousMode: false, permissionMode: 'smart-approve', effort: 'high' })
    ).toEqual({ dangerousMode: false, permissionMode: 'smart-approve', effort: 'high' })
    expect(vibeDuplicateMode({ permissionMode: 'accept-edits' }).permissionMode).toBe(
      'accept-edits'
    )
  })

  it('keeps bypass as the dangerous flag, however the record spells it', () => {
    expect(vibeDuplicateMode({ dangerousMode: true })).toEqual({ dangerousMode: true })
    expect(vibeDuplicateMode({ dangerousMode: false, permissionMode: 'auto-approve' })).toEqual({
      dangerousMode: true
    })
  })

  it('names nothing when its source had nothing said: both run on the same default', () => {
    expect(vibeDuplicateMode({ dangerousMode: false })).toEqual({ dangerousMode: false })
  })

  it('asks when the record of its source cannot be read', () => {
    expect(vibeDuplicateMode(undefined)).toEqual({ dangerousMode: false, permissionMode: 'ask' })
    expect(vibeDuplicateMode(null)).toEqual({ dangerousMode: false, permissionMode: 'ask' })
  })

  it("asks when the record names a mode that is none of a spawn's", () => {
    expect(
      vibeDuplicateMode({ vibeMode: true, dangerousMode: false, permissionMode: 'nonsense' })
    ).toEqual({ dangerousMode: false, permissionMode: 'ask' })
    expect(
      vibeDuplicateMode({ vibeMode: true, dangerousMode: true, permissionMode: 'nonsense' })
    ).toEqual({ dangerousMode: false, permissionMode: 'ask' })
  })
})
