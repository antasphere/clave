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

  it.each([
    ['ready (default)', {}, { windows: [{ key: 'vibe-monthly', usedPercentage: 12.5 }] }],
    ['payg', { ACP_STAND_IN_VIBE_ACCOUNT: 'payg' }, { windows: [{ usedPercentage: 100 }] }],
    [
      'api',
      { ACP_STAND_IN_VIBE_ACCOUNT: 'api' },
      {
        windows: [],
        message: 'Vibe is using an API key, billed per use. Plan limits do not apply.'
      }
    ],
    [
      'unavailable',
      { ACP_STAND_IN_VIBE_ACCOUNT: 'unavailable' },
      {
        windows: [],
        message:
          'Vibe counts plan usage for Mistral models only. Set a Mistral model as its default to see it.'
      }
    ],
    [
      'noplan',
      { ACP_STAND_IN_VIBE_ACCOUNT: 'noplan' },
      {
        windows: [],
        message: 'Vibe has no plan usage to show: it needs a Vibe plan and a Mistral model.'
      }
    ],
    [
      'team',
      { ACP_STAND_IN_VIBE_ACCOUNT: 'team' },
      { windows: [], message: "Vibe could not read the Team plan's usage. Its admin can see it." }
    ],
    [
      'codestral',
      { ACP_STAND_IN_VIBE_ACCOUNT: 'codestral' },
      { windows: [], message: 'A Codestral key has no Vibe plan usage to show.' }
    ],
    [
      'late',
      { ACP_STAND_IN_VIBE_ACCOUNT: 'late' },
      { error: "Vibe could not read the plan's usage this time. Retry in a moment." }
    ],
    [
      'none',
      { ACP_STAND_IN_VIBE_ACCOUNT: 'none' },
      { error: "Vibe could not read the plan's usage this time. Retry in a moment." }
    ],
    [
      'missing',
      { ACP_STAND_IN_VIBE_ACCOUNT: 'missing' },
      { error: 'Sign in to Vibe to see its usage: run vibe --setup in a terminal.' }
    ]
  ])('the stand-in’s %s account reads as Vibe’s rule says', async (_name, switches, expected) => {
    const facts = await read(standIn(switches as Record<string, string>))
    expect(normalizeVibeLimits(facts.account)).toMatchObject(expected)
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

  describe('a read that gave an error is not shared on', () => {
    const answering = (account: unknown) => async (): Promise<VibeFacts> => ({
      models: [],
      account
    })

    it('forgets the shared read when the answer is an error, so the Retry reads again', async () => {
      const forget = vi.fn()
      expect(
        await readVibeLimits(answering({ status: 'ready', plan: { kind: 'chat' } }), forget)
      ).toEqual({ error: "Vibe could not read the plan's usage this time. Retry in a moment." })
      expect(forget).toHaveBeenCalledTimes(1)
    })

    it('forgets it when Vibe refused the account read', async () => {
      const forget = vi.fn()
      expect(await readVibeLimits(answering(undefined), forget)).toEqual({
        error: 'Could not read Vibe usage. Check your connection, then retry.'
      })
      expect(forget).toHaveBeenCalledTimes(1)
    })

    it('keeps it when the answer is a window', async () => {
      const forget = vi.fn()
      await readVibeLimits(
        answering({ status: 'ready', plan: { title: 'Pro' }, budget: { usagePercentage: 40 } }),
        forget
      )
      expect(forget).not.toHaveBeenCalled()
    })

    it('keeps it when the answer is a message', async () => {
      const forget = vi.fn()
      expect(
        await readVibeLimits(answering({ status: 'ready', plan: { kind: 'api' } }), forget)
      ).toMatchObject({ windows: [] })
      expect(forget).not.toHaveBeenCalled()
    })

    it('forgets by default the read vibeFacts shares', async () => {
      resetVibeFacts()
      const first = vi.fn(async () => ({ models: [], account: { status: 'ready', plan: {} } }))
      await vibeFacts(first)
      await readVibeLimits(() => vibeFacts(first))
      const second = vi.fn(async () => ({ models: [], account: {} }))
      await vibeFacts(second)
      expect(second).toHaveBeenCalledTimes(1)
      resetVibeFacts()
    })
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

  // With no budget, Vibe's own rule for its `/usage` (`acp/commands/controller.py`
  // of vibe 3.2.7), in its order.
  describe("what is said with no window, in the order of Vibe's rule", () => {
    const message = (text: string): Record<string, unknown> => ({
      windows: [],
      fetchedAt: NOW,
      message: text
    })
    const NO_PLAN = 'Vibe has no plan usage to show: it needs a Vibe plan and a Mistral model.'
    const API = 'Vibe is using an API key, billed per use. Plan limits do not apply.'
    const CODESTRAL = 'A Codestral key has no Vibe plan usage to show.'
    const NOT_MISTRAL =
      'Vibe counts plan usage for Mistral models only. Set a Mistral model as its default to see it.'
    const TEAM = "Vibe could not read the Team plan's usage. Its admin can see it."
    const UNREAD = { error: "Vibe could not read the plan's usage this time. Retry in a moment." }
    const apiKey = { preview: 'sk-…', scope: 'workspace' }

    it('1. a status that is none of Vibe’s four says the connection, a budget or not', () => {
      for (const status of ['something_new', 'READY', '', undefined, 3])
        expect(
          normalizeVibeLimits(ready({ status, budget: { usagePercentage: 10 } }), NOW)
        ).toEqual(UNREACHED)
    })

    it('2. a numeric budget is the window, whatever the status', () => {
      for (const status of ['ready', 'unavailable', 'missing_key', 'unauthorized'])
        expect(window(ready({ status, budget: { usagePercentage: 30 } }))).toMatchObject({
          key: 'vibe-monthly',
          usedPercentage: 30
        })
    })

    it('3. no key, or one refused, asks for the sign-in, before anything of the plan', () => {
      expect(normalizeVibeLimits({ status: 'missing_key' }, NOW)).toEqual(SIGN_IN)
      expect(normalizeVibeLimits({ status: 'unauthorized' }, NOW)).toEqual(SIGN_IN)
      expect(
        normalizeVibeLimits(
          ready({ status: 'unauthorized', plan: { kind: 'api', name: 'API' }, budget: null }),
          NOW
        )
      ).toEqual(SIGN_IN)
    })

    it('4. no plan says there is nothing to show, and why', () => {
      for (const plan of [null, undefined, 'chat', 3])
        for (const status of ['ready', 'unavailable'])
          expect(normalizeVibeLimits(ready({ status, plan, budget: null }), NOW)).toEqual(
            message(NO_PLAN)
          )
      expect(normalizeVibeLimits({ status: 'unavailable' }, NOW)).toEqual(message(NO_PLAN))
    })

    it('5. an API plan is billed per use, by the plan’s kind alone', () => {
      for (const status of ['ready', 'unavailable'])
        expect(
          normalizeVibeLimits(
            ready({
              status,
              plan: { kind: 'api', name: 'API', title: null },
              apiKey,
              budget: null
            }),
            NOW
          )
        ).toEqual(message(API))
      // A key named under a chat plan is not an API plan.
      expect(normalizeVibeLimits(ready({ apiKey, budget: null }), NOW)).toEqual(UNREAD)
    })

    it('6. a Codestral key has no plan usage', () => {
      for (const status of ['ready', 'unavailable'])
        expect(
          normalizeVibeLimits(
            ready({
              status,
              plan: { kind: 'mistral_code', name: 'CODESTRAL', title: null },
              budget: null
            }),
            NOW
          )
        ).toEqual(message(CODESTRAL))
    })

    it('7. unavailable with a plan: the model Vibe starts on is not Mistral’s', () => {
      // The real answer: the plan and the key, no budget.
      expect(normalizeVibeLimits(ready({ status: 'unavailable', budget: null }), NOW)).toEqual(
        message(NOT_MISTRAL)
      )
      expect(
        normalizeVibeLimits(
          ready({
            status: 'unavailable',
            plan: { kind: 'chat', name: 'TEAM', title: 'Team' },
            budget: null
          }),
          NOW
        )
      ).toEqual(message(NOT_MISTRAL))
    })

    it('8. a Team plan’s usage is its admin’s, by its name or its title, any case', () => {
      for (const plan of [
        { kind: 'chat', name: 'TEAM', title: 'Team' },
        { kind: 'chat', name: 'other', title: ' team ' },
        { kind: 'chat', name: ' Team', title: null }
      ])
        expect(normalizeVibeLimits(ready({ plan, budget: null }), NOW)).toEqual(message(TEAM))
    })

    it('9. any other ready plan with no budget is an error with a retry, never a fact', () => {
      expect(normalizeVibeLimits(ready({ budget: null }), NOW)).toEqual(UNREAD)
      expect(
        normalizeVibeLimits(ready({ budget: { usagePercentage: '12', paygEnabled: false } }), NOW)
      ).toEqual(UNREAD)
      expect(normalizeVibeLimits(ready({ plan: {}, budget: null }), NOW)).toEqual(UNREAD)
    })
  })
})
