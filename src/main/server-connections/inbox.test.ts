import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { electronTestPorts, tempDataDir } from '../ports/testing'
import { ServerConnectionRegistry } from './registry'
import { startServerInbox, type ServerInbox } from './inbox'

// The inbox of saved servers (PRDCT-6217) on a real temp folder and the
// in-process test ports: what `clave server add|rm` drops in, what the app
// saves through its own registry, and what it answers. A token is invented
// and must never reach the saved document or a result.

const TOKEN = 'inbox-test-token-NEVER-IN-A-RESULT-0123456789'
const OTHER = 'inbox-test-token-SECOND-0123456789abcdef'

describe('the inbox of saved servers', () => {
  let data: string
  let dir: string
  let registry: ServerConnectionRegistry
  let changed: ReturnType<typeof vi.fn>
  let lines: string[]
  let inbox: ServerInbox | null
  let umask: number
  beforeEach(() => {
    // The modes are checked under a permissive umask, so a file written
    // without its own owner-only mode shows it (this machine may run 077).
    umask = process.umask(0o022)
    data = tempDataDir('clave-server-inbox-')
    dir = path.join(data, 'server-inbox')
    let n = 0
    registry = new ServerConnectionRegistry(electronTestPorts(data), () => `server-${++n}`)
    changed = vi.fn()
    lines = []
    inbox = null
  })
  afterEach(() => {
    process.umask(umask)
    vi.restoreAllMocks()
    inbox?.stop()
    fs.rmSync(data, { recursive: true, force: true })
  })

  const start = (): ServerInbox =>
    (inbox = startServerInbox({
      dir,
      registry: () => registry,
      changed,
      log: (line) => lines.push(line)
    }))

  /** A request as the command writes it: tmp, 0600, renamed. */
  const drop = (
    body: Record<string, unknown>,
    at = new Date().toISOString(),
    id = randomBytes(16).toString('hex')
  ): string => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = path.join(dir, `${id}.tmp`)
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, ...body, at }), { mode: 0o600 })
    fs.renameSync(tmp, path.join(dir, `${id}.request.json`))
    return id
  }
  const add = (name: string, url: string, token = TOKEN): Record<string, unknown> => ({
    op: 'add',
    name,
    url,
    token
  })
  const result = (id: string): Record<string, unknown> =>
    JSON.parse(fs.readFileSync(path.join(dir, `${id}.result.json`), 'utf8'))
  const waitFor = async (check: () => boolean): Promise<void> => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 25))
    expect(check()).toBe(true)
  }
  const document = (): string => fs.readFileSync(path.join(data, 'server-connections.json'), 'utf8')
  const everything = (): string =>
    fs
      .readdirSync(dir)
      .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
      .join('\n') + lines.join('\n')

  it('creates the inbox 0700, writes app.json 0600, and stop() removes it', () => {
    const running = start()
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
    const appFile = path.join(dir, 'app.json')
    expect(fs.statSync(appFile).mode & 0o777).toBe(0o600)
    const app = JSON.parse(fs.readFileSync(appFile, 'utf8'))
    expect(app.pid).toBe(process.pid)
    expect(typeof app.startedAt).toBe('string')
    running.stop()
    expect(fs.existsSync(appFile)).toBe(false)
  })

  it('leaves an app.json that names another process', () => {
    const running = start()
    const appFile = path.join(dir, 'app.json')
    fs.writeFileSync(appFile, JSON.stringify({ pid: process.pid + 1, startedAt: 'x' }))
    running.stop()
    expect(fs.existsSync(appFile)).toBe(true)
  })

  it('adds a server queued before the start: the token sealed, the request gone', async () => {
    const id = drop(add('Build box', '203.0.113.10:43127'))
    await start().settled()
    expect(fs.existsSync(path.join(dir, `${id}.request.json`))).toBe(false)
    expect(result(id)).toEqual({
      v: 1,
      ok: true,
      op: 'add',
      created: true,
      server: {
        id: 'server-1',
        name: 'Build box',
        url: 'http://203.0.113.10:43127',
        enabled: true,
        stamp: expect.any(String)
      }
    })
    expect(fs.statSync(path.join(dir, `${id}.result.json`)).mode & 0o777).toBe(0o600)
    expect(registry.list()).toHaveLength(1)
    expect(document()).not.toContain(TOKEN)
    expect(await registry.endpoint('server-1')).toEqual({
      url: 'http://203.0.113.10:43127',
      token: TOKEN
    })
    expect(everything()).not.toContain(TOKEN)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(lines).toContain('[server-inbox] added Build box')
  })

  it('takes a request dropped while it runs (the watcher)', async () => {
    start()
    await inbox!.settled()
    const id = drop(add('Late box', 'http://198.51.100.7:43127'))
    await waitFor(() => fs.existsSync(path.join(dir, `${id}.result.json`)))
    expect(result(id)).toMatchObject({ ok: true, created: true, server: { name: 'Late box' } })
    expect(registry.list().map((s) => s.name)).toEqual(['Late box'])
  })

  it('takes the requests oldest first', async () => {
    // The folder lists the newer request first, whatever the file system's
    // own order: only the sort by `at` saves the newer address last.
    drop(add('Order box', 'http://198.51.100.2:1'), '2026-01-01T00:00:02.000Z', '0'.repeat(32))
    drop(add('Order box', 'http://198.51.100.1:1'), '2026-01-01T00:00:01.000Z', 'f'.repeat(32))
    const list = fs.readdirSync
    vi.spyOn(fs, 'readdirSync').mockImplementation(((target: fs.PathLike) =>
      (list(target) as string[]).sort()) as typeof fs.readdirSync)
    await start().settled()
    expect(registry.list()).toEqual([
      {
        id: 'server-1',
        name: 'Order box',
        url: 'http://198.51.100.2:1',
        enabled: true,
        stamp: expect.any(String)
      }
    ])
  })

  it('replaces the address and token of the same name, and reconnects a disconnected one', async () => {
    const first = await registry.save({ name: 'Box', url: 'http://198.51.100.1:1', token: TOKEN })
    registry.disconnect(first.id)
    start()
    await inbox!.settled()
    const id = drop(add('  Box  ', 'https://box.example.test', OTHER))
    await waitFor(() => fs.existsSync(path.join(dir, `${id}.result.json`)))
    expect(result(id)).toEqual({
      v: 1,
      ok: true,
      op: 'add',
      created: false,
      server: {
        id: first.id,
        name: 'Box',
        url: 'https://box.example.test',
        enabled: true,
        stamp: expect.any(String)
      }
    })
    expect(registry.list()).toHaveLength(1)
    expect(await registry.endpoint(first.id)).toEqual({
      url: 'https://box.example.test',
      token: OTHER
    })
    expect(document()).not.toContain(OTHER)
    expect(lines).toContain('[server-inbox] replaced Box')
  })

  it('refuses a name two saved servers share, for add and remove', async () => {
    await registry.save({ name: 'Twin', url: 'http://198.51.100.1:1', token: TOKEN })
    await registry.save({ name: 'Twin', url: 'http://198.51.100.2:1', token: TOKEN })
    const a = drop(add('Twin', 'http://198.51.100.3:1'))
    const r = drop({ op: 'remove', name: 'Twin' })
    await start().settled()
    const sentence =
      '2 saved servers are named "Twin": rename one in Clave\'s settings, then run this again.'
    expect(result(a)).toEqual({ v: 1, ok: false, op: 'add', name: 'Twin', error: sentence })
    expect(result(r)).toEqual({ v: 1, ok: false, op: 'remove', name: 'Twin', error: sentence })
    expect(registry.list()).toHaveLength(2)
    expect(changed).not.toHaveBeenCalled()
  })

  it('removes a saved server by name, and refuses an absent one', async () => {
    const saved = await registry.save({
      name: 'Gone box',
      url: 'http://198.51.100.1:1',
      token: TOKEN
    })
    const r = drop({ op: 'remove', name: 'Gone box' })
    const absent = drop({ op: 'remove', name: 'Nobody' })
    await start().settled()
    expect(result(r)).toEqual({ v: 1, ok: true, op: 'remove', server: saved })
    expect(result(absent)).toEqual({
      v: 1,
      ok: false,
      op: 'remove',
      name: 'Nobody',
      error: 'No server named "Nobody" in this Clave app.'
    })
    expect(registry.list()).toEqual([])
    expect(changed).toHaveBeenCalledTimes(1)
    expect(lines).toContain('[server-inbox] removed Gone box')
  })

  it('refuses a bad address, a bad token, a bad name and an unknown shape, never echoing the token', async () => {
    const ids = [
      drop(add('Box', 'http://user:pw@host')),
      drop(add('Box', 'ftp://host')),
      drop(add('Box', 'http://host:1', 'line\nbreak')),
      drop(add('', 'http://host:1')),
      drop({ op: 'rename', name: 'Box', token: TOKEN }),
      drop({ v: 2, op: 'add', name: 'Box', url: 'http://host:1', token: TOKEN })
    ]
    await start().settled()
    expect(ids.map((id) => result(id).ok)).toEqual([false, false, false, false, false, false])
    expect(result(ids[0]).error).toBe(
      'Enter a valid Clave server base address without credentials, path, query or fragment.'
    )
    expect(result(ids[2]).error).toBe('Enter a valid bearer token of at most 8192 characters.')
    expect(result(ids[3])).toEqual({
      v: 1,
      ok: false,
      op: 'add',
      error: 'Enter a server name of at most 120 characters.'
    })
    expect(result(ids[4])).toEqual({
      v: 1,
      ok: false,
      op: null,
      name: 'Box',
      error: 'The request could not be read.'
    })
    expect(registry.list()).toEqual([])
    expect(everything()).not.toContain(TOKEN)
  })

  it('deletes the request before the save: a save that throws leaves no request, and a result without the token', async () => {
    vi.spyOn(registry, 'save').mockImplementation(async () => {
      expect(fs.readdirSync(dir).filter((f) => f.endsWith('.request.json'))).toEqual([])
      throw new Error(`The disk refused ${TOKEN}`)
    })
    const id = drop(add('Box', 'http://198.51.100.1:1'))
    await start().settled()
    expect(fs.existsSync(path.join(dir, `${id}.request.json`))).toBe(false)
    expect(result(id)).toEqual({
      v: 1,
      ok: false,
      op: 'add',
      name: 'Box',
      error: 'The disk refused [the token]'
    })
    expect(everything()).not.toContain(TOKEN)
    expect(changed).not.toHaveBeenCalled()
  })

  it('takes one request at a time: a stop during a save leaves the others on disk', async () => {
    const save = registry.save.bind(registry)
    let release: () => void = () => undefined
    const held = new Promise<void>((done) => (release = done))
    vi.spyOn(registry, 'save').mockImplementation(async (input) => {
      await held
      return save(input)
    })
    const first = drop(add('One', 'http://198.51.100.1:1'), '2026-01-01T00:00:01.000Z')
    const second = drop(add('Two', 'http://198.51.100.2:1'), '2026-01-01T00:00:02.000Z')
    const third = drop(add('Three', 'http://198.51.100.3:1'), '2026-01-01T00:00:03.000Z')
    const running = start()
    const waiting = (): string[] => fs.readdirSync(dir).filter((f) => f.endsWith('.request.json'))
    await waitFor(() => !waiting().includes(`${first}.request.json`))
    // The first is taken and its save waits: the two others are still on disk.
    expect(waiting().sort()).toEqual([`${second}.request.json`, `${third}.request.json`].sort())
    running.stop()
    release()
    await running.settled()
    expect(registry.list().map((s) => s.name)).toEqual(['One'])
    expect(result(first)).toMatchObject({ ok: true, server: { name: 'One' } })
    expect(waiting().sort()).toEqual([`${second}.request.json`, `${third}.request.json`].sort())
  })

  it('skips and deletes a link, a folder, a file open to others and an oversized file', async () => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const outside = path.join(data, 'outside.json')
    fs.writeFileSync(outside, JSON.stringify({ v: 1, ...add('Link box', 'http://h:1') }), {
      mode: 0o600
    })
    const hex = (): string => randomBytes(16).toString('hex')
    const link = path.join(dir, `${hex()}.request.json`)
    fs.symlinkSync(outside, link)
    const folder = path.join(dir, `${hex()}.request.json`)
    fs.mkdirSync(folder)
    const open = path.join(dir, `${hex()}.request.json`)
    fs.writeFileSync(open, JSON.stringify({ v: 1, ...add('Open box', 'http://h:1') }), {
      mode: 0o644
    })
    fs.chmodSync(open, 0o644)
    const big = path.join(dir, `${hex()}.request.json`)
    fs.writeFileSync(
      big,
      JSON.stringify({ v: 1, ...add('Big box', 'http://h:1'), pad: 'x'.repeat(70_000) }),
      { mode: 0o600 }
    )
    await start().settled()
    expect(registry.list()).toEqual([])
    expect(fs.existsSync(link)).toBe(false)
    expect(fs.existsSync(open)).toBe(false)
    expect(fs.existsSync(big)).toBe(false)
    // The link's target is not the inbox's to delete.
    expect(fs.existsSync(outside)).toBe(true)
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.result.json'))).toEqual([])
    expect(lines.filter((l) => l.includes('skipped'))).toHaveLength(3)
  })

  it('refuses to watch an inbox that is a link, logging once', () => {
    const elsewhere = path.join(data, 'elsewhere')
    fs.mkdirSync(elsewhere)
    fs.symlinkSync(elsewhere, dir)
    const running = start()
    expect(fs.existsSync(path.join(elsewhere, 'app.json'))).toBe(false)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('not watched')
    running.stop()
  })
})
