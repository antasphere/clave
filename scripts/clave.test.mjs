/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JS test helpers */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { USAGE, parseArgs, run } from './clave.mjs'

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
  { stdin = '', home, platform = 'linux', env = {}, cwd = '/work/here' } = {}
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
    err: (t) => (stderr += t)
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

describe('help', () => {
  it('prints the usage on stdout and exits 0', async () => {
    const result = await spawnCli(['--help'])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('account add <label>')
    expect(result.stdout).toContain('CLAVE_DATA_DIR')
  })
})

describe('shipping', () => {
  it('ships in the app as cli/clave.mjs, where the launcher looks for it', () => {
    const yml = readFileSync(path.join(path.dirname(SCRIPT), '..', 'electron-builder.yml'), 'utf8')
    expect(yml).toMatch(/^ {2}- from: scripts\/clave\.mjs\n {4}to: cli\/clave\.mjs$/m)
  })
})
