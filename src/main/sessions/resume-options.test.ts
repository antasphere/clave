import { describe, expect, it } from 'vitest'
import type { SessionRecord } from '@clave/contract/sessions'
import { resumeOptions } from './resume-options'

/**
 * Lane C of the harness wave (PRDCT-4496): the stored connection a Pi or
 * OpenCode tab runs on. `records-contract.test.ts` holds the record across
 * the wire; this holds it across a Resume: a tab that ran on a connection
 * comes back on it, by id and label, never on the person's own login.
 */
const record: SessionRecord = {
  id: '9e3a0b11-0000-4000-8000-0000000000c1',
  cwd: '/repo',
  folderName: 'repo',
  adapterId: 'pi',
  transport: 'pty',
  claudeMode: false,
  antigravityMode: false,
  codexMode: false,
  piMode: true,
  claudeAgentsMode: false,
  dangerousMode: false,
  model: 'deepseek-chat',
  piProvider: 'deepseek',
  piSessionId: 'pi-77',
  windowKey: 'mac-a',
  startedAt: 123,
  live: false
}

describe('resumeOptions carries the stored connection (PRDCT-4496)', () => {
  it('resumes a Pi tab on the connection it ran on, id and label', () => {
    const options = resumeOptions({
      ...record,
      connectionId: 'conn-7',
      connectionLabel: 'Team DeepSeek'
    })
    expect(options.connectionId).toBe('conn-7')
    expect(options.connectionLabel).toBe('Team DeepSeek')
    expect(options.resumeSessionId).toBe('pi-77')
  })

  it('resumes an OpenCode tab on its connection too', () => {
    const options = resumeOptions({
      ...record,
      piMode: false,
      opencodeMode: true,
      adapterId: 'opencode',
      connectionId: 'conn-8',
      connectionLabel: 'Team Kimi'
    })
    expect(options).toMatchObject({ connectionId: 'conn-8', connectionLabel: 'Team Kimi' })
  })

  it('resumes an Antigravity tab with the setting it was launched with, as a setting', () => {
    const options = resumeOptions({
      ...record,
      piMode: false,
      antigravityMode: true,
      permissionDefault: 'plan'
    })
    expect(options.permissionDefault).toBe('plan')
    expect(options.permissionMode).toBeUndefined()
  })

  it('resumes a Vibe tab on its session, its flag and the policy it ran under', () => {
    const options = resumeOptions({
      ...record,
      piMode: false,
      piSessionId: undefined,
      vibeMode: true,
      vibeSessionId: '0b7a3c1e-4d2f-4a8b-9c6d-1e2f3a4b5c6d',
      permissionMode: 'smart-approve',
      effort: 'high'
    })
    expect(options).toMatchObject({
      vibeMode: true,
      piMode: false,
      resumeSessionId: '0b7a3c1e-4d2f-4a8b-9c6d-1e2f3a4b5c6d',
      permissionMode: 'smart-approve',
      effort: 'high',
      dangerousMode: false
    })
    // Its bypass is the dangerous flag, never a mode passed as such.
    const bypass = resumeOptions({
      ...record,
      piMode: false,
      vibeMode: true,
      permissionMode: 'auto-approve'
    })
    expect(bypass.dangerousMode).toBe(true)
    expect(bypass.permissionMode).toBeUndefined()
  })

  it('names no connection for a tab that ran on none', () => {
    const options = resumeOptions(record)
    expect(options.connectionId).toBeUndefined()
    expect(options.connectionLabel).toBeUndefined()
  })
})

describe('resumeOptions carries the writing style (PRDCT-5166)', () => {
  it("resumes a tab on its record's style, its id as the spawn reads it", () => {
    const options = resumeOptions({ ...record, writingStyle: 'quiet' })
    expect(options.writingStyle).toBe('quiet')
    expect(options.adoptSessionId).toBe(record.id)
  })

  it('names none for a tab on no style, which the spawn then keeps on none', () => {
    expect(resumeOptions(record)).not.toHaveProperty('writingStyle')
  })
})
