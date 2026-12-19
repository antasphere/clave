import { describe, expect, it } from 'vitest'
import { findById } from './by-id'

describe('findById', () => {
  it('returns the first matching item by id', () => {
    const first = { id: 'a', value: 1 }
    const duplicate = { id: 'a', value: 2 }
    const second = { id: 'b', value: 3 }
    const list = [first, duplicate, second]
    expect(findById(list, 'a')).toBe(first)
    expect(findById(list, 'b')).toBe(second)
    expect(findById(list, 'missing')).toBeUndefined()
  })

  it('tracks replaced array references independently', () => {
    const listA = [{ id: 'x', label: 'old' }]
    const listB = [{ id: 'x', label: 'new' }]
    expect(findById(listA, 'x')?.label).toBe('old')
    expect(findById(listB, 'x')?.label).toBe('new')
  })
})
