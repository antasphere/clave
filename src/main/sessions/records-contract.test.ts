import { describe, expect, it } from 'vitest'
import { Schema } from 'effect'
import { SessionRecord as WireRecord } from '@clave/contract/sessions'
import { ServerEvent } from '@clave/contract/events'
import type { SessionRecord as ShellRecord } from './adapters/pty-backend'
import type { ElectronAPI, SessionRecord as PreloadRecord } from '../../preload/index.d'

/**
 * The wire `SessionRecord` (contract) and the shell's `SessionRecord`
 * (pty-backend.ts) are two copies of one shape, and the app's CLAUDE.md names
 * them a mirror. An Effect Schema Struct DROPS a field it does not name on
 * decode, so a field the wire schema forgets is lost crossing the server — a
 * silent restore bug. This holds the two together: a full shell-shaped record
 * decodes through the wire schema with EVERY field intact, and the shell type
 * is assignable to the wire type (so a field added to the shell and not the
 * wire is a compile error here). Round-1 verifier gap G6/M14.
 */
const full = {
  id: 's1',
  adapterId: 'claude-chat',
  transport: 'pty' as const,
  tmuxName: 'clave-s1',
  claudeSessionId: 'c1',
  piSessionId: 'p1',
  cwd: '/work',
  folderName: 'work',
  displayName: 'Work',
  userRenamed: true,
  claudeMode: true,
  antigravityMode: false,
  codexMode: false,
  piMode: false,
  claudeAgentsMode: false,
  dangerousMode: false,
  model: 'opus',
  launchProfileId: 'lp1',
  piProvider: 'anthropic',
  piThinking: 'high',
  configDir: '/cfg',
  claudeProfileId: 'pr1',
  claudeProfileLabel: 'Work',
  codexAccountId: 'ca1',
  codexAccountLabel: 'Default',
  // Lane C of the harness wave (PRDCT-4496): the stored connection a Pi or OpenCode tab runs on; never its value.
  connectionId: 'conn-1',
  connectionLabel: 'DeepSeek',
  codexThreadId: 'thr-1',
  opencodeSessionId: 'ses_1',
  vibeMode: false,
  vibeSessionId: '0b7a3c1e-4d2f-4a8b-9c6d-1e2f3a4b5c6d',
  startedAt: 123,
  workspaceId: 'ws1',
  windowKey: 'w1',
  view: { url: 'http://127.0.0.1:1', title: 't', command: 'serve', cwd: '/v' },
  link: { kind: 'group-terminal' as const, groupId: 'g1', terminalId: 't1' },
  spawnedBy: '6f1c2c8e-1b9a-4d6e-9b1a-2f3c4d5e6f70',
  openedBy: '7a2d3d9f-2c0b-4e7f-8c2b-3a4d5e6f7a81',
  permissionMode: 'acceptEdits',
  effort: 'high',
  work: {
    unit: 'stable-wave/lane-a',
    kind: 'lane' as const,
    label: 'Stable wave lanes',
    wave: 'stable-wave',
    waveLabel: 'Stable waves',
    role: 'lead' as const,
    task: 'the plumbing',
    standing: 'current' as const,
    joinedAt: 100,
    since: 200,
    from: '0b7d4c1e-5f6a-4b3c-8d2e-1f0a9b8c7d6e'
  },
  // PRDCT-5179: which projects the tab works on, as Jev last read it.
  projects: {
    status: 'decided' as const,
    picks: [{ file: '/w/quill/.clave/workspaces/default.clave', name: 'Quill', p: 0.93 }],
    fits: 0.91,
    readAt: 300,
    model: 'jev-1.14.0',
    basis: 'basis-1'
  },
  // PRDCT-5166: the writing style the tab was opened with.
  writingStyle: 'brief',
  // PRDCT-5399: the limit report still open, and the plan its agent wrote.
  limitReported: { scope: { family: 'Fable' }, resetsAt: 1_800_000 },
  planFilePath: '/plans/the-plan.md',
  live: true,
  running: true
}

describe('the SessionRecord mirror holds', () => {
  it('decodes a full shell-shaped record with every field intact', () => {
    const decoded = Schema.decodeUnknownSync(WireRecord)(full) as Record<string, unknown>
    for (const key of Object.keys(full)) {
      expect(decoded, `the wire schema dropped "${key}"`).toHaveProperty(key)
    }
    expect(decoded).toEqual(full)
  })

  it('accepts each SessionLink kind', () => {
    const decode = Schema.decodeUnknownSync(WireRecord)
    expect(decode({ ...full, link: { kind: 'session-view', ownerId: 'o1' } }).link).toEqual({
      kind: 'session-view',
      ownerId: 'o1'
    })
    expect(decode({ ...full, link: { kind: 'toolbar', key: 'k:0' } }).link).toEqual({
      kind: 'toolbar',
      key: 'k:0'
    })
  })

  it('keeps the shell type assignable to the wire type (a new shell field must join the wire)', () => {
    // A shell record is a valid wire record: compile-time proof the wire
    // schema names every field the shell carries (piThinking is a string on
    // the wire, which the shell's narrower union satisfies).
    const shell = full as unknown as ShellRecord
    const onWire: typeof WireRecord.Type = shell
    expect(onWire.id).toBe('s1')
  })
})

describe('the writing style crosses every copy of the record (PRDCT-5166)', () => {
  it('reaches the window: the preload record names the field the shell and the wire carry', () => {
    const decoded = Schema.decodeUnknownSync(WireRecord)({ ...full, writingStyle: 'quiet' })
    expect(decoded.writingStyle).toBe('quiet')
    // Compile-time: the preload's copy has the field, typed as the wire's.
    const inWindow: PreloadRecord['writingStyle'] = decoded.writingStyle
    const fromShell: ShellRecord['writingStyle'] = inWindow
    expect(fromShell).toBe('quiet')
  })
})

describe('the model push crosses the wire whole (PRDCT-4256)', () => {
  it('the server event carries what the preload hands the window, and nothing is dropped', () => {
    const event = { _tag: 'session.model_changed' as const, id: 's1', model: 'claude-opus-5-5' }
    const decoded = Schema.decodeUnknownSync(ServerEvent)(event)
    expect(decoded).toEqual(event)
    // The preload's payload is the event minus its tag: compile-time proof the
    // two copies agree (a field added to one and not the other is an error here).
    type Payload = Parameters<Parameters<ElectronAPI['onSessionModelChanged']>[0]>[0]
    const payload: Payload = { id: event.id, model: event.model }
    const back: Omit<typeof event, '_tag'> = payload
    expect(back).toEqual({ id: 's1', model: 'claude-opus-5-5' })
  })
})

describe('the open limit report and the plan cross every copy of the record (PRDCT-5399)', () => {
  it('a listing’s null crosses as null, a report whole, and a record without the keys stays without them', () => {
    const decode = Schema.decodeUnknownSync(WireRecord)
    expect(decode({ ...full, limitReported: null, planFilePath: null })).toMatchObject({
      limitReported: null,
      planFilePath: null
    })
    for (const scope of ['shared', 'credits', 'unknown', { family: 'Opus' }])
      expect(decode({ ...full, limitReported: { scope } }).limitReported).toEqual({ scope })
    const { limitReported: _l, planFilePath: _p, ...older } = full
    void _l
    void _p
    const decoded = decode(older) as Record<string, unknown>
    expect(decoded).not.toHaveProperty('limitReported')
    expect(decoded).not.toHaveProperty('planFilePath')
    // A report no CLI makes is refused, not carried.
    expect(() => decode({ ...full, limitReported: { scope: 'week' } })).toThrow()
    // Compile-time: the preload's copy has both fields, typed as the wire's.
    const inWindow: PreloadRecord['limitReported'] = decode(full).limitReported
    const fromShell: ShellRecord['limitReported'] = inWindow
    const plan: PreloadRecord['planFilePath'] = decode(full).planFilePath
    const planFromShell: ShellRecord['planFilePath'] = plan
    expect(fromShell).toEqual(full.limitReported)
    expect(planFromShell).toBe('/plans/the-plan.md')
  })
})
