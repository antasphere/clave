import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import {
  acquireDaemonLease,
  beaconAnswers,
  daemonConfig,
  daemonIdentity,
  probeSaysLive,
  procStartTime
} from './daemon-config'
import { fileSecrets } from '../ports/secrets'
import { standalonePorts } from '../ports/standalone'

const dirs: string[] = []
/** No pid namespace to read (macOS, or a test that is not about it). */
const noNs = (): undefined => undefined
const directory = (): string => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'clave-vps-b-private-'))
  dirs.push(dir)
  return dir
}
afterEach(() => dirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })))

describe('daemon configuration and credential persistence', () => {
  it('keeps loopback default, binds explicitly, and rejects parent-coupled daemon mode', () => {
    expect(daemonConfig([])).toEqual({ daemon: false, host: '127.0.0.1' })
    expect(daemonConfig(['--daemon', '--host=100.64.0.2']).host).toBe('100.64.0.2')
    expect(daemonConfig(['--daemon', '--host', 'fd7a:115c:a1e0::2']).host).toContain('fd7a:')
    for (const args of [
      ['--daemon', '--parent', '42'],
      ['--daemon', '--token', 'private'],
      ['--daemon', '--host'],
      ['--daemon', '--host', '::'],
      ['--daemon', '--host', '0.0.0.0'],
      ['--host', '100.64.0.2']
    ])
      expect(() => daemonConfig(args)).toThrow()
  })

  it.each(['::0', '0:0:0:0:0:0:0:0', '0', '0.0', '0x0', '0000', '0.0.0.0.', '::ffff:0.0.0.0'])(
    'rejects the wildcard alias %s before daemon startup',
    (host) => {
      expect(() => daemonConfig(['--daemon', '--host', host])).toThrow('never a wildcard')
    }
  )

  it('persists the same identity/token, with owner-only permissions', () => {
    const dir = directory()
    const first = daemonIdentity(dir)
    expect(daemonIdentity(dir)).toEqual(first)
    expect(first.token.length).toBe(64)
    expect(fs.statSync(join(dir, 'daemon')).mode & 0o777).toBe(0o700)
    expect(fs.statSync(join(dir, 'daemon/identity.json')).mode & 0o777).toBe(0o600)
  })

  it('fails closed on corrupt, insecure or symlinked credential state', () => {
    const dir = directory()
    daemonIdentity(dir)
    const file = join(dir, 'daemon/identity.json')
    fs.chmodSync(file, 0o644)
    expect(() => daemonIdentity(dir)).toThrow()
    fs.chmodSync(file, 0o600)
    fs.writeFileSync(file, '{broken')
    expect(() => daemonIdentity(dir)).toThrow()
    fs.unlinkSync(file)
    const target = join(dir, 'elsewhere')
    fs.writeFileSync(target, '{}', { mode: 0o600 })
    fs.symlinkSync(target, file)
    expect(() => daemonIdentity(dir)).toThrow()
  })

  it('imports a private token file once and refuses silent credential changes', () => {
    const dir = directory()
    const file = join(dir, 'token')
    fs.writeFileSync(file, 'a'.repeat(64), { mode: 0o600 })
    expect(daemonIdentity(dir, file).token).toBe('a'.repeat(64))
    fs.writeFileSync(file, 'b'.repeat(64))
    expect(() => daemonIdentity(dir, file)).toThrow('differs')
  })
})

describe('Linux file secret port', () => {
  it('encrypts Unicode secrets durably, keeps key/value files private, and discards one handle', async () => {
    const dir = join(directory(), 'secrets')
    const port = fileSecrets({ directory: dir })
    expect(await port.available()).toBe(true)
    const plain = 'private-token-é\nwith-newline'
    const handle = await port.seal(plain)
    expect(handle).not.toContain(plain)
    expect(await fileSecrets({ directory: dir }).open(handle)).toBe(plain)
    for (const name of fs.readdirSync(dir)) {
      const file = join(dir, name)
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
      expect(fs.readFileSync(file).includes(Buffer.from(plain))).toBe(false)
    }
    expect(await port.open('keychain:foreign')).toBeUndefined()
    expect(await port.open('file:v1:../../outside')).toBeUndefined()
    await port.discard(handle)
    expect(await port.open(handle)).toBeUndefined()
  })

  it('rejects ciphertext swapping/tampering, exposed keys, and missing-key regeneration', async () => {
    const dir = join(directory(), 'secrets')
    const port = fileSecrets({ directory: dir })
    const first = await port.seal('first-token')
    const second = await port.seal('second-token')
    const file = (handle: string): string => join(dir, `${handle.slice('file:v1:'.length)}.secret`)
    fs.copyFileSync(file(first), file(second))
    expect(await port.open(second)).toBeUndefined()
    fs.chmodSync(join(dir, 'master.key'), 0o644)
    expect(await port.available()).toBe(false)
    expect(await port.open(first)).toBeUndefined()
    await expect(port.seal('secret')).rejects.toThrow()
    fs.unlinkSync(join(dir, 'master.key'))
    expect(await port.available()).toBe(false)
    await expect(port.seal('secret')).rejects.toThrow('missing')
  })

  it('selects encrypted file storage for Linux standalone settings', async () => {
    const dir = directory()
    const port = standalonePorts({ dataDir: dir, platform: 'linux' }).secrets
    const handle = await port.seal('linux-settings-token')
    expect(await standalonePorts({ dataDir: dir, platform: 'linux' }).secrets.open(handle)).toBe(
      'linux-settings-token'
    )
  })
})

it('allows one daemon writer and releases its lease on normal shutdown', () => {
  const dir = directory()
  const release = acquireDaemonLease(dir)
  expect(() => acquireDaemonLease(dir)).toThrow('already owns')
  release()
  const again = acquireDaemonLease(dir)
  again()
})

it('serializes stale reclamation before checking a dead owner', () => {
  const dir = directory()
  const daemon = join(dir, 'daemon')
  fs.mkdirSync(daemon, { mode: 0o700 })
  const stale = 2147483647
  fs.writeFileSync(join(daemon, 'process.json'), JSON.stringify({ pid: stale }), { mode: 0o600 })
  let nested = false
  const contenders: Array<() => void> = []
  let rejected: unknown
  const kill = vi.spyOn(process, 'kill').mockImplementation((pid) => {
    if (pid !== stale) return true
    if (!nested) {
      nested = true
      try {
        contenders.push(acquireDaemonLease(dir))
      } catch (error) {
        rejected = error
      }
    }
    throw Object.assign(new Error('No such process'), { code: 'ESRCH' })
  })
  let release: (() => void) | undefined
  try {
    release = acquireDaemonLease(dir)
    expect(contenders).toHaveLength(0)
    expect(rejected).toBeInstanceOf(Error)
    expect(JSON.parse(fs.readFileSync(join(daemon, 'process.json'), 'utf8')).pid).toBe(process.pid)
  } finally {
    release?.()
    contenders.forEach((release) => release())
    kill.mockRestore()
  }
})

it('does not let a previous release delete a newer claim from the same PID', () => {
  const dir = directory()
  const oldRelease = acquireDaemonLease(dir)
  oldRelease()
  const currentRelease = acquireDaemonLease(dir)
  try {
    oldRelease()
    expect(() => acquireDaemonLease(dir)).toThrow('already owns')
  } finally {
    currentRelease()
  }
})

it('recovers a dead acquisition claim without requiring shared guard removal', () => {
  const dir = directory()
  const release = acquireDaemonLease(dir)
  const lease = JSON.parse(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8'))
  release()
  const stale = join(
    dir,
    'daemon/process-claims',
    `${lease.bootId}_2147483647_11111111-1111-4111-8111-111111111111.claim`
  )
  fs.writeFileSync(stale, '', { mode: 0o600 })
  const guard = join(dir, 'daemon/process.guard')
  fs.writeFileSync(guard, JSON.stringify({ pid: 2147483647 }), { mode: 0o600 })
  const kill = vi.spyOn(process, 'kill').mockImplementation((pid) => {
    if (pid === 2147483647) throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    return true
  })
  try {
    const recovered = acquireDaemonLease(dir)
    expect(fs.existsSync(stale)).toBe(false)
    recovered()
  } finally {
    kill.mockRestore()
  }
})

it('rejects an active claim before a shared process lease has been published', () => {
  const dir = directory()
  const release = acquireDaemonLease(dir)
  fs.unlinkSync(join(dir, 'daemon/process.json'))
  try {
    expect(() => acquireDaemonLease(dir)).toThrow('already owns')
  } finally {
    release()
  }
})

it('does not confuse a claim from a previous boot with a reused live PID', () => {
  const dir = directory()
  const release = acquireDaemonLease(dir)
  release()
  const oldBoot = '00000000-0000-0000-0000-000000000000'
  const stale = join(
    dir,
    'daemon/process-claims',
    `${oldBoot}_${process.pid}_11111111-1111-4111-8111-111111111111.claim`
  )
  fs.writeFileSync(stale, '', { mode: 0o600 })
  fs.writeFileSync(
    join(dir, 'daemon/process.json'),
    JSON.stringify({ pid: process.pid, bootId: oldBoot }),
    { mode: 0o600 }
  )
  const recovered = acquireDaemonLease(dir)
  expect(fs.existsSync(stale)).toBe(false)
  recovered()
})

it('keeps live same-boot PID reuse conservative, regardless of claim UUID', () => {
  const dir = directory()
  const release = acquireDaemonLease(dir)
  const lease = JSON.parse(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8'))
  release()
  const stale = join(
    dir,
    'daemon/process-claims',
    `${lease.bootId}_${process.pid}_11111111-1111-4111-8111-111111111111.claim`
  )
  fs.writeFileSync(stale, '', { mode: 0o600 })
  expect(() => acquireDaemonLease(dir)).toThrow('already owns')
  expect(fs.existsSync(stale)).toBe(true)
})

it.each(['null', 'false', '{"pid":0}', '{"pid":1,"bootId":"invalid"}'])(
  'refuses corrupt process metadata %s without publishing a claim',
  (metadata) => {
    const dir = directory()
    const release = acquireDaemonLease(dir)
    release()
    fs.writeFileSync(join(dir, 'daemon/process.json'), metadata, { mode: 0o600 })
    expect(() => acquireDaemonLease(dir)).toThrow()
    expect(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8')).toBe(metadata)
    expect(fs.readdirSync(join(dir, 'daemon/process-claims'))).toHaveLength(0)
  }
)

it('refuses an uncertain live owner rather than treating EPERM as a dead process', () => {
  const dir = directory()
  const release = acquireDaemonLease(dir)
  const lease = JSON.parse(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8'))
  release()
  const claimed = join(
    dir,
    'daemon/process-claims',
    `${lease.bootId}_2147483647_11111111-1111-4111-8111-111111111111.claim`
  )
  fs.writeFileSync(claimed, '', { mode: 0o600 })
  const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('not permitted'), { code: 'EPERM' })
  })
  try {
    expect(() => acquireDaemonLease(dir)).toThrow('not permitted')
    expect(fs.existsSync(claimed)).toBe(true)
  } finally {
    kill.mockRestore()
  }
})

// PRDCT-6182: in a container the kernel's boot id is every container's, and
// pids count from 1 again, so a lease left by a killed container can name a
// pid some unrelated process holds in the next one. The start time of the
// process a claim or a lease names, from /proc/<pid>/stat, tells them apart.
describe('the start time a lease records', () => {
  /** A /proc/<pid>/stat line whose command name holds spaces and parentheses. */
  const stat = (pid: number, startTime: string): string =>
    `${pid} (node (a) b) S 1 ${pid} ${pid} 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 11 0 ${startTime} 1234567 890 18446744073709551615`
  /** A /proc that holds this process, started at `startTime`. */
  const proc =
    (startTime: string) =>
    (pid: number): string | undefined =>
      pid === process.pid ? stat(pid, startTime) : undefined
  const noProc = (): undefined => undefined
  const ATTEMPT = '11111111-1111-4111-8111-111111111111'
  /** A data folder released clean, then left as a killed daemon of this boot
   *  with this pid (the next container's own pid, here) would leave it. */
  function leftOver(content: { startTime?: string } | null): { dir: string; claim: string } {
    const dir = directory()
    const release = acquireDaemonLease(dir, { beacon: false, pidNamespace: noNs, procStat: noProc })
    const boot = JSON.parse(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8')).bootId
    release()
    const claim = join(dir, 'daemon/process-claims', `${boot}_${process.pid}_${ATTEMPT}.claim`)
    fs.writeFileSync(claim, content === null ? '' : JSON.stringify(content), { mode: 0o600 })
    fs.writeFileSync(
      join(dir, 'daemon/process.json'),
      JSON.stringify({ pid: process.pid, bootId: boot, claimId: ATTEMPT, ...content }),
      { mode: 0o600 }
    )
    return { dir, claim }
  }

  it('reads field 22 after the last parenthesis of the command name', () => {
    expect(procStartTime(stat(33, '98765'))).toBe('98765')
    expect(procStartTime('33 (node) S 1 2 3')).toBeUndefined()
    expect(procStartTime('no name at all')).toBeUndefined()
    expect(procStartTime(undefined)).toBeUndefined()
  })

  it('records the start time in the lease and the claim where /proc is readable', () => {
    const dir = directory()
    const release = acquireDaemonLease(dir, {
      beacon: false,
      pidNamespace: noNs,
      procStat: proc('4242')
    })
    try {
      const lease = JSON.parse(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8'))
      expect(lease).toMatchObject({ pid: process.pid, startTime: '4242' })
      const [claim] = fs.readdirSync(join(dir, 'daemon/process-claims'))
      expect(
        JSON.parse(fs.readFileSync(join(dir, 'daemon/process-claims', claim), 'utf8'))
      ).toEqual({ startTime: '4242' })
    } finally {
      release()
    }
  })

  it('records none where /proc is not readable (macOS)', () => {
    const dir = directory()
    const release = acquireDaemonLease(dir, { beacon: false, pidNamespace: noNs, procStat: noProc })
    try {
      const lease = JSON.parse(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8'))
      expect(lease).not.toHaveProperty('startTime')
      const [claim] = fs.readdirSync(join(dir, 'daemon/process-claims'))
      expect(fs.readFileSync(join(dir, 'daemon/process-claims', claim), 'utf8')).toBe('')
    } finally {
      release()
    }
  })

  it('takes a recycled pid with another start time for a dead owner, and starts', () => {
    const { dir, claim } = leftOver({ startTime: '111' })
    const release = acquireDaemonLease(dir, {
      beacon: false,
      pidNamespace: noNs,
      procStat: proc('222')
    })
    try {
      expect(fs.existsSync(claim)).toBe(false)
      const lease = JSON.parse(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8'))
      expect(lease).toMatchObject({ pid: process.pid, startTime: '222' })
    } finally {
      release()
    }
  })

  it('takes the lease alone for a dead owner too, with no claim left over', () => {
    const { dir, claim } = leftOver({ startTime: '111' })
    fs.unlinkSync(claim)
    acquireDaemonLease(dir, { beacon: false, pidNamespace: noNs, procStat: proc('222') })()
  })

  it('refuses when the pid still runs the process that recorded it', () => {
    const { dir, claim } = leftOver({ startTime: '222' })
    expect(() =>
      acquireDaemonLease(dir, { beacon: false, pidNamespace: noNs, procStat: proc('222') })
    ).toThrow('already owns')
    expect(fs.existsSync(claim)).toBe(true)
    fs.unlinkSync(claim)
    expect(() =>
      acquireDaemonLease(dir, { beacon: false, pidNamespace: noNs, procStat: proc('222') })
    ).toThrow('already owns')
  })

  it('judges as before where /proc is not readable: a live pid owns', () => {
    const { dir, claim } = leftOver({ startTime: '111' })
    expect(() =>
      acquireDaemonLease(dir, { beacon: false, pidNamespace: noNs, procStat: noProc })
    ).toThrow('already owns')
    fs.unlinkSync(claim)
    expect(() =>
      acquireDaemonLease(dir, { beacon: false, pidNamespace: noNs, procStat: noProc })
    ).toThrow('already owns')
  })

  it('judges a lease and a claim an older release wrote, with no start time, as before', () => {
    const { dir, claim } = leftOver(null)
    expect(() =>
      acquireDaemonLease(dir, { beacon: false, pidNamespace: noNs, procStat: proc('222') })
    ).toThrow('already owns')
    expect(fs.existsSync(claim)).toBe(true)
    fs.unlinkSync(claim)
    expect(() =>
      acquireDaemonLease(dir, { beacon: false, pidNamespace: noNs, procStat: proc('222') })
    ).toThrow('already owns')
  })

  it('still takes a dead pid for dead, whatever it recorded', () => {
    const { dir } = leftOver({ startTime: '222' })
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    })
    try {
      acquireDaemonLease(dir, { beacon: false, pidNamespace: noNs, procStat: proc('222') })()
    } finally {
      kill.mockRestore()
    }
  })

  it.each(['{"pid":1,"startTime":12}', '{"pid":1,"startTime":"soon"}'])(
    'refuses a lease whose start time is not one: %s',
    (metadata) => {
      const dir = directory()
      acquireDaemonLease(dir, { beacon: false, pidNamespace: noNs, procStat: noProc })()
      fs.writeFileSync(join(dir, 'daemon/process.json'), metadata, { mode: 0o600 })
      expect(() =>
        acquireDaemonLease(dir, { beacon: false, pidNamespace: noNs, procStat: noProc })
      ).toThrow('Invalid daemon process lease')
    }
  )
})

// PRDCT-6182, verifier round 5: two containers on one volume share the
// kernel, so the second must see the first alive whatever its pid namespace.
// The beacon is a Unix socket the kernel closes when its owner dies: these
// tests bind real ones, in a folder short enough for a socket path.
describe('the beacon a lease listens on', () => {
  const short = (): string => {
    const dir = fs.mkdtempSync('/tmp/clv-b-')
    dirs.push(dir)
    return dir
  }
  const stat = (pid: number, startTime: string): string =>
    `${pid} (node) S 1 ${pid} ${pid} 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 11 0 ${startTime} 1 2 3`
  /** Every pid answers with this start time: what a process in another pid
   *  namespace sees when it reads the pid the owner recorded. */
  const everyPid =
    (startTime: string) =>
    (pid: number): string =>
      stat(pid, startTime)
  const ATTEMPT = '22222222-2222-4222-8222-222222222222'
  const children: ChildProcess[] = []
  afterEach(() => children.splice(0).forEach((child) => child.kill('SIGKILL')))

  /** A process that listens on `file` until it is killed: another
   *  container's daemon, as this one sees its beacon. */
  async function listener(file: string): Promise<ChildProcess> {
    const child = spawn(
      process.execPath,
      [
        '-e',
        "require('node:net').createServer(()=>{}).listen(process.argv[1], () => console.log('up'))",
        file
      ],
      { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
    )
    children.push(child)
    await once(child.stdout!, 'data')
    return child
  }
  /** The data folder as a daemon of this boot with this pid, in another pid
   *  namespace, leaves it: its claim and lease name a beacon. */
  function ownedElsewhere(dir: string): { claim: string; beacon: string } {
    const done = acquireDaemonLease(dir, {
      beacon: false,
      pidNamespace: noNs,
      procStat: () => undefined
    })
    const boot = JSON.parse(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8')).bootId
    done()
    const record = { startTime: '111', beacon: true }
    const claim = join(dir, 'daemon/process-claims', `${boot}_${process.pid}_${ATTEMPT}.claim`)
    fs.writeFileSync(claim, JSON.stringify(record), { mode: 0o600 })
    fs.writeFileSync(
      join(dir, 'daemon/process.json'),
      JSON.stringify({ pid: process.pid, bootId: boot, claimId: ATTEMPT, ...record }),
      { mode: 0o600 }
    )
    return { claim, beacon: join(dir, 'daemon/beacons', `${ATTEMPT}.sock`) }
  }

  it('listens while the lease is held, records it, and closes it on release', () => {
    const dir = short()
    const release = acquireDaemonLease(dir, { pidNamespace: noNs, procStat: everyPid('500') })
    const lease = JSON.parse(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8'))
    expect(lease).toMatchObject({ pid: process.pid, startTime: '500', beacon: true })
    const beacon = join(dir, 'daemon/beacons', `${lease.claimId}.sock`)
    const [claim] = fs.readdirSync(join(dir, 'daemon/process-claims'))
    expect(JSON.parse(fs.readFileSync(join(dir, 'daemon/process-claims', claim), 'utf8'))).toEqual({
      startTime: '500',
      beacon: true
    })
    const beacons = join(dir, 'daemon/beacons')
    expect(beaconAnswers(beacons, `${lease.claimId}.sock`)).toBe(true)
    release()
    expect(fs.existsSync(beacon)).toBe(false)
    expect(beaconAnswers(beacons, `${lease.claimId}.sock`)).toBe(false)
  })

  it("refuses a second daemon while the first one's beacon answers, though its pid reads as another process", () => {
    const dir = short()
    const release = acquireDaemonLease(dir, { pidNamespace: noNs, procStat: everyPid('500') })
    try {
      expect(() =>
        acquireDaemonLease(dir, { pidNamespace: noNs, procStat: everyPid('999') })
      ).toThrow('Another daemon already owns or is claiming this data directory')
    } finally {
      release()
    }
  })

  it('refuses beside a live owner in another pid namespace, its claim or its lease alone', async () => {
    const dir = short()
    const { claim, beacon } = ownedElsewhere(dir)
    const owner = await listener(beacon)
    expect(() =>
      acquireDaemonLease(dir, { pidNamespace: noNs, procStat: everyPid('222') })
    ).toThrow('already owns')
    expect(fs.existsSync(claim)).toBe(true)
    fs.unlinkSync(claim)
    expect(() =>
      acquireDaemonLease(dir, { pidNamespace: noNs, procStat: everyPid('222') })
    ).toThrow('already owns')
    owner.kill('SIGKILL')
  })

  it('starts at once after its owner was killed: the kernel closed the beacon', async () => {
    const dir = short()
    const { claim, beacon } = ownedElsewhere(dir)
    const owner = await listener(beacon)
    owner.kill('SIGKILL')
    await once(owner, 'exit')
    // The socket file stays; nothing listens on it any more.
    expect(fs.existsSync(beacon)).toBe(true)
    const release = acquireDaemonLease(dir, { pidNamespace: noNs, procStat: everyPid('222') })
    try {
      expect(fs.existsSync(claim)).toBe(false)
      expect(fs.existsSync(beacon)).toBe(false)
    } finally {
      release()
    }
  })

  it('takes an owner whose beacon is gone for dead, whatever its pid', () => {
    const dir = short()
    const { claim } = ownedElsewhere(dir)
    acquireDaemonLease(dir, { pidNamespace: noNs, procStat: everyPid('111') })()
    expect(fs.existsSync(claim)).toBe(false)
  })

  it('binds its beacon whatever the depth of the data folder, by a short name', () => {
    const dir = join(short(), 'x'.repeat(120))
    fs.mkdirSync(dir)
    const release = acquireDaemonLease(dir, { pidNamespace: noNs, procStat: everyPid('500') })
    try {
      const lease = JSON.parse(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8'))
      expect(lease).toMatchObject({ beacon: true })
      expect(
        Buffer.byteLength(join(dir, 'daemon/beacons', `${lease.claimId}.sock`))
      ).toBeGreaterThan(110)
      // A second daemon, whose pid reads as another process, is refused all the same.
      expect(() =>
        acquireDaemonLease(dir, { pidNamespace: noNs, procStat: everyPid('999') })
      ).toThrow('already owns')
      // And it leaves no beacon of its own behind.
      expect(fs.readdirSync(join(dir, 'daemon/beacons'))).toEqual([`${lease.claimId}.sock`])
    } finally {
      release()
    }
  })

  it('records its own pid namespace in its claim and its lease', () => {
    const dir = short()
    const release = acquireDaemonLease(dir, {
      pidNamespace: () => 'pid:[4026539999]',
      procStat: everyPid('500')
    })
    try {
      const lease = JSON.parse(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8'))
      expect(lease).toMatchObject({ pidns: 'pid:[4026539999]' })
      const [claim] = fs.readdirSync(join(dir, 'daemon/process-claims'))
      expect(
        JSON.parse(fs.readFileSync(join(dir, 'daemon/process-claims', claim), 'utf8'))
      ).toMatchObject({ pidns: 'pid:[4026539999]' })
    } finally {
      release()
    }
  })

  it('starts from a working directory that was deleted, its beacon bound by the full path', () => {
    const dir = short()
    const here = process.cwd()
    // The deleted folder is a child of a fresh folder of its own, never a
    // direct child of the temp folder: on macOS, naming a deleted working
    // directory scans its parent, and a temp folder can hold so many entries
    // that the call never returns.
    const parent = fs.mkdtempSync('/tmp/clv-gone-')
    const gone = join(parent, 'gone')
    fs.mkdirSync(gone)
    process.chdir(gone)
    fs.rmSync(gone, { recursive: true, force: true })
    try {
      const release = acquireDaemonLease(dir, { pidNamespace: noNs, procStat: everyPid('500') })
      const lease = JSON.parse(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8'))
      expect(lease).toMatchObject({ beacon: true })
      release()
    } finally {
      process.chdir(here)
      fs.rmSync(parent, { recursive: true, force: true })
    }
  })

  it('records no beacon it cannot reach itself, and says so loudly', () => {
    const dir = short()
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const release = acquireDaemonLease(dir, {
        pidNamespace: noNs,
        procStat: everyPid('500'),
        probe: () => false
      })
      const lease = JSON.parse(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8'))
      expect(lease).not.toHaveProperty('beacon')
      expect(fs.readdirSync(join(dir, 'daemon/beacons'))).toEqual([])
      expect(said.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
        'no beacon could be made'
      )
      release()
    } finally {
      said.mockRestore()
    }
  })

  it('refuses beside an owner of another pid namespace that has no beacon, naming what to remove', () => {
    const dir = short()
    const done = acquireDaemonLease(dir, {
      beacon: false,
      pidNamespace: noNs,
      procStat: () => undefined
    })
    const boot = JSON.parse(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8')).bootId
    done()
    const record = { startTime: '111', pidns: 'pid:[4026531111]' }
    const claim = join(dir, 'daemon/process-claims', `${boot}_${process.pid}_${ATTEMPT}.claim`)
    fs.writeFileSync(claim, JSON.stringify(record), { mode: 0o600 })
    fs.writeFileSync(
      join(dir, 'daemon/process.json'),
      JSON.stringify({ pid: process.pid, bootId: boot, claimId: ATTEMPT, ...record }),
      { mode: 0o600 }
    )
    const elsewhere = { pidNamespace: () => 'pid:[4026532222]', procStat: everyPid('222') }
    const sentence =
      /another container may own this data directory.*remove daemon\/process\.json and daemon\/process-claims\//
    expect(() => acquireDaemonLease(dir, elsewhere)).toThrow(sentence)
    expect(fs.existsSync(claim)).toBe(true)
    fs.unlinkSync(claim)
    expect(() => acquireDaemonLease(dir, elsewhere)).toThrow(sentence)
    // In the owner's own namespace, the pid and its start time judge, as before.
    acquireDaemonLease(dir, {
      pidNamespace: () => 'pid:[4026531111]',
      procStat: everyPid('222'),
      beacon: false
    })()
  })

  it('reads a probe that could not tell as a live owner, and only a refused one as dead', () => {
    expect(probeSaysLive(0)).toBe(true)
    expect(probeSaysLive(1)).toBe(false)
    expect(probeSaysLive(2)).toBe(true)
    // A probe killed by its timeout has no exit status.
    expect(probeSaysLive(null)).toBe(true)
  })

  it.each([
    '{"pid":1,"pidns":"pid:[x]"}',
    '{"pid":1,"pidns":4026531836}',
    '{"pid":1,"beacon":"yes","claimId":"22222222-2222-4222-8222-222222222222"}',
    '{"pid":1,"beacon":true}',
    '{"pid":1,"beacon":true,"claimId":"../x"}'
  ])('refuses a lease whose beacon is not one: %s', (metadata) => {
    const dir = short()
    acquireDaemonLease(dir, { pidNamespace: noNs, procStat: () => undefined })()
    fs.writeFileSync(join(dir, 'daemon/process.json'), metadata, { mode: 0o600 })
    expect(() =>
      acquireDaemonLease(dir, { pidNamespace: noNs, procStat: () => undefined })
    ).toThrow('Invalid daemon process lease')
  })

  it('reads a numeric start time in a claim as none: judged by its live pid', () => {
    const dir = short()
    const done = acquireDaemonLease(dir, {
      beacon: false,
      pidNamespace: noNs,
      procStat: () => undefined
    })
    const boot = JSON.parse(fs.readFileSync(join(dir, 'daemon/process.json'), 'utf8')).bootId
    done()
    fs.writeFileSync(
      join(dir, 'daemon/process-claims', `${boot}_${process.pid}_${ATTEMPT}.claim`),
      '{"startTime":111}',
      { mode: 0o600 }
    )
    expect(() =>
      acquireDaemonLease(dir, { beacon: false, pidNamespace: noNs, procStat: everyPid('222') })
    ).toThrow('already owns')
  })
})
