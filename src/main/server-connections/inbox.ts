import fs from 'node:fs'
import path from 'node:path'
import type { SavedServerConnection } from '../../../packages/contract/src/fleet'
import { normalizeServerUrl, type ServerConnectionRegistry } from './registry'

/**
 * The inbox of saved servers (PRDCT-6217): how `clave server add|rm`
 * (scripts/clave.mjs) reaches this app's saved servers from a shell. A shell
 * process cannot seal a token with the OS encryption the app uses, so the
 * command drops a request file here and the app saves it through its own
 * registry: each request is deleted the moment it is read, before any save,
 * and answered by a result file that never carries the token.
 *
 * `app.json` says the app watches the inbox now (the command waits for a
 * result only then); a closed app takes the requests at its next start.
 */

export interface ServerInboxOptions {
  /** `<userData>/server-inbox`. */
  readonly dir: string
  readonly registry: () => ServerConnectionRegistry
  /** The saved connections changed: tell the windows. */
  readonly changed: () => void
  readonly log: (line: string) => void
}

export interface ServerInbox {
  /** Closes the watcher; removes `app.json` while it still names this process. */
  stop(): void
  /** Resolves once no drain runs (tests). */
  settled(): Promise<void>
}

const REQUEST = '.request.json'
const MAX_REQUEST_BYTES = 64 * 1024
const ID = /^[0-9a-f]{32}$/

type Op = 'add' | 'remove'
interface Taken {
  readonly id: string
  readonly file: string
  readonly at: string
  readonly body: unknown
}
type Result =
  | { v: 1; ok: true; op: Op; created?: boolean; server: SavedServerConnection }
  | { v: 1; ok: false; op: Op | null; error: string }

const ownUid = (): number | undefined =>
  typeof process.getuid === 'function' ? process.getuid() : undefined

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= max &&
  // eslint-disable-next-line no-control-regex -- the registry's own rule
  !/[\x00-\x1f\x7f]/.test(value)

/** Writes a file whole, owner-only: written beside, then renamed. */
function writeWhole(file: string, content: string): void {
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, content, { mode: 0o600 })
  fs.renameSync(tmp, file)
}

const ambiguous = (count: number, name: string): string =>
  `${count} saved servers are named "${name}": rename one in Clave's settings, then run this again.`

export function startServerInbox(options: ServerInboxOptions): ServerInbox {
  const { dir, log } = options
  const idle: ServerInbox = { stop: () => undefined, settled: () => Promise.resolve() }
  const uid = ownUid()
  let stat: fs.Stats | null = null
  try {
    stat = fs.lstatSync(dir)
  } catch {
    stat = null
  }
  if (!stat) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  } else if (
    stat.isSymbolicLink() ||
    !stat.isDirectory() ||
    (uid !== undefined && stat.uid !== uid)
  ) {
    log(`[server-inbox] ${dir} is a link or not a folder of this user's: not watched`)
    return idle
  }
  fs.chmodSync(dir, 0o700)
  const appFile = path.join(dir, 'app.json')
  writeWhole(appFile, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }))

  /** Every request in the inbox, each read and deleted before anything is saved. */
  const take = (): Taken[] => {
    const taken: Taken[] = []
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.endsWith(REQUEST)) continue
      const file = path.join(dir, entry)
      const id = entry.slice(0, -REQUEST.length)
      let content: string | null = null
      try {
        const info = fs.lstatSync(file)
        if (
          ID.test(id) &&
          info.isFile() &&
          (uid === undefined || info.uid === uid) &&
          (info.mode & 0o077) === 0 &&
          info.size <= MAX_REQUEST_BYTES
        )
          content = fs.readFileSync(file, 'utf8')
      } catch {
        content = null
      }
      try {
        fs.unlinkSync(file)
      } catch {
        // Gone already: taken by another drain, or withdrawn by the command.
        continue
      }
      if (content === null) {
        log(`[server-inbox] skipped ${entry}: not a request file of this user's`)
        continue
      }
      let body: unknown = null
      try {
        body = JSON.parse(content)
      } catch {
        body = null
      }
      const at = object(body) && typeof body.at === 'string' ? body.at : ''
      taken.push({ id, file, at, body })
    }
    return taken.sort((a, b) => a.at.localeCompare(b.at) || a.file.localeCompare(b.file))
  }

  const handle = async (request: Taken): Promise<Result> => {
    const body = request.body
    const op: Op | null =
      object(body) && (body.op === 'add' || body.op === 'remove') ? body.op : null
    const token = object(body) && typeof body.token === 'string' ? body.token : ''
    const scrub = (message: string): string =>
      token ? message.split(token).join('[the token]') : message
    try {
      if (!object(body) || body.v !== 1 || !op) throw new Error('The request could not be read.')
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      if (!text(name, 120)) throw new Error('Enter a server name of at most 120 characters.')
      const registry = options.registry()
      const named = registry.list().filter((c) => c.name === name)
      if (named.length > 1) throw new Error(ambiguous(named.length, name))
      if (op === 'remove') {
        const [existing] = named
        if (!existing) throw new Error(`No server named "${name}" in this Clave app.`)
        await registry.remove(existing.id)
        log(`[server-inbox] removed ${name}`)
        return { v: 1, ok: true, op, server: existing }
      }
      const url = normalizeServerUrl(body.url)
      if (!text(body.token, 8192))
        throw new Error('Enter a valid bearer token of at most 8192 characters.')
      const [existing] = named
      let server = await registry.save({
        ...(existing && { id: existing.id }),
        name,
        url,
        token: body.token
      })
      if (existing && !existing.enabled) server = registry.connect(existing.id)
      log(`[server-inbox] ${existing ? 'replaced' : 'added'} ${name}`)
      return { v: 1, ok: true, op, created: !existing, server }
    } catch (error) {
      const message = scrub(error instanceof Error ? error.message : 'The request failed.')
      log(`[server-inbox] refused a request: ${message}`)
      return { v: 1, ok: false, op, error: message }
    }
  }

  const drainOnce = async (): Promise<void> => {
    for (const request of take()) {
      const result = await handle(request)
      try {
        writeWhole(path.join(dir, `${request.id}.result.json`), JSON.stringify(result))
      } catch {
        log(`[server-inbox] could not write the result of a request`)
      }
      if (result.ok) options.changed()
    }
  }

  let stopped = false
  let running: Promise<void> | null = null
  let again = false
  const drain = (): Promise<void> => {
    if (running) {
      again = true
      return running
    }
    const run = (async () => {
      do {
        again = false
        try {
          await drainOnce()
        } catch {
          log('[server-inbox] could not read the inbox')
        }
      } while (again && !stopped)
    })()
    running = run.finally(() => {
      running = null
    })
    return running
  }

  void drain()
  let watcher: fs.FSWatcher | null = null
  try {
    watcher = fs.watch(dir, () => {
      if (!stopped) void drain()
    })
    watcher.on('error', () => log('[server-inbox] the watcher stopped'))
  } catch {
    log('[server-inbox] could not watch the inbox: requests wait for the next start')
  }

  return {
    stop() {
      if (stopped) return
      stopped = true
      watcher?.close()
      try {
        const owner = JSON.parse(fs.readFileSync(appFile, 'utf8')) as { pid?: unknown }
        if (owner?.pid === process.pid) fs.unlinkSync(appFile)
      } catch {
        // Gone already, or never ours.
      }
    },
    settled: () => running ?? Promise.resolve()
  }
}
