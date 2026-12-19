import { describe, expect, it, vi } from 'vitest'
import { duplicateLaunch, vibeDuplicateMode } from './duplicate-mode'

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

describe('what a local duplicate of a tab is launched with', () => {
  const vibeTab = { id: 'tab-1', claudeMode: false, vibeMode: true, dangerousMode: false }

  it("carries a Vibe tab's harness and the mode its record names", async () => {
    const read = vi.fn(async () => [
      { id: 'other', vibeMode: true, permissionMode: 'auto-approve' },
      { id: 'tab-1', vibeMode: true, dangerousMode: false, permissionMode: 'ask', effort: 'low' }
    ])
    const launch = await duplicateLaunch(vibeTab, read)
    expect(read).toHaveBeenCalledWith(['tab-1'])
    expect(launch).toMatchObject({
      claudeMode: false,
      vibeMode: true,
      dangerousMode: false,
      permissionMode: 'ask',
      effort: 'low'
    })
  })

  it("takes the record's word over the window's on bypass, both ways", async () => {
    const strict = await duplicateLaunch({ ...vibeTab, dangerousMode: true }, async () => [
      { id: 'tab-1', vibeMode: true, dangerousMode: false, permissionMode: 'accept-edits' }
    ])
    expect(strict.dangerousMode).toBe(false)
    expect(strict.permissionMode).toBe('accept-edits')
    const loose = await duplicateLaunch(vibeTab, async () => [
      { id: 'tab-1', vibeMode: true, dangerousMode: true }
    ])
    expect(loose.dangerousMode).toBe(true)
    expect(loose.permissionMode).toBeUndefined()
  })

  it('asks when the record is not among those read, or the read fails', async () => {
    // A tab a Clave server hosts has no record on this machine.
    for (const read of [
      async () => [],
      async () => [{ id: 'other', vibeMode: true, dangerousMode: true }],
      async () => Promise.reject(new Error('no records'))
    ]) {
      const launch = await duplicateLaunch({ ...vibeTab, dangerousMode: true }, read)
      expect(launch.dangerousMode).toBe(false)
      expect(launch.permissionMode).toBe('ask')
      expect(launch.vibeMode).toBe(true)
    }
  })

  it("keeps every other harness on the window's flag, and reads no record", async () => {
    const read = vi.fn(async () => [{ id: 'tab-2', permissionMode: 'ask' }])
    expect(
      await duplicateLaunch({ id: 'tab-2', claudeMode: true, dangerousMode: true }, read)
    ).toEqual({
      claudeMode: true,
      antigravityMode: undefined,
      codexMode: undefined,
      piMode: undefined,
      opencodeMode: undefined,
      vibeMode: undefined,
      claudeAgentsMode: undefined,
      dangerousMode: true
    })
    const codex = await duplicateLaunch(
      { id: 'tab-3', claudeMode: true, codexMode: true, dangerousMode: false },
      read
    )
    expect(codex).toMatchObject({ claudeMode: false, codexMode: true, dangerousMode: false })
    expect(codex.permissionMode).toBeUndefined()
    const agents = await duplicateLaunch(
      { id: 'tab-4', claudeMode: true, claudeAgentsMode: true, dangerousMode: false },
      read
    )
    expect(agents.claudeMode).toBe(false)
    expect(read).not.toHaveBeenCalled()
  })
})
