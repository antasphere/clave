import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withThrowawaySession } from './sessions/adapters/acp-adapter'
import {
  VibeReadError,
  listVibeModels,
  normalizeVibeLimits,
  readVibeFacts,
  readVibeLimits,
  removeReadStub,
  resetVibeFacts,
  vibeFacts,
  type VibeFacts
} from './vibe-facts'

// The stand-in is the agent (`tests/e2e/fixtures/acp-agent.mjs` under
// ACP_STAND_IN_VIBE): Vibe's real binary is never run, since a real session
// is the person's.
const STAND_IN = resolve(__dirname, '../../tests/e2e/fixtures/acp-agent.mjs')
const REPO = resolve(__dirname, '../..')
const ID = '0b7a3c1e-4d2f-4a8b-9c6d-1e2f3a4b5c6d'

const dirs: string[] = []
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vibe-facts-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

interface StandIn {
  /** The protocol binary a read is told to run: a wrapper that writes its
   *  pid, then becomes the stand-in. */
  command: string
  env: Record<string, string>
  state: string
  home: string
  frames(): { method?: string; params?: Record<string, unknown> }[]
  pid(): number | undefined
}
function standIn(switches: Record<string, string> = {}): StandIn {
  const root = tmp()
  const state = join(root, 'state')
  const home = join(root, 'vibe-home')
  mkdirSync(state)
  mkdirSync(home)
  const command = join(root, 'vibe-acp')
  writeFileSync(
    command,
    `#!/bin/sh\necho $$ > '${join(root, 'pid')}'\nexec '${process.execPath}' '${STAND_IN}' "$@"\n`
  )
  chmodSync(command, 0o755)
  return {
    command,
    state,
    home,
    env: {
      ACP_STAND_IN_VIBE: '1',
      ACP_STAND_IN_STATE: state,
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: root,
      VIBE_HOME: home,
      ...switches
    },
    frames: () =>
      existsSync(join(state, 'frames.jsonl'))
        ? readFileSync(join(state, 'frames.jsonl'), 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line).frame)
        : [],
    pid: () =>
      existsSync(join(root, 'pid'))
        ? Number(readFileSync(join(root, 'pid'), 'utf8').trim())
        : undefined
  }
}
const read = (s: StandIn): Promise<VibeFacts> => readVibeFacts({ command: s.command, env: s.env })

const STAND_IN_MODELS = [
  {
    id: 'stand-in-large',
    label: 'Stand-in Large',
    efforts: [
      { id: 'medium', label: 'Medium' },
      { id: 'low', label: 'Low' },
      { id: 'high', label: 'High' }
    ]
  },
  {
    id: 'stand-in-small',
    label: 'Stand-in Small',
    efforts: [
      { id: 'low', label: 'Low' },
      { id: 'high', label: 'High' }
    ]
  }
]

describe('readVibeFacts, against the stand-in', () => {
  it("answers the models with each one's own levels, and the account", async () => {
    const s = standIn()
    const facts = await read(s)
    expect(facts.models).toEqual(STAND_IN_MODELS)
    expect(facts.account).toMatchObject({
      status: 'ready',
      plan: { kind: 'chat', title: 'Pro' },
      budget: { usagePercentage: 12.5, resetAt: '2027-01-18T00:00:00Z', paygEnabled: false }
    })
  })

  it('opens a session with none of the tools, asks it, deletes it, and never sends a prompt', async () => {
    const s = standIn()
    await read(s)
    const frames = s.frames()
    expect(frames.map((f) => f.method)).toEqual([
      'initialize',
      'session/new',
      '_account/read',
      '_session/delete'
    ])
    const opened = frames[1].params!
    expect(opened.mcpServers).toEqual([])
    const sessionId = frames[2].params?.sessionId
    expect(sessionId).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/))
    expect(frames[3].params?.sessionId).toBe(sessionId)
    expect(frames.some((f) => f.method === 'session/prompt')).toBe(false)
  })

  it('runs in a folder of its own, neither the repository nor the caller’s', async () => {
    const s = standIn()
    await read(s)
    const cwd = s.frames().find((f) => f.method === 'session/new')?.params?.cwd as string
    expect(cwd).not.toBe(REPO)
    expect(cwd).not.toBe(process.cwd())
    expect(cwd.startsWith(dirname(s.state))).toBe(false)
    expect(basename(cwd)).toMatch(/^clave-vibe-/)
  })

  it('has stopped the agent when it answers', async () => {
    const s = standIn()
    await read(s)
    const pid = s.pid()
    expect(pid).toBeGreaterThan(0)
    expect(alive(pid!)).toBe(false)
  })

  it('still answers the models when the account read is refused, and still deletes the session', async () => {
    const s = standIn({ ACP_STAND_IN_VIBE_ACCOUNT: 'refuse' })
    const facts = await read(s)
    expect(facts.models).toEqual(STAND_IN_MODELS)
    expect(facts.account).toBeUndefined()
    expect(s.frames().map((f) => f.method)).toContain('_session/delete')
  })

  it("removes the folder Vibe leaves for the session it opened, and nobody else's", async () => {
    const s = standIn({ ACP_STAND_IN_VIBE_STUB: '1' })
    const other = join(s.home, 'logs', 'session', 'plugins', 'data', ID)
    mkdirSync(join(other, 'vibe', 'abc'), { recursive: true })
    writeFileSync(join(other, '.install-keys.json'), '{}')
    await read(s)
    const sessionId = s.frames().find((f) => f.method === '_session/delete')?.params
      ?.sessionId as string
    expect(existsSync(join(s.home, 'logs', 'session', 'plugins', 'data', sessionId))).toBe(false)
    expect(existsSync(other)).toBe(true)
  })

  it('rejects a signed-out Vibe as a sign-in', async () => {
    const s = standIn({ ACP_STAND_IN_REFUSE: 'auth' })
    const error = await read(s).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(VibeReadError)
    expect((error as VibeReadError).kind).toBe('sign-in')
    expect(alive(s.pid()!)).toBe(false)
  })

  it('rejects any other refusal as a failed read', async () => {
    const s = standIn({ ACP_STAND_IN_REFUSE: 'config' })
    const error = await read(s).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(VibeReadError)
    expect((error as VibeReadError).kind).toBe('failed')
  })

  it('rejects a binary that is not on the PATH as missing, and starts nothing', async () => {
    const s = standIn()
    const empty = tmp()
    for (const command of ['vibe-acp-not-here', join(empty, 'vibe-acp')]) {
      const error = await readVibeFacts({ command, env: { ...s.env, PATH: empty } }).catch(
        (e: unknown) => e
      )
      expect(error).toBeInstanceOf(VibeReadError)
      expect((error as VibeReadError).kind).toBe('missing')
    }
    expect(s.frames()).toEqual([])
    expect(s.pid()).toBeUndefined()
  })
})

describe('withThrowawaySession, at its time limit', () => {
  it('rejects a session/new slower than the limit, and the agent is gone', async () => {
    const s = standIn({ ACP_STAND_IN_SLOW_NEW: '5000' })
    const asked = vi.fn(async () => 'read')
    const error = await withThrowawaySession(
      { command: [s.command], env: s.env },
      tmp(),
      asked,
      300
    ).catch((e: unknown) => e)
    expect((error as Error).message).toBe('The agent did not answer in time')
    expect(asked).not.toHaveBeenCalled()
    expect(alive(s.pid()!)).toBe(false)
  })
})

describe('removeReadStub', () => {
  const stub = (home: string, id = ID): string => {
    const dir = join(home, 'logs', 'session', 'plugins', 'data', id)
    mkdirSync(join(dir, 'vibe', '3f9a1c'), { recursive: true })
    writeFileSync(join(dir, '.install-keys.json'), '{}')
    return dir
  }

  it('removes the empty folder a read left, and says so', () => {
    const home = tmp()
    const dir = stub(home)
    expect(removeReadStub(home, ID)).toBe(true)
    expect(existsSync(dir)).toBe(false)
  })

  it('leaves a folder that holds any other file', () => {
    const home = tmp()
    const dir = stub(home)
    writeFileSync(join(dir, 'vibe', '3f9a1c', 'state.json'), '{}')
    expect(removeReadStub(home, ID)).toBe(false)
    expect(existsSync(join(dir, 'vibe', '3f9a1c', 'state.json'))).toBe(true)
  })

  it('leaves a key file larger than two bytes', () => {
    const home = tmp()
    const dir = stub(home)
    writeFileSync(join(dir, '.install-keys.json'), '{"k":1}')
    expect(removeReadStub(home, ID)).toBe(false)
    expect(existsSync(join(dir, '.install-keys.json'))).toBe(true)
  })

  it('leaves a folder that holds a symbolic link, and the folder it names', () => {
    const home = tmp()
    const dir = stub(home)
    const target = tmp()
    symlinkSync(target, join(dir, 'vibe', 'link'))
    expect(removeReadStub(home, ID)).toBe(false)
    expect(existsSync(join(dir, 'vibe', 'link'))).toBe(true)
    expect(existsSync(target)).toBe(true)
  })

  it('leaves a key file that is a link, however short', () => {
    const home = tmp()
    const dir = stub(home)
    rmSync(join(dir, '.install-keys.json'))
    // A link's own size is its target's name: one byte here.
    symlinkSync('x', join(dir, '.install-keys.json'))
    expect(removeReadStub(home, ID)).toBe(false)
    expect(existsSync(dir)).toBe(true)
  })

  it('leaves a session folder that is itself a link', () => {
    const home = tmp()
    const target = tmp()
    mkdirSync(join(home, 'logs', 'session', 'plugins', 'data'), { recursive: true })
    symlinkSync(target, join(home, 'logs', 'session', 'plugins', 'data', ID))
    expect(removeReadStub(home, ID)).toBe(false)
    expect(existsSync(target)).toBe(true)
  })

  it('leaves the folder of a session Vibe wrote', () => {
    const home = tmp()
    const dir = stub(home)
    mkdirSync(join(home, 'logs', 'session', 'unified', ID), { recursive: true })
    expect(removeReadStub(home, ID)).toBe(false)
    expect(existsSync(dir)).toBe(true)
  })

  it('touches nothing for an id that is not a session id', () => {
    const home = tmp()
    const data = join(home, 'logs', 'session', 'plugins', 'data')
    mkdirSync(join(data, 'x'), { recursive: true })
    expect(removeReadStub(home, '../x')).toBe(false)
    expect(removeReadStub(home, '')).toBe(false)
    expect(removeReadStub(join(data, 'x'), '..')).toBe(false)
    expect(existsSync(data)).toBe(true)
    expect(existsSync(join(data, 'x'))).toBe(true)
  })

  it('answers false when the folder is not there', () => {
    expect(removeReadStub(tmp(), ID)).toBe(false)
  })
})

describe('vibeFacts: one read for everyone within the minute', () => {
  const facts = (account: unknown = { status: 'ready' }): VibeFacts => ({
    models: [{ id: 'm', label: 'M' }],
    account
  })
  beforeEach(() => {
    resetVibeFacts()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    resetVibeFacts()
  })

  it('shares one read between two calls within a minute', async () => {
    const read = vi.fn(async () => facts())
    const [a, b] = await Promise.all([vibeFacts(read), vibeFacts(read)])
    vi.advanceTimersByTime(59_000)
    const c = await vibeFacts(read)
    expect(read).toHaveBeenCalledTimes(1)
    expect(b).toBe(a)
    expect(c).toBe(a)
  })

  it('reads again after the minute', async () => {
    const read = vi.fn(async () => facts())
    await vibeFacts(read)
    vi.advanceTimersByTime(60_000)
    await vibeFacts(read)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('keeps no failed read: the next call reads again', async () => {
    const read = vi
      .fn<() => Promise<VibeFacts>>()
      .mockRejectedValueOnce(new VibeReadError('failed', 'no answer'))
      .mockResolvedValue(facts())
    await expect(vibeFacts(read)).rejects.toThrow('no answer')
    expect(await vibeFacts(read)).toEqual(facts())
    expect(read).toHaveBeenCalledTimes(2)
  })
})

describe('listVibeModels and readVibeLimits', () => {
  const failing = (kind: VibeReadError['kind'], message: string) => async (): Promise<never> => {
    throw new VibeReadError(kind, message)
  }

  it('lists the models, and rejects an empty list', async () => {
    expect(
      await listVibeModels(async () => ({ models: [{ id: 'm', label: 'M' }], account: {} }))
    ).toEqual([{ id: 'm', label: 'M' }])
    await expect(listVibeModels(async () => ({ models: [], account: {} }))).rejects.toThrow(
      'Vibe could not list its models'
    )
  })

  it('says a binary that is missing, and a sign-in Vibe lacks, each in its own sentence', async () => {
    expect(
      await readVibeLimits(failing('missing', 'Mistral Vibe is not installed on this machine.'))
    ).toEqual({ error: 'Mistral Vibe is not installed on this machine.' })
    expect(
      await readVibeLimits(
        failing('sign-in', 'Sign in to Vibe to see its usage: run vibe --setup in a terminal.')
      )
    ).toEqual({ error: 'Sign in to Vibe to see its usage: run vibe --setup in a terminal.' })
  })

  it('says a failed read, any other error and a refused account read as the connection', async () => {
    const connection = { error: 'Could not read Vibe usage. Check your connection, then retry.' }
    expect(await readVibeLimits(failing('failed', 'The agent did not answer in time'))).toEqual(
      connection
    )
    expect(
      await readVibeLimits(async () => {
        throw new Error('boom')
      })
    ).toEqual(connection)
    expect(await readVibeLimits(async () => ({ models: [], account: undefined }))).toEqual(
      connection
    )
  })

  it('draws the account it read', async () => {
    const limits = await readVibeLimits(async () => ({
      models: [],
      account: { status: 'ready', plan: { title: 'Pro' }, budget: { usagePercentage: 40 } }
    }))
    expect(limits).toMatchObject({ windows: [{ key: 'vibe-monthly', usedPercentage: 40 }] })
  })
})

describe('normalizeVibeLimits', () => {
  const NOW = 1_800_000_000_000
  const SIGN_IN = { error: 'Sign in to Vibe to see its usage: run vibe --setup in a terminal.' }
  const UNREACHED = { error: 'Could not read Vibe usage. Check your connection, then retry.' }
  const ready = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
    status: 'ready',
    plan: { kind: 'chat', name: 'INDIVIDUAL', title: 'Pro' },
    planOffer: null,
    rateLimitAction: null,
    apiKey: null,
    budget: { usagePercentage: 12.5, resetAt: '2027-01-18T00:00:00Z', paygEnabled: false },
    ...fields
  })
  const window = (value: unknown): Record<string, unknown> =>
    (normalizeVibeLimits(value, NOW) as unknown as { windows: Record<string, unknown>[] })
      .windows[0]

  it('asks for the sign-in when Vibe has no key, or a refused one', () => {
    expect(normalizeVibeLimits({ status: 'missing_key' }, NOW)).toEqual(SIGN_IN)
    expect(normalizeVibeLimits({ status: 'unauthorized' }, NOW)).toEqual(SIGN_IN)
  })

  it('says the connection for any other status that is not ready', () => {
    for (const status of ['unavailable', 'something_new', undefined])
      expect(normalizeVibeLimits({ status, budget: { usagePercentage: 10 } }, NOW)).toEqual(
        UNREACHED
      )
  })

  it('says the connection for a value that is not an object', () => {
    for (const value of [null, undefined, 'ready', 42, [ready()]])
      expect(normalizeVibeLimits(value, NOW)).toEqual(UNREACHED)
  })

  it("draws the plan's monthly allowance as one window", () => {
    expect(normalizeVibeLimits(ready(), NOW)).toEqual({
      windows: [
        {
          key: 'vibe-monthly',
          label: 'Monthly · Pro',
          kind: 'monthly',
          scope: null,
          usedPercentage: 12.5,
          resetsAt: Date.parse('2027-01-18T00:00:00Z'),
          severity: null
        }
      ],
      fetchedAt: NOW
    })
  })

  it('says pay-as-you-go past the allowance, the figure held at 100', () => {
    const payg = window(
      ready({
        budget: { usagePercentage: 104.2, resetAt: '2027-01-18T00:00:00Z', paygEnabled: true }
      })
    )
    expect(payg.label).toBe('Monthly · Pro (pay-as-you-go past it)')
    expect(payg.usedPercentage).toBe(100)
  })

  it('holds a negative figure at 0', () => {
    expect(window(ready({ budget: { usagePercentage: -3 } })).usedPercentage).toBe(0)
  })

  it('names the plan by its name when it has no title, and Monthly alone when it has neither', () => {
    expect(window(ready({ plan: { kind: 'chat', name: 'INDIVIDUAL', title: null } })).label).toBe(
      'Monthly · INDIVIDUAL'
    )
    expect(window(ready({ plan: { kind: 'chat', name: 'TEAM', title: '  ' } })).label).toBe(
      'Monthly · TEAM'
    )
    expect(window(ready({ plan: null })).label).toBe('Monthly')
    expect(
      window(
        ready({ plan: null, budget: { usagePercentage: 50, resetAt: null, paygEnabled: true } })
      ).label
    ).toBe('Monthly (pay-as-you-go past it)')
  })

  it('gives no reset time for a resetAt that is missing or does not parse', () => {
    expect(window(ready({ budget: { usagePercentage: 1, resetAt: null } })).resetsAt).toBeNull()
    expect(window(ready({ budget: { usagePercentage: 1, resetAt: 'soon' } })).resetsAt).toBeNull()
  })

  it('says an API key has no plan limits, by its plan kind or by a key named', () => {
    const message = 'Vibe is using an API key. Plan limits do not apply.'
    expect(
      normalizeVibeLimits(
        ready({
          plan: { kind: 'api', name: 'API', title: null },
          apiKey: { preview: 'sk-…', scope: 'workspace' },
          budget: null
        }),
        NOW
      )
    ).toEqual({ windows: [], fetchedAt: NOW, message })
    expect(
      normalizeVibeLimits(ready({ plan: { kind: 'api', name: 'API' }, budget: null }), NOW)
    ).toMatchObject({ windows: [], message })
    expect(
      normalizeVibeLimits(
        ready({ apiKey: { preview: 'sk-…', scope: 'workspace' }, budget: null }),
        NOW
      )
    ).toMatchObject({ windows: [], message })
  })

  it('says a plan with no budget reports no allowance', () => {
    expect(normalizeVibeLimits(ready({ budget: null }), NOW)).toEqual({
      windows: [],
      fetchedAt: NOW,
      message: 'Vibe reports no allowance for this plan.'
    })
    expect(
      normalizeVibeLimits(ready({ budget: { usagePercentage: '12', paygEnabled: false } }), NOW)
    ).toMatchObject({ windows: [], message: 'Vibe reports no allowance for this plan.' })
  })
})
