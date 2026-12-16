/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JS test helpers */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { USAGE, normalizeServerUrl, parseArgs, run, withdraw } from './clave.mjs'

// The `clave` command (PRDCT-5824) against fake servers: plain `node:http`
// listeners that record every call and answer canned JSON, so what goes out
// (the route, the bearer, the body) and what comes back on stdout, stderr and
// in the exit code are all pinned. The `--json` shapes are a contract another
// team builds against: each one is asserted whole. A token must reach the
// request body and nothing else.

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'clave.mjs')
const SECRET = 'sk-ant-oat01-RECOGNIZABLE-FAKE-TOKEN-never-printed'

/** A fake Clave server: `answers` maps `METHOD /route` to `[status, body]`. */
async function fakeServer(bearer) {
  const state = { calls: [], answers: {} }
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      state.calls.push({
        method: req.method,
        path: req.url,
        authorization: req.headers.authorization,
        body: body ? JSON.parse(body) : undefined
      })
      const key = `${req.method} ${req.url}`
      const answer =
        state.answers[key] ??
        (key === 'GET /server/info'
          ? [
              200,
              {
                version: '9.1.0',
                installRef: null,
                upgrade: { supported: false, state: 'idle' },
                name: 'test-box'
              }
            ]
          : [404, { _tag: 'RouteNotFound' }])
      const [status, payload] = typeof answer === 'function' ? answer(state.calls.at(-1)) : answer
      if (req.headers.authorization !== `Bearer ${bearer}`) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ title: 'Unauthorized' }))
        return
      }
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    })
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  state.url = `http://127.0.0.1:${server.address().port}`
  state.token = bearer
  state.close = () => new Promise((done) => server.close(done))
  state.routes = () =>
    state.calls.filter((c) => c.path !== '/server/info').map((c) => [c.method, c.path, c.body])
  return state
}

function writeDiscovery(dataDir, contents) {
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(path.join(dataDir, 'clave-server.json'), JSON.stringify(contents))
}

/** The command in-process, its streams captured. */
async function cli(
  argv,
  { stdin = '', home, platform = 'linux', env = {}, cwd = '/work/here', io = {} } = {}
) {
  let stdout = ''
  let stderr = ''
  const code = await run(argv, {
    cwd,
    env,
    home: home ?? '/nonexistent-home',
    platform,
    stdinIsTTY: false,
    readStdin: async () => stdin,
    out: (t) => (stdout += t),
    err: (t) => (stderr += t),
    ...io
  })
  return {
    code,
    stdout,
    stderr,
    json: stdout.trim().startsWith('{') ? JSON.parse(stdout) : undefined
  }
}

/** The command as a real process, for the exit code and the streams of the script itself. */
function spawnCli(args, stdin = '', env = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [SCRIPT, ...args],
      { env: { PATH: process.env.PATH, HOME: '/nonexistent-home', ...env } },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr })
    )
    child.stdin.end(stdin)
  })
}

const claudeAccount = (id, label, hasToken, tokenInvalid = false) => ({
  id,
  label,
  hasToken,
  tokenSetAt: null,
  tokenExpiresAt: null,
  tokenInvalid
})

let fake
let dir
let server

beforeAll(async () => {
  fake = await fakeServer('bearer-for-tests-0123456789abcdef0123456789')
  dir = mkdtempSync(path.join(os.tmpdir(), 'clave-cli-test-'))
  writeDiscovery(dir, { url: fake.url, token: fake.token })
  server = { kind: 'given', dataDir: dir, url: fake.url }
})

afterAll(async () => {
  await fake.close()
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  fake.calls = []
  fake.answers = {}
})

describe('parseArgs', () => {
  it('reads each verb and its options, wherever the flags sit', () => {
    expect(
      parseArgs([
        '--json',
        'workspace',
        'add',
        './x',
        '--key',
        'k1',
        '--name=X',
        '--profile',
        'p.clave'
      ])
    ).toEqual({
      help: false,
      json: true,
      verb: 'workspace add',
      value: './x',
      dataDir: null,
      key: 'k1',
      name: 'X',
      profile: 'p.clave'
    })
    expect(parseArgs(['status', '--data-dir', '/d'])).toMatchObject({
      verb: 'status',
      dataDir: '/d',
      json: false
    })
    expect(parseArgs(['account', 'rm', 'Team'])).toMatchObject({
      verb: 'account rm',
      value: 'Team'
    })
    expect(parseArgs(['-h'])).toMatchObject({ help: true })
  })

  it.each([
    [[], 'Which command?'],
    [['workspace'], 'clave workspace takes add or list.'],
    [['account', 'remove', 'x'], 'clave account takes add, list or rm.'],
    [['bogus'], 'Unknown command: run clave --help for the list.'],
    [['workspace', 'add'], 'takes one argument, the folder'],
    [['workspace', 'list', 'extra'], 'takes no argument'],
    [['account', 'add'], 'takes one argument, the label'],
    [['account', 'add', 'Team', '--key', 'k'], '--key is for clave workspace add only.'],
    [['status', '--data-dir'], '--data-dir needs a value.'],
    [['status', '--data-dir', '--json'], '--data-dir needs a value.'],
    [['account', 'add', 'Team', '--token', SECRET], 'Unknown option --token.'],
    [['workspace', 'add', 'x', '--key', 'a', '--key', 'b'], '--key is given twice.']
  ])('refuses %j as usage (exit 2)', (argv, sentence) => {
    let thrown
    try {
      parseArgs(argv)
    } catch (error) {
      thrown = error
    }
    expect(thrown?.code).toBe(2)
    expect(thrown?.message).toContain(sentence)
  })

  it('exits 2 on a usage error, with the JSON error when --json is given', async () => {
    const plain = await cli(['workspace'])
    expect(plain.code).toBe(2)
    expect(plain.stdout).toBe('')
    expect(plain.stderr).toContain('clave workspace takes add or list.')
    expect(plain.stderr).toContain('workspace add <dir>')
    const json = await cli(['workspace', '--json'])
    expect(json.code).toBe(2)
    expect(json.json).toEqual({ ok: false, error: 'clave workspace takes add or list.' })
    expect(json.stderr).toBe('clave workspace takes add or list.\n')
  })
})

describe('a secret typed on the command line', () => {
  it.each([
    [['account', 'add', 'Team', `--token=${SECRET}`]],
    [['account', 'add', 'Team', '--token', SECRET]],
    [['account', 'add', 'Team', `-t=${SECRET}`]],
    [[SECRET, 'add', 'Team']],
    [['account', SECRET, 'Team']],
    [['workspace', SECRET]]
  ])('is never echoed: %#', async (argv) => {
    for (const json of [false, true]) {
      const result = await cli(json ? [...argv, '--json'] : argv)
      expect(result.code).toBe(2)
      expect(result.stderr).not.toBe('')
      expect(result.stdout + result.stderr).not.toContain(SECRET)
      expect(result.stdout + result.stderr).not.toContain('RECOGNIZABLE')
    }
    const real = await spawnCli([...argv, '--json'])
    expect(real.code).toBe(2)
    expect(real.stdout + real.stderr).not.toContain('RECOGNIZABLE')
  })

  it('says the option by its name alone', async () => {
    const result = await cli(['account', 'add', 'Team', `--token=${SECRET}`, '--json'])
    expect(result.json).toEqual({ ok: false, error: 'Unknown option --token.' })
  })
})

describe('workspace add', () => {
  const added = (created) => [
    200,
    {
      ok: true,
      created,
      workspace: {
        id: 'w1',
        name: 'Acme',
        rootDir: '/work/acme',
        profileFile: '/work/acme/default.clave',
        createdAt: 1,
        key: 'acme'
      },
      workspaces: [],
      pins: [],
      revision: 1,
      instance: 'i'
    }
  ]

  it('sends absolute paths resolved from the caller folder, and answers the contract shape', async () => {
    fake.answers['POST /workspaces/add'] = added(true)
    const result = await cli(
      [
        'workspace',
        'add',
        '../acme',
        '--key',
        'acme',
        '--name',
        'Acme',
        '--profile',
        'conf/default.clave',
        '--data-dir',
        dir,
        '--json'
      ],
      { cwd: '/work/here' }
    )
    expect(result.code).toBe(0)
    expect(fake.routes()).toEqual([
      [
        'POST',
        '/workspaces/add',
        {
          rootDir: '/work/acme',
          key: 'acme',
          name: 'Acme',
          profileFile: '/work/here/conf/default.clave'
        }
      ]
    ])
    expect(fake.calls.every((c) => c.authorization === `Bearer ${fake.token}`)).toBe(true)
    expect(result.json).toEqual({
      ok: true,
      server,
      created: true,
      accountChanged: false,
      workspace: {
        id: 'w1',
        key: 'acme',
        name: 'Acme',
        rootDir: '/work/acme',
        profileFile: '/work/acme/default.clave',
        claudeAccount: null
      }
    })
    expect(result.stdout.trim().split('\n')).toHaveLength(1)
  })

  it('answers the same workspace with created false when it runs twice', async () => {
    let n = 0
    fake.answers['POST /workspaces/add'] = () => added(n++ === 0)
    const first = await cli([
      'workspace',
      'add',
      '/work/acme',
      '--key',
      'acme',
      '--data-dir',
      dir,
      '--json'
    ])
    const second = await cli([
      'workspace',
      'add',
      '/work/acme',
      '--key',
      'acme',
      '--data-dir',
      dir,
      '--json'
    ])
    expect(first.json.created).toBe(true)
    expect(second.code).toBe(0)
    expect(second.json.created).toBe(false)
    expect(second.json.workspace).toEqual(first.json.workspace)
    expect((await cli(['workspace', 'add', '/work/acme', '--data-dir', dir])).stdout).toContain(
      'Already a workspace: Acme (w1, key acme)'
    )
  })

  it("prints the server's sentence and exits 1 on a refusal", async () => {
    fake.answers['POST /workspaces/add'] = [
      200,
      { ok: false, reason: 'key-taken', message: 'The key acme is already the key of /work/other' }
    ]
    const result = await cli([
      'workspace',
      'add',
      '/work/acme',
      '--key',
      'acme',
      '--data-dir',
      dir,
      '--json'
    ])
    expect(result.code).toBe(1)
    expect(result.json).toEqual({
      ok: false,
      error: 'The key acme is already the key of /work/other.'
    })
    expect(result.stderr).toBe('The key acme is already the key of /work/other.\n')
  })

  it('says the server is too old when the route is not there', async () => {
    const result = await cli(['workspace', 'add', '/work/acme', '--data-dir', dir])
    expect(result.code).toBe(1)
    expect(result.stderr).toBe(
      'This Clave server is too old for `clave workspace add`: update it.\n'
    )
  })

  // PRDCT-6183: the workspace's Claude account.
  describe('--account', () => {
    const withAccount = (created, claudeAccount, accountChanged) => {
      const [status, body] = added(created)
      return [
        status,
        {
          ...body,
          ...(accountChanged !== undefined && { accountChanged }),
          workspace: {
            ...body.workspace,
            ...(claudeAccount !== undefined && { claudeAccount })
          }
        }
      ]
    }

    it('is parsed for workspace add only', () => {
      expect(parseArgs(['workspace', 'add', 'x', '--account', 'Build login'])).toMatchObject({
        verb: 'workspace add',
        account: 'Build login'
      })
      expect(parseArgs(['workspace', 'add', 'x', '--account=Build login']).account).toBe(
        'Build login'
      )
      for (const [argv, sentence] of [
        [['account', 'add', 'X', '--account', 'Y'], '--account is for clave workspace add only.'],
        [['workspace', 'list', '--account', 'Y'], '--account is for clave workspace add only.'],
        [['workspace', 'add', 'x', '--account'], '--account needs a value.'],
        [['workspace', 'add', 'x', '--account', 'a', '--account', 'b'], '--account is given twice.']
      ]) {
        let thrown
        try {
          parseArgs(argv)
        } catch (error) {
          thrown = error
        }
        expect(thrown?.code).toBe(2)
        expect(thrown?.message).toBe(sentence)
      }
      expect(USAGE).toContain('[--account <label>]')
    })

    it('sends the label as claudeAccount and answers it, in JSON and in words', async () => {
      fake.answers['POST /workspaces/add'] = withAccount(true, 'Build login', false)
      const result = await cli([
        'workspace',
        'add',
        '/work/acme',
        '--account',
        'Build login',
        '--data-dir',
        dir,
        '--json'
      ])
      expect(result.code).toBe(0)
      expect(fake.routes()).toEqual([
        ['POST', '/workspaces/add', { rootDir: '/work/acme', claudeAccount: 'Build login' }]
      ])
      expect(result.json).toEqual({
        ok: true,
        server,
        created: true,
        accountChanged: false,
        workspace: {
          id: 'w1',
          key: 'acme',
          name: 'Acme',
          rootDir: '/work/acme',
          profileFile: '/work/acme/default.clave',
          claudeAccount: 'Build login'
        }
      })
      const said = await cli([
        'workspace',
        'add',
        '/work/acme',
        '--account',
        'Build login',
        '--data-dir',
        dir
      ])
      expect(said.stdout).toBe(
        'Added the workspace Acme (w1, key acme) at /work/acme. Its Claude account: Build login.\n'
      )
    })

    it('says when it replaced the account of a registered folder', async () => {
      fake.answers['POST /workspaces/add'] = withAccount(false, 'Other login', true)
      const result = await cli([
        'workspace',
        'add',
        '/work/acme',
        '--account',
        'Other login',
        '--data-dir',
        dir,
        '--json'
      ])
      expect(result.json).toMatchObject({
        created: false,
        accountChanged: true,
        workspace: { claudeAccount: 'Other login' }
      })
      expect(
        (
          await cli([
            'workspace',
            'add',
            '/work/acme',
            '--account',
            'Other login',
            '--data-dir',
            dir
          ])
        ).stdout
      ).toBe(
        'Already a workspace: Acme (w1, key acme) at /work/acme. Its Claude account is now Other login.\n'
      )
    })

    it("prints the server's refusal of a label naming no account", async () => {
      fake.answers['POST /workspaces/add'] = [
        200,
        {
          ok: false,
          reason: 'unknown-account',
          message:
            'No Claude account is labelled "Gone" on this server: add it first (clave account add).'
        }
      ]
      const result = await cli([
        'workspace',
        'add',
        '/work/acme',
        '--account',
        'Gone',
        '--data-dir',
        dir
      ])
      expect(result.code).toBe(1)
      expect(result.stderr).toBe(
        'No Claude account is labelled "Gone" on this server: add it first (clave account add).\n'
      )
    })

    it('refuses as too old a server that answers without the account', async () => {
      // A server released before the field: it adds, and drops what it does not know.
      fake.answers['POST /workspaces/add'] = added(true)
      const result = await cli([
        'workspace',
        'add',
        '/work/acme',
        '--account',
        'Build login',
        '--data-dir',
        dir,
        '--json'
      ])
      expect(result.code).toBe(1)
      expect(result.json).toEqual({
        ok: false,
        error: 'This Clave server is too old for `clave workspace add --account`: update it.'
      })
      // Without --account, the same answer is fine.
      expect((await cli(['workspace', 'add', '/work/acme', '--data-dir', dir])).code).toBe(0)
    })
  })

  it('sends no key, name or profile it was not given', async () => {
    fake.answers['POST /workspaces/add'] = added(true)
    await cli(['workspace', 'add', '.', '--data-dir', dir], { cwd: '/work/acme' })
    expect(fake.routes()).toEqual([['POST', '/workspaces/add', { rootDir: '/work/acme' }]])
  })
})

describe('workspace list', () => {
  it('lists every workspace, key null when it has none', async () => {
    fake.answers['GET /workspaces'] = [
      200,
      {
        version: 1,
        workspaces: [
          {
            id: 'w1',
            name: 'Acme',
            rootDir: '/work/acme',
            profileFile: null,
            createdAt: 1,
            key: 'acme',
            claudeAccount: 'Build login'
          },
          {
            id: 'w2',
            name: 'Home',
            rootDir: '/home/me',
            profileFile: '/home/me/x.clave',
            createdAt: 2
          }
        ],
        lastActiveWorkspaceId: null,
        activeWorkspaceId: null,
        pins: [],
        pinsMigrated: true,
        revision: 3,
        instance: 'i'
      }
    ]
    const result = await cli(['workspace', 'list', '--data-dir', dir, '--json'])
    expect(result.code).toBe(0)
    expect(result.json).toEqual({
      ok: true,
      server,
      workspaces: [
        {
          id: 'w1',
          key: 'acme',
          name: 'Acme',
          rootDir: '/work/acme',
          profileFile: null,
          claudeAccount: 'Build login'
        },
        {
          id: 'w2',
          key: null,
          name: 'Home',
          rootDir: '/home/me',
          profileFile: '/home/me/x.clave',
          claudeAccount: null
        }
      ]
    })
    // The Claude account is the last column (PRDCT-6183).
    expect((await cli(['workspace', 'list', '--data-dir', dir])).stdout).toBe(
      'w1  acme  Acme  /work/acme  Build login\nw2  -  Home  /home/me  -\n'
    )
  })
})

describe('account add', () => {
  it('adds an account and stores the token from stdin', async () => {
    fake.answers['GET /accounts/claude'] = [200, [claudeAccount('default', 'Default', false)]]
    fake.answers['POST /accounts/claude'] = [200, claudeAccount('a2', 'Team', false)]
    fake.answers['POST /accounts/claude/token'] = [200, { windows: [], fetchedAt: 1 }]
    const result = await cli(['account', 'add', 'Team', '--data-dir', dir, '--json'], {
      stdin: `  ${SECRET}\n`
    })
    expect(result.code).toBe(0)
    expect(fake.routes()).toEqual([
      ['GET', '/accounts/claude', undefined],
      ['POST', '/accounts/claude', { label: 'Team' }],
      ['POST', '/accounts/claude/token', { id: 'a2', token: SECRET }]
    ])
    expect(result.json).toEqual({
      ok: true,
      server,
      created: true,
      account: { id: 'a2', label: 'Team', hasToken: true },
      firstRead: { ok: true }
    })
    expect(result.stdout + result.stderr).not.toContain(SECRET)
  })

  it('replaces the token of the account with the same label (created false)', async () => {
    fake.answers['GET /accounts/claude'] = [
      200,
      [claudeAccount('default', 'Default', false), claudeAccount('a2', 'Team', true)]
    ]
    fake.answers['POST /accounts/claude/token'] = [
      200,
      { error: 'Rate limited by the service', reason: undefined }
    ]
    const result = await cli(['account', 'add', 'Team', '--data-dir', dir, '--json'], {
      stdin: SECRET
    })
    expect(result.code).toBe(0)
    expect(fake.routes()).toEqual([
      ['GET', '/accounts/claude', undefined],
      ['POST', '/accounts/claude/token', { id: 'a2', token: SECRET }]
    ])
    expect(result.json).toEqual({
      ok: true,
      server,
      created: false,
      account: { id: 'a2', label: 'Team', hasToken: true },
      firstRead: { ok: false, error: 'Rate limited by the service' }
    })
    expect(result.stderr).toContain('its first usage read failed: Rate limited by the service.')
  })

  it('never prints the token a failed first read quotes, in JSON or in words', async () => {
    for (const json of [true, false]) {
      fake.answers['GET /accounts/claude'] = [200, [claudeAccount('a2', 'Team', true)]]
      fake.answers['POST /accounts/claude/token'] = [
        200,
        { error: `The service refused the token ${SECRET} as expired`, reason: 'unauthorized' }
      ]
      const argv = ['account', 'add', 'Team', '--data-dir', dir, ...(json ? ['--json'] : [])]
      const result = await cli(argv, { stdin: SECRET })
      expect(result.code).toBe(0)
      expect(result.stdout + result.stderr).not.toContain(SECRET)
      expect(result.stdout + result.stderr).not.toContain('RECOGNIZABLE')
      expect(result.stderr).toContain(
        'its first usage read failed: The service refused the token [the token] as expired.'
      )
      if (json)
        expect(result.json.firstRead).toEqual({
          ok: false,
          error: 'The service refused the token [the token] as expired'
        })
    }
  })

  it('removes the account it added when the token is refused, echoing nothing', async () => {
    fake.answers['GET /accounts/claude'] = [200, []]
    fake.answers['POST /accounts/claude'] = [200, claudeAccount('j1', 'Junk', false)]
    fake.answers['POST /accounts/claude/token'] = [
      422,
      { message: `That does not look like a Claude Code token: ${SECRET}` }
    ]
    fake.answers['POST /accounts/claude/remove'] = [200, true]
    const result = await cli(['account', 'add', 'Junk', '--data-dir', dir, '--json'], {
      stdin: SECRET
    })
    expect(result.code).toBe(1)
    expect(fake.routes()).toEqual([
      ['GET', '/accounts/claude', undefined],
      ['POST', '/accounts/claude', { label: 'Junk' }],
      ['POST', '/accounts/claude/token', { id: 'j1', token: SECRET }],
      ['POST', '/accounts/claude/remove', { id: 'j1' }]
    ])
    expect(result.json).toEqual({
      ok: false,
      error:
        'The server answered 422: That does not look like a Claude Code token: [the token]. Nothing was added.'
    })
    expect(result.stdout + result.stderr).not.toContain(SECRET)
  })

  it('keeps an existing account when its new token is refused', async () => {
    fake.answers['GET /accounts/claude'] = [200, [claudeAccount('a2', 'Team', true)]]
    fake.answers['POST /accounts/claude/token'] = [422, { message: 'Not a token' }]
    const result = await cli(['account', 'add', 'Team', '--data-dir', dir], { stdin: SECRET })
    expect(result.code).toBe(1)
    expect(fake.routes().map((r) => r[1])).toEqual(['/accounts/claude', '/accounts/claude/token'])
    expect(result.stderr).toBe(
      'The server answered 422: Not a token. The account keeps the token it had.\n'
    )
  })

  it('refuses two accounts under the label, the Default label and an empty stdin, creating nothing', async () => {
    fake.answers['GET /accounts/claude'] = [
      200,
      [claudeAccount('a1', 'Team', true), claudeAccount('a2', 'Team', false)]
    ]
    const twice = await cli(['account', 'add', 'Team', '--data-dir', dir], { stdin: SECRET })
    expect(twice.code).toBe(1)
    expect(twice.stderr).toBe(
      '2 Claude accounts are labelled "Team": rename one in Clave, then run this again.\n'
    )
    for (const label of ['Default', 'DEFAULT', 'default']) {
      const refused = await cli(['account', 'add', label, '--data-dir', dir], { stdin: SECRET })
      expect(refused.code).toBe(1)
      expect(refused.stderr).toContain("is the machine's own login")
    }
    const empty = await cli(['account', 'add', 'Team', '--data-dir', dir], { stdin: '\n' })
    expect(empty.code).toBe(1)
    expect(empty.stderr).toBe('No setup token on stdin.\n')
    expect(fake.routes().filter((r) => r[0] === 'POST')).toEqual([])
  })

  it('as a real process: the token never in its streams, the refusal exit 1', async () => {
    fake.answers['GET /accounts/claude'] = [200, []]
    fake.answers['POST /accounts/claude'] = [200, claudeAccount('a9', 'Proc', false)]
    fake.answers['POST /accounts/claude/token'] = [200, { windows: [], fetchedAt: 1 }]
    const ok = await spawnCli(['account', 'add', 'Proc', '--data-dir', dir, '--json'], SECRET)
    expect(ok.code).toBe(0)
    expect(JSON.parse(ok.stdout).account).toEqual({ id: 'a9', label: 'Proc', hasToken: true })
    expect(ok.stdout + ok.stderr).not.toContain(SECRET)

    fake.answers['POST /accounts/claude/token'] = [422, { message: `bad token ${SECRET}` }]
    fake.answers['POST /accounts/claude/remove'] = [200, true]
    const refused = await spawnCli(['account', 'add', 'Proc', '--data-dir', dir, '--json'], SECRET)
    expect(refused.code).toBe(1)
    expect(JSON.parse(refused.stdout).ok).toBe(false)
    expect(refused.stdout + refused.stderr).not.toContain(SECRET)
    // The token travels in a request body only, never on the command line.
    expect(
      fake.calls.filter((c) => JSON.stringify(c.body ?? '').includes(SECRET)).map((c) => c.path)
    ).toEqual(['/accounts/claude/token', '/accounts/claude/token'])
    expect(fake.calls.some((c) => c.path.includes(SECRET))).toBe(false)
  })
})

describe('account list and rm', () => {
  beforeEach(() => {
    fake.answers['GET /accounts/claude'] = [
      200,
      [
        claudeAccount('default', 'Default', false),
        claudeAccount('a1', 'Work', true, true),
        claudeAccount('a2', 'Spare', false)
      ]
    ]
  })

  it('lists the accounts without the machine login, never a token', async () => {
    const result = await cli(['account', 'list', '--data-dir', dir, '--json'])
    expect(result.code).toBe(0)
    expect(result.json).toEqual({
      ok: true,
      server,
      accounts: [
        { id: 'a1', label: 'Work', hasToken: true, tokenInvalid: true },
        { id: 'a2', label: 'Spare', hasToken: false, tokenInvalid: false }
      ]
    })
    expect((await cli(['account', 'list', '--data-dir', dir])).stdout).toBe(
      'a1  Work  token refused\na2  Spare  no token\n'
    )
  })

  it('removes the account under the label', async () => {
    fake.answers['POST /accounts/claude/remove'] = [200, true]
    const result = await cli(['account', 'rm', 'Spare', '--data-dir', dir, '--json'])
    expect(result.code).toBe(0)
    expect(fake.routes()).toEqual([
      ['GET', '/accounts/claude', undefined],
      ['POST', '/accounts/claude/remove', { id: 'a2' }]
    ])
    expect(result.json).toEqual({ ok: true, server, removed: { id: 'a2', label: 'Spare' } })
  })

  it('refuses an absent label, an ambiguous one and Default', async () => {
    const absent = await cli(['account', 'rm', 'Nobody', '--data-dir', dir, '--json'])
    expect(absent.code).toBe(1)
    expect(absent.json).toEqual({ ok: false, error: 'No Claude account is labelled "Nobody".' })
    const def = await cli(['account', 'rm', 'Default', '--data-dir', dir])
    expect(def.code).toBe(1)
    fake.answers['GET /accounts/claude'] = [
      200,
      [claudeAccount('a1', 'Dup', true), claudeAccount('a2', 'Dup', true)]
    ]
    const dup = await cli(['account', 'rm', 'Dup', '--data-dir', dir])
    expect(dup.code).toBe(1)
    expect(dup.stderr).toContain('2 Claude accounts are labelled "Dup"')
    expect(fake.routes().filter((r) => r[0] === 'POST')).toEqual([])
  })
})

describe('status', () => {
  it("answers the server's version and name", async () => {
    const result = await cli(['status', '--data-dir', dir, '--json'])
    expect(result.code).toBe(0)
    expect(result.json).toEqual({ ok: true, server, version: '9.1.0', name: 'test-box' })
  })

  it('answers null for a name an older server does not send', async () => {
    fake.answers['GET /server/info'] = [200, { version: '3.0.0', installRef: null, upgrade: {} }]
    expect((await cli(['status', '--data-dir', dir, '--json'])).json).toEqual({
      ok: true,
      server,
      version: '3.0.0',
      name: null
    })
  })

  it('refuses a data folder without a server, in JSON too (a real process)', async () => {
    const result = await spawnCli(['status', '--data-dir', '/tmp/nonexistent-clave-test', '--json'])
    expect(result.code).toBe(1)
    const sentence =
      'No Clave server data at /tmp/nonexistent-clave-test: is the server installed and running?'
    expect(JSON.parse(result.stdout)).toEqual({ ok: false, error: sentence })
    expect(result.stderr).toBe(`${sentence}\n`)
  })

  it('takes CLAVE_DATA_DIR as --data-dir, and --data-dir over it', async () => {
    const viaEnv = await cli(['status', '--json'], { env: { CLAVE_DATA_DIR: dir } })
    expect(viaEnv.json.server).toEqual(server)
    expect(viaEnv.stderr).toBe('')
    const over = await cli(['status', '--json', '--data-dir', '/tmp/nonexistent-clave-test'], {
      env: { CLAVE_DATA_DIR: dir }
    })
    expect(over.code).toBe(1)
  })
})

describe('discovery', () => {
  let daemon
  let app
  let home
  beforeAll(async () => {
    daemon = await fakeServer('daemon-bearer-0123456789abcdef0123456789')
    app = await fakeServer('app-bearer-0123456789abcdef0123456789abcd')
  })
  afterAll(async () => {
    await daemon.close()
    await app.close()
  })
  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'clave-cli-home-'))
    daemon.calls = []
    app.calls = []
    app.answers = {}
  })
  const daemonDir = () => path.join(home, '.local', 'share', 'clave-server')
  const macAppDir = () => path.join(home, 'Library', 'Application Support', 'Clave')

  it('uses the daemon when it alone answers, and says so on stderr', async () => {
    writeDiscovery(daemonDir(), { url: daemon.url, token: daemon.token, ok: true })
    const result = await cli(['status', '--json'], { home, platform: 'darwin' })
    expect(result.code).toBe(0)
    expect(result.json.server).toEqual({ kind: 'daemon', dataDir: daemonDir(), url: daemon.url })
    expect(result.stderr).toBe(`Using the Clave server of the daemon (${daemonDir()}).\n`)
    rmSync(home, { recursive: true, force: true })
  })

  it("uses the app's server when it alone answers, on a Mac and elsewhere", async () => {
    writeDiscovery(macAppDir(), { url: app.url, token: app.token, mode: 'separate', ok: true })
    app.answers['GET /accounts/claude'] = [200, []]
    const mac = await cli(['account', 'list', '--json'], { home, platform: 'darwin' })
    expect(mac.code).toBe(0)
    expect(mac.json.server).toEqual({ kind: 'app', dataDir: macAppDir(), url: app.url })
    expect(mac.stderr).toBe(`Using the Clave server of the Clave app (${macAppDir()}).\n`)
    // Linux reads ~/.config/Clave, or $XDG_CONFIG_HOME/Clave.
    const linuxDir = path.join(home, '.config', 'Clave')
    writeDiscovery(linuxDir, { url: app.url, token: app.token, ok: true })
    expect((await cli(['status', '--json'], { home, platform: 'linux' })).json.server.dataDir).toBe(
      linuxDir
    )
    const xdg = path.join(home, 'xdg')
    writeDiscovery(path.join(xdg, 'Clave'), { url: app.url, token: app.token, ok: true })
    expect(
      (await cli(['status', '--json'], { home, platform: 'linux', env: { XDG_CONFIG_HOME: xdg } }))
        .json.server.dataDir
    ).toBe(path.join(xdg, 'Clave'))
    rmSync(home, { recursive: true, force: true })
  })

  it('refuses when both answer, asking for --data-dir', async () => {
    writeDiscovery(daemonDir(), { url: daemon.url, token: daemon.token })
    writeDiscovery(macAppDir(), { url: app.url, token: app.token, ok: true })
    const result = await cli(['workspace', 'list', '--json'], { home, platform: 'darwin' })
    expect(result.code).toBe(1)
    expect(result.json).toEqual({
      ok: false,
      error: `Both the daemon (${daemonDir()}) and the Clave app (${macAppDir()}) run a Clave server: name one with --data-dir.`
    })
    expect(daemon.calls.map((c) => c.path)).toEqual(['/server/info'])
    rmSync(home, { recursive: true, force: true })
  })

  it('takes an app attached to the daemon as the daemon alone', async () => {
    writeDiscovery(daemonDir(), { url: daemon.url, token: daemon.token })
    writeDiscovery(macAppDir(), {
      url: `${daemon.url}/`,
      token: daemon.token,
      mode: 'attached',
      ok: true
    })
    const result = await cli(['status', '--json'], { home, platform: 'darwin' })
    expect(result.code).toBe(0)
    expect(result.json.server.kind).toBe('daemon')
    rmSync(home, { recursive: true, force: true })
  })

  it('refuses when none answers: no file, a failed app, a dead address, a refused token', async () => {
    const none = await cli(['status', '--json'], { home, platform: 'darwin' })
    expect(none.code).toBe(1)
    expect(none.json.error).toBe(
      'No Clave server answers on this machine: start the Clave app or the server, or name its data folder with --data-dir.'
    )
    // The app's server did not start; the daemon's file names a closed port; then a wrong token.
    writeDiscovery(macAppDir(), {
      url: app.url,
      token: app.token,
      ok: false,
      error: 'attach failed'
    })
    const closed = await fakeServer('x'.repeat(40))
    await closed.close()
    writeDiscovery(daemonDir(), { url: closed.url, token: 'y'.repeat(40) })
    expect((await cli(['status'], { home, platform: 'darwin' })).code).toBe(1)
    writeDiscovery(daemonDir(), {
      url: daemon.url,
      token: 'wrong-token-0123456789abcdef0123456789'
    })
    const refused = await cli(['status'], { home, platform: 'darwin' })
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain('No Clave server answers on this machine')
    expect(app.calls).toEqual([])
    rmSync(home, { recursive: true, force: true })
  })
})

describe('server add, list and rm: the Clave app of this computer (PRDCT-6217)', () => {
  const NAME = 'Build box'
  const ADDRESS = 'http://203.0.113.10:43127'
  let data
  let inbox
  let fakeApps
  let umask
  beforeEach(() => {
    // The modes are checked under a permissive umask, so a file written
    // without its own owner-only mode shows it (this machine may run 077).
    umask = process.umask(0o022)
    data = mkdtempSync(path.join(os.tmpdir(), 'clave-cli-app-'))
    // What the app's engine writes at its first start: the sign of an app's folder.
    writeFileSync(path.join(data, 'Local State'), '{}')
    inbox = path.join(data, 'server-inbox')
    fakeApps = []
  })
  afterEach(() => {
    process.umask(umask)
    for (const app of fakeApps) app.stop()
    rmSync(data, { recursive: true, force: true })
  })

  const requests = () =>
    existsSync(inbox) ? readdirSync(inbox).filter((f) => f.endsWith('.request.json')) : []
  const readRequest = (f) => JSON.parse(readFileSync(path.join(inbox, f), 'utf8'))
  const quick = { resultWaitMs: 2_000, takenWaitMs: 2_000, resultPollMs: 10 }
  /** `app.json` naming a live process (this test's), and nobody taking anything. */
  function appWatching() {
    mkdirSync(inbox, { recursive: true, mode: 0o700 })
    writeFileSync(
      path.join(inbox, 'app.json'),
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })
    )
  }
  const waitFor = async (check) => {
    for (let i = 0; i < 300 && !check(); i++) await new Promise((r) => setTimeout(r, 10))
    expect(check()).toBe(true)
  }
  const writeResult = (id, body, mtime) => {
    mkdirSync(inbox, { recursive: true, mode: 0o700 })
    const file = path.join(inbox, `${id}.result.json`)
    writeFileSync(file, JSON.stringify(body), { mode: 0o600 })
    if (mtime) utimesSync(file, mtime, mtime)
    return file
  }
  const app = (running) => ({ dataDir: data, running })

  /** A running app as the command sees it: `app.json` with a live pid (this
   *  test's), and each request taken, deleted and answered by `answer`. */
  function fakeApp(answer) {
    mkdirSync(inbox, { recursive: true, mode: 0o700 })
    writeFileSync(
      path.join(inbox, 'app.json'),
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })
    )
    const taken = []
    const timer = setInterval(() => {
      for (const f of requests()) {
        const file = path.join(inbox, f)
        const body = readRequest(f)
        unlinkSync(file)
        taken.push(body)
        if (!answer) continue
        const id = f.slice(0, -'.request.json'.length)
        writeFileSync(path.join(inbox, `${id}.result.json`), JSON.stringify(answer(body)), {
          mode: 0o600
        })
      }
    }, 10)
    const running = { taken, stop: () => clearInterval(timer) }
    fakeApps.push(running)
    return running
  }
  const saved = (id, name, url, enabled = true) => ({ id, name, url, enabled })
  function writeConnections(connections) {
    writeFileSync(
      path.join(data, 'server-connections.json'),
      JSON.stringify({ v: 1, connections }),
      { mode: 0o600 }
    )
  }

  describe('parsing', () => {
    it('reads the three verbs', () => {
      expect(parseArgs(['server', 'add', NAME, '--url', ADDRESS, '--json'])).toMatchObject({
        verb: 'server add',
        value: NAME,
        url: ADDRESS,
        json: true
      })
      expect(parseArgs(['server', 'list', '--data-dir', '/d'])).toMatchObject({
        verb: 'server list',
        dataDir: '/d'
      })
      expect(parseArgs(['server', 'rm', NAME])).toMatchObject({ verb: 'server rm', value: NAME })
    })

    it.each([
      [['server'], 'clave server takes add, list or rm.'],
      [['server', 'remove', 'x'], 'clave server takes add, list or rm.'],
      [['server', 'add'], 'clave server add takes one argument, the name.'],
      [['server', 'add', NAME], 'clave server add needs --url <address>.'],
      [['server', 'add', NAME, '--url'], '--url needs a value.'],
      [['server', 'list', 'extra'], 'clave server list takes no argument.'],
      [['server', 'rm', NAME, '--url', ADDRESS], '--url is for clave server add only.'],
      [['workspace', 'add', '.', '--url', ADDRESS], '--url is for clave server add only.'],
      [
        ['server', 'add', NAME, '--url', ADDRESS, '--key', 'k'],
        '--key is for clave workspace add only.'
      ],
      [['server', 'add', NAME, '--url', ADDRESS, '--token', SECRET], 'Unknown option --token.']
    ])('refuses %j as usage (exit 2)', async (argv, sentence) => {
      const result = await cli([...argv, '--json'])
      expect(result.code).toBe(2)
      expect(result.json).toEqual({ ok: false, error: sentence })
      expect(result.stdout + result.stderr).not.toContain('RECOGNIZABLE')
    })
  })

  describe('which app', () => {
    it('refuses a data folder that does not exist, naming it', async () => {
      const missing = path.join(data, 'nope')
      const result = await cli(['server', 'list', '--data-dir', missing, '--json'])
      expect(result.code).toBe(1)
      expect(result.json).toEqual({
        ok: false,
        error: `No Clave app data at ${missing}: open the Clave app once on this computer, or name its data folder with --data-dir.`,
        reason: 'no-app-data'
      })
    })

    it('refuses a folder the app never ran in, so no token waits where no app will take it', async () => {
      const other = mkdtempSync(path.join(os.tmpdir(), 'clave-cli-other-'))
      try {
        const result = await cli(
          ['server', 'add', NAME, '--url', ADDRESS, '--data-dir', other, '--json'],
          { stdin: SECRET }
        )
        expect(result.code).toBe(1)
        expect(result.json).toEqual({
          ok: false,
          error: `${other} is not a Clave app's data folder (it holds none of Local State, server-inbox, server-connections.json): open the Clave app once on this computer, or name its data folder with --data-dir.`,
          reason: 'no-app-data'
        })
        expect(readdirSync(other)).toEqual([])
        // Each sign alone is enough: the engine's file, the inbox, the saved servers.
        for (const sign of ['server-inbox', 'server-connections.json']) {
          const folder = mkdtempSync(path.join(os.tmpdir(), 'clave-cli-sign-'))
          try {
            if (sign === 'server-inbox') mkdirSync(path.join(folder, sign), { mode: 0o700 })
            else writeFileSync(path.join(folder, sign), JSON.stringify({ v: 1, connections: [] }))
            const listed = await cli(['server', 'list', '--data-dir', folder, '--json'])
            expect(listed.code).toBe(0)
          } finally {
            rmSync(folder, { recursive: true, force: true })
          }
        }
      } finally {
        rmSync(other, { recursive: true, force: true })
      }
    })

    it("takes the app's default folder, never CLAVE_DATA_DIR, and never asks a server", async () => {
      const home = mkdtempSync(path.join(os.tmpdir(), 'clave-cli-home-'))
      try {
        const appDir = path.join(home, 'Library', 'Application Support', 'Clave')
        // CLAVE_DATA_DIR names a daemon's folder that answers: the server verbs ignore it.
        const viaEnv = await cli(['server', 'list', '--json'], {
          home,
          platform: 'darwin',
          env: { CLAVE_DATA_DIR: dir }
        })
        expect(viaEnv.code).toBe(1)
        expect(viaEnv.json.error).toContain(`No Clave app data at ${appDir}:`)
        mkdirSync(appDir, { recursive: true })
        writeFileSync(path.join(appDir, 'Local State'), '{}')
        const found = await cli(['server', 'list', '--json'], {
          home,
          platform: 'darwin',
          env: { CLAVE_DATA_DIR: dir }
        })
        expect(found.json).toEqual({
          ok: true,
          app: { dataDir: appDir, running: false },
          servers: [],
          queued: [],
          refused: []
        })
        expect(found.stderr).toBe('')
        expect(fake.calls).toEqual([])
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    })
  })

  describe('server add', () => {
    it('queues the request for a closed app: 0700 inbox, 0600 file, the token on disk only', async () => {
      const result = await cli(
        [
          'server',
          'add',
          `  ${NAME} `,
          '--url',
          '203.0.113.10:43127',
          '--data-dir',
          data,
          '--json'
        ],
        { stdin: `${SECRET}\n` }
      )
      expect(result.code).toBe(0)
      expect(result.json).toEqual({
        ok: true,
        app: app(false),
        queued: true,
        server: { name: NAME, url: ADDRESS }
      })
      expect(result.stdout + result.stderr).not.toContain(SECRET)
      expect(statSync(inbox).mode & 0o777).toBe(0o700)
      const files = requests()
      expect(files).toHaveLength(1)
      expect(files[0]).toMatch(/^[0-9a-f]{32}\.request\.json$/)
      expect(statSync(path.join(inbox, files[0])).mode & 0o777).toBe(0o600)
      const request = readRequest(files[0])
      expect(request).toEqual({
        v: 1,
        op: 'add',
        name: NAME,
        url: ADDRESS,
        token: SECRET,
        at: expect.any(String)
      })
      expect(Date.now() - Date.parse(request.at)).toBeLessThan(60_000)
      expect(readdirSync(inbox).filter((f) => f.endsWith('.tmp'))).toEqual([])
    })

    it('says in words where the token waits', async () => {
      const result = await cli(['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data], {
        stdin: SECRET
      })
      expect(result.code).toBe(0)
      expect(result.stdout).toBe(
        `Queued for the Clave app (${data}): it adds ${NAME} when it next starts. Until then the token waits in ${path.join(inbox, requests()[0])}, readable by you only.\n`
      )
    })

    it('says a running app has not taken it yet, never that it adds it when it next starts', async () => {
      appWatching()
      const result = await cli(['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data], {
        stdin: SECRET,
        io: { resultWaitMs: 100, takenWaitMs: 100, resultPollMs: 10 }
      })
      expect(result.code).toBe(0)
      expect(result.stdout).toBe(
        `Queued for the Clave app (${data}): the app is running but has not taken the request yet (it may be waiting on an earlier one); it adds ${NAME} when it does. Until then the token waits in ${path.join(inbox, requests()[0])}, readable by you only.\n`
      )
    })

    it('waits for a running app and reports what it saved', async () => {
      const running = fakeApp((body) => ({
        v: 1,
        ok: true,
        op: body.op,
        created: true,
        server: { id: 'server-1', name: body.name, url: body.url, enabled: true }
      }))
      const result = await cli(
        ['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data, '--json'],
        { stdin: SECRET, io: quick }
      )
      expect(result.code).toBe(0)
      expect(result.json).toEqual({
        ok: true,
        app: app(true),
        queued: false,
        created: true,
        server: { id: 'server-1', name: NAME, url: ADDRESS, enabled: true }
      })
      expect(running.taken).toHaveLength(1)
      expect(running.taken[0].token).toBe(SECRET)
      // The result is read once and deleted.
      expect(readdirSync(inbox).filter((f) => f.endsWith('.result.json'))).toEqual([])
      expect(result.stdout + result.stderr).not.toContain(SECRET)
      fakeApps.pop().stop()
      fakeApp(() => ({
        v: 1,
        ok: true,
        op: 'add',
        created: false,
        server: saved('server-1', NAME, ADDRESS)
      }))
      const again = await cli(['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data], {
        stdin: SECRET,
        io: quick
      })
      expect(again.stdout).toBe(
        `Replaced the address and token of the server ${NAME} (${ADDRESS}) in the Clave app (${data}).\n`
      )
    })

    it("exits 1 with the app's refusal, the token scrubbed", async () => {
      fakeApp(() => ({ v: 1, ok: false, op: 'add', error: `The app refused ${SECRET}` }))
      const result = await cli(
        ['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data, '--json'],
        { stdin: SECRET, io: quick }
      )
      expect(result.code).toBe(1)
      expect(result.json).toEqual({
        ok: false,
        error: 'The app refused [the token].',
        reason: 'refused'
      })
      expect(result.stderr).toBe('The app refused [the token].\n')
      expect(result.stdout + result.stderr).not.toContain(SECRET)
    })

    it('reports queued when a running app has not taken the request in time', async () => {
      appWatching()
      const result = await cli(
        ['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data, '--json'],
        { stdin: SECRET, io: { resultWaitMs: 100, takenWaitMs: 100, resultPollMs: 10 } }
      )
      expect(result.code).toBe(0)
      expect(result.json).toMatchObject({ queued: true, app: app(true) })
      expect(requests()).toHaveLength(1)
    })

    it('never says queued once the app took the request: it waits longer, then refuses', async () => {
      fakeApp(null)
      const result = await cli(
        ['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data, '--json'],
        { stdin: SECRET, io: { resultWaitMs: 100, takenWaitMs: 100, resultPollMs: 10 } }
      )
      expect(result.code).toBe(1)
      expect(result.json).toEqual({
        ok: false,
        error: `The Clave app (${data}) took the request for ${NAME} but did not answer: run clave server list to see whether it was done.`,
        reason: 'unanswered'
      })
      expect(result.stdout + result.stderr).not.toContain(SECRET)
    })

    it('reports a late answer from an app that took the request', async () => {
      appWatching()
      const late = setInterval(() => {
        for (const f of requests()) {
          unlinkSync(path.join(inbox, f))
          const id = f.slice(0, -'.request.json'.length)
          setTimeout(
            () =>
              writeResult(id, {
                v: 1,
                ok: true,
                op: 'add',
                created: true,
                server: saved('server-1', NAME, ADDRESS)
              }),
            300
          )
        }
      }, 10)
      fakeApps.push({ stop: () => clearInterval(late) })
      const result = await cli(
        ['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data, '--json'],
        { stdin: SECRET, io: { resultWaitMs: 100, takenWaitMs: 3_000, resultPollMs: 10 } }
      )
      expect(result.code).toBe(0)
      expect(result.json).toMatchObject({ queued: false, created: true })
    })

    it('tells a command still waiting that a newer one for the same name replaced its request', async () => {
      appWatching()
      const first = cli(
        ['server', 'add', NAME, '--url', 'http://198.51.100.1:1', '--data-dir', data, '--json'],
        { stdin: SECRET, io: { resultWaitMs: 5_000, takenWaitMs: 5_000, resultPollMs: 10 } }
      )
      await waitFor(() => requests().length === 1)
      const second = await cli(
        ['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data, '--json'],
        {
          stdin: 'second-token-0123456789',
          io: { resultWaitMs: 100, takenWaitMs: 100, resultPollMs: 10 }
        }
      )
      expect(second.json).toMatchObject({ queued: true })
      const replaced = await first
      expect(replaced.code).toBe(1)
      expect(replaced.json).toEqual({
        ok: false,
        error: `A newer clave server add for "${NAME}" replaced this request: its address and token are the ones the app saves.`,
        reason: 'withdrawn'
      })
      expect(
        requests()
          .map(readRequest)
          .map((r) => r.url)
      ).toEqual([ADDRESS])
      // The answer was read by the command it was meant for: none left over.
      expect(readdirSync(inbox).filter((f) => f.endsWith('.result.json'))).toEqual([])
    })

    it('takes a dead pid in app.json as a closed app', async () => {
      mkdirSync(inbox, { recursive: true, mode: 0o700 })
      writeFileSync(path.join(inbox, 'app.json'), JSON.stringify({ pid: 2 ** 30, startedAt: 'x' }))
      const result = await cli(
        ['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data, '--json'],
        { stdin: SECRET, io: { resultWaitMs: 10_000, resultPollMs: 10 } }
      )
      expect(result.json).toMatchObject({ queued: true, app: app(false) })
    })

    it('replaces a queued request for the same name: the latest wins', async () => {
      const first = { stdin: SECRET }
      await cli(
        ['server', 'add', NAME, '--url', 'http://198.51.100.1:1', '--data-dir', data],
        first
      )
      await cli(['server', 'add', 'Other box', '--url', ADDRESS, '--data-dir', data], first)
      await cli(['server', 'add', ` ${NAME}`, '--url', ADDRESS, '--data-dir', data], {
        stdin: 'second-token-0123456789'
      })
      const queued = requests().map(readRequest)
      expect(queued.map((r) => [r.name, r.url, r.token]).sort()).toEqual([
        [NAME, ADDRESS, 'second-token-0123456789'],
        ['Other box', ADDRESS, SECRET]
      ])
    })

    it.each([
      [
        'file:///etc/passwd',
        'Enter a valid Clave server base address without credentials, path, query or fragment.'
      ],
      [
        'http://user:pw@host:1',
        'Enter a valid Clave server base address without credentials, path, query or fragment.'
      ],
      [
        'http://host:1/path',
        'Enter a valid Clave server base address without credentials, path, query or fragment.'
      ],
      [
        'http://host:1/?a=b',
        'Enter a valid Clave server base address without credentials, path, query or fragment.'
      ],
      [
        'http://host:1/#frag',
        'Enter a valid Clave server base address without credentials, path, query or fragment.'
      ],
      [
        'http://',
        'Enter a valid Clave server base address without credentials, path, query or fragment.'
      ]
    ])('refuses the address %s (exit 1), writing nothing', async (url, sentence) => {
      const result = await cli(
        ['server', 'add', NAME, '--url', url, '--data-dir', data, '--json'],
        {
          stdin: SECRET
        }
      )
      expect(result.code).toBe(1)
      expect(result.json).toEqual({ ok: false, error: sentence })
      expect(existsSync(inbox)).toBe(false)
    })

    it('queues the origin of an address: a bare host:port gets http://, a trailing slash goes', () => {
      expect(normalizeServerUrl('203.0.113.10:43127')).toBe(ADDRESS)
      expect(normalizeServerUrl('https://box.example.test/')).toBe('https://box.example.test')
      expect(normalizeServerUrl('HTTP://Box.Example.Test:8080')).toBe(
        'http://box.example.test:8080'
      )
    })

    it('refuses a bad name or token (exit 1), writing nothing', async () => {
      const cases = [
        [
          ['server', 'add', '   ', '--url', ADDRESS],
          SECRET,
          'Enter a server name of at most 120 characters.'
        ],
        [
          ['server', 'add', 'x'.repeat(121), '--url', ADDRESS],
          SECRET,
          'Enter a server name of at most 120 characters.'
        ],
        [['server', 'add', NAME, '--url', ADDRESS], '\n  \n', 'No server token on stdin.'],
        [
          ['server', 'add', NAME, '--url', ADDRESS],
          'x'.repeat(8193),
          'Enter a valid bearer token of at most 8192 characters.'
        ],
        [
          ['server', 'add', NAME, '--url', ADDRESS],
          `${SECRET}\nsecond line`,
          'Enter a valid bearer token of at most 8192 characters.'
        ]
      ]
      for (const [argv, stdin, sentence] of cases) {
        const result = await cli([...argv, '--data-dir', data, '--json'], { stdin })
        expect(result.code).toBe(1)
        expect(result.json).toEqual({ ok: false, error: sentence })
        expect(result.stdout + result.stderr).not.toContain(SECRET)
      }
      expect(existsSync(inbox)).toBe(false)
    })

    it('refuses an inbox that is a link', async () => {
      const elsewhere = path.join(data, 'elsewhere')
      mkdirSync(elsewhere)
      symlinkSync(elsewhere, inbox)
      const result = await cli(['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data], {
        stdin: SECRET
      })
      expect(result.code).toBe(1)
      expect(result.stderr).toContain('is a link or not a folder of yours')
      expect(readdirSync(elsewhere)).toEqual([])
    })

    it('as a real process: the token never in its streams, the request queued', async () => {
      const result = await spawnCli(
        ['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data, '--json'],
        SECRET
      )
      expect(result.code).toBe(0)
      expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, queued: true })
      expect(result.stdout + result.stderr).not.toContain('RECOGNIZABLE')
      expect(requests().map(readRequest)[0].token).toBe(SECRET)
    })
  })

  describe('server rm', () => {
    it('drops a queued request, and says so', async () => {
      await cli(['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data], { stdin: SECRET })
      const result = await cli(['server', 'rm', NAME, '--data-dir', data, '--json'])
      expect(result.code).toBe(0)
      expect(result.json).toEqual({
        ok: true,
        app: app(false),
        queued: false,
        dequeued: 1,
        server: { name: NAME }
      })
      expect(requests()).toEqual([])
      await cli(['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data], { stdin: SECRET })
      expect((await cli(['server', 'rm', NAME, '--data-dir', data])).stdout).toBe(
        `Removed "${NAME}" from the queue of the Clave app (${data}).\n`
      )
    })

    it('tells a command still waiting that its request was withdrawn', async () => {
      appWatching()
      const waiting = cli(['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data, '--json'], {
        stdin: SECRET,
        io: { resultWaitMs: 5_000, takenWaitMs: 5_000, resultPollMs: 10 }
      })
      await waitFor(() => requests().length === 1)
      const rm = await cli(['server', 'rm', NAME, '--data-dir', data, '--json'])
      expect(rm.json).toMatchObject({ ok: true, dequeued: 1 })
      const withdrawn = await waiting
      expect(withdrawn.code).toBe(1)
      expect(withdrawn.json).toEqual({
        ok: false,
        error: `clave server rm "${NAME}" withdrew this request.`,
        reason: 'withdrawn'
      })
    })

    it('queues the removal of a saved server for a closed app', async () => {
      writeConnections([{ ...saved('server-1', NAME, ADDRESS), credentialRef: 'sealed' }])
      const result = await cli(['server', 'rm', NAME, '--data-dir', data, '--json'])
      expect(result.code).toBe(0)
      expect(result.json).toEqual({
        ok: true,
        app: app(false),
        queued: true,
        dequeued: 0,
        server: { name: NAME }
      })
      expect(requests().map(readRequest)).toEqual([
        { v: 1, op: 'remove', name: NAME, at: expect.any(String) }
      ])
      expect((await cli(['server', 'rm', NAME, '--data-dir', data])).stdout).toBe(
        `Queued for the Clave app (${data}): it removes ${NAME} when it next starts.\n`
      )
    })

    it('removes a saved server through a running app', async () => {
      writeConnections([{ ...saved('server-1', NAME, ADDRESS), credentialRef: 'sealed' }])
      const running = fakeApp((body) => ({
        v: 1,
        ok: true,
        op: body.op,
        server: saved('server-1', NAME, ADDRESS)
      }))
      const result = await cli(['server', 'rm', NAME, '--data-dir', data, '--json'], { io: quick })
      expect(result.code).toBe(0)
      expect(result.json).toEqual({
        ok: true,
        app: app(true),
        queued: false,
        dequeued: 0,
        server: saved('server-1', NAME, ADDRESS)
      })
      expect(running.taken).toEqual([{ v: 1, op: 'remove', name: NAME, at: expect.any(String) }])
    })

    it('refuses a name neither saved nor queued (exit 1)', async () => {
      writeConnections([{ ...saved('server-1', 'Other box', ADDRESS), credentialRef: 'sealed' }])
      const result = await cli(['server', 'rm', 'Nobody', '--data-dir', data, '--json'])
      expect(result.code).toBe(1)
      expect(result.json).toEqual({
        ok: false,
        error: `No server named "Nobody" in the Clave app (${data}).`,
        reason: 'not-found'
      })
      expect(requests()).toEqual([])
    })
  })

  describe('server list', () => {
    it('lists the saved servers and the queue, never a credential or a token', async () => {
      writeConnections([
        {
          ...saved('server-1', NAME, ADDRESS),
          credentialRef: 'SENTINEL-CREDENTIAL-REF',
          extra: 'SENTINEL-EXTRA'
        },
        {
          ...saved('server-2', 'Spare box', 'https://box.example.test', false),
          credentialRef: 'SENTINEL-CREDENTIAL-REF'
        }
      ])
      await cli(['server', 'add', 'Next box', '--url', '198.51.100.9:1', '--data-dir', data], {
        stdin: SECRET
      })
      const [file] = requests()
      const request = readRequest(file)
      const threeHours = new Date(Date.now() - 3 * 3600_000 - 5_000).toISOString()
      writeFileSync(path.join(inbox, file), JSON.stringify({ ...request, at: threeHours }), {
        mode: 0o600
      })
      const result = await cli(['server', 'list', '--data-dir', data, '--json'])
      expect(result.code).toBe(0)
      expect(result.json).toEqual({
        ok: true,
        app: app(false),
        servers: [
          saved('server-1', NAME, ADDRESS),
          saved('server-2', 'Spare box', 'https://box.example.test', false)
        ],
        queued: [
          {
            name: 'Next box',
            op: 'add',
            url: 'http://198.51.100.9:1',
            queuedAt: threeHours,
            ageSeconds: expect.any(Number)
          }
        ],
        refused: []
      })
      expect(result.json.queued[0].ageSeconds).toBeGreaterThanOrEqual(3 * 3600)
      const words = await cli(['server', 'list', '--data-dir', data])
      expect(words.stdout).toBe(
        [
          `Servers of the Clave app (${data}):`,
          `server-1  ${NAME}  ${ADDRESS}  enabled`,
          'server-2  Spare box  https://box.example.test  disconnected',
          'queued add  Next box  http://198.51.100.9:1  queued 3 h ago',
          ''
        ].join('\n')
      )
      for (const out of [result, words]) {
        expect(out.stdout + out.stderr).not.toContain('SENTINEL')
        expect(out.stdout + out.stderr).not.toContain(SECRET)
      }
    })

    it('lists what the app refused while nobody waited, until a new command for that name', async () => {
      const refusal = 'Secure credential storage is unavailable on this computer.'
      const twoHours = new Date(Date.now() - 2 * 3600_000 - 5_000)
      writeResult(
        'a'.repeat(32),
        { v: 1, ok: false, op: 'add', name: NAME, error: refusal },
        twoHours
      )
      // A request a later command withdrew is not a refusal to show.
      writeResult('b'.repeat(32), {
        v: 1,
        ok: false,
        op: 'add',
        name: 'Other box',
        withdrawn: true,
        error: 'replaced'
      })
      // An answer that was a success is not one either.
      writeResult('c'.repeat(32), {
        v: 1,
        ok: true,
        op: 'add',
        server: saved('server-9', 'Third box', ADDRESS)
      })
      const result = await cli(['server', 'list', '--data-dir', data, '--json'])
      expect(result.json).toEqual({
        ok: true,
        app: app(false),
        servers: [],
        queued: [],
        refused: [
          {
            name: NAME,
            op: 'add',
            error: refusal,
            refusedAt: expect.any(String),
            ageSeconds: expect.any(Number)
          }
        ]
      })
      expect(result.json.refused[0].ageSeconds).toBeGreaterThanOrEqual(2 * 3600)
      expect((await cli(['server', 'list', '--data-dir', data])).stdout).toBe(
        [
          `Servers of the Clave app (${data}):`,
          `refused add  ${NAME}  2 h ago: ${refusal}`,
          ''
        ].join('\n')
      )
      // A new add for that name settles the old refusal.
      await cli(['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data], { stdin: SECRET })
      expect((await cli(['server', 'list', '--data-dir', data, '--json'])).json.refused).toEqual([])
    })

    it('answers an empty list with no document and no inbox, creating neither', async () => {
      const result = await cli(['server', 'list', '--data-dir', data, '--json'])
      expect(result.json).toEqual({
        ok: true,
        app: app(false),
        servers: [],
        queued: [],
        refused: []
      })
      expect((await cli(['server', 'list', '--data-dir', data])).stdout).toBe(
        `No server is saved in the Clave app (${data}).\n`
      )
      expect(existsSync(inbox)).toBe(false)
    })

    it('refuses a document it cannot read', async () => {
      writeFileSync(path.join(data, 'server-connections.json'), '{bad')
      const result = await cli(['server', 'list', '--data-dir', data])
      expect(result.code).toBe(1)
      expect(result.stderr).toBe(
        `${path.join(data, 'server-connections.json')} could not be read.\n`
      )
    })
  })

  it('deletes the results and half files an hour old, and keeps the fresh ones', async () => {
    mkdirSync(inbox, { recursive: true, mode: 0o700 })
    const old = new Date(Date.now() - 2 * 3600_000)
    const names = ['a.result.json', 'b.tmp', 'c.result.json', 'd.tmp']
    for (const name of names) writeFileSync(path.join(inbox, name), '{}', { mode: 0o600 })
    utimesSync(path.join(inbox, 'a.result.json'), old, old)
    utimesSync(path.join(inbox, 'b.tmp'), old, old)
    await cli(['server', 'list', '--data-dir', data])
    expect(readdirSync(inbox).sort()).toEqual(['c.result.json', 'd.tmp'])
  })

  it('clears only the refusals of the name a command names, and none a command may still wait on', async () => {
    writeConnections([{ ...saved('server-1', NAME, ADDRESS), credentialRef: 'sealed' }])
    const twoHours = new Date(Date.now() - 2 * 3600_000)
    const refusal = (name) => ({ v: 1, ok: false, op: 'add', name, error: 'Refused.' })
    writeResult('a'.repeat(32), refusal(NAME), twoHours)
    writeResult('b'.repeat(32), refusal('Other box'), twoHours)
    // Fresh: a command for that name may still be polling for it.
    writeResult('c'.repeat(32), refusal(NAME))
    const rm = await cli(['server', 'rm', NAME, '--data-dir', data, '--json'])
    expect(rm.json).toMatchObject({ ok: true, queued: true })
    const listed = (await cli(['server', 'list', '--data-dir', data, '--json'])).json.refused
    expect(listed.map((r) => [r.name, r.ageSeconds < 60])).toEqual([
      ['Other box', false],
      [NAME, true]
    ])
  })

  it('spares a refusal for as long as a command waits on it, the two waits together', async () => {
    const refusal = { v: 1, ok: false, op: 'add', name: NAME, error: 'Refused.' }
    const io = { resultWaitMs: 1_000, takenWaitMs: 1_000, resultPollMs: 10 }
    writeResult('e'.repeat(32), refusal, new Date(Date.now() - 1_800))
    writeResult('f'.repeat(32), refusal, new Date(Date.now() - 2_400))
    await cli(['server', 'add', NAME, '--url', ADDRESS, '--data-dir', data], { stdin: SECRET, io })
    expect(readdirSync(inbox).filter((f) => f.endsWith('.result.json'))).toEqual([
      `${'e'.repeat(32)}.result.json`
    ])
  })

  it('withdraws nothing the app took first: no answer written, nothing counted', () => {
    mkdirSync(inbox, { recursive: true, mode: 0o700 })
    const id = 'd'.repeat(32)
    const gone = { file: path.join(inbox, `${id}.request.json`), op: 'add', name: NAME }
    expect(withdraw(inbox, gone, 'replaced')).toBe(false)
    expect(existsSync(path.join(inbox, `${id}.result.json`))).toBe(false)
    writeFileSync(gone.file, '{}', { mode: 0o600 })
    expect(withdraw(inbox, gone, 'replaced')).toBe(true)
    expect(JSON.parse(readFileSync(path.join(inbox, `${id}.result.json`), 'utf8'))).toEqual({
      v: 1,
      ok: false,
      op: 'add',
      name: NAME,
      withdrawn: true,
      error: 'replaced'
    })
  })

  it('keeps an unread refusal a week, not an hour', async () => {
    const refusal = { v: 1, ok: false, op: 'add', name: NAME, error: 'Refused.' }
    const hours = new Date(Date.now() - 2 * 3600_000)
    const days = new Date(Date.now() - 8 * 86_400_000)
    writeResult('kept', refusal, hours)
    writeResult('old', refusal, days)
    writeResult('withdrawn', { ...refusal, withdrawn: true }, hours)
    await cli(['server', 'list', '--data-dir', data])
    expect(readdirSync(inbox).sort()).toEqual(['kept.result.json'])
  })

  it.each([
    [['server', 'add', NAME, '--url', ADDRESS]],
    [['server', 'list']],
    [['server', 'rm', NAME]]
  ])('refuses %j on Windows (exit 1), writing nothing', async (argv) => {
    const result = await cli([...argv, '--data-dir', data, '--json'], {
      stdin: SECRET,
      platform: 'win32'
    })
    expect(result.code).toBe(1)
    expect(result.json).toEqual({
      ok: false,
      error:
        'clave server is not served on Windows yet: add the server in the Clave app, Settings → Servers.'
    })
    expect(existsSync(inbox)).toBe(false)
  })
})

// PRDCT-6246: the add-ons of a server (docs/addons.md).
describe('addon add, list and remove', () => {
  const SHA = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
  const OLD_SHA = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210'
  const TEXT = '{"$schema":"clave-addon/1.0","id":"tasks","name":"Tasks","version":"1.0.0"}\n'
  let folder

  beforeAll(() => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'clave-cli-addon-'))
    mkdirSync(path.join(folder, 'addons'))
    writeFileSync(path.join(folder, 'addons', 'tasks.json'), TEXT)
  })

  afterAll(() => rmSync(folder, { recursive: true, force: true }))

  const added = {
    id: 'tasks',
    name: 'Tasks',
    version: '1.0.0',
    sha256: SHA,
    replaced: false
  }

  it('parses the three verbs and refuses a missing argument', () => {
    expect(parseArgs(['addon', 'add', 'x.json'])).toMatchObject({
      verb: 'addon add',
      value: 'x.json'
    })
    expect(parseArgs(['addon', 'list', '--json'])).toMatchObject({ verb: 'addon list', json: true })
    expect(parseArgs(['addon', 'rm', 'tasks'])).toMatchObject({
      verb: 'addon rm',
      value: 'tasks'
    })
    // The verb's first name, kept as a silent alias.
    expect(parseArgs(['addon', 'remove', 'tasks'])).toMatchObject({
      verb: 'addon rm',
      value: 'tasks'
    })
    for (const [argv, sentence] of [
      [['addon'], 'clave addon takes add, list or rm.'],
      [['addon', 'add'], 'clave addon add takes one argument, the file.'],
      [['addon', 'rm'], 'clave addon rm takes one argument, the id.'],
      [['addon', 'remove'], 'clave addon rm takes one argument, the id.'],
      [['addon', 'list', 'x'], 'clave addon list takes no argument.']
    ])
      expect(() => parseArgs(argv)).toThrow(sentence)
  })

  it('reads the file here and posts its text with its absolute path, in JSON and in words', async () => {
    fake.answers['POST /addons/add'] = [200, added]
    const result = await cli(['addon', 'add', 'addons/tasks.json', '--data-dir', dir, '--json'], {
      cwd: folder
    })
    expect(result.code).toBe(0)
    expect(fake.routes()).toEqual([
      ['POST', '/addons/add', { content: TEXT, source: path.join(folder, 'addons', 'tasks.json') }]
    ])
    expect(result.json).toEqual({ ok: true, server, ...added })
    const plain = await cli(['addon', 'add', 'addons/tasks.json', '--data-dir', dir], {
      cwd: folder
    })
    expect(plain.code).toBe(0)
    expect(plain.stdout).toBe('added tasks 1.0.0 0123456789ab\n')
  })

  it('says what a second add with the same id replaced', async () => {
    const replaced = {
      ...added,
      version: '1.1.0',
      replaced: true,
      previousVersion: '1.0.0',
      previousSha256: OLD_SHA
    }
    fake.answers['POST /addons/add'] = [200, replaced]
    const plain = await cli(['addon', 'add', path.join(folder, 'addons', 'tasks.json')], {
      env: { CLAVE_DATA_DIR: dir }
    })
    expect(plain.code).toBe(0)
    expect(plain.stdout).toBe('replaced tasks 1.1.0 0123456789ab (was 1.0.0 fedcba987654)\n')
    const json = await cli(['addon', 'add', path.join(folder, 'addons', 'tasks.json'), '--json'], {
      env: { CLAVE_DATA_DIR: dir }
    })
    expect(json.json).toEqual({ ok: true, server, ...replaced })
  })

  it("prints the server's refusal naming the field, and exits 1", async () => {
    fake.answers['POST /addons/add'] = [
      422,
      { _tag: 'AddonRefused', message: 'match.key: must be a non-empty string', field: 'match.key' }
    ]
    const plain = await cli(['addon', 'add', 'addons/tasks.json', '--data-dir', dir], {
      cwd: folder
    })
    expect(plain.code).toBe(1)
    expect(plain.stdout).toBe('')
    expect(plain.stderr).toBe('match.key: must be a non-empty string.\n')
    const json = await cli(['addon', 'add', 'addons/tasks.json', '--data-dir', dir, '--json'], {
      cwd: folder
    })
    expect(json.code).toBe(1)
    expect(json.json).toEqual({
      ok: false,
      error: 'match.key: must be a non-empty string.',
      reason: 'refused',
      field: 'match.key'
    })
  })

  it('refuses a file it cannot read, calling no route', async () => {
    const result = await cli(['addon', 'add', 'missing.json', '--data-dir', dir], { cwd: folder })
    expect(result.code).toBe(1)
    expect(result.stderr).toBe(`Could not read ${path.join(folder, 'missing.json')} (ENOENT).\n`)
    expect(fake.routes()).toEqual([])
  })

  it('lists the add-ons, one line each', async () => {
    const addons = [
      {
        id: 'tasks',
        name: 'Tasks',
        version: '1.0.0',
        sha256: SHA,
        addedAt: '2026-12-01T10:00:00.000Z',
        source: '/work/acme/tasks.json',
        pages: 2,
        routines: 1
      }
    ]
    fake.answers['GET /addons'] = [200, { addons }]
    const json = await cli(['addon', 'list', '--data-dir', dir, '--json'])
    expect(json.code).toBe(0)
    expect(json.json).toEqual({ ok: true, server, addons })
    expect((await cli(['addon', 'list', '--data-dir', dir])).stdout).toBe(
      'tasks 1.0.0 0123456789ab 2 pages · 1 routines\n'
    )
    fake.answers['GET /addons'] = [200, { addons: [] }]
    expect((await cli(['addon', 'list', '--data-dir', dir])).stdout).toBe('No add-ons.\n')
  })

  it('removes an add-on, and refuses an id that is not added (exit 1)', async () => {
    fake.answers['POST /addons/remove'] = [200, { removed: true }]
    const json = await cli(['addon', 'rm', 'tasks', '--data-dir', dir, '--json'])
    expect(json.code).toBe(0)
    expect(fake.routes()).toEqual([['POST', '/addons/remove', { id: 'tasks' }]])
    expect(json.json).toEqual({ ok: true, server, removed: true })
    // `remove` is the same verb, unsaid.
    expect((await cli(['addon', 'remove', 'tasks', '--data-dir', dir])).stdout).toBe(
      'removed tasks\n'
    )
    fake.answers['POST /addons/remove'] = [200, { removed: false }]
    const absent = await cli(['addon', 'rm', 'tasks', '--data-dir', dir, '--json'])
    expect(absent.code).toBe(1)
    expect(absent.json).toEqual({
      ok: false,
      error: 'No add-on tasks on this server.',
      reason: 'not-found'
    })
  })

  it.each([
    [['addon', 'add', 'addons/tasks.json'], 'clave addon add'],
    [['addon', 'list'], 'clave addon list'],
    [['addon', 'rm', 'tasks'], 'clave addon rm']
  ])('says the server is too old when the route of %j is not there', async (argv, command) => {
    const result = await cli([...argv, '--data-dir', dir], { cwd: folder })
    expect(result.code).toBe(1)
    expect(result.stderr).toBe(`This Clave server is too old for \`${command}\`: update it.\n`)
  })
})

describe('help', () => {
  it('prints the usage on stdout and exits 0', async () => {
    const result = await spawnCli(['--help'])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('account add <label>')
    expect(result.stdout).toContain('addon add <file>')
    expect(result.stdout).toContain('CLAVE_DATA_DIR')
  })
})

describe('shipping', () => {
  it('ships in the app as cli/clave.mjs, where the launcher looks for it', () => {
    const yml = readFileSync(path.join(path.dirname(SCRIPT), '..', 'electron-builder.yml'), 'utf8')
    expect(yml).toMatch(/^ {2}- from: scripts\/clave\.mjs\n {4}to: cli\/clave\.mjs$/m)
  })
})
