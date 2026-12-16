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
import { ptyManager } from '../pty-manager'
import { restartSession } from './lifecycle'
import { sanitizePagePorts } from './page-ports'

/**
 * A page's extra loopback ports on its record (PRDCT-4500): what a window
 * attached to the server may have carried besides the page's own port, so
 * they must survive every rewrite of the record, a restart of the tab and a
 * restart of the server, and the record listing must still cross the wire.
 * Over the real backend on a temp directory; no process is ever started.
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
const cwd = fs.realpathSync(tempDataDir('clave-page-ports-cwd-'))
const plain = { claudeMode: false, tmuxMode: false } as const
const spawned: string[] = []
const modes = {
  claudeMode: false,
  antigravityMode: false,
  codexMode: false,
  piMode: false,
  claudeAgentsMode: false,
  dangerousMode: false
}

const recordFile = (key: string): string => path.join(dir, SESSION_RECORDS_FOLDER, `${key}.json`)
const readRecord = (key: string): SessionRecord =>
  JSON.parse(fs.readFileSync(recordFile(key), 'utf-8')) as SessionRecord
const writeRaw = (key: string, record: unknown): void => {
  fs.mkdirSync(path.join(dir, SESSION_RECORDS_FOLDER), { recursive: true })
  fs.writeFileSync(recordFile(key), JSON.stringify(record))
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

describe('the ports a page keeps', () => {
  it('keeps the integers in 1..65535, once each, sixteen at most', () => {
    expect(sanitizePagePorts([4000, 4000, 0, 65536, 1.5, '4001', 4001])).toEqual([4000, 4001])
    expect(sanitizePagePorts(Array.from({ length: 20 }, (_, i) => 5000 + i))).toHaveLength(16)
    expect(sanitizePagePorts([])).toBeUndefined()
    expect(sanitizePagePorts('4000')).toBeUndefined()
    expect(sanitizePagePorts(undefined)).toBeUndefined()
  })

  it('is written on the record with the page, and goes with it', () => {
    const backend = new PtyBackend()
    const session = backend.spawn(cwd, plain)
    backend.setSessionViewRecord(session.id, {
      url: 'http://localhost:3000',
      title: 'App',
      ports: [4000, 4000, 0]
    })
    expect(readRecord(session.id).view).toEqual({
      url: 'http://localhost:3000',
      title: 'App',
      ports: [4000]
    })
    // Another setter rewrites the record from itself: the ports stay.
    backend.setSessionDisplayName(session.id, 'Dev', true)
    expect(readRecord(session.id).view?.ports).toEqual([4000])
    backend.setSessionViewRecord(session.id, { url: 'http://localhost:3000' })
    expect(readRecord(session.id).view).toEqual({ url: 'http://localhost:3000' })
    backend.setSessionViewRecord(session.id, null)
    expect(readRecord(session.id)).not.toHaveProperty('view')
  })

  it('survives the quit, in the listing a window adopts from, and crosses the wire', () => {
    const backend = new PtyBackend()
    const session = backend.spawn(cwd, plain)
    backend.setSessionViewRecord(session.id, { url: 'http://localhost:3000', ports: [4000] })
    backend.kill(session.id, false)
    const listed = backend.listAdoptableSessions().find((r) => r.id === session.id)
    expect(listed?.view).toEqual({ url: 'http://localhost:3000', ports: [4000] })
    const wire = Schema.encodeSync(WireRecord)(Schema.decodeUnknownSync(WireRecord)(listed))
    expect(wire.view?.ports).toEqual([4000])
  })

  it('a record whose ports are malformed loads whole, with its page and without them', () => {
    const backend = new PtyBackend()
    const id = '77777777-7777-4777-8777-777777777777'
    writeRaw(id, {
      id,
      cwd,
      folderName: 'x',
      ...modes,
      view: { url: 'http://localhost:3000', ports: [0, 'x', 70000] }
    })
    expect(backend.getSessionRecord(id)?.view).toEqual({ url: 'http://localhost:3000' })
    const listed = backend.listAdoptableSessions()
    expect(listed.find((r) => r.id === id)?.view).toEqual({ url: 'http://localhost:3000' })
    for (const record of listed)
      expect(() => Schema.decodeUnknownSync(WireRecord)(record)).not.toThrow()
  })

  it("lists every record's page, running or stopped, reading and pruning nothing", () => {
    const backend = new PtyBackend()
    const running = backend.spawn(cwd, plain)
    backend.setSessionViewRecord(running.id, { url: 'http://localhost:3000', ports: [4000] })
    const stopped = '88888888-8888-4888-8888-888888888888'
    writeRaw(stopped, {
      id: stopped,
      cwd,
      folderName: 'y',
      ...modes,
      view: { url: 'http://127.0.0.1:5173' }
    })
    const pageless = '99999999-9999-4999-8999-999999999999'
    writeRaw(pageless, { id: pageless, cwd, folderName: 'z', ...modes })
    writeRaw('not-a-record', 'nothing here')
    writeRaw('broken-view', { id: 'x', view: { title: 'no url' } })
    expect(backend.recordedPages().sort((a, b) => a.url.localeCompare(b.url))).toEqual([
      { url: 'http://127.0.0.1:5173' },
      { url: 'http://localhost:3000', ports: [4000] }
    ])
    // Read and nothing more: the files it skipped are still there.
    expect(fs.existsSync(recordFile('not-a-record'))).toBe(true)
    expect(fs.existsSync(recordFile('broken-view'))).toBe(true)
  })

  it('is carried by a restart of the tab', async () => {
    const session = await ptyManager.spawn(cwd, plain)
    spawned.push(session.id)
    ptyManager.setSessionViewRecord(session.id, { url: 'http://localhost:3000', ports: [4000] })
    const info = await restartSession(session.id, {})
    expect(info.id).toBe(session.id)
    expect(readRecord(session.id).view).toEqual({ url: 'http://localhost:3000', ports: [4000] })
    expect(ptyManager.recordedPages()).toContainEqual({
      url: 'http://localhost:3000',
      ports: [4000]
    })
  })
})
