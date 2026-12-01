import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { Schema } from 'effect'
import { SessionRecord as WireRecord } from '@clave/contract/sessions'
import { installSettingsPorts, resetSettingsPorts } from '../ports/registry'
import { installTerminalPorts, resetTerminalPorts } from '../ports/terminals'
import { fileStorage } from '../ports/storage'
import type { TerminalPort } from '../ports/terminal'
import { electronTestPorts, tempDataDir } from '../ports/testing'
import { PtyBackend, SESSION_RECORDS_FOLDER, type SessionRecord } from './adapters/pty-backend'
import { sessionRecords } from './records'

/**
 * The limit report a tab's CLI made and the plan its agent wrote live on its
 * record (PRDCT-5399), so a window that was away when either was told reads
 * it there. Over the real backend on a temp directory, as the work and the
 * project reading are (`work-records.test.ts`, `projects-records.test.ts`);
 * no process is ever started.
 */
vi.mock('electron', () => {
  throw new Error('the session records imported electron')
})
process.env.SHELL = '/bin/sh'

const noProcesses: TerminalPort = {
  spawn: () => {
    throw new Error('this suite starts no process')
  }
}

let dir: string
const cwd = fs.realpathSync(tempDataDir('clave-limit-cwd-'))
const plain = { claudeMode: false, tmuxMode: false } as const
const modes = {
  claudeMode: true,
  antigravityMode: false,
  codexMode: false,
  piMode: false,
  claudeAgentsMode: false,
  dangerousMode: false
}

const recordFile = (key: string): string => path.join(dir, SESSION_RECORDS_FOLDER, `${key}.json`)
const readRecord = (key: string): SessionRecord =>
  JSON.parse(fs.readFileSync(recordFile(key), 'utf-8')) as SessionRecord
const writeRaw = (key: string, record: Record<string, unknown>): void => {
  fs.mkdirSync(path.join(dir, SESSION_RECORDS_FOLDER), { recursive: true })
  fs.writeFileSync(recordFile(key), JSON.stringify(record))
}

beforeEach(() => {
  dir = tempDataDir()
  installSettingsPorts(electronTestPorts(dir))
  installTerminalPorts({ storage: fileStorage(dir), terminals: noProcesses })
})
afterEach(() => {
  resetTerminalPorts()
  resetSettingsPorts()
})

describe('the open limit report on a tab’s record', () => {
  it('is written, read back, kept by the other setters, and gone once the account serves again', () => {
    const backend = new PtyBackend()
    const session = backend.spawn(cwd, plain)
    const report = { scope: { family: 'Fable' }, resetsAt: 1_800_000 }
    expect(backend.setSessionLimitReported(session.id, report)).toBe(true)
    expect(readRecord(session.id).limitReported).toEqual(report)
    expect(backend.getSessionRecord(session.id)?.limitReported).toEqual(report)
    // The same report again changes nothing.
    expect(backend.setSessionLimitReported(session.id, { ...report })).toBe(false)
    backend.setSessionDisplayName(session.id, 'Out', true)
    backend.setSessionWork(session.id, null)
    expect(readRecord(session.id).limitReported).toEqual(report)
    expect(backend.setSessionLimitReported(session.id, { scope: 'shared' })).toBe(true)
    expect(readRecord(session.id).limitReported).toEqual({ scope: 'shared' })
    expect(backend.setSessionLimitReported(session.id, null)).toBe(true)
    expect(readRecord(session.id)).not.toHaveProperty('limitReported')
    expect(backend.setSessionLimitReported(session.id, null)).toBe(false)
    expect(
      backend.setSessionLimitReported('33333333-3333-4333-8333-333333333333', { scope: 'credits' })
    ).toBe(false)
  })

  it('never keeps a report no CLI made', () => {
    const backend = new PtyBackend()
    const session = backend.spawn(cwd, plain)
    const made = backend.setSessionLimitReported(session.id, {
      scope: { family: '' }
    } as never)
    expect(made).toBe(false)
    expect(readRecord(session.id)).not.toHaveProperty('limitReported')
  })
})

describe('the plan on a tab’s record', () => {
  it('is written as an absolute path, replaced by the next, and nothing else is', () => {
    const backend = new PtyBackend()
    const session = backend.spawn(cwd, plain)
    expect(backend.setSessionPlanFile(session.id, '/plans/one.md')).toBe(true)
    expect(readRecord(session.id).planFilePath).toBe('/plans/one.md')
    expect(backend.setSessionPlanFile(session.id, '/plans/one.md')).toBe(false)
    expect(backend.setSessionPlanFile(session.id, '/plans/two.md')).toBe(true)
    expect(readRecord(session.id).planFilePath).toBe('/plans/two.md')
    for (const bad of ['plans/relative.md', '', '/a\nb.md', `/${'x'.repeat(4100)}`])
      expect(backend.setSessionPlanFile(session.id, bad)).toBe(false)
    expect(readRecord(session.id).planFilePath).toBe('/plans/two.md')
  })

  it('is kept across a quit and an adoption of the terminal', () => {
    const backend = new PtyBackend()
    const session = backend.spawn(cwd, plain)
    backend.setSessionPlanFile(session.id, '/plans/kept.md')
    backend.kill(session.id, false)
    backend.spawn(cwd, { ...plain, adoptSessionId: session.id })
    expect(readRecord(session.id).planFilePath).toBe('/plans/kept.md')
  })
})

describe('what a record read back keeps', () => {
  it('a malformed report or plan is dropped alone and the record loads whole', () => {
    const backend = new PtyBackend()
    const broken = '44444444-4444-4444-8444-444444444444'
    const kept = '66666666-6666-4666-8666-666666666666'
    writeRaw(broken, {
      id: broken,
      cwd,
      folderName: 'x',
      ...modes,
      limitReported: { scope: 'week' },
      planFilePath: 'relative.md'
    })
    writeRaw(kept, {
      id: kept,
      cwd,
      folderName: 'y',
      ...modes,
      limitReported: { scope: 'credits', resetsAt: 9, extra: true },
      planFilePath: '/plans/p.md'
    })
    const byId = backend.getSessionRecord(broken)
    expect(byId).toMatchObject({ id: broken, folderName: 'x' })
    expect(byId).not.toHaveProperty('limitReported')
    expect(byId).not.toHaveProperty('planFilePath')
    const listed = backend.listAdoptableSessions()
    expect(listed.find((r) => r.id === broken)).not.toHaveProperty('limitReported')
    expect(listed.find((r) => r.id === kept)).toMatchObject({
      limitReported: { scope: 'credits', resetsAt: 9 },
      planFilePath: '/plans/p.md'
    })
    for (const record of listed)
      expect(() => Schema.decodeUnknownSync(WireRecord)(record)).not.toThrow()
  })

  it('the listing a window reads says both on every record, null for none, and decodes whole', () => {
    const open = '77777777-7777-4777-8777-777777777777'
    const none = '88888888-8888-4888-8888-888888888888'
    writeRaw(open, {
      id: open,
      cwd,
      folderName: 'o',
      ...modes,
      limitReported: { scope: 'shared', resetsAt: 5 },
      planFilePath: '/plans/o.md'
    })
    writeRaw(none, { id: none, cwd, folderName: 'n', ...modes })
    const listed = sessionRecords.listAdoptableRecords()
    const wire = listed.map((r) => Schema.decodeUnknownSync(WireRecord)(r))
    expect(wire.find((r) => r.id === open)).toMatchObject({
      limitReported: { scope: 'shared', resetsAt: 5 },
      planFilePath: '/plans/o.md'
    })
    expect(wire.find((r) => r.id === none)).toMatchObject({
      limitReported: null,
      planFilePath: null
    })
    // Asked by id, the same.
    expect(sessionRecords.listAdoptableRecords([none])[0]).toMatchObject({
      limitReported: null,
      planFilePath: null
    })
  })
})
