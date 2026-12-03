import { describe, expect, it } from 'vitest'
import { legacyGeneration, numbered, numberedName } from './handover-names'

describe('a numbered name', () => {
  it('reads its rank, its count and its base', () => {
    expect(numbered('(2/5) Lane · Invoice export')).toEqual({
      rank: 2,
      total: 5,
      base: 'Lane · Invoice export'
    })
  })

  it('is written the way it is read', () => {
    const name = numberedName(3, 7, 'Wave · Billing')
    expect(name).toBe('(3/7) Wave · Billing')
    expect(numbered(name)).toEqual({ rank: 3, total: 7, base: 'Wave · Billing' })
  })

  it('keeps a base that itself starts like a numbered name', () => {
    expect(numbered('(1/3) (1/2) Lane')).toEqual({ rank: 1, total: 3, base: '(1/2) Lane' })
  })

  it('is no rank when the rank is not below the count, or zero', () => {
    expect(numbered('(3/3) Lane')).toBeNull()
    expect(numbered('(4/3) Lane')).toBeNull()
    expect(numbered('(0/3) Lane')).toBeNull()
  })

  it('is no rank without a base, a space, or with more than four digits', () => {
    expect(numbered('(1/2) ')).toBeNull()
    expect(numbered('(1/2)Lane')).toBeNull()
    expect(numbered('(1/12345) Lane')).toBeNull()
    expect(numbered('1/2 Lane')).toBeNull()
    expect(numbered('Lane')).toBeNull()
  })
})

describe('a legacy generation', () => {
  it('reads the rank of `<base> · gen <j>`', () => {
    expect(legacyGeneration('Lane · Invoice export · gen 2', 'Lane · Invoice export')).toBe(2)
  })

  it('is null for another base, a missing or a non-whole rank, or zero', () => {
    expect(legacyGeneration('Lane A · gen 2', 'Lane B')).toBeNull()
    expect(legacyGeneration('Lane A · gen ', 'Lane A')).toBeNull()
    expect(legacyGeneration('Lane A · gen 1.5', 'Lane A')).toBeNull()
    expect(legacyGeneration('Lane A · gen 0', 'Lane A')).toBeNull()
    expect(legacyGeneration('Lane A', 'Lane A')).toBeNull()
  })
})
