import { describe, expect, it } from 'vitest'
import {
  conversationIdOf,
  isRecordedMode,
  recordedChatMode,
  resumeLaunch,
  runtimeChoices,
  launchModeFields
} from './runtime-choices'

// PRDCT-4191: "Lane · Company AI keys" came back from a Resume in Manual on
// opus after it had run with permissions skipped on another model. The record
// holds what the provider last acknowledged; this table is the one rule that
// turns it into the spawn options a Resume (daemon) and a restart (shell) pass.
describe('runtimeChoices', () => {
  it('turns a reported bypass into the dangerous flag, with no mode named', () => {
    expect(runtimeChoices({ dangerousMode: false, permissionMode: 'bypassPermissions' })).toEqual({
      dangerousMode: true
    })
  })

  it('passes another known mode and turns the dangerous flag off', () => {
    // The person left bypass for it, so the launch's flag must not win; the
    // way back to bypass stays open, since the launch had it (round 3, C5).
    for (const mode of ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'])
      expect(runtimeChoices({ dangerousMode: true, permissionMode: mode })).toEqual({
        dangerousMode: false,
        permissionMode: mode,
        allowDangerous: true
      })
  })

  it("brings back Antigravity's accept-edits, which no other road may name for Claude", () => {
    expect(runtimeChoices({ permissionMode: 'accept-edits' })).toEqual({
      dangerousMode: false,
      permissionMode: 'accept-edits'
    })
    expect(
      launchModeFields({
        claudeMode: true,
        codexMode: false,
        dangerousMode: false,
        permissionMode: 'accept-edits',
        effort: undefined,
        allowDangerous: undefined
      })
    ).toEqual({})
  })

  it('hands every mode an Antigravity open names to its spawn, dropping none', () => {
    for (const permissionMode of ['plan', 'default', 'accept-edits', 'acceptEdits', 'dontAsk'])
      expect(
        launchModeFields({
          claudeMode: false,
          codexMode: false,
          antigravityMode: true,
          dangerousMode: true,
          permissionMode,
          effort: undefined,
          allowDangerous: undefined
        })
      ).toEqual({
        // Claude's spelling of the same rung.
        permissionMode: permissionMode === 'acceptEdits' ? 'accept-edits' : permissionMode
      })
  })

  it('keeps the launch flag when no mode was reported, or one it does not know', () => {
    expect(runtimeChoices({ dangerousMode: true })).toEqual({ dangerousMode: true })
    expect(runtimeChoices({})).toEqual({ dangerousMode: false })
    expect(runtimeChoices({ dangerousMode: true, permissionMode: 'yolo' })).toEqual({
      dangerousMode: true
    })
    expect(runtimeChoices({ dangerousMode: false, permissionMode: 'yolo' })).toEqual({
      dangerousMode: false
    })
  })

  it('carries the model and a well-formed effort, and drops an effort that is not one', () => {
    expect(runtimeChoices({ model: 'sonnet', effort: 'high' })).toEqual({
      dangerousMode: false,
      model: 'sonnet',
      effort: 'high'
    })
    for (const effort of ['High', '1x', '', 'a'.repeat(33), 'max; rm -rf'])
      expect(runtimeChoices({ effort })).toEqual({ dangerousMode: false })
    expect(runtimeChoices({ effort: 'x_high-2' }).effort).toBe('x_high-2')
  })
})

describe('bypass kept reachable (round 3, C5)', () => {
  it('a chat launched skipping permissions and resumed in another mode keeps the way back', () => {
    expect(runtimeChoices({ dangerousMode: true, permissionMode: 'plan' })).toEqual({
      dangerousMode: false,
      permissionMode: 'plan',
      allowDangerous: true
    })
    // Launched asking: nothing to keep.
    expect(runtimeChoices({ dangerousMode: false, permissionMode: 'plan' })).toEqual({
      dangerousMode: false,
      permissionMode: 'plan'
    })
    // Still in bypass: the flag itself, nothing to allow.
    expect(runtimeChoices({ dangerousMode: true, permissionMode: 'bypassPermissions' })).toEqual({
      dangerousMode: true
    })
  })
})

// PRDCT-4236: the dialog's reopen and the agent's resume default to the same
// remembered launch; the two copies had drifted on Codex's bypass.
describe('resumeLaunch: one rule for every reopen from the History', () => {
  const launch = { dangerous: true, permissionMode: 'plan', effort: 'high', accountId: 'a1' }

  it('Claude takes bypass, the mode, the effort and the account', () => {
    expect(resumeLaunch('claude', launch)).toEqual({
      dangerousMode: false,
      permissionMode: 'plan',
      allowDangerous: true,
      effort: 'high',
      accountId: 'a1'
    })
  })

  it('Codex takes bypass, the effort and the account, never a mode; Pi takes nothing', () => {
    expect(resumeLaunch('codex', { dangerous: true, effort: 'high', accountId: 'a1' })).toEqual({
      dangerousMode: true,
      effort: 'high',
      accountId: 'a1'
    })
    expect(resumeLaunch('codex', launch)).toEqual({
      dangerousMode: false,
      effort: 'high',
      accountId: 'a1'
    })
    expect(resumeLaunch('pi', launch)).toEqual({ dangerousMode: false })
  })

  it('the caller’s dangerous or permissionMode wins, and no remembered mode is filled', () => {
    expect(resumeLaunch('claude', launch, { dangerous: true })).toEqual({
      dangerousMode: true,
      effort: 'high',
      accountId: 'a1'
    })
    expect(resumeLaunch('claude', launch, { permissionMode: 'acceptEdits' })).toEqual({
      dangerousMode: false,
      effort: 'high',
      accountId: 'a1'
    })
  })
})

describe('launchModeFields: the mode and the effort an open names', () => {
  it('passes a mode to a Claude agent short of bypass only, and the effort to Claude and Codex', () => {
    const claude = { claudeMode: true, codexMode: false, dangerousMode: false }
    expect(
      launchModeFields({ ...claude, permissionMode: 'plan', effort: 'high', allowDangerous: true })
    ).toEqual({ permissionMode: 'plan', allowDangerous: true, effort: 'high' })
    expect(
      launchModeFields({
        ...claude,
        dangerousMode: true,
        permissionMode: 'plan',
        effort: 'high',
        allowDangerous: false
      })
    ).toEqual({ effort: 'high' })
    // Codex takes the effort and never a mode (round 9, Z3b).
    expect(
      launchModeFields({
        claudeMode: false,
        codexMode: true,
        dangerousMode: false,
        permissionMode: 'plan',
        effort: 'medium',
        allowDangerous: false
      })
    ).toEqual({ effort: 'medium' })
    expect(
      launchModeFields({
        claudeMode: false,
        codexMode: false,
        dangerousMode: false,
        permissionMode: 'plan',
        effort: 'high',
        allowDangerous: false
      })
    ).toEqual({})
    // Malformed values are dropped.
    expect(
      launchModeFields({
        ...claude,
        permissionMode: 'yolo',
        effort: 'HIGH; rm',
        allowDangerous: false
      })
    ).toEqual({})
  })
})

// Lane D (PRDCT-4427): an OpenCode chat's record resumes its OpenCode session.
describe('conversationIdOf', () => {
  it("answers an OpenCode chat's session, after the other providers' ids", () => {
    expect(conversationIdOf({ opencodeSessionId: 'ses_1' })).toBe('ses_1')
    expect(conversationIdOf({ piSessionId: 'p1', opencodeSessionId: 'ses_1' })).toBe('p1')
    expect(conversationIdOf({ opencodeSessionId: null })).toBeUndefined()
    expect(conversationIdOf({ antigravitySessionId: 'a1' })).toBe('a1')
    expect(conversationIdOf({ antigravitySessionId: null })).toBeUndefined()
  })
})

describe('Mistral Vibe: its policies through the record and an open', () => {
  it('brings back ask and smart-approve as the mode, auto-approve as the dangerous flag', () => {
    for (const mode of ['ask', 'smart-approve', 'accept-edits'])
      expect(runtimeChoices({ permissionMode: mode })).toEqual({
        dangerousMode: false,
        permissionMode: mode
      })
    expect(runtimeChoices({ dangerousMode: false, permissionMode: 'auto-approve' })).toEqual({
      dangerousMode: true
    })
  })

  const vibe = { claudeMode: false, codexMode: false, vibeMode: true, allowDangerous: false }

  it('maps a named policy, asks for a word it does not know, and keeps the effort', () => {
    expect(
      launchModeFields({
        ...vibe,
        dangerousMode: false,
        permissionMode: 'smart-approve',
        effort: 'high'
      })
    ).toEqual({ permissionMode: 'smart-approve', effort: 'high' })
    expect(
      launchModeFields({
        ...vibe,
        dangerousMode: false,
        permissionMode: 'acceptEdits',
        effort: undefined
      })
    ).toEqual({ permissionMode: 'accept-edits' })
    expect(
      launchModeFields({ ...vibe, dangerousMode: false, permissionMode: 'plan', effort: undefined })
    ).toEqual({ permissionMode: 'ask' })
    expect(
      launchModeFields({ ...vibe, dangerousMode: false, permissionMode: undefined, effort: 'low' })
    ).toEqual({ effort: 'low' })
  })

  it('names no mode with the dangerous flag, which is auto-approve already', () => {
    expect(
      launchModeFields({ ...vibe, dangerousMode: true, permissionMode: 'ask', effort: 'high' })
    ).toEqual({ effort: 'high' })
  })

  it("conversationIdOf reads a Vibe tab's session", () => {
    expect(conversationIdOf({ vibeSessionId: 'v1' })).toBe('v1')
    expect(conversationIdOf({ vibeSessionId: null })).toBeUndefined()
  })
})

describe('a Vibe record that names a mode this does not know', () => {
  it('asks: nothing said would be the default of Vibe, which may be auto-approve', () => {
    expect(runtimeChoices({ vibeMode: true, permissionMode: 'nonsense' })).toEqual({
      dangerousMode: false,
      permissionMode: 'ask'
    })
    // Bypass is not kept beside a mode nobody can read.
    expect(
      runtimeChoices({ vibeMode: true, dangerousMode: true, permissionMode: 'workspace-write' })
    ).toEqual({ dangerousMode: false, permissionMode: 'ask' })
  })

  it("asks on Claude's word for bypass, which is none of Vibe's", () => {
    expect(runtimeChoices({ vibeMode: true, permissionMode: 'bypassPermissions' })).toEqual({
      dangerousMode: false,
      permissionMode: 'ask'
    })
    expect(runtimeChoices({ permissionMode: 'bypassPermissions' }).dangerousMode).toBe(true)
    expect(runtimeChoices({ vibeMode: true, permissionMode: 'auto-approve' })).toEqual({
      dangerousMode: true
    })
  })

  it('still names nothing when the record names nothing', () => {
    expect(runtimeChoices({ vibeMode: true })).toEqual({ dangerousMode: false })
    expect(runtimeChoices({ vibeMode: true, permissionMode: '' })).toEqual({ dangerousMode: false })
    expect(runtimeChoices({ vibeMode: true, dangerousMode: true })).toEqual({ dangerousMode: true })
  })

  it('is a Vibe record alone: another harness keeps dropping a word it cannot pass', () => {
    expect(runtimeChoices({ permissionMode: 'workspace-write' })).toEqual({ dangerousMode: false })
    expect(runtimeChoices({ vibeMode: false, permissionMode: 'nonsense' })).toEqual({
      dangerousMode: false
    })
  })
})

describe('isRecordedMode: the modes a record may keep', () => {
  it("takes every provider's one word and the rungs two words name", () => {
    for (const mode of [
      'default',
      'acceptEdits',
      'bypassPermissions',
      'ask',
      'accept-edits',
      'smart-approve',
      'auto-approve'
    ])
      expect(isRecordedMode(mode)).toBe(true)
  })

  it('refuses anything else', () => {
    for (const value of ['', 'ask;rm', '--yolo', 'smart approve', 'a'.repeat(33), 'auto-approve-x'])
      expect(isRecordedMode(value)).toBe(false)
  })
})

describe('recordedChatMode: what a chat writes back of the mode it was told', () => {
  it('writes the mode said for a chat without a ladder, and nothing for an empty one', () => {
    expect(recordedChatMode('acceptEdits')).toBe('acceptEdits')
    expect(recordedChatMode('')).toBeUndefined()
    expect(recordedChatMode(null)).toBeUndefined()
    expect(recordedChatMode(undefined)).toBeUndefined()
  })

  it('writes the pick for a chat with a ladder, and takes it back (null) when none was, whatever was said', () => {
    expect(recordedChatMode('auto-approve', { picked: 'ask' })).toBe('ask')
    expect(recordedChatMode('auto-approve', { picked: undefined })).toBeNull()
    expect(recordedChatMode(null, { picked: undefined })).toBeNull()
    expect(recordedChatMode('ask', { picked: '' })).toBeNull()
  })
})
