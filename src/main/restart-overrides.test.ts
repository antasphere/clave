import { describe, expect, it } from 'vitest'
import { accountOverrides, restartMovesTab } from './restart-overrides'

describe('the account a restart runs on', () => {
  it('keeps the stored account when the restart names none', () => {
    const previous = { claudeProfileId: 'acct-token-42', claudeProfileLabel: 'Work' }
    const restart = { claudeProfileId: undefined, claudeProfileLabel: undefined }
    expect({ ...previous, ...accountOverrides(restart) }).toEqual(previous)
  })

  it('moves to the account a switch names', () => {
    const previous = { codexAccountId: 'a', codexAccountLabel: 'A' }
    expect({
      ...previous,
      ...accountOverrides({ codexAccountId: 'b', codexAccountLabel: 'B' })
    }).toEqual({
      codexAccountId: 'b',
      codexAccountLabel: 'B'
    })
  })
})

describe('a restart that moves the tab off what its limit report was about (PRDCT-5399)', () => {
  const running = { claudeProfileId: 'work', codexAccountId: undefined, adapterId: 'claude-chat' }
  it('another account named moves it; the same one, or none named, does not', () => {
    expect(restartMovesTab(running, { claudeProfileId: 'play' }, undefined)).toBe(true)
    expect(restartMovesTab(running, { claudeProfileId: 'work' }, undefined)).toBe(false)
    expect(restartMovesTab(running, {}, undefined)).toBe(false)
    expect(restartMovesTab({ codexAccountId: 'a' }, { codexAccountId: 'b' }, undefined)).toBe(true)
    expect(restartMovesTab({ codexAccountId: 'a' }, { codexAccountId: 'a' }, undefined)).toBe(false)
    // The machine login named for a tab on a token account is a move too.
    expect(restartMovesTab(running, { claudeProfileId: 'default' }, undefined)).toBe(true)
  })
  it('another adapter moves it: another provider, or the same harness’s other view', () => {
    expect(restartMovesTab(running, {}, 'codex-chat')).toBe(true)
    expect(restartMovesTab(running, {}, 'pty')).toBe(true)
    expect(restartMovesTab(running, {}, 'claude-chat')).toBe(false)
    expect(restartMovesTab({ claudeProfileId: 'work' }, {}, 'claude-chat')).toBe(true)
  })
})
