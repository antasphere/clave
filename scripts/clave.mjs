#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JS, run from a shell */
// `clave`: a Clave server's workspaces and Claude accounts, set from a shell
// (PRDCT-5824, docs/clave-command.md).
//
// The command finds the server the way a person would: the daemon's data
// folder first, the Clave app's own second, each one's `clave-server.json`
// (the address and the bearer token, owner-only) kept only when the server
// it names answers. It then calls the same HTTP endpoints the app's settings
// use (`packages/contract/src/settings/api.ts`).
//
// One plain Node ESM file with no dependency: it runs on the server's Node
// from an install's release, and on the app's own runtime
// (`ELECTRON_RUN_AS_NODE=1`) from the app's resources.
//
// A token is read from stdin in full and goes out in a request body only:
// never an argument (a process list shows those to every user of the
// machine), never printed, never echoed back in an error.
//
// `--json` and the exit codes are a contract other tools build against:
// one object on stdout, 0 done, 1 refused (one sentence on stderr), 2 usage.
import { readFileSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const USAGE = `Usage: clave <command> [--json] [--data-dir <dir>]

  workspace add <dir> [--key <key>] [--name <name>] [--profile <file>] [--account <label>]
                        register a folder as a workspace of the server; the same
                        folder again is answered as it stands. --account names the
                        Claude account its sessions run on when none is picked
  workspace list        the workspaces of the server
  account add <label>   add a Claude account with the setup token read from stdin;
                        the same label again replaces its token
  account list          the Claude accounts, never a token
  account rm <label>    remove a Claude account
  status                which server answers, and its version

  --json                one JSON object on stdout
  --data-dir <dir>      the server's data folder (CLAVE_DATA_DIR in the environment
                        does the same). Without it: the daemon's
                        (~/.local/share/clave-server) or the Clave app's, whichever
                        answers.

Exit: 0 done, 1 refused, 2 usage.`

/** How long a server has to answer the discovery's probe. */
const PROBE_MS = 2000
/** How long any other call may take (a token's first usage read included). */
const CALL_MS = 60_000

const DEFAULT_LABEL = 'default'
const DEFAULT_ACCOUNT_ID = 'default'

/** A failure the command explains in one sentence and exits on. */
export class Refusal extends Error {
  constructor(message, code = 1) {
    super(message)
    this.code = code
  }
}

/** The server answered with an HTTP error. */
class HttpRefusal extends Refusal {
  constructor(message, status) {
    super(message, 1)
    this.status = status
  }
}

const usage = (sentence) => new Refusal(sentence, 2)

const VERBS = {
  'workspace add': { positional: 1, options: ['--key', '--name', '--profile', '--account'] },
  'workspace list': { positional: 0, options: [] },
  'account add': { positional: 1, options: [] },
  'account list': { positional: 0, options: [] },
  'account rm': { positional: 1, options: [] },
  status: { positional: 0, options: [] }
}
const VALUE_OPTIONS = ['--data-dir', '--key', '--name', '--profile', '--account']

/**
 * The command line, unresolved: paths stay as given (`run` resolves them
 * against the caller's folder). Throws a usage Refusal (code 2).
 */
export function parseArgs(argv) {
  const words = []
  const values = {}
  let json = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') return { help: true, json: argv.includes('--json') }
    if (arg === '--json') {
      json = true
      continue
    }
    const eq = arg.indexOf('=')
    const name = arg.startsWith('--') && eq > 0 ? arg.slice(0, eq) : arg
    if (VALUE_OPTIONS.includes(name)) {
      let value
      if (name !== arg) value = arg.slice(eq + 1)
      else {
        value = argv[i + 1]
        if (value === undefined || value.startsWith('--')) throw usage(`${name} needs a value.`)
        i++
      }
      if (!value) throw usage(`${name} needs a value.`)
      if (name in values) throw usage(`${name} is given twice.`)
      values[name] = value
      continue
    }
    // Up to its `=` only: a secret passed as `--token=<value>` is never echoed.
    if (arg.startsWith('-') && arg !== '-')
      throw usage(`Unknown option ${eq > 0 ? arg.slice(0, eq) : arg}.`)
    words.push(arg)
  }
  if (words.length === 0) throw usage('Which command? Run clave --help for the list.')
  const verb = words[0] === 'status' ? 'status' : words.slice(0, 2).join(' ')
  const spec = VERBS[verb]
  // A command word is echoed only when it is one of the command's own: a
  // value typed in the wrong place (a token among them) never is.
  if (!spec) {
    const subs = { workspace: 'add or list', account: 'add, list or rm' }[words[0]]
    throw usage(
      subs ? `clave ${words[0]} takes ${subs}.` : 'Unknown command: run clave --help for the list.'
    )
  }
  const positional = words.slice(verb.split(' ').length)
  if (positional.length !== spec.positional)
    throw usage(
      spec.positional === 0
        ? `clave ${verb} takes no argument.`
        : `clave ${verb} takes one argument, ${verb.startsWith('workspace') ? 'the folder' : 'the label'}.`
    )
  for (const option of Object.keys(values))
    if (option !== '--data-dir' && !spec.options.includes(option))
      throw usage(`${option} is for clave workspace add only.`)
  return {
    help: false,
    json,
    verb,
    value: positional[0],
    dataDir: values['--data-dir'] ?? null,
    key: values['--key'],
    name: values['--name'],
    profile: values['--profile'],
    account: values['--account']
  }
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

/** The two data folders a server of this machine may keep its discovery file in. */
export function candidateDirs({ home, platform, env }) {
  const appDir =
    platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support', 'Clave')
      : path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Clave')
  return [
    { kind: 'daemon', dataDir: path.join(home, '.local', 'share', 'clave-server') },
    { kind: 'app', dataDir: appDir }
  ]
}

/** `<dataDir>/clave-server.json`, or why it names no server. */
function readDiscovery(dataDir) {
  const file = path.join(dataDir, 'clave-server.json')
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return { missing: `No Clave server data at ${dataDir}: is the server installed and running?` }
  }
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = null
  }
  if (!parsed || typeof parsed.url !== 'string' || typeof parsed.token !== 'string' || !parsed.url)
    return { missing: `${file} does not name a server address and token.` }
  // The app writes `ok: false` when its server did not start or attach.
  if (parsed.ok === false) return { missing: `${file} says its server did not start.` }
  return { url: parsed.url.replace(/\/+$/, ''), token: parsed.token }
}

const WHERE = { daemon: 'the daemon', app: 'the Clave app' }

/**
 * The server to talk to: the one `--data-dir` (or CLAVE_DATA_DIR) names, or
 * the single one of the daemon's and the app's that answers. Returns the
 * server and, when the search found it, its `/server/info` answer.
 */
async function discover({ given, io, fetchImpl }) {
  if (given) {
    const found = readDiscovery(given)
    if (found.missing) throw new Refusal(found.missing)
    return { server: { kind: 'given', dataDir: given, ...found }, info: undefined }
  }
  const candidates = candidateDirs(io)
  const answering = (
    await Promise.all(
      candidates.map(async (candidate) => {
        const found = readDiscovery(candidate.dataDir)
        if (found.missing) return null
        const server = { ...candidate, ...found }
        try {
          const info = await request(fetchImpl, server, 'GET', '/server/info', undefined, PROBE_MS)
          return { server, info }
        } catch {
          return null
        }
      })
    )
  ).filter(Boolean)
  // An app attached to the daemon names the daemon's own address and token:
  // one server under two folders, taken as the daemon.
  const distinct = answering.filter(
    (a, i) =>
      answering.findIndex(
        (b) => b.server.url === a.server.url && b.server.token === a.server.token
      ) === i
  )
  if (distinct.length === 0)
    throw new Refusal(
      'No Clave server answers on this machine: start the Clave app or the server, or name its data folder with --data-dir.'
    )
  if (distinct.length > 1)
    throw new Refusal(
      `Both ${distinct.map((a) => `${WHERE[a.server.kind]} (${a.server.dataDir})`).join(' and ')} run a Clave server: name one with --data-dir.`
    )
  const [chosen] = distinct
  io.err(`Using the Clave server of ${WHERE[chosen.server.kind]} (${chosen.server.dataDir}).\n`)
  return chosen
}

// ---------------------------------------------------------------------------
// The server's API
// ---------------------------------------------------------------------------

/** One call. A refusal names the status and the problem's own sentence,
 *  never the body as it came. */
async function request(fetchImpl, server, method, route, body, timeoutMs = CALL_MS) {
  let res
  try {
    res = await fetchImpl(server.url + route, {
      method,
      headers: {
        authorization: `Bearer ${server.token}`,
        ...(body !== undefined && { 'content-type': 'application/json' })
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs)
    })
  } catch (error) {
    const code = error?.cause?.code ?? (error?.name === 'TimeoutError' ? 'timed out' : error?.code)
    throw new Refusal(
      `Could not reach the Clave server at ${server.url}${code ? ` (${code})` : ''}.`
    )
  }
  const text = await res.text()
  let parsed = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  if (!res.ok) {
    const said =
      parsed && typeof parsed === 'object'
        ? [parsed.message, parsed.title].find((v) => typeof v === 'string' && v)
        : undefined
    throw new HttpRefusal(
      `The server answered ${res.status}${said ? `: ${endSentence(said)}` : '.'}`,
      res.status
    )
  }
  return parsed
}

const endSentence = (text) => text.trim().replace(/[.!?]?$/, (m) => m || '.')

async function readSecret(io, what) {
  if (io.stdinIsTTY) io.err(`Paste the ${what}, then press Ctrl-D\n`)
  const secret = (await io.readStdin()).trim()
  if (!secret) throw new Refusal(`No ${what} on stdin.`)
  return secret
}

// ---------------------------------------------------------------------------
// The verbs
// ---------------------------------------------------------------------------

const workspaceOut = (w) => ({
  id: w.id,
  key: typeof w.key === 'string' ? w.key : null,
  name: w.name,
  rootDir: w.rootDir,
  profileFile: w.profileFile ?? null,
  claudeAccount: typeof w.claudeAccount === 'string' ? w.claudeAccount : null
})

const accountOut = (a) => ({
  id: a.id,
  label: a.label,
  hasToken: a.hasToken === true,
  tokenInvalid: a.tokenInvalid === true
})

/** The accounts a script manages: the machine's own login is not one. */
async function listAccounts(call) {
  const list = await call('GET', '/accounts/claude')
  if (!Array.isArray(list)) throw new Refusal('The server did not answer a list of accounts.')
  return list.filter((a) => a && a.id !== DEFAULT_ACCOUNT_ID)
}

function refuseDefault(label) {
  if (label.trim().toLowerCase() === DEFAULT_LABEL)
    throw new Refusal(`"${label}" is the machine's own login, not an account this command manages.`)
}

function oneByLabel(accounts, label) {
  const matches = accounts.filter((a) => a.label === label)
  if (matches.length > 1)
    throw new Refusal(
      `${matches.length} Claude accounts are labelled "${label}": rename one in Clave, then run this again.`
    )
  return matches[0]
}

async function workspaceAdd(args, call, io) {
  const body = { rootDir: path.resolve(io.cwd, args.value) }
  if (args.key !== undefined) body.key = args.key
  if (args.account !== undefined) body.claudeAccount = args.account
  if (args.name !== undefined) body.name = args.name
  if (args.profile !== undefined) body.profileFile = path.resolve(io.cwd, args.profile)
  let answer
  try {
    answer = await call('POST', '/workspaces/add', body)
  } catch (error) {
    if (error instanceof HttpRefusal && error.status === 404)
      throw new Refusal('This Clave server is too old for `clave workspace add`: update it.')
    throw error
  }
  if (!answer || typeof answer !== 'object')
    throw new Refusal('The server did not answer the workspace it added.')
  if (answer.ok === false)
    throw new Refusal(
      endSentence(
        typeof answer.message === 'string' && answer.message
          ? answer.message
          : `The server refused the folder (${answer.reason ?? 'no reason given'})`
      )
    )
  if (!answer.workspace || typeof answer.workspace.id !== 'string')
    throw new Refusal('The server did not answer the workspace it added.')
  const workspace = workspaceOut(answer.workspace)
  // A server released before the workspace's account (PRDCT-6183) takes the
  // add and drops the field: its answer is the proof.
  if (args.account !== undefined && workspace.claudeAccount === null)
    throw new Refusal(
      'This Clave server is too old for `clave workspace add --account`: update it.'
    )
  const created = answer.created === true
  const accountChanged = answer.accountChanged === true
  const said = `${created ? 'Added the workspace' : 'Already a workspace:'} ${workspace.name} (${workspace.id}${workspace.key ? `, key ${workspace.key}` : ''}) at ${workspace.rootDir}.`
  return {
    json: { created, accountChanged, workspace },
    text: workspace.claudeAccount
      ? `${said} ${accountChanged ? 'Its Claude account is now' : 'Its Claude account:'} ${workspace.claudeAccount}.`
      : said
  }
}

async function workspaceList(_args, call) {
  const answer = await call('GET', '/workspaces')
  const list = Array.isArray(answer?.workspaces) ? answer.workspaces : null
  if (!list) throw new Refusal('The server did not answer a list of workspaces.')
  const workspaces = list.map(workspaceOut)
  return {
    json: { workspaces },
    text:
      workspaces.length === 0
        ? 'No workspaces.'
        : workspaces
            .map(
              (w) => `${w.id}  ${w.key ?? '-'}  ${w.name}  ${w.rootDir}  ${w.claudeAccount ?? '-'}`
            )
            .join('\n')
  }
}

async function accountAdd(args, call, io) {
  const label = args.value
  refuseDefault(label)
  const token = await readSecret(io, 'setup token')
  // A sentence from the server never carries the token out.
  const scrub = (error) => {
    if (error instanceof Refusal && error.message.includes(token))
      error.message = error.message.split(token).join('[the token]')
    return error
  }
  try {
    const existing = oneByLabel(await listAccounts(call), label)
    let account = existing
    if (!account) {
      account = await call('POST', '/accounts/claude', { label })
      if (!account || typeof account.id !== 'string')
        throw new Refusal('The server did not answer the account it added.')
    }
    let read
    try {
      read = await call('POST', '/accounts/claude/token', { id: account.id, token })
    } catch (error) {
      if (!existing)
        await call('POST', '/accounts/claude/remove', { id: account.id }).catch(() => undefined)
      if (error instanceof Refusal)
        throw new Refusal(
          `${error.message} ${existing ? 'The account keeps the token it had.' : 'Nothing was added.'}`,
          error.code
        )
      throw error
    }
    const failed = read && typeof read === 'object' && typeof read.error === 'string'
    const firstRead = failed
      ? { ok: false, error: read.error.split(token).join('[the token]') }
      : { ok: true }
    if (failed)
      io.err(
        `The token is stored, but its first usage read failed: ${endSentence(firstRead.error)}\n`
      )
    const created = !existing
    return {
      json: {
        created,
        account: { id: account.id, label: account.label ?? label, hasToken: true },
        firstRead
      },
      text: created
        ? `Added the Claude account ${account.label ?? label} (${account.id}), with its token.`
        : `Replaced the token of the Claude account ${account.label ?? label} (${account.id}).`
    }
  } catch (error) {
    throw scrub(error)
  }
}

async function accountList(_args, call) {
  const accounts = (await listAccounts(call)).map(accountOut)
  return {
    json: { accounts },
    text:
      accounts.length === 0
        ? 'No accounts.'
        : accounts
            .map(
              (a) =>
                `${a.id}  ${a.label}  ${a.hasToken ? (a.tokenInvalid ? 'token refused' : 'token') : 'no token'}`
            )
            .join('\n')
  }
}

async function accountRm(args, call) {
  const label = args.value
  refuseDefault(label)
  const account = oneByLabel(await listAccounts(call), label)
  if (!account) throw new Refusal(`No Claude account is labelled "${label}".`)
  const removed = await call('POST', '/accounts/claude/remove', { id: account.id })
  if (removed !== true)
    throw new Refusal(`The server did not remove the Claude account "${label}" (${account.id}).`)
  return {
    json: { removed: { id: account.id, label: account.label } },
    text: `Removed the Claude account ${account.label} (${account.id}).`
  }
}

async function status(_args, call, _io, known) {
  const info = known ?? (await call('GET', '/server/info'))
  const version = typeof info?.version === 'string' ? info.version : null
  const name = typeof info?.name === 'string' ? info.name : null
  return {
    json: { version, name },
    text: `Clave server${name ? ` ${name}` : ''}${version ? `, version ${version}` : ''}.`
  }
}

const HANDLERS = {
  'workspace add': workspaceAdd,
  'workspace list': workspaceList,
  'account add': accountAdd,
  'account list': accountList,
  'account rm': accountRm,
  status
}

/** What the command reads of the process, injectable for tests. */
function processIo() {
  return {
    cwd: process.cwd(),
    env: process.env,
    home: os.homedir(),
    platform: process.platform,
    stdinIsTTY: Boolean(process.stdin.isTTY),
    readStdin: async () => {
      const chunks = []
      for await (const chunk of process.stdin) chunks.push(chunk)
      return Buffer.concat(chunks).toString('utf8')
    },
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    fetch: globalThis.fetch
  }
}

/**
 * Runs the command and answers its exit code: 0 done, 1 refused, 2 usage.
 * `io` overrides what is read of the process (tests inject a home, a
 * platform, stdin and the two streams).
 */
export async function run(argv, overrides = {}) {
  const io = { ...processIo(), ...overrides }
  const fetchImpl = io.fetch
  const wantsJson = argv.includes('--json')
  try {
    const args = parseArgs(argv)
    if (args.help) {
      io.out(`${USAGE}\n`)
      return 0
    }
    const given = args.dataDir ?? (io.env.CLAVE_DATA_DIR || null)
    const { server, info } = await discover({
      given: given ? path.resolve(io.cwd, given) : null,
      io,
      fetchImpl
    })
    const call = (method, route, body) => request(fetchImpl, server, method, route, body)
    const result = await HANDLERS[args.verb](args, call, io, info)
    if (args.json) {
      const serverOut = { kind: server.kind, dataDir: server.dataDir, url: server.url }
      io.out(`${JSON.stringify({ ok: true, server: serverOut, ...result.json })}\n`)
    } else io.out(`${result.text}\n`)
    return 0
  } catch (error) {
    const refusal =
      error instanceof Refusal ? error : new Refusal(`clave: ${error?.message ?? 'failed'}`)
    if (wantsJson) {
      io.out(`${JSON.stringify({ ok: false, error: refusal.message })}\n`)
      io.err(`${refusal.message}\n`)
    } else if (refusal.code === 2) io.err(`${refusal.message}\n\n${USAGE}\n`)
    else io.err(`${refusal.message}\n`)
    return refusal.code
  }
}

/** Run as a script: the path Node was given may be a link (an install's
 *  `current`), while this module's URL is the file's real path. */
function invokedDirectly() {
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (invokedDirectly()) {
  run(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code
    },
    (error) => {
      process.stderr.write(`clave: ${error?.message ?? 'failed'}\n`)
      process.exitCode = 1
    }
  )
}
