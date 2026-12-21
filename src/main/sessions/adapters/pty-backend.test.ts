import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { installSettingsPorts, resetSettingsPorts } from '../../ports/registry'
import {
  installTerminalPorts,
  resetTerminalPorts,
  resourcesDirOfEntry
} from '../../ports/terminals'
import { fileStorage } from '../../ports/storage'
import type { TerminalPort, TerminalProcess, TerminalSpawn } from '../../ports/terminal'
import { electronTestPorts, tempDataDir } from '../../ports/testing'
import {
  PtyBackend,
  SESSION_RECORDS_FOLDER,
  sessionRecordsDir,
  type SessionRecord
} from './pty-backend'
import { lineageOf } from '../lineage'
import { OPENCODE_MADE_ID_RE } from '../../opencode-session-id'

/**
 * The terminal backend over its ports: a fake process behind the terminal
 * port, a temp directory behind the storage port, a recording MCP config
 * port. What is proven here is silent if wrong in the app: a record that
 * lands in the wrong folder is a tab that never comes back, a spawn whose
 * arguments lose the MCP config is an agent with no tools, a kill that keeps
 * the record is a ghost offered at every launch.
 */
interface FakeProcess extends TerminalProcess {
  spec: TerminalSpawn
  written: string[]
  sizes: [number, number][]
  killed: boolean
  emitData(data: string): void
  emitExit(code: number): void
}

function fakeTerminals(): TerminalPort & { processes: FakeProcess[] } {
  const processes: FakeProcess[] = []
  return {
    processes,
    spawn(spec) {
      const data = new Set<(d: string) => void>()
      const exit = new Set<(e: { exitCode: number }) => void>()
      const process: FakeProcess = {
        spec,
        pid: 1000 + processes.length,
        written: [],
        sizes: [],
        killed: false,
        write: (d) => process.written.push(d),
        resize: (c, r) => process.sizes.push([c, r]),
        kill: () => {
          process.killed = true
          process.emitExit(-1)
        },
        onData: (l) => {
          data.add(l)
          return () => data.delete(l)
        },
        onExit: (l) => {
          exit.add(l)
          return () => exit.delete(l)
        },
        emitData: (d) => data.forEach((l) => l(d)),
        emitExit: (code) => exit.forEach((l) => l({ exitCode: code }))
      }
      processes.push(process)
      return process
    }
  }
}

// The backend reads the login shell's environment once, through the user's
// shell: a plain sh answers in milliseconds, the person's own may take
// seconds (a Nushell profile does), and this suite is about the ports.
process.env.SHELL = '/bin/sh'

let dir: string
let terminals: ReturnType<typeof fakeTerminals>
let mcpConfig: { write: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }
let backend: PtyBackend
const cwd = fs.realpathSync(tempDataDir('clave-pty-cwd-'))

const recordFile = (key: string): string => path.join(dir, SESSION_RECORDS_FOLDER, `${key}.json`)
const readRecord = (key: string): SessionRecord =>
  JSON.parse(fs.readFileSync(recordFile(key), 'utf-8')) as SessionRecord

beforeEach(() => {
  dir = tempDataDir()
  installSettingsPorts(electronTestPorts(dir))
  terminals = fakeTerminals()
  mcpConfig = {
    write: vi.fn((id: string) => path.join(dir, 'mcp-configs', `${id}.json`)),
    remove: vi.fn()
  }
  installTerminalPorts({ storage: fileStorage(dir), terminals, mcpConfig })
  backend = new PtyBackend()
})
afterEach(() => {
  resetTerminalPorts()
  resetSettingsPorts()
})

describe('a plain terminal', () => {
  it('is planned with a record under the data directory and started through the terminal port at the real size', () => {
    const session = backend.spawn(cwd, { claudeMode: false, tmuxMode: false })
    expect(session.alive).toBe(true)
    expect(session.ptyProcess).toBeNull()
    // The literal, not the constant: an existing install keeps its records
    // under this name and nothing migrates a renamed folder.
    expect(sessionRecordsDir()).toBe(path.join(dir, 'session-records'))
    expect(SESSION_RECORDS_FOLDER).toBe('session-records')
    const record = readRecord(session.id)
    expect(record).toMatchObject({
      id: session.id,
      cwd,
      claudeMode: false,
      adapterId: 'pty',
      transport: 'pty'
    })
    expect(record.tmuxName).toBeUndefined()
    expect(terminals.processes).toHaveLength(0)
    expect(mcpConfig.write).not.toHaveBeenCalled()

    const out: string[] = []
    const exits: number[] = []
    backend.attachListeners(
      session.id,
      (d) => out.push(d),
      (c) => exits.push(c)
    )
    backend.start(session.id, 132, 44)
    expect(terminals.processes).toHaveLength(1)
    const process = terminals.processes[0]
    expect(process.spec.cols).toBe(132)
    expect(process.spec.rows).toBe(44)
    expect(process.spec.cwd).toBe(cwd)
    expect(process.spec.name).toBe('xterm-256color')
    expect(process.spec.env.TERM).toBe('xterm-256color')
    expect(process.spec.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(session.ptyProcess).toBe(process)

    process.emitData('hello')
    expect(out).toEqual(['hello'])
    backend.write(session.id, 'ls\r')
    expect(process.written).toEqual(['ls\r'])
    backend.resize(session.id, 100, 30)
    expect(process.sizes).toEqual([[100, 30]])
    // A second start is a resize, never a second process.
    backend.start(session.id, 90, 20)
    expect(terminals.processes).toHaveLength(1)
    expect(process.sizes).toEqual([
      [100, 30],
      [90, 20]
    ])

    process.emitExit(7)
    expect(exits).toEqual([7])
    expect(session.alive).toBe(false)
  })

  it('a resize before the start is the start, at that size', () => {
    const session = backend.spawn(cwd, { claudeMode: false, tmuxMode: false })
    backend.resize(session.id, 80, 24)
    expect(terminals.processes).toHaveLength(1)
    expect(terminals.processes[0].spec.cols).toBe(80)
  })

  it('a real close kills the process and takes the record with it; a quit keeps the record', () => {
    const closed = backend.spawn(cwd, { claudeMode: false, tmuxMode: false })
    backend.start(closed.id, 80, 24)
    backend.kill(closed.id)
    expect(terminals.processes[0].killed).toBe(true)
    expect(fs.existsSync(recordFile(closed.id))).toBe(false)
    expect(backend.getSession(closed.id)).toBeUndefined()

    const kept = backend.spawn(cwd, { claudeMode: false, tmuxMode: false })
    backend.start(kept.id, 80, 24)
    backend.kill(kept.id, false)
    expect(terminals.processes[1].killed).toBe(true)
    expect(fs.existsSync(recordFile(kept.id))).toBe(true)
  })
})

describe('a Pi session (PRDCT-4496)', () => {
  it("starts with an --extension that names Clave's Pi extension as it is on disk, from the server entry's folder", () => {
    // The resources folder as the server names it when run from source
    // (Bun, the harness, the trial): from server-entry.ts's own folder.
    const entryDir = path.resolve(__dirname, '..', '..')
    expect(fs.existsSync(path.join(entryDir, 'server-entry.ts'))).toBe(true)
    installTerminalPorts({ resourcesDir: resourcesDirOfEntry(entryDir) })
    const session = backend.spawn(cwd, { piMode: true, tmuxMode: false })
    backend.start(session.id, 80, 24)
    const command = terminals.processes[0].spec.args.join(' ')
    const extension = /'--extension' '([^']+)'/.exec(command)?.[1]
    expect(extension).toBeDefined()
    expect(path.basename(extension!)).toBe('pi-clave-state.js')
    expect(fs.existsSync(extension!)).toBe(true)
  })

  // A login profile runs before a terminal's command: one exporting the
  // connection's own variable would replace the stored key (PRDCT-4496).
  it('on a connection, its key crosses the profile under a private name, the command naming names only', () => {
    installTerminalPorts({ resourcesDir: resourcesDirOfEntry(path.resolve(__dirname, '..', '..')) })
    const providerEnv = {
      KIMI_API_KEY: 'made-up-kimi',
      PI_CODING_AGENT_DIR: path.join(dir, 'pi-c')
    }
    const session = backend.spawn(cwd, {
      piMode: true,
      tmuxMode: false,
      model: 'k-first',
      piProvider: 'kimi-coding',
      providerEnv
    })
    backend.start(session.id, 80, 24)
    const spec = terminals.processes[0].spec
    const command = spec.args.join(' ')
    // After the profile, before the program: the real name back, the private
    // one gone.
    expect(command).toContain(
      'KIMI_API_KEY="$CLAVE_TAB_CREDENTIAL_1"; export KIMI_API_KEY; unset CLAVE_TAB_CREDENTIAL_1; CLAVE_SESSION_ID='
    )
    expect(command).not.toContain('made-up-kimi')
    expect(spec.env?.CLAVE_TAB_CREDENTIAL_1).toBe('made-up-kimi')
    expect(spec.env?.KIMI_API_KEY).toBe('made-up-kimi')
    // The Pi directory is a path on the command line, not carried.
    expect(spec.env?.CLAVE_TAB_CREDENTIAL_2).toBeUndefined()
    // A tab on no connection: nothing carried.
    const plain = backend.spawn(cwd, { piMode: true, tmuxMode: false })
    backend.start(plain.id, 80, 24)
    expect(terminals.processes[1].spec.args.join(' ')).not.toContain('CLAVE_TAB_CREDENTIAL')
    expect(terminals.processes[1].spec.env?.CLAVE_TAB_CREDENTIAL_1).toBeUndefined()
  })

  it('an OpenCode terminal on a connection carries its key and its configuration the same way', () => {
    const session = backend.spawn(cwd, {
      opencodeMode: true,
      tmuxMode: false,
      providerEnv: { DEEPSEEK_API_KEY: 'made-up-ds', OPENCODE_CONFIG_CONTENT: '{"made":"up"}' }
    })
    backend.start(session.id, 80, 24)
    const spec = terminals.processes[0].spec
    const command = spec.args.join(' ')
    expect(command).toContain(
      'DEEPSEEK_API_KEY="$CLAVE_TAB_CREDENTIAL_1"; export DEEPSEEK_API_KEY; unset CLAVE_TAB_CREDENTIAL_1; '
    )
    expect(command).toContain(
      'OPENCODE_CONFIG_CONTENT="$CLAVE_TAB_CREDENTIAL_2"; export OPENCODE_CONFIG_CONTENT; unset CLAVE_TAB_CREDENTIAL_2; '
    )
    expect(command).not.toContain('made-up-ds')
    expect(spec.env?.CLAVE_TAB_CREDENTIAL_1).toBe('made-up-ds')
  })
})

describe('a Claude session', () => {
  it('asks the MCP config port for its file and launches with it, its hooks under the data directory', () => {
    const session = backend.spawn(cwd, { tmuxMode: false })
    expect(mcpConfig.write).toHaveBeenCalledExactlyOnceWith(session.id)
    expect(session.claudeSessionId).toMatch(/^[0-9a-f-]{36}$/)
    backend.start(session.id, 80, 24)
    // The wrapper quotes every token for the shell; the assertions read it as such.
    const command = terminals.processes[0].spec.args.join(' ')
    expect(command).toContain(
      `'--mcp-config' '${path.join(dir, 'mcp-configs', `${session.id}.json`)}'`
    )
    expect(command).toContain(`'--session-id' '${session.claudeSessionId}'`)
    expect(command).toContain(path.join(dir, 'agent-state', `${session.id}.state`))
    expect(command).toContain(`CLAVE_SESSION_ID='${session.id}'`)
  })

  it('starts without the flag when there is no MCP server to point at', () => {
    mcpConfig.write.mockReturnValue(null)
    const session = backend.spawn(cwd, { tmuxMode: false })
    backend.start(session.id, 80, 24)
    expect(terminals.processes[0].spec.args.join(' ')).not.toContain('--mcp-config')
  })

  it('lets go of the config on a real close and keeps it on a quit', () => {
    const closed = backend.spawn(cwd, { tmuxMode: false })
    backend.kill(closed.id)
    expect(mcpConfig.remove).toHaveBeenCalledExactlyOnceWith(closed.id)
    const kept = backend.spawn(cwd, { tmuxMode: false })
    backend.kill(kept.id, false)
    expect(mcpConfig.remove).toHaveBeenCalledTimes(1)
  })
})

describe('a carried launch profile', () => {
  it('runs the Mac command and keeps its definition in the record', () => {
    const profile = {
      id: 'mac-only',
      name: 'Mac only',
      family: 'codex' as const,
      command: ['/opt/tools/codex-wrapper', 'codex'],
      additionalArgs: ['--profile', 'mac']
    }
    const session = backend.spawn(cwd, {
      codexMode: true,
      tmuxMode: false,
      launchProfileId: profile.id,
      launchProfile: profile
    })
    backend.start(session.id, 80, 24)
    const args = terminals.processes[0].spec.args
    expect(args[args.indexOf('-c') + 1]).toContain(
      "'/opt/tools/codex-wrapper' 'codex' '--profile' 'mac'"
    )
    expect(readRecord(session.id)).toMatchObject({ launchProfileId: profile.id })
    expect(readRecord(session.id).launchProfile).toEqual(profile)
  })

  it('keeps the built-in fallback for an unknown id without a carried definition', () => {
    const session = backend.spawn(cwd, {
      codexMode: true,
      tmuxMode: false,
      launchProfileId: 'server-unknown'
    })
    expect(readRecord(session.id).launchProfileId).toBe('builtin-codex')
    expect(readRecord(session.id)).not.toHaveProperty('launchProfile')
  })
})

describe('the session records', () => {
  it('are rewritten on a rename, a view, a workspace and a window re-stamp, and read back as persisted', () => {
    const session = backend.spawn(cwd, { claudeMode: false, tmuxMode: false, workspaceId: 'ws-1' })
    backend.setSessionDisplayName(session.id, 'My tab', true)
    backend.setSessionViewRecord(session.id, { url: 'http://127.0.0.1:4792', title: 'Page' })
    backend.setSessionWorkspace(session.id, 'ws-2')
    backend.setSessionWindowKey(session.id, 'win-b')
    expect(readRecord(session.id)).toMatchObject({
      displayName: 'My tab',
      userRenamed: true,
      view: { url: 'http://127.0.0.1:4792', title: 'Page' },
      workspaceId: 'ws-2',
      windowKey: 'win-b'
    })
    expect(backend.getSessionRecord(session.id)).toEqual(readRecord(session.id))
    backend.setSessionViewRecord(session.id, null)
    expect(readRecord(session.id).view).toBeUndefined()
  })

  it('come back as adoptable after a quit, with the name kept, and a malformed or homeless record is pruned', () => {
    const session = backend.spawn(cwd, { claudeMode: false, tmuxMode: false })
    backend.setSessionDisplayName(session.id, 'Kept', true)
    backend.kill(session.id, false)
    fs.writeFileSync(recordFile('11111111-1111-4111-8111-111111111111'), '{not json')
    fs.writeFileSync(
      recordFile('22222222-2222-4222-8222-222222222222'),
      JSON.stringify({
        id: '22222222-2222-4222-8222-222222222222',
        cwd: path.join(dir, 'gone'),
        folderName: 'gone',
        claudeMode: false
      })
    )
    const adoptable = backend.listAdoptableSessions()
    expect(adoptable.map((r) => r.id)).toEqual([session.id])
    expect(adoptable[0]).toMatchObject({ displayName: 'Kept', live: false })
    expect(fs.readdirSync(path.join(dir, SESSION_RECORDS_FOLDER))).toEqual([`${session.id}.json`])

    // Adopting it reuses the id and carries the name forward.
    const back = backend.spawn(cwd, {
      claudeMode: false,
      tmuxMode: false,
      adoptSessionId: session.id
    })
    expect(back.id).toBe(session.id)
    expect(readRecord(session.id).displayName).toBe('Kept')
    expect(backend.listAdoptableSessions()).toEqual([])
  })

  it('keep the tab that opened a session across a quit and an adoption, and only a session id (#259)', () => {
    const parent = backend.spawn(cwd, { claudeMode: false, tmuxMode: false })
    const child = backend.spawn(cwd, { claudeMode: false, tmuxMode: false, spawnedBy: parent.id })
    expect(readRecord(child.id).spawnedBy).toBe(parent.id)
    // Every setter rewrites the record from itself: the parent stays.
    backend.setSessionDisplayName(child.id, 'Worker', true)
    backend.setSessionWindowKey(child.id, 'win-b')
    expect(readRecord(child.id).spawnedBy).toBe(parent.id)

    backend.kill(child.id, false)
    expect(backend.listAdoptableSessions().find((r) => r.id === child.id)?.spawnedBy).toBe(
      parent.id
    )
    // An adoption names no parent of its own: the record's is carried.
    backend.spawn(cwd, { claudeMode: false, tmuxMode: false, adoptSessionId: child.id })
    expect(readRecord(child.id).spawnedBy).toBe(parent.id)

    // What is not a session id is dropped, never coerced; a session is never its own parent.
    const odd = backend.spawn(cwd, { claudeMode: false, tmuxMode: false, spawnedBy: '../x' })
    expect(readRecord(odd.id).spawnedBy).toBeUndefined()
    const mine = backend.spawn(cwd, { claudeMode: false, tmuxMode: false })
    expect(readRecord(mine.id).spawnedBy).toBeUndefined()
    expect(lineageOf(mine.id, mine.id, undefined)).toBeUndefined()
    expect(lineageOf(mine.id, undefined, parent.id)).toBe(parent.id)
  })

  it('a chat tab’s record is written through the same port and discarded by key', () => {
    const id = '33333333-3333-4333-8333-333333333333'
    expect(
      backend.writeEventSessionRecord({
        id,
        adapterId: 'claude-chat',
        transport: 'events',
        cwd,
        folderName: 'x',
        claudeMode: true,
        antigravityMode: false,
        codexMode: false,
        piMode: false,
        claudeAgentsMode: false,
        dangerousMode: false
      })
    ).toBe(true)
    expect(readRecord(id).adapterId).toBe('claude-chat')
    backend.discardSessionRecord(id)
    expect(fs.existsSync(recordFile(id))).toBe(false)
    expect(backend.discardSessionRecord('../escape')).toBeUndefined()
  })

  it('keep what a chat runs on as the provider says it, and write nothing that does not change it (PRDCT-4191)', () => {
    // What a Resume reads: until this, the record held the launch's values,
    // so a chat moved to another mode came back in the one it started in.
    const id = '55555555-5555-4555-8555-555555555555'
    backend.writeEventSessionRecord({
      id,
      adapterId: 'claude-chat',
      transport: 'events',
      cwd,
      folderName: 'x',
      claudeMode: true,
      antigravityMode: false,
      codexMode: false,
      piMode: false,
      claudeAgentsMode: false,
      dangerousMode: false,
      model: 'opus'
    })
    backend.setSessionRuntime(id, { model: 'claude-sonnet-4-5[1m]' })
    backend.setSessionRuntime(id, { permissionMode: 'bypassPermissions' })
    backend.setSessionRuntime(id, { effort: 'high' })
    expect(readRecord(id)).toMatchObject({
      model: 'claude-sonnet-4-5[1m]',
      permissionMode: 'bypassPermissions',
      effort: 'high',
      adapterId: 'claude-chat'
    })
    // Values that are not one are ignored, never written.
    backend.setSessionRuntime(id, {
      model: '../x y',
      permissionMode: 'no-such mode',
      effort: 'HIGH'
    })
    expect(readRecord(id)).toMatchObject({
      model: 'claude-sonnet-4-5[1m]',
      permissionMode: 'bypassPermissions',
      effort: 'high'
    })
    // Antigravity spells a rung with a dash, and it used to be dropped here.
    backend.setSessionRuntime(id, { permissionMode: 'accept-edits' })
    expect(readRecord(id)).toMatchObject({ permissionMode: 'accept-edits' })
    backend.setSessionRuntime(id, { permissionMode: '--dangerously-skip-permissions' })
    expect(readRecord(id)).toMatchObject({ permissionMode: 'accept-edits' })
    // Nothing picked (an Antigravity step let go) takes the mode off the record.
    backend.setSessionRuntime(id, { permissionMode: null })
    expect(readRecord(id)).not.toHaveProperty('permissionMode')
    backend.setSessionRuntime(id, { permissionMode: 'bypassPermissions' })
    // OpenCode's and Pi's word, `provider/model`, is kept as it is
    // (PRDCT-4427): a Resume relaunches on it.
    backend.setSessionRuntime(id, { model: 'kimi-coding/k3' })
    expect(readRecord(id)).toMatchObject({ model: 'kimi-coding/k3' })
    backend.setSessionRuntime(id, { model: 'kimi-code-plan-global/k3.1-pro' })
    expect(readRecord(id)).toMatchObject({ model: 'kimi-code-plan-global/k3.1-pro' })
    backend.setSessionRuntime(id, { model: 'a/../b' })
    backend.setSessionRuntime(id, { model: '--model' })
    expect(readRecord(id)).toMatchObject({ model: 'kimi-code-plan-global/k3.1-pro' })
    backend.setSessionRuntime(id, { model: 'claude-sonnet-4-5[1m]' })
    // An effort of null: the model runs at none, the key goes.
    backend.setSessionRuntime(id, { effort: null })
    expect(readRecord(id)).not.toHaveProperty('effort')
    // Unchanged: no write. The file is laid out by hand here, a rewrite
    // would lay it out compact again.
    const laidOut = JSON.stringify(readRecord(id), null, 2)
    fs.writeFileSync(recordFile(id), laidOut)
    backend.setSessionRuntime(id, { model: 'claude-sonnet-4-5[1m]', effort: null })
    backend.setSessionRuntime(id, { permissionMode: 'bypassPermissions' })
    expect(fs.readFileSync(recordFile(id), 'utf-8')).toBe(laidOut)
    // A session with no record: nothing written, nothing thrown.
    backend.setSessionRuntime('66666666-6666-4666-8666-666666666666', { model: 'opus' })
    expect(fs.existsSync(recordFile('66666666-6666-4666-8666-666666666666'))).toBe(false)
  })

  it('keep the modes Vibe spells with a dash, and still refuse what is no mode', () => {
    const id = '77777777-7777-4777-8777-777777777777'
    backend.writeEventSessionRecord({
      id,
      adapterId: 'vibe-chat',
      transport: 'events',
      cwd,
      folderName: 'x',
      claudeMode: false,
      antigravityMode: false,
      codexMode: false,
      piMode: false,
      vibeMode: true,
      claudeAgentsMode: false,
      dangerousMode: false
    })
    backend.setSessionRuntime(id, { permissionMode: 'smart-approve' })
    expect(readRecord(id)).toMatchObject({ permissionMode: 'smart-approve' })
    backend.setSessionRuntime(id, { permissionMode: 'auto-approve' })
    expect(readRecord(id)).toMatchObject({ permissionMode: 'auto-approve' })
    backend.setSessionRuntime(id, { permissionMode: 'ask;rm' })
    expect(readRecord(id)).toMatchObject({ permissionMode: 'auto-approve' })
    backend.setSessionRuntime(id, { permissionMode: 'a'.repeat(40) })
    expect(readRecord(id)).toMatchObject({ permissionMode: 'auto-approve' })
    backend.setSessionRuntime(id, { permissionMode: 'ask' })
    expect(readRecord(id)).toMatchObject({ permissionMode: 'ask' })
  })

  it('keep the session a Vibe chat opened, once, and never an id with a shell character', () => {
    const id = '88888888-8888-4888-8888-888888888888'
    const session = '0b7a3c1e-4d2f-4a8b-9c6d-1e2f3a4b5c6d'
    backend.writeEventSessionRecord({
      id,
      adapterId: 'vibe-chat',
      transport: 'events',
      cwd,
      folderName: 'x',
      claudeMode: false,
      antigravityMode: false,
      codexMode: false,
      piMode: false,
      vibeMode: true,
      claudeAgentsMode: false,
      dangerousMode: false
    })
    backend.setSessionVibeSessionId(id, session)
    expect(readRecord(id)).toMatchObject({ vibeSessionId: session, adapterId: 'vibe-chat' })
    // Unchanged: no write. The file is laid out by hand here, a rewrite
    // would lay it out compact again.
    const laidOut = JSON.stringify(readRecord(id), null, 2)
    fs.writeFileSync(recordFile(id), laidOut)
    backend.setSessionVibeSessionId(id, session)
    expect(fs.readFileSync(recordFile(id), 'utf-8')).toBe(laidOut)
    // An id a terminal's `vibe --resume` could not take as one word.
    backend.setSessionVibeSessionId(id, 'a;b')
    expect(readRecord(id).vibeSessionId).toBe(session)
    // A session with no record: nothing written, nothing thrown.
    backend.setSessionVibeSessionId('99999999-9999-4999-8999-999999999999', session)
    expect(fs.existsSync(recordFile('99999999-9999-4999-8999-999999999999'))).toBe(false)
  })

  // Lane D (PRDCT-4427, verifier round 1 Major 1 and mutation 19).
  it("keep the OpenCode session an OpenCode terminal resumed, for the terminal's next Resume", () => {
    const resumed = backend.spawn(cwd, {
      claudeMode: false,
      opencodeMode: true,
      tmuxMode: false,
      resumeSessionId: 'ses_0123456789abcdef'
    })
    expect(readRecord(resumed.id)).toMatchObject({
      adapterId: 'pty',
      opencodeMode: true,
      opencodeSessionId: 'ses_0123456789abcdef'
    })
    // A fresh one runs on a session Clave named (PRDCT-4551), kept off the
    // record: it is no conversation yet.
    const fresh = backend.spawn(cwd, { claudeMode: false, opencodeMode: true, tmuxMode: false })
    expect(readRecord(fresh.id)).not.toHaveProperty('opencodeSessionId')
  })

  // PRDCT-4551: the ledger of starts the usage per connection is counted by.
  it('put every Pi and OpenCode terminal start on the ledger, with its connection, and its session on the command line', async () => {
    const ledger = (): Array<Record<string, unknown>> =>
      fs.existsSync(path.join(dir, 'usage-ledger.jsonl'))
        ? fs
            .readFileSync(path.join(dir, 'usage-ledger.jsonl'), 'utf8')
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l))
        : []
    installTerminalPorts({ resourcesDir: resourcesDirOfEntry(path.resolve(__dirname, '..', '..')) })
    const pi = backend.spawn(cwd, {
      claudeMode: false,
      piMode: true,
      tmuxMode: false,
      connectionId: 'conn-made-up',
      connectionLabel: 'Kimi made up'
    })
    const oc = backend.spawn(cwd, { claudeMode: false, opencodeMode: true, tmuxMode: false })
    backend.spawn(cwd, {
      claudeMode: false,
      opencodeMode: true,
      tmuxMode: false,
      resumeSessionId: 'ses_resumed-1',
      connectionId: 'conn-made-up',
      connectionLabel: 'Kimi made up'
    })
    await vi.waitFor(() => expect(ledger()).toHaveLength(3))
    const ocId = ledger()[1]?.sessionId as string
    expect(ocId).toMatch(OPENCODE_MADE_ID_RE)
    expect(ledger().map(({ at, ...rest }) => (expect(typeof at).toBe('number'), rest))).toEqual([
      {
        harness: 'pi',
        sessionId: readRecord(pi.id).piSessionId,
        connectionId: 'conn-made-up',
        label: 'Kimi made up',
        // No connection store in this suite: the company is not known.
        company: null
      },
      { harness: 'opencode', sessionId: ocId, connectionId: null, label: null, company: null },
      {
        harness: 'opencode',
        sessionId: 'ses_resumed-1',
        connectionId: 'conn-made-up',
        label: 'Kimi made up',
        company: null
      }
    ])
    backend.start(oc.id, 80, 24)
    expect(terminals.processes[0].spec.args.join(' ')).toContain(`'--session' '${ocId}'`)
    // A plain terminal and a Claude tab write nothing there.
    backend.spawn(cwd, { claudeMode: false, tmuxMode: false })
    backend.spawn(cwd, { tmuxMode: false })
    await new Promise((r) => setTimeout(r, 50))
    expect(ledger()).toHaveLength(3)
  })

  it('take an OpenCode session id only in the shape its CLI takes on --session', () => {
    const id = '77777777-7777-4777-8777-777777777777'
    backend.writeEventSessionRecord({
      id,
      adapterId: 'opencode-chat',
      transport: 'events',
      cwd,
      folderName: 'x',
      claudeMode: false,
      antigravityMode: false,
      codexMode: false,
      piMode: false,
      opencodeMode: true,
      claudeAgentsMode: false,
      dangerousMode: false
    })
    // A leading dash would read as a flag on the TUI's command line.
    backend.setSessionOpencodeSessionId(id, '-bad')
    expect(readRecord(id)).not.toHaveProperty('opencodeSessionId')
    backend.setSessionOpencodeSessionId(id, 'ses_ok-1')
    expect(readRecord(id).opencodeSessionId).toBe('ses_ok-1')
  })

  it('keep the tab that opened a session, nested or not, across an adoption (PRDCT-4192)', () => {
    const opener = backend.spawn(cwd, { claudeMode: false, tmuxMode: false })
    const opened = backend.spawn(cwd, { claudeMode: false, tmuxMode: false, openedBy: opener.id })
    expect(readRecord(opened.id).openedBy).toBe(opener.id)
    backend.kill(opened.id, false)
    backend.spawn(cwd, { claudeMode: false, tmuxMode: false, adoptSessionId: opened.id })
    expect(readRecord(opened.id).openedBy).toBe(opener.id)
  })

  it('move from the legacy folder once, on the first use of the records', () => {
    const legacy = path.join(dir, 'clave-tmux-sessions')
    fs.mkdirSync(legacy, { recursive: true })
    const id = '44444444-4444-4444-8444-444444444444'
    fs.writeFileSync(
      path.join(legacy, `${id}.json`),
      JSON.stringify({ id, cwd, folderName: 'x', claudeMode: false })
    )
    const fresh = new PtyBackend()
    expect(fresh.listAdoptableSessions().map((r) => r.id)).toEqual([id])
    expect(fs.existsSync(legacy)).toBe(false)
    expect(fs.existsSync(recordFile(id))).toBe(true)
  })

  it('lists a record older than a mode with that mode off, so the contract takes it (PRDCT-3527)', async () => {
    const { SessionRecord } = await import('@clave/contract/sessions')
    const { Schema } = await import('effect')
    const id = '44444444-4444-4444-8444-444444444444'
    fs.mkdirSync(path.join(dir, SESSION_RECORDS_FOLDER), { recursive: true })
    // As a build before Pi and the agents mode wrote it: no piMode, no
    // claudeAgentsMode, no dangerousMode, and claudeMode absent.
    fs.writeFileSync(recordFile(id), JSON.stringify({ id, cwd, folderName: 'x', codexMode: false }))
    const [listed] = new PtyBackend().listAdoptableSessions()
    expect(listed).toMatchObject({
      id,
      claudeMode: true,
      codexMode: false,
      piMode: false,
      claudeAgentsMode: false,
      dangerousMode: false,
      antigravityMode: false,
      opencodeMode: false,
      vibeMode: false
    })
    expect(() => Schema.decodeUnknownSync(SessionRecord)(listed)).not.toThrow()
  })
})

describe('the record inventory the write ledger seeds from (PRDCT-4448)', () => {
  it('names every recorded session and leaves every record in place, a malformed one and one whose folder is gone included', () => {
    const session = backend.spawn(cwd, { claudeMode: false, tmuxMode: false })
    backend.kill(session.id, false)
    const gone = '22222222-2222-4222-8222-222222222222'
    fs.writeFileSync(recordFile('11111111-1111-4111-8111-111111111111'), '{not json')
    fs.writeFileSync(
      recordFile(gone),
      JSON.stringify({
        id: gone,
        cwd: path.join(dir, 'gone'),
        folderName: 'gone',
        claudeMode: false
      })
    )
    // A record of no known shape: listed by nobody, removed by nobody here.
    fs.writeFileSync(
      recordFile('33333333-3333-4333-8333-333333333333'),
      JSON.stringify({ id: 'x' })
    )
    const folder = path.join(dir, SESSION_RECORDS_FOLDER)
    const before = fs.readdirSync(folder).sort()
    const contents = before.map((file) => fs.readFileSync(path.join(folder, file), 'utf-8'))
    expect(before).toHaveLength(4)
    expect(new PtyBackend().recordedSessionIds().sort()).toEqual([session.id, gone].sort())
    expect(fs.readdirSync(folder).sort()).toEqual(before)
    expect(before.map((file) => fs.readFileSync(path.join(folder, file), 'utf-8'))).toEqual(
      contents
    )
    // The adoption still judges them, as before: it is what prunes.
    expect(new PtyBackend().listAdoptableSessions().map((r) => r.id)).toEqual([session.id])
    expect(fs.readdirSync(folder)).toEqual([`${session.id}.json`])
  })

  it('names nobody, and creates nothing, when there is no records folder at all', () => {
    const folder = path.join(dir, SESSION_RECORDS_FOLDER)
    expect(fs.existsSync(folder)).toBe(false)
    expect(new PtyBackend().recordedSessionIds()).toEqual([])
    expect(fs.existsSync(folder)).toBe(false)
  })
})

describe('a Mistral Vibe terminal', () => {
  const ID = '0b7a3c1e-4d2f-4a8b-9c6d-1e2f3a4b5c6d'

  it('starts under an id Clave names, recorded as a Vibe tab with its mode and level', () => {
    const session = backend.spawn(cwd, {
      claudeMode: false,
      vibeMode: true,
      tmuxMode: false,
      permissionMode: 'ask' as never,
      effort: 'medium',
      model: 'devstral-2'
    })
    const record = readRecord(session.id)
    expect(record).toMatchObject({
      vibeMode: true,
      claudeMode: false,
      codexMode: false,
      piMode: false,
      opencodeMode: false,
      antigravityMode: false,
      permissionMode: 'ask',
      effort: 'medium',
      model: 'devstral-2'
    })
    expect(record.vibeSessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-/)
    expect(record).not.toHaveProperty('permissionDefault')
    expect(record).not.toHaveProperty('claudeSessionId')
    // No Clave tools in a Vibe terminal: no MCP config file is written for it.
    expect(mcpConfig.write).not.toHaveBeenCalled()
    backend.start(session.id, 80, 24)
    const command = terminals.processes[0].spec.args.join(' ')
    expect(command).toContain(
      `'vibe' '--approval-policy' 'ask' '--session-id' '${record.vibeSessionId}' '--model' 'devstral-2' '--thinking' 'medium'`
    )
    expect(command).not.toContain('--resume')
  })

  it('starts under the id it was given when it is a UUID, a fresh one otherwise', () => {
    const named = backend.spawn(cwd, { vibeMode: true, tmuxMode: false, vibeSessionId: ID })
    expect(readRecord(named.id).vibeSessionId).toBe(ID)
    const bad = backend.spawn(cwd, { vibeMode: true, tmuxMode: false, vibeSessionId: "x'; rm" })
    expect(readRecord(bad.id).vibeSessionId).not.toBe("x'; rm")
    expect(readRecord(bad.id).vibeSessionId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('resumes a session by --resume and records it', () => {
    const session = backend.spawn(cwd, { vibeMode: true, tmuxMode: false, resumeSessionId: ID })
    expect(readRecord(session.id).vibeSessionId).toBe(ID)
    backend.start(session.id, 80, 24)
    const command = terminals.processes[0].spec.args.join(' ')
    expect(command).toContain(`'vibe' '--resume' '${ID}'`)
    expect(command).not.toContain('--session-id')
  })

  it('refuses a resume id outside the safe alphabet', () => {
    expect(() =>
      backend.spawn(cwd, { vibeMode: true, tmuxMode: false, resumeSessionId: "x'; rm -rf ~" })
    ).toThrow('Invalid resume session id')
  })

  it('the dangerous flag runs on auto-approve', () => {
    const session = backend.spawn(cwd, { vibeMode: true, tmuxMode: false, dangerousMode: true })
    backend.start(session.id, 80, 24)
    expect(terminals.processes[0].spec.args.join(' ')).toContain(
      `'vibe' '--approval-policy' 'auto-approve'`
    )
    expect(readRecord(session.id).dangerousMode).toBe(true)
  })

  it('is never a Claude tab, even with claudeMode left on', () => {
    const session = backend.spawn(cwd, { claudeMode: true, vibeMode: true, tmuxMode: false })
    const record = readRecord(session.id)
    expect(record.claudeMode).toBe(false)
    expect(record.vibeMode).toBe(true)
    expect(session.claudeSessionId).toBeUndefined()
  })

  // The backend reads the platform once, at import: the module is loaded
  // again under win32, with its ports from the same fresh load.
  it('is refused on Windows, and no shell is started in its place', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      vi.resetModules()
      const registry = await import('../../ports/registry')
      const ports = await import('../../ports/terminals')
      const storage = await import('../../ports/storage')
      const testing = await import('../../ports/testing')
      const fresh = await import('./pty-backend')
      const winDir = testing.tempDataDir()
      const winTerminals = fakeTerminals()
      registry.installSettingsPorts(testing.electronTestPorts(winDir))
      ports.installTerminalPorts({ storage: storage.fileStorage(winDir), terminals: winTerminals })
      const winBackend = new fresh.PtyBackend()
      expect(() => winBackend.spawn(cwd, { claudeMode: false, vibeMode: true })).toThrow(
        'Mistral Vibe sessions are not supported on Windows yet'
      )
      expect(winBackend.getAllSessions()).toHaveLength(0)
      expect(winTerminals.processes).toHaveLength(0)
      expect(fs.existsSync(path.join(winDir, SESSION_RECORDS_FOLDER))).toBe(false)
      ports.resetTerminalPorts()
      registry.resetSettingsPorts()
    } finally {
      Object.defineProperty(process, 'platform', platform)
      vi.resetModules()
    }
  })
})
