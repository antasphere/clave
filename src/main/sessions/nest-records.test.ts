import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { NestRefusal, NestSessionUnknown } from '@clave/contract/nest-rules'
import {
  HandoverRefusal,
  HandoverSessionUnknown,
  handoverEvents
} from '@clave/contract/handover-rules'
import type { WorkAssignment } from '@clave/contract/work-rules'
import { installSettingsPorts, resetSettingsPorts } from '../ports/registry'
import { installTerminalPorts, resetTerminalPorts } from '../ports/terminals'
import { fileStorage } from '../ports/storage'
import type { TerminalPort } from '../ports/terminal'
import { electronTestPorts, tempDataDir } from '../ports/testing'
import { PtyBackend, SESSION_RECORDS_FOLDER, type SessionRecord } from './adapters/pty-backend'
import { ptyManager } from '../pty-manager'
import { sessionManager } from './session-manager'
import { createSessionHost } from './host'
import { sessionRecords } from './records'
import { workspaceManager } from '../workspace-manager'
import { restartSession } from './lifecycle'
import { resumeOptions } from './resume-options'
import type { SessionRecord as WireRecord } from '@clave/contract/sessions'

/**
 * Which tab a tab is nested under lives on its record, as `spawnedBy`
 * (PRDCT-4997), and the server's NestSession rewrites it through the host's
 * `nest`. These hold the write for a terminal and for a chat, the clear, and
 * the respawn that must read the record's link and never the spawn's own,
 * over the real backend, the real manager and the real host on a temp
 * directory behind the storage port, on the harness of `work-records.test.ts`.
 * No process is ever started, and every spawn names `tmuxMode: false`.
 */
vi.mock('electron', () => {
  throw new Error('the session records imported electron')
})
// The backend reads the login shell's environment through the user's shell.
process.env.SHELL = '/bin/sh'

const noProcesses: TerminalPort = {
  spawn: () => {
    throw new Error('this suite starts no process')
  }
}

let dir: string
const cwd = fs.realpathSync(tempDataDir('clave-nest-cwd-'))
const plain = { claudeMode: false, tmuxMode: false } as const
const spawned: string[] = []

const recordFile = (key: string): string => path.join(dir, SESSION_RECORDS_FOLDER, `${key}.json`)
const readRecord = (key: string): SessionRecord =>
  JSON.parse(fs.readFileSync(recordFile(key), 'utf-8')) as SessionRecord
const spawn = async (options: Parameters<typeof ptyManager.spawn>[1] = {}): Promise<string> => {
  const session = await ptyManager.spawn(cwd, { ...plain, ...options })
  spawned.push(session.id)
  return session.id
}
const modes = {
  claudeMode: false,
  antigravityMode: false,
  codexMode: false,
  piMode: false,
  claudeAgentsMode: false,
  dangerousMode: false
}
const writeRecordFile = (record: Record<string, unknown>): void => {
  fs.mkdirSync(path.join(dir, SESSION_RECORDS_FOLDER), { recursive: true })
  fs.writeFileSync(recordFile(String(record.id)), JSON.stringify(record))
}

const lead: WorkAssignment = {
  unit: 'stable-wave/lane-a',
  kind: 'lane',
  label: 'Lane A',
  role: 'lead',
  standing: 'current',
  joinedAt: 1_000,
  since: 1_000
}

beforeEach(() => {
  dir = tempDataDir()
  installSettingsPorts(electronTestPorts(dir))
  installTerminalPorts({ storage: fileStorage(dir), terminals: noProcesses })
})
afterEach(async () => {
  for (const id of spawned.splice(0)) await ptyManager.kill(id, true)
  resetTerminalPorts()
  resetSettingsPorts()
})

const host = createSessionHost({
  manager: sessionManager,
  lifecycle: { spawn: vi.fn(), stop: vi.fn(), resize: vi.fn(), writeTerminal: vi.fn() },
  records: sessionRecords
})

describe('the host’s nesting (NestSession) on a terminal’s record', () => {
  it('writes spawnedBy on a nest, clears it on a detach, and leaves openedBy alone', async () => {
    const parent = await spawn()
    const opener = await spawn()
    const child = await spawn({ openedBy: opener })
    expect(host.nest(child, parent)).toEqual({ id: child, under: parent, changed: true })
    expect(readRecord(child).spawnedBy).toBe(parent)
    expect(readRecord(child).openedBy).toBe(opener)
    // The same link again changes nothing, and says so.
    expect(host.nest(child, parent).changed).toBe(false)
    expect(host.nest(child, null)).toEqual({ id: child, under: null, changed: true })
    expect(readRecord(child)).not.toHaveProperty('spawnedBy')
    expect(readRecord(child).openedBy).toBe(opener)
  })

  it('a respawn after a detach carries no parent, and after a nest the new one', async () => {
    const opener = await spawn()
    const other = await spawn()
    // Opened nested: the spawn's own options carry the link.
    const child = await spawn({ spawnedBy: opener, openedBy: opener })
    expect(readRecord(child).spawnedBy).toBe(opener)
    host.nest(child, null)
    const detached = ptyManager.restartSpawn(child, {})?.options
    expect(detached?.spawnedBy).toBeUndefined()
    expect(detached?.openedBy).toBe(opener)
    host.nest(child, other)
    expect(ptyManager.restartSpawn(child, {})?.options.spawnedBy).toBe(other)
  })

  it('the record wins over a spawn that still names the old parent', async () => {
    const opener = await spawn()
    const child = await spawn({ spawnedBy: opener })
    // The record changed under the manager (another writer of the record,
    // a backend's own write): the respawn reads the record, not the spawn.
    new PtyBackend().setSessionSpawnedBy(child, null)
    expect(ptyManager.restartSpawn(child, {})?.options.spawnedBy).toBeUndefined()
  })

  it('refuses in words, writing nothing, when the session keeps no record', async () => {
    const parent = await spawn()
    const bare = await spawn()
    fs.rmSync(recordFile(bare))
    expect(() => host.nest(bare, parent)).toThrow(NestRefusal)
    expect(() => host.nest(bare, parent)).toThrow(
      'This session keeps no record, so where it is nested cannot be kept'
    )
    expect(fs.existsSync(recordFile(bare))).toBe(false)
    expect(() => host.nest('77777777-7777-4777-8777-777777777777', parent)).toThrow(
      NestSessionUnknown
    )
  })
})

describe('the host’s nesting on a chat’s record, which only its id keys', () => {
  it('writes and clears spawnedBy on the chat record', async () => {
    const parent = await spawn()
    const id = '55555555-5555-4555-8555-555555555555'
    new PtyBackend().writeEventSessionRecord({
      id,
      adapterId: 'claude-chat',
      transport: 'events',
      cwd,
      folderName: 'x',
      ...modes,
      claudeMode: true
    })
    expect(host.nest(id, parent)).toEqual({ id, under: parent, changed: true })
    expect(readRecord(id).spawnedBy).toBe(parent)
    expect(host.nest(id, null).changed).toBe(true)
    expect(readRecord(id)).not.toHaveProperty('spawnedBy')
  })
})

describe('the host’s handover (HandOverSession, PRDCT-5678)', () => {
  const NAME = 'Lane · Invoice export'

  it('writes a fold on the records: names, links and openers, and nothing the second time', async () => {
    const opener = await spawn()
    const holder = await spawn({ openedBy: opener })
    ptyManager.setSessionDisplayName(holder, NAME, true)
    const helper = await spawn({ spawnedBy: holder, openedBy: holder })
    const successor = await spawn({ openedBy: holder })
    expect(host.previewHandOver(holder)).toEqual({
      name: NAME,
      under: null,
      openedBy: opener,
      workspaceId: null,
      kind: 'fold',
      launch: { cwd, mode: 'terminal', dangerous: false }
    })
    const plan = host.handOver(holder, successor, {})
    expect(plan).toMatchObject({ kind: 'fold', name: NAME, changed: true })
    expect(readRecord(successor)).toMatchObject({
      displayName: NAME,
      userRenamed: true,
      openedBy: opener
    })
    expect(readRecord(successor)).not.toHaveProperty('spawnedBy')
    expect(readRecord(holder)).toMatchObject({
      displayName: `(1/2) ${NAME}`,
      spawnedBy: successor,
      openedBy: opener
    })
    expect(readRecord(helper)).toMatchObject({ spawnedBy: successor, openedBy: successor })
    expect(sessionManager.get(successor)?.title).toBe(NAME)
    // Made already: the facts as they stand, and not one record written.
    const files = [holder, helper, successor].map((id) => fs.readFileSync(recordFile(id), 'utf-8'))
    const again = host.handOver(holder, successor, {})
    expect(again).toMatchObject({ changed: false, renamed: [], nested: [], openers: [] })
    expect(
      [holder, helper, successor].map((id) => fs.readFileSync(recordFile(id), 'utf-8'))
    ).toEqual(files)
    // A handover made is answered so even once the successor's record is
    // gone: nothing is to be written, so no record is asked for.
    fs.rmSync(recordFile(successor))
    expect(host.handOver(holder, successor, {}).changed).toBe(false)
  })

  it('says in its preview the launch the tab was RUNNING on, read off its record', () => {
    // Launched with the skip flag, then left for plan by the person; and a
    // Codex chat at an effort. The launch is read here, once, for every road.
    const planned = '44444444-4444-4444-8444-444444444444'
    const effortful = '55555555-5555-4555-8555-555555555555'
    writeRecordFile({
      id: planned,
      cwd,
      folderName: 'p',
      ...modes,
      claudeMode: true,
      dangerousMode: true,
      permissionMode: 'plan',
      model: 'claude-opus-5-5',
      launchProfileId: 'chat:claude:yolo',
      writingStyle: 'quiet',
      displayName: NAME,
      userRenamed: true
    })
    writeRecordFile({
      id: effortful,
      cwd,
      folderName: 'e',
      ...modes,
      codexMode: true,
      model: 'gpt-6.1-sol',
      effort: 'high'
    })
    expect(host.previewHandOver(planned).launch).toEqual({
      cwd,
      mode: 'claude',
      model: 'claude-opus-5-5',
      profile: 'chat:claude:yolo',
      dangerous: false,
      permissionMode: 'plan',
      // The way back to the skip mode stays open, as a Resume keeps it.
      allowDangerous: true,
      style: 'quiet'
    })
    expect(host.previewHandOver(effortful).launch).toEqual({
      cwd,
      mode: 'codex',
      model: 'gpt-6.1-sol',
      dangerous: false,
      effort: 'high'
    })
    // In plan, never launched with the skip flag: no way back to keep.
    const careful = '66666666-6666-4666-8666-666666666666'
    writeRecordFile({
      id: careful,
      cwd,
      folderName: 'c',
      ...modes,
      claudeMode: true,
      permissionMode: 'plan'
    })
    expect(host.previewHandOver(careful).launch).toEqual({
      cwd,
      mode: 'claude',
      dangerous: false,
      permissionMode: 'plan'
    })
  })

  it('writes a role’s transfer on the records, the work first', async () => {
    const holder = await spawn()
    const successor = await spawn()
    host.changeWork(holder, {
      type: 'assign',
      work: { unit: 'stable-wave/lane-a', kind: 'lane', label: 'Lane A', role: 'lead' }
    })
    ptyManager.setSessionDisplayName(holder, NAME, true)
    const plan = host.handOver(holder, successor, {})
    expect(plan).toMatchObject({ kind: 'role', changed: true, placeSuccessor: 'after' })
    expect(readRecord(successor).work).toMatchObject({ standing: 'current', from: holder })
    expect(readRecord(holder).work).toMatchObject({ standing: 'superseded' })
    expect(readRecord(holder).displayName).toBe(`(1/2) ${NAME}`)
    expect(readRecord(successor).displayName).toBe(NAME)
    expect(readRecord(holder)).not.toHaveProperty('spawnedBy')
  })

  it('a rename of the successor renames the sessions folded under its old name, on the records', async () => {
    const holder = await spawn()
    ptyManager.setSessionDisplayName(holder, NAME, true)
    const helper = await spawn({ spawnedBy: holder })
    ptyManager.setSessionDisplayName(helper, 'Verifier', true)
    const successor = await spawn()
    host.handOver(holder, successor, {})
    const outcome = host.rename(successor, 'Lane · Ledger')
    expect(outcome.session.title).toBe('Lane · Ledger')
    expect(outcome.chain).toEqual([{ id: holder, name: '(1/2) Lane · Ledger' }])
    expect(readRecord(successor)).toMatchObject({ displayName: 'Lane · Ledger', userRenamed: true })
    expect(readRecord(holder)).toMatchObject({
      displayName: '(1/2) Lane · Ledger',
      userRenamed: true
    })
    // A helper the fold moved is no session of the chain: its name stays.
    expect(readRecord(helper).displayName).toBe('Verifier')
    // The same name again carries nothing.
    expect(host.rename(successor, 'Lane · Ledger').chain).toEqual([])
  })

  it('a person’s rename kept on the record carries the chain; an automatic title over a name a rename gave is dropped, and it or the same name carries nothing', async () => {
    const holder = await spawn()
    ptyManager.setSessionDisplayName(holder, NAME, true)
    const successor = await spawn()
    host.handOver(holder, successor, {})
    // An automatic title over the successor, whose name the handover gave:
    // the record drops it, so the name shown is unchanged and nothing carried.
    expect(
      host.keepOnRecord(successor, { name: { displayName: 'Auto title', userRenamed: false } })
    ).toEqual([])
    expect(readRecord(holder).displayName).toBe(`(1/2) ${NAME}`)
    // The person renames it, as the window keeps a rename on the record.
    expect(
      host.keepOnRecord(successor, { name: { displayName: 'Lane · Ledger', userRenamed: true } })
    ).toEqual([{ id: holder, name: '(1/2) Lane · Ledger' }])
    expect(readRecord(successor).displayName).toBe('Lane · Ledger')
    expect(readRecord(holder)).toMatchObject({
      displayName: '(1/2) Lane · Ledger',
      userRenamed: true
    })
    // The same name again: nothing to carry.
    expect(
      host.keepOnRecord(successor, { name: { displayName: 'Lane · Ledger', userRenamed: true } })
    ).toEqual([])
  })

  it('the reset a /clear makes carries the chain under the folder’s name, and the next handover numbers on', async () => {
    const folder = path.basename(cwd)
    const holder = await spawn()
    ptyManager.setSessionDisplayName(holder, NAME, true)
    const successor = await spawn()
    host.handOver(holder, successor, {})
    // The window resets the successor's name: no name, no longer renamed.
    expect(
      host.keepOnRecord(successor, { name: { displayName: null, userRenamed: false } })
    ).toEqual([{ id: holder, name: `(1/2) ${folder}` }])
    expect(sessionManager.get(successor)?.title).toBe(folder)
    expect(readRecord(holder)).toMatchObject({ displayName: `(1/2) ${folder}`, userRenamed: true })
    // The next handover counts both earlier sessions under that name.
    const next = await spawn()
    host.handOver(successor, next, {})
    expect(readRecord(holder).displayName).toBe(`(1/3) ${folder}`)
    expect(readRecord(successor).displayName).toBe(`(2/3) ${folder}`)
    expect(sessionManager.get(next)?.title).toBe(folder)
  })

  it('an automatic title the record drops carries nothing', async () => {
    const holder = await spawn()
    ptyManager.setSessionDisplayName(holder, NAME, true)
    const successor = await spawn()
    host.handOver(holder, successor, {})
    expect(
      host.keepOnRecord(successor, {
        name: { displayName: 'An automatic title', userRenamed: false }
      })
    ).toEqual([])
    expect(readRecord(successor).displayName).toBe(NAME)
    expect(sessionManager.get(successor)?.title).toBe(NAME)
    expect(readRecord(holder).displayName).toBe(`(1/2) ${NAME}`)
  })

  it('an automatic title the record keeps carries the chain', async () => {
    const holder = await spawn()
    ptyManager.setSessionDisplayName(holder, NAME, true)
    const successor = await spawn()
    host.handOver(holder, successor, {})
    host.keepOnRecord(successor, { name: { displayName: null, userRenamed: false } })
    expect(
      host.keepOnRecord(successor, {
        name: { displayName: 'An automatic title', userRenamed: false }
      })
    ).toEqual([{ id: holder, name: '(1/2) An automatic title' }])
    expect(readRecord(successor).displayName).toBe('An automatic title')
    expect(readRecord(holder).displayName).toBe('(1/2) An automatic title')
  })

  it('the same name again reads no records and carries nothing', async () => {
    const holder = await spawn()
    ptyManager.setSessionDisplayName(holder, NAME, true)
    const successor = await spawn()
    host.handOver(holder, successor, {})
    host.keepOnRecord(successor, { name: { displayName: 'Lane · Ledger', userRenamed: true } })
    const reads = vi.spyOn(ptyManager, 'listHandoverRecords')
    try {
      expect(
        host.keepOnRecord(successor, {
          name: { displayName: ' Lane · Ledger ', userRenamed: true }
        })
      ).toEqual([])
      expect(reads).not.toHaveBeenCalled()
    } finally {
      reads.mockRestore()
    }
    expect(readRecord(holder).displayName).toBe('(1/2) Lane · Ledger')
  })

  it('answers only what the records hold: a child of the holder it cannot write is in no list and no event', async () => {
    const holder = await spawn()
    ptyManager.setSessionDisplayName(holder, NAME, true)
    const successor = await spawn()
    // A stopped terminal's record, kept under its tmux name by another run:
    // the rule reads it as a child of the holder, and this host has no
    // record of that session it can write.
    const child = '88888888-8888-4888-8888-888888888888'
    fs.writeFileSync(
      path.join(dir, SESSION_RECORDS_FOLDER, 'clave-stopped-child.json'),
      JSON.stringify({
        id: child,
        tmuxName: 'clave-stopped-child',
        cwd,
        folderName: 'c',
        ...modes,
        spawnedBy: holder,
        openedBy: holder
      })
    )
    const plan = host.handOver(holder, successor, {})
    expect(plan.changed).toBe(true)
    expect(plan.nested).toEqual([{ id: holder, under: successor }])
    expect(plan.openers.map((o) => o.id)).not.toContain(child)
    expect(plan.fold).toEqual([holder])
    expect(handoverEvents(plan).some((e) => e.id === child)).toBe(false)
    expect(readRecord(holder).spawnedBy).toBe(successor)
  })

  /** A terminal that is not running: its record sits under its tmux name,
   *  which only a live session gives, so this host cannot write it now. */
  const stoppedTerminal = (id: string, key: string, extra: Record<string, unknown> = {}): void => {
    fs.mkdirSync(path.join(dir, SESSION_RECORDS_FOLDER), { recursive: true })
    fs.writeFileSync(
      path.join(dir, SESSION_RECORDS_FOLDER, `${key}.json`),
      JSON.stringify({ id, tmuxName: key, cwd, folderName: 'p', ...modes, ...extra })
    )
  }
  const recordFiles = (): string[] => {
    const folder = path.join(dir, SESSION_RECORDS_FOLDER)
    return fs
      .readdirSync(folder)
      .sort()
      .map((f) => `${f}:${fs.readFileSync(path.join(folder, f), 'utf-8')}`)
  }

  it('refuses in words, writing nothing, a handover between two tabs that are not running', () => {
    const from = '81818181-8181-4818-8818-818181818181'
    const to = '82828282-8282-4828-8828-828282828282'
    stoppedTerminal(from, 'clave-stopped-from', { displayName: NAME, userRenamed: true })
    stoppedTerminal(to, 'clave-stopped-to')
    const files = recordFiles()
    expect(() => host.handOver(from, to, {})).toThrow(HandoverRefusal)
    expect(() => host.handOver(from, to, {})).toThrow(
      "This tab's record cannot be written right now: try again in a moment, and if the tab is stopped, resume it first"
    )
    expect(recordFiles()).toEqual(files)
  })

  it('refuses in words, writing nothing, a successor that is not running', async () => {
    const holder = await spawn()
    ptyManager.setSessionDisplayName(holder, NAME, true)
    const to = '82828282-8282-4828-8828-828282828282'
    stoppedTerminal(to, 'clave-stopped-to')
    const files = recordFiles()
    expect(() => host.handOver(holder, to, {})).toThrow(
      `The record of the tab ${to} cannot be written right now: try again in a moment, and if that tab is stopped, resume it first`
    )
    expect(recordFiles()).toEqual(files)
  })

  it('makes the handover when an earlier session of the chain is not running, and leaves it out of the answer', async () => {
    const holder = await spawn()
    ptyManager.setSessionDisplayName(holder, NAME, true)
    const earlier = '83838383-8383-4838-8838-838383838383'
    stoppedTerminal(earlier, 'clave-stopped-earlier', {
      displayName: `(1/2) ${NAME}`,
      userRenamed: true,
      spawnedBy: holder
    })
    const successor = await spawn()
    const plan = host.handOver(holder, successor, {})
    expect(plan.changed).toBe(true)
    expect(plan.renamed.map((r) => r.id)).toEqual([holder, successor])
    expect(plan.nested.map((n) => n.id)).not.toContain(earlier)
    expect(plan.fold).not.toContain(earlier)
    expect(readRecord(holder).displayName).toBe(`(2/3) ${NAME}`)
    expect(readRecord('clave-stopped-earlier')).toMatchObject({
      displayName: `(1/2) ${NAME}`,
      spawnedBy: holder
    })
  })

  it('refuses in words, writing nothing, when either tab keeps no record', async () => {
    const holder = await spawn()
    ptyManager.setSessionDisplayName(holder, NAME, true)
    const bare = await spawn()
    fs.rmSync(recordFile(bare))
    expect(() => host.handOver(holder, bare, {})).toThrow(HandoverRefusal)
    expect(() => host.handOver(holder, bare, {})).toThrow(
      `The session ${bare} keeps no record, so the handover cannot be kept`
    )
    expect(() => host.handOver(bare, holder, {})).toThrow(
      'This session keeps no record, so the handover cannot be kept'
    )
    expect(readRecord(holder).displayName).toBe(NAME)
    expect(readRecord(holder)).not.toHaveProperty('spawnedBy')
    expect(() => host.handOver(holder, '77777777-7777-4777-8777-777777777777', {})).toThrow(
      HandoverSessionUnknown
    )
  })
})

describe('a name a rename gave, on the record (PRDCT-5678)', () => {
  it('is never replaced by an automatic title, on the record nor on the live tab', async () => {
    const id = await spawn()
    ptyManager.setSessionDisplayName(id, '(1/2) Lane · Invoice export', true)
    // A window that had not heard of the rename writes its tab's title back.
    ptyManager.setSessionDisplayName(id, 'Fix the invoice export', false)
    expect(readRecord(id)).toMatchObject({
      displayName: '(1/2) Lane · Invoice export',
      userRenamed: true
    })
    expect(sessionManager.get(id)?.title).toBe('(1/2) Lane · Invoice export')
  })

  it('still lets a rename replace a rename, and a reset clear it', async () => {
    const id = await spawn()
    ptyManager.setSessionDisplayName(id, 'Lane · Invoice export', true)
    ptyManager.setSessionDisplayName(id, 'Lane · CSV export', true)
    expect(readRecord(id)).toMatchObject({ displayName: 'Lane · CSV export', userRenamed: true })
    // The person puts the folder's name back: no name, no longer renamed.
    ptyManager.setSessionDisplayName(id, null, false)
    expect(readRecord(id)).not.toHaveProperty('displayName')
    expect(readRecord(id).userRenamed).toBe(false)
  })

  it('lets an automatic title name a tab nobody renamed', async () => {
    const id = await spawn()
    ptyManager.setSessionDisplayName(id, 'Fix the invoice export', false)
    expect(readRecord(id)).toMatchObject({
      displayName: 'Fix the invoice export',
      userRenamed: false
    })
    ptyManager.setSessionDisplayName(id, 'Export the invoices as CSV', false)
    expect(readRecord(id).displayName).toBe('Export the invoices as CSV')
    expect(sessionManager.get(id)?.title).toBe('Export the invoices as CSV')
  })
})

describe('the opener on the record, which a handover re-points (PRDCT-5678)', () => {
  it('is written, cleared with null, and refused for no session id, the session itself or no record', async () => {
    const opener = await spawn()
    const other = await spawn()
    const child = await spawn({ openedBy: opener })
    expect(ptyManager.setSessionOpenedBy(child, other)).toBe(true)
    expect(readRecord(child).openedBy).toBe(other)
    // The nest link is not touched.
    expect(readRecord(child)).not.toHaveProperty('spawnedBy')
    expect(ptyManager.setSessionOpenedBy(child, 'not-a-session-id')).toBe(false)
    expect(ptyManager.setSessionOpenedBy(child, child)).toBe(false)
    expect(readRecord(child).openedBy).toBe(other)
    expect(ptyManager.setSessionOpenedBy(child, null)).toBe(true)
    expect(readRecord(child)).not.toHaveProperty('openedBy')
    expect(ptyManager.setSessionOpenedBy('77777777-7777-4777-8777-777777777777', other)).toBe(false)
  })

  it('a restart and an account switch carry the new opener, never the spawn’s', async () => {
    const opener = await spawn()
    const successor = await spawn()
    const child = await spawn({ openedBy: opener })
    ptyManager.setSessionOpenedBy(child, successor)
    expect(ptyManager.restartSpawn(child, {})?.options.openedBy).toBe(successor)
    expect(
      ptyManager.restartSpawn(child, { claudeProfileId: 'second', claudeProfileLabel: 'Second' })
        ?.options.openedBy
    ).toBe(successor)
    ptyManager.setSessionOpenedBy(child, null)
    expect(ptyManager.restartSpawn(child, {})?.options.openedBy).toBeUndefined()
  })

  it('the restart itself keeps it, and a resume in place reads it off the record', async () => {
    const opener = await spawn()
    const successor = await spawn()
    const child = await spawn({ openedBy: opener })
    ptyManager.setSessionOpenedBy(child, successor)
    await restartSession(child, {})
    expect(readRecord(child).openedBy).toBe(successor)
    expect(resumeOptions(readRecord(child) as unknown as WireRecord).openedBy).toBe(successor)
  })
})

describe('listHandoverRecords', () => {
  it('reads the nest’s reading, plus the name, the opener and the whole work', () => {
    const parent = '11111111-1111-4111-8111-111111111111'
    const child = '22222222-2222-4222-8222-222222222222'
    const page = '33333333-3333-4333-8333-333333333333'
    const worker = '44444444-4444-4444-8444-444444444444'
    writeRecordFile({
      id: parent,
      cwd,
      folderName: 'p',
      displayName: 'Lane · Invoice export',
      ...modes,
      workspaceId: 'ws',
      windowKey: 'w1'
    })
    writeRecordFile({
      id: child,
      cwd,
      folderName: 'c',
      ...modes,
      spawnedBy: parent,
      openedBy: parent
    })
    writeRecordFile({
      id: page,
      cwd,
      folderName: 'v',
      ...modes,
      link: { kind: 'session-view', ownerId: parent },
      openedBy: 'not-a-session-id'
    })
    writeRecordFile({ id: worker, cwd, folderName: 'w', ...modes, work: lead })
    const byId = new Map(new PtyBackend().listHandoverRecords().map((r) => [r.id, r]))
    expect(byId.get(parent)).toEqual({
      id: parent,
      name: 'Lane · Invoice export',
      under: null,
      openedBy: null,
      workspaceId: 'ws',
      windowKey: 'w1'
    })
    expect(byId.get(child)).toEqual({
      id: child,
      name: 'c',
      under: parent,
      openedBy: parent,
      workspaceId: null,
      windowKey: null
    })
    expect(byId.get(page)).toMatchObject({ id: page, openedBy: null, hidden: true })
    expect(byId.get(worker)?.work).toEqual(lead)
  })
})

describe('listNestRecords', () => {
  it('reads the link, marks a linked record hidden and reads the work', () => {
    const parent = '11111111-1111-4111-8111-111111111111'
    const child = '22222222-2222-4222-8222-222222222222'
    const page = '33333333-3333-4333-8333-333333333333'
    const worker = '44444444-4444-4444-8444-444444444444'
    writeRecordFile({
      id: parent,
      cwd,
      folderName: 'p',
      ...modes,
      workspaceId: 'ws',
      windowKey: 'w1'
    })
    writeRecordFile({ id: child, cwd, folderName: 'c', ...modes, spawnedBy: parent })
    writeRecordFile({
      id: page,
      cwd,
      folderName: 'v',
      ...modes,
      link: { kind: 'session-view', ownerId: parent },
      spawnedBy: 'not-a-session-id'
    })
    writeRecordFile({ id: worker, cwd, folderName: 'w', ...modes, work: lead })
    const byId = new Map(new PtyBackend().listNestRecords().map((r) => [r.id, r]))
    expect(byId.get(parent)).toEqual({
      id: parent,
      under: null,
      workspaceId: 'ws',
      windowKey: 'w1'
    })
    expect(byId.get(child)).toMatchObject({ id: child, under: parent })
    expect(byId.get(child)).not.toHaveProperty('hidden')
    expect(byId.get(page)).toMatchObject({ id: page, under: null, hidden: true })
    expect(byId.get(worker)?.work).toEqual({ label: 'Lane A', kind: 'lane' })
  })
})

describe('a record with no workspace reads as its folder’s (PRDCT-5678)', () => {
  // The workspace whose root holds the records' folder, and a folder under
  // no root at all.
  const elsewhere = fs.realpathSync(tempDataDir('clave-nest-elsewhere-'))
  beforeEach(() => {
    workspaceManager.updateRegistry([
      { id: 'ws-root', name: 'Root', rootDir: cwd, profileFile: null, createdAt: 1 }
    ])
  })
  afterEach(() => {
    workspaceManager.updateRegistry([])
  })

  it('in both listings: the record’s own, else the root’s that holds it, else none', () => {
    const inside = '11111111-1111-4111-8111-111111111111'
    const outside = '22222222-2222-4222-8222-222222222222'
    const stamped = '33333333-3333-4333-8333-333333333333'
    writeRecordFile({ id: inside, cwd, folderName: 'i', ...modes })
    writeRecordFile({ id: outside, cwd: elsewhere, folderName: 'o', ...modes })
    writeRecordFile({ id: stamped, cwd, folderName: 's', ...modes, workspaceId: 'ws-other' })
    for (const listing of [
      new PtyBackend().listNestRecords(),
      new PtyBackend().listHandoverRecords()
    ]) {
      const byId = new Map(listing.map((r) => [r.id, r.workspaceId]))
      expect(byId.get(inside)).toBe('ws-root')
      expect(byId.get(outside)).toBeNull()
      expect(byId.get(stamped)).toBe('ws-other')
    }
  })

  it('hands over and nests between such a tab and a stamped tab of that workspace', async () => {
    const holder = await spawn()
    expect(readRecord(holder)).not.toHaveProperty('workspaceId')
    ptyManager.setSessionDisplayName(holder, 'Lane · Invoice export', true)
    const successor = await spawn({ workspaceId: 'ws-root' })
    expect(host.handOver(holder, successor, {})).toMatchObject({ kind: 'fold', changed: true })
    const helper = await spawn()
    expect(host.nest(helper, successor)).toMatchObject({ under: successor, changed: true })
  })
})
