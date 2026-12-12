import { randomBytes, randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { normalizeListenHost } from '../../../packages/server/src/listen-host'
import {
  existsSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  unlinkSync
} from 'node:fs'
import { createServer, type Server } from 'node:net'
import { execFileSync } from 'node:child_process'
import { privateDirectory, createPrivateFile, readPrivateFile } from '../ports/private-files'

export interface DaemonConfig {
  daemon: boolean
  host: string
}

/** Legacy app children retain their handshake and parent watchdog. */
export function daemonConfig(argv: readonly string[]): DaemonConfig {
  const daemon = argv.includes('--daemon')
  const value = (name: string): string | undefined => {
    const index = argv.indexOf(`--${name}`)
    if (index !== -1) {
      const next = argv[index + 1]
      if (!next || next.startsWith('--')) throw new Error(`--${name} needs a value`)
      return next
    }
    return argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
  }
  if (daemon && value('parent') !== undefined) throw new Error('--daemon cannot use --parent')
  if (daemon && value('token') !== undefined)
    throw new Error('Use --token-file for a daemon credential')
  const host = normalizeListenHost(value('host') ?? '127.0.0.1')
  if (!daemon && host !== '127.0.0.1') throw new Error('--host requires --daemon')
  return { daemon, host }
}

export interface DaemonIdentity {
  serverId: string
  token: string
}

/** Missing state is initialized once. Corrupt/insecure existing state fails closed. */
export function daemonIdentity(dataDir: string, tokenFile?: string): DaemonIdentity {
  privateDirectory(resolve(dataDir))
  const directory = join(resolve(dataDir), 'daemon')
  privateDirectory(directory)
  const file = join(directory, 'identity.json')
  const supplied = tokenFile ? readPrivateFile(tokenFile).toString('utf8').trim() : undefined
  if (supplied !== undefined && !/^[\x21-\x7e]{32,4096}$/.test(supplied)) {
    throw new Error('The daemon token file must hold 32..4096 printable non-space characters')
  }
  let state: unknown
  try {
    state = JSON.parse(readPrivateFile(file).toString('utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new Error('Cannot read private daemon identity')
    state = { serverId: randomUUID(), token: supplied ?? randomBytes(32).toString('hex') }
    createPrivateFile(file, JSON.stringify(state))
  }
  const identity = state as Partial<DaemonIdentity> | null
  if (
    !identity ||
    typeof identity.serverId !== 'string' ||
    !/^[0-9a-f-]{36}$/.test(identity.serverId) ||
    typeof identity.token !== 'string' ||
    !/^[\x21-\x7e]{32,4096}$/.test(identity.token)
  ) {
    throw new Error('Invalid private daemon identity')
  }
  if (supplied !== undefined && identity.token !== supplied) {
    throw new Error('The supplied token differs from the saved daemon credential')
  }
  return { serverId: identity.serverId, token: identity.token }
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const CLAIM_NAME = new RegExp(`^(${UUID})_([1-9][0-9]*)_(${UUID})\\.claim$`)
let bootId: string | undefined

/** Kernel boot identity must be stable even when the wall clock changes. */
function daemonBootId(): string {
  if (bootId) return bootId
  const value = (
    process.platform === 'linux'
      ? readFileSync('/proc/sys/kernel/random/boot_id', 'utf8')
      : process.platform === 'darwin'
        ? execFileSync('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], {
            encoding: 'utf8',
            timeout: 5000
          })
        : ''
  )
    .trim()
    .toLowerCase()
  if (!new RegExp(`^${UUID}$`).test(value))
    throw new Error('A kernel boot identifier is required for daemon ownership')
  bootId = value
  return value
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}

export interface DaemonLeaseOptions {
  /** The text of `/proc/<pid>/stat`, undefined where it cannot be read (no
   *  `/proc` on macOS, a process gone). Tests inject one. */
  readonly procStat?: (pid: number) => string | undefined
  /** Whether this daemon listens on a beacon in the data folder (default
   *  true). Tests of the start time alone turn it off. */
  readonly beacon?: boolean
  /** Whether the beacon named `name` in `dir` answers (tests inject one). */
  readonly probe?: (dir: string, name: string) => boolean
  /** This process's pid namespace, `pid:[<inode>]`, undefined where it
   *  cannot be read (no `/proc`). Tests inject one. */
  readonly pidNamespace?: () => string | undefined
}

const PID_NAMESPACE = /^pid:\[[0-9]{1,20}\]$/

function readPidNamespace(): string | undefined {
  try {
    const value = readlinkSync('/proc/self/ns/pid')
    return PID_NAMESPACE.test(value) ? value : undefined
  } catch {
    return undefined
  }
}

/** The longest path a Unix socket takes: 104 bytes on macOS, 108 on Linux,
 *  the final NUL included. */
const MAX_SOCKET_PATH = 103

/**
 * The beacon (PRDCT-6182): a Unix socket the daemon listens on, in the data
 * folder, for as long as it runs. The kernel closes it the instant the
 * process dies, however it dies, and every process that sees the folder can
 * connect to it, whatever its pid namespace: two containers sharing a volume
 * share the host's kernel. So a beacon that answers is a live owner, and one
 * that refuses is a dead one, with no pid to judge and no time to wait out.
 *
 * Bound by its short name from inside its folder, so a data folder of any
 * depth gets one (a socket's whole path is limited to about 100 bytes, its
 * name relative to the working directory is not). `listen` on a path binds
 * before it returns, and the working directory is put back at once:
 * nothing else runs in between. Unref'd, so it never keeps the process
 * alive. Undefined when the bind did not happen.
 */
function bindBeacon(dir: string, name: string): Server | undefined {
  const server = createServer((socket) => socket.destroy())
  server.on('error', () => undefined)
  // A daemon started from a folder since deleted (or one it can no longer
  // enter) has no working directory to come back to: it binds by the full
  // path then, where that fits a socket, else makes no beacon.
  let cwd: string | undefined
  try {
    cwd = process.cwd()
  } catch {
    cwd = undefined
  }
  const full = join(dir, name)
  if (cwd === undefined && Buffer.byteLength(full) > MAX_SOCKET_PATH) return undefined
  try {
    if (cwd === undefined) server.listen(full)
    else {
      process.chdir(dir)
      server.listen(name)
    }
  } catch {
    server.close()
    return undefined
  } finally {
    if (cwd !== undefined)
      try {
        process.chdir(cwd)
      } catch {
        process.chdir('/')
      }
  }
  server.unref()
  if (existsSync(join(dir, name))) return server
  server.close()
  return undefined
}

/** Connects to a beacon from a child process, synchronously: the owner's
 *  kernel accepts the connection into its backlog even while its own event
 *  loop is busy. Exit 0 connected, 1 refused or missing, 2 anything else. */
const PROBE = `const s=require('node:net').connect(process.argv[1]);s.on('connect',()=>process.exit(0));s.on('error',(e)=>process.exit(e.code==='ECONNREFUSED'||e.code==='ENOENT'?1:2));setTimeout(()=>process.exit(2),3000)`

/** What a probe's exit says: only a refused or missing beacon (1) is a
 *  dead owner; a probe that could not tell (2, a timeout, a crash) counts as
 *  a live one. */
export function probeSaysLive(status: number | null | undefined): boolean {
  return status !== 1
}

/** Whether the beacon `name` in `dir` answers, the probe run from inside
 *  that folder so the name is short at any depth. */
export function beaconAnswers(dir: string, name: string): boolean {
  try {
    execFileSync(process.execPath, ['-e', PROBE, name], {
      cwd: dir,
      stdio: 'ignore',
      timeout: 5000,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    })
    return true
  } catch (error) {
    return probeSaysLive((error as { status?: number | null }).status)
  }
}

function readProcStat(pid: number): string | undefined {
  try {
    return readFileSync(`/proc/${pid}/stat`, 'utf8')
  } catch {
    return undefined
  }
}

const START_TIME = /^[0-9]{1,20}$/

/** When a process started, in clock ticks since boot: field 22 of
 *  `/proc/<pid>/stat`, `starttime`. The fields are read after the last `)`,
 *  as the command name before it may hold spaces and parentheses. */
export function procStartTime(stat: string | undefined): string | undefined {
  if (stat === undefined) return undefined
  const end = stat.lastIndexOf(')')
  if (end < 0) return undefined
  // The first field after the name is field 3, the state.
  const value = stat
    .slice(end + 1)
    .trim()
    .split(/\s+/)[22 - 3]
  return value !== undefined && START_TIME.test(value) ? value : undefined
}

interface Recorded {
  readonly startTime?: string
  /** The owner listens on its beacon. */
  readonly beacon?: boolean
  /** The owner's pid namespace. */
  readonly pidns?: string
}

/** What a claim file records: nothing for one an older release wrote empty,
 *  or one a killed writer left unfinished. */
function claimRecord(file: string): Recorded {
  try {
    const value = JSON.parse(readPrivateFile(file).toString('utf8')) as {
      startTime?: unknown
      beacon?: unknown
      pidns?: unknown
    }
    return {
      ...(typeof value?.startTime === 'string' &&
        START_TIME.test(value.startTime) && { startTime: value.startTime }),
      ...(value?.beacon === true && { beacon: true }),
      ...(typeof value?.pidns === 'string' &&
        PID_NAMESPACE.test(value.pidns) && { pidns: value.pidns })
    }
  } catch {
    return {}
  }
}

function removeMissingOk(file: string): void {
  try {
    unlinkSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/** Publish before scanning and retain the immutable claim until release completes.
 *  If two transactions overlap, at least the later publisher sees the earlier
 *  live claim and aborts. Dead claims have unique names and can never be reused.
 *
 *  A claim or lease of this boot is alive while its pid is, and, where
 *  `/proc/<pid>/stat` is readable on both sides, while that pid's process is
 *  the one it recorded (PRDCT-6182): containers on one host share the kernel's
 *  boot id and count their pids from 1 again, so a pid a killed container
 *  recorded can name an unrelated process of the next one.
 *
 *  An owner that recorded a beacon is judged by it alone, in every pid
 *  namespace: alive while it answers. That is what keeps a second container
 *  on the same volume from starting beside a live one. An owner of another
 *  pid namespace with no beacon cannot be judged from here at all: the start
 *  is refused with what to do, never two daemons on one folder. */
export function acquireDaemonLease(dataDir: string, options: DaemonLeaseOptions = {}): () => void {
  const procStat = options.procStat ?? readProcStat
  const probe = options.probe ?? beaconAnswers
  const ownNamespace = (options.pidNamespace ?? readPidNamespace)()
  const directory = join(resolve(dataDir), 'daemon')
  privateDirectory(directory)
  const claims = join(directory, 'process-claims')
  privateDirectory(claims)
  const beacons = join(directory, 'beacons')
  privateDirectory(beacons)
  const beaconName = (id: string): string => `${id}.sock`
  const beaconOf = (id: string): string => join(beacons, beaconName(id))
  /** Whether the process that recorded `record` still runs: its beacon when
   *  it has one; otherwise its pid, and, where `/proc/<pid>/stat` is readable
   *  and it recorded one, its start time. Without either (an older release,
   *  macOS), a live pid owns, as before. */
  const owner = (pid: number, id: string, record: Recorded): boolean => {
    if (record.beacon) return probe(beacons, beaconName(id))
    if (record.pidns !== undefined && ownNamespace !== undefined && record.pidns !== ownNamespace)
      throw new Error(
        `A daemon of another container may own this data directory, and it has no beacon this one can check (${beacons}). Stop it; if none runs, remove daemon/process.json and daemon/process-claims/ (never daemon/identity.json), then start again.`
      )
    if (!alive(pid)) return false
    if (record.startTime === undefined) return true
    const now = procStartTime(procStat(pid))
    return now === undefined || now === record.startTime
  }
  const boot = daemonBootId()
  const ownStart = procStartTime(procStat(process.pid))
  const claimId = randomUUID()
  const claim = join(claims, `${boot}_${process.pid}_${claimId}.claim`)
  const pending = join(directory, `${claimId}.pending`)
  const file = join(directory, 'process.json')
  let beacon = options.beacon === false ? undefined : bindBeacon(beacons, beaconName(claimId))
  // A beacon this process cannot reach itself (a folder that holds socket
  // files but carries no connection) would read as a dead owner to the next
  // one: it is not recorded.
  if (beacon && !probe(beacons, beaconName(claimId))) {
    beacon.close()
    removeMissingOk(beaconOf(claimId))
    beacon = undefined
  }
  if (!beacon && options.beacon !== false)
    console.error(
      `clave-server: warning: no beacon could be made in ${beacons}. A second daemon in another container on this data folder is refused only while this one's pid namespace can be read, and two hosts sharing this folder are not told apart. Keep one running server per data folder.`
    )
  const own: Recorded = {
    ...(ownStart !== undefined && { startTime: ownStart }),
    ...(beacon && { beacon: true }),
    ...(ownNamespace !== undefined && { pidns: ownNamespace })
  }
  const live = beacon
  const closeBeacon = (): void => {
    live?.close()
    if (live) removeMissingOk(beaconOf(claimId))
  }
  // The filename contains the liveness information, even if killed before
  // close/write; the content adds the start time and the beacon, where there are.
  try {
    createPrivateFile(claim, Object.keys(own).length === 0 ? '' : JSON.stringify(own))
  } catch (error) {
    closeBeacon()
    throw error
  }
  try {
    for (const name of readdirSync(claims)) {
      const other = join(claims, name)
      if (other === claim) continue
      const match = CLAIM_NAME.exec(name)
      if (!match || !Number.isSafeInteger(Number(match[2])))
        throw new Error('Invalid daemon ownership claim')
      if (match[1] === boot && owner(Number(match[2]), match[3], claimRecord(other)))
        throw new Error('Another daemon already owns or is claiming this data directory')
      // Never unlink a shared guard pathname: this exact attempt can never be revived.
      removeMissingOk(other)
      removeMissingOk(join(directory, `${match[3]}.pending`))
      removeMissingOk(beaconOf(match[3]))
    }
    let previous:
      | {
          pid?: number
          bootId?: string
          startTime?: unknown
          claimId?: unknown
          beacon?: unknown
          pidns?: unknown
        }
      | undefined
    try {
      previous = JSON.parse(readPrivateFile(file).toString('utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (previous !== undefined) {
      if (
        !previous ||
        !previous.pid ||
        !Number.isSafeInteger(previous.pid) ||
        previous.pid < 1 ||
        (previous.bootId !== undefined && !new RegExp(`^${UUID}$`).test(previous.bootId)) ||
        (previous.startTime !== undefined &&
          (typeof previous.startTime !== 'string' || !START_TIME.test(previous.startTime))) ||
        (previous.beacon !== undefined &&
          (previous.beacon !== true ||
            typeof previous.claimId !== 'string' ||
            !new RegExp(`^${UUID}$`).test(previous.claimId))) ||
        (previous.pidns !== undefined &&
          (typeof previous.pidns !== 'string' || !PID_NAMESPACE.test(previous.pidns)))
      )
        throw new Error('Invalid daemon process lease')
      const recorded: Recorded = {
        ...(typeof previous.startTime === 'string' && { startTime: previous.startTime }),
        ...(previous.beacon === true && { beacon: true }),
        ...(typeof previous.pidns === 'string' && { pidns: previous.pidns })
      }
      // Legacy PID-only leases stay conservative when a PID was reused.
      if (
        (previous.bootId === undefined || previous.bootId === boot) &&
        owner(previous.pid, String(previous.claimId), recorded)
      )
        throw new Error('Another daemon already owns this data directory')
    }
    createPrivateFile(
      pending,
      JSON.stringify({
        pid: process.pid,
        claimId,
        bootId: boot,
        ...own
      })
    )
    // A killed writer can leave a partial pending file, never partial published JSON.
    renameSync(pending, file)
  } catch (error) {
    removeMissingOk(claim)
    removeMissingOk(pending)
    closeBeacon()
    throw error
  }
  let released = false
  return () => {
    if (released) return
    try {
      let current: { pid?: number; claimId?: string } | undefined
      try {
        current = JSON.parse(readPrivateFile(file).toString('utf8'))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      if (current?.pid === process.pid && current.claimId === claimId) removeMissingOk(file)
      // Keep the live claim throughout all shared state changes, including release.
      removeMissingOk(claim)
      closeBeacon()
      released = true
    } catch {
      /* Retain the claim on cleanup failure. It becomes reclaimable on process exit. */
    }
  }
}
