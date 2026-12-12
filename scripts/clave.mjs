#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JS, run from a shell */
// `clave`: a Clave server's workspaces and Claude accounts, set from a shell
// (PRDCT-5824, docs/clave-command.md), its add-ons (PRDCT-6246,
// docs/addons.md), and the remote servers the Clave app of this computer
// connects to (PRDCT-6217).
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
// The `server` verbs never talk to a server: the app keeps its remote
// servers in its own main process, each token sealed with the OS encryption
// a shell process cannot use. So they drop a request file into the app's
// inbox (`<app data>/server-inbox/`), and the running app takes it, saves it
// itself, deletes the file at once and answers a result file without the
// token; a closed app takes it at its next start.
//
// `--json` and the exit codes are a contract other tools build against:
// one object on stdout, 0 done, 1 refused (one sentence on stderr), 2 usage.
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  chmodSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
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

  addon add <file>      add an add-on to the server, the file read on this machine;
                        adding it trusts it. The same id again replaces it
  addon list            the add-ons of the server
  addon rm <id>         remove an add-on

  server add <name> --url <address>
                        save a remote Clave server in the Clave app of this computer,
                        the token read from stdin; the same name again replaces its
                        address and token
  server list           the servers saved in the app, and those queued for it; never
                        a token
  server rm <name>      remove a saved or queued server

  --json                one JSON object on stdout
  --data-dir <dir>      the server's data folder (CLAVE_DATA_DIR in the environment
                        does the same). Without it: the daemon's
                        (~/.local/share/clave-server) or the Clave app's, whichever
                        answers. For the server verbs, the Clave app's data folder
                        (CLAVE_DATA_DIR ignored); without it, the app's default one.

Exit: 0 done, 1 refused, 2 usage.`

/** How long a server has to answer the discovery's probe. */
const PROBE_MS = 2000
/** How long any other call may take (a token's first usage read included). */
const CALL_MS = 60_000

const DEFAULT_LABEL = 'default'
const DEFAULT_ACCOUNT_ID = 'default'

/** A failure the command explains in one sentence and exits on. */
export class Refusal extends Error {
  /** `reason`, for `clave server`: what a script tells apart without reading
   *  the sentence (`refused`, `withdrawn`, `unanswered`, `no-app-data`,
   *  `not-found`). */
  constructor(message, code = 1, reason = undefined) {
    super(message)
    this.code = code
    this.reason = reason
  }
}

/** The server answered with an HTTP error. `problem`: its parsed body, for
 *  a caller that tells a declared failure (`_tag`) apart; never printed. */
class HttpRefusal extends Refusal {
  constructor(message, status, problem = null) {
    super(message, 1)
    this.status = status
    this.problem = problem
  }
}

/** A route the server does not serve (404): a server from before the verb. */
const tooOld = (command) =>
  new Refusal(`This Clave server is too old for \`${command}\`: update it.`)

/** One call of a verb whose route a server from before it lacks. */
async function callRoute(call, command, method, route, body) {
  try {
    return await call(method, route, body)
  } catch (error) {
    if (error instanceof HttpRefusal && error.status === 404) throw tooOld(command)
    throw error
  }
}

const usage = (sentence) => new Refusal(sentence, 2)

const VERBS = {
  'workspace add': { positional: 1, options: ['--key', '--name', '--profile', '--account'] },
  'workspace list': { positional: 0, options: [] },
  'account add': { positional: 1, options: [] },
  'account list': { positional: 0, options: [] },
  'account rm': { positional: 1, options: [] },
  status: { positional: 0, options: [] },
  'addon add': { positional: 1, options: [] },
  'addon list': { positional: 0, options: [] },
  'addon rm': { positional: 1, options: [] },
  'server add': { positional: 1, options: ['--url'] },
  'server list': { positional: 0, options: [] },
  'server rm': { positional: 1, options: [] }
}
const VALUE_OPTIONS = ['--data-dir', '--key', '--name', '--profile', '--url', '--account']
/** The one verb each option other than `--data-dir` belongs to. */
const OPTION_OWNER = {
  '--key': 'workspace add',
  '--name': 'workspace add',
  '--profile': 'workspace add',
  '--account': 'workspace add',
  '--url': 'server add'
}
const ARGUMENT = {
  workspace: 'the folder',
  account: 'the label',
  server: 'the name',
  'addon add': 'the file',
  'addon rm': 'the id'
}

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
  const typed = words[0] === 'status' ? 'status' : words.slice(0, 2).join(' ')
  // `remove`, the verb's first name, still works, unsaid: `rm` is the file's convention.
  const verb = typed === 'addon remove' ? 'addon rm' : typed
  const spec = VERBS[verb]
  // A command word is echoed only when it is one of the command's own: a
  // value typed in the wrong place (a token among them) never is.
  if (!spec) {
    const subs = {
      workspace: 'add or list',
      account: 'add, list or rm',
      server: 'add, list or rm',
      addon: 'add, list or rm'
    }[words[0]]
    throw usage(
      subs ? `clave ${words[0]} takes ${subs}.` : 'Unknown command: run clave --help for the list.'
    )
  }
  const positional = words.slice(verb.split(' ').length)
  if (positional.length !== spec.positional)
    throw usage(
      spec.positional === 0
        ? `clave ${verb} takes no argument.`
        : `clave ${verb} takes one argument, ${ARGUMENT[verb] ?? ARGUMENT[verb.split(' ')[0]]}.`
    )
  for (const option of Object.keys(values))
    if (option !== '--data-dir' && !spec.options.includes(option))
      throw usage(`${option} is for clave ${OPTION_OWNER[option]} only.`)
  if (verb === 'server add' && values['--url'] === undefined)
    throw usage('clave server add needs --url <address>.')
  return {
    help: false,
    json,
    verb,
    value: positional[0],
    dataDir: values['--data-dir'] ?? null,
    key: values['--key'],
    name: values['--name'],
    profile: values['--profile'],
    url: values['--url'],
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
      res.status,
      parsed && typeof parsed === 'object' ? parsed : null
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
  const answer = await callRoute(call, 'clave workspace add', 'POST', '/workspaces/add', body)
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

// ---------------------------------------------------------------------------
// The add-on verbs (PRDCT-6246, docs/addons.md)
// ---------------------------------------------------------------------------

/** A sha256 as a line shows it: its first 12 characters. */
const shortSha = (sha) => (typeof sha === 'string' ? sha.slice(0, 12) : '-')

/** The file is read here, on the command's machine, and its text sent: the
 *  server never reads a path of the caller's. Adding it is the trust act. */
async function addonAdd(args, call, io) {
  const source = path.resolve(io.cwd, args.value)
  let content
  try {
    content = readFileSync(source, 'utf8')
  } catch (error) {
    throw new Refusal(`Could not read ${source}${error?.code ? ` (${error.code})` : ''}.`)
  }
  let answer
  try {
    answer = await callRoute(call, 'clave addon add', 'POST', '/addons/add', { content, source })
  } catch (error) {
    // The declared failure: the server's sentence names the field.
    if (error instanceof HttpRefusal && error.problem?._tag === 'AddonRefused') {
      const { message, field } = error.problem
      const refusal = new Refusal(
        endSentence(
          typeof message === 'string' && message ? message : 'The server refused the add-on'
        ),
        1,
        'refused'
      )
      if (typeof field === 'string') refusal.field = field
      throw refusal
    }
    throw error
  }
  if (!answer || typeof answer.id !== 'string' || typeof answer.sha256 !== 'string')
    throw new Refusal('The server did not answer the add-on it added.')
  const line = `${answer.id} ${answer.version} ${shortSha(answer.sha256)}`
  return {
    json: answer,
    text:
      answer.replaced === true
        ? `replaced ${line} (was ${answer.previousVersion ?? '-'} ${shortSha(answer.previousSha256)})`
        : `added ${line}`
  }
}

async function addonList(_args, call) {
  const answer = await callRoute(call, 'clave addon list', 'GET', '/addons')
  if (!Array.isArray(answer?.addons))
    throw new Refusal('The server did not answer a list of add-ons.')
  return {
    json: answer,
    text:
      answer.addons.length === 0
        ? 'No add-ons.'
        : answer.addons
            .map(
              (a) =>
                `${a.id} ${a.version} ${shortSha(a.sha256)} ${a.pages} pages · ${a.routines} routines`
            )
            .join('\n')
  }
}

async function addonRemove(args, call) {
  const id = args.value
  const answer = await callRoute(call, 'clave addon rm', 'POST', '/addons/remove', { id })
  if (typeof answer?.removed !== 'boolean')
    throw new Refusal(`The server did not say whether it removed the add-on ${id}.`)
  if (!answer.removed) throw new Refusal(`No add-on ${id} on this server.`, 1, 'not-found')
  return { json: answer, text: `removed ${id}` }
}

// ---------------------------------------------------------------------------
// The server verbs: the Clave app's inbox (PRDCT-6217)
// ---------------------------------------------------------------------------

/** How long a running app has to answer a request. */
const RESULT_WAIT_MS = 20_000
/** How much longer the command waits once the app took its request but has
 *  not answered yet (the first save may wait on the OS keychain's prompt). */
const TAKEN_WAIT_MS = 120_000
const RESULT_POLL_MS = 200
/** A result nobody read (a command that timed out), or a half-written file. */
const STALE_MS = 60 * 60 * 1000
/** A refusal nobody read (a queued request the app refused at its start):
 *  kept for `server list` to show, a week. */
const REFUSED_STALE_MS = 7 * 24 * 60 * 60 * 1000
const INBOX = 'server-inbox'
const REQUEST = '.request.json'
const RESULT = '.result.json'

const noControl = (value) =>
  // eslint-disable-next-line no-control-regex -- the same rule as the app's registry
  !/[\x00-\x1f\x7f]/.test(value)

/** The name as the app saves it: trimmed, 1 to 120 characters. */
function serverName(value) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name || name.length > 120 || !noControl(name))
    throw new Refusal('Enter a server name of at most 120 characters.')
  return name
}

/** A plain copy of the app's `normalizeServerUrl`
 *  (src/main/server-connections/registry.ts): an origin, nothing else. */
export function normalizeServerUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 2048 || !noControl(value))
    throw new Refusal('Enter a valid Clave server address.')
  let url
  try {
    url = new URL(value.includes('://') ? value : `http://${value}`)
  } catch {
    url = null
  }
  if (
    !url ||
    !['http:', 'https:'].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  )
    throw new Refusal(
      'Enter a valid Clave server base address without credentials, path, query or fragment.'
    )
  return url.origin
}

function checkToken(token) {
  if (token.length > 8192 || !noControl(token))
    throw new Refusal('Enter a valid bearer token of at most 8192 characters.')
  return token
}

const ownUid = () => (typeof process.getuid === 'function' ? process.getuid() : undefined)

/** The app's data folder: the one named, else the app's default. Never
 *  CLAVE_DATA_DIR, which on a server install names the daemon's. */
function appDataDir(args, io) {
  const dataDir = args.dataDir
    ? path.resolve(io.cwd, args.dataDir)
    : candidateDirs(io).find((c) => c.kind === 'app').dataDir
  let stat = null
  try {
    stat = statSync(dataDir)
  } catch {
    stat = null
  }
  if (!stat?.isDirectory())
    throw new Refusal(
      `No Clave app data at ${dataDir}: open the Clave app once on this computer, or name its data folder with --data-dir.`,
      1,
      'no-app-data'
    )
  // A folder that never held the app is refused, so a token is never left
  // queued where no app will take it: the app's engine writes `Local State`
  // at its first start, and the app's own files follow.
  if (!APP_DATA_SIGNS.some((sign) => existsSync(path.join(dataDir, sign))))
    throw new Refusal(
      `${dataDir} is not a Clave app's data folder (it holds none of ${APP_DATA_SIGNS.join(', ')}): open the Clave app once on this computer, or name its data folder with --data-dir.`,
      1,
      'no-app-data'
    )
  return dataDir
}

/** What the app's data folder holds once the app has run there. */
const APP_DATA_SIGNS = ['Local State', 'server-inbox', 'server-connections.json']

/** `<dataDir>/server-inbox`, checked: a folder of this user's, not a link.
 *  Created 0700 when `create` and missing; null when missing otherwise. */
function inboxDir(dataDir, create) {
  const dir = path.join(dataDir, INBOX)
  let stat = null
  try {
    stat = lstatSync(dir)
  } catch {
    stat = null
  }
  if (!stat) {
    if (!create) return null
    mkdirSync(dir, { mode: 0o700 })
    chmodSync(dir, 0o700)
    return dir
  }
  const uid = ownUid()
  if (stat.isSymbolicLink() || !stat.isDirectory() || (uid !== undefined && stat.uid !== uid))
    throw new Refusal(
      `${dir} is a link or not a folder of yours: the Clave app takes no request from it. Remove it, then run this again.`
    )
  return dir
}

const unlinkQuietly = (file) => {
  try {
    unlinkSync(file)
  } catch {
    // Taken by the app meanwhile, or already gone.
  }
}

/** A result file's content, or null when it cannot be read. */
function readResultFile(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/** A refusal the app wrote for a request nobody waits on any more: what
 *  `server list` shows. A request a later command withdrew is not one. */
const unreadRefusal = (result) =>
  result !== null &&
  result.ok === false &&
  result.withdrawn !== true &&
  typeof result.name === 'string' &&
  typeof result.error === 'string'

/** Results nobody read and half-written files, an hour old or more; an
 *  unread refusal, a week old or more. */
function housekeep(dir, now) {
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith(RESULT) && !entry.endsWith('.tmp')) continue
    const file = path.join(dir, entry)
    try {
      const stat = lstatSync(file)
      if (!stat.isFile()) continue
      const age = now - stat.mtimeMs
      if (age < STALE_MS) continue
      if (entry.endsWith(RESULT) && age < REFUSED_STALE_MS && unreadRefusal(readResultFile(file)))
        continue
      unlinkSync(file)
    } catch {
      // Gone meanwhile.
    }
  }
}

/** The refusals nobody read, oldest first. */
function unreadRefusals(dir) {
  const refusals = []
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith(RESULT)) continue
    const file = path.join(dir, entry)
    let stat
    try {
      stat = lstatSync(file)
    } catch {
      continue
    }
    if (!stat.isFile()) continue
    const result = readResultFile(file)
    if (!unreadRefusal(result)) continue
    refusals.push({
      file,
      name: result.name,
      op: result.op === 'remove' ? 'remove' : 'add',
      error: result.error,
      mtimeMs: stat.mtimeMs
    })
  }
  return refusals.sort((a, b) => a.mtimeMs - b.mtimeMs || a.file.localeCompare(b.file))
}

/** A new command for a name settles what the app refused for it before:
 *  the refusals of that name old enough that no command still waits on them. */
function clearRefusals(dir, name, now, io) {
  const waited = io.resultWaitMs + io.takenWaitMs
  for (const refusal of unreadRefusals(dir))
    if (refusal.name === name && now - refusal.mtimeMs > waited) unlinkQuietly(refusal.file)
}

/** Takes a queued request back: deleted, then answered as withdrawn, so a
 *  command still waiting on it says so instead of « queued ». False when the
 *  app took it first. */
export function withdraw(dir, queued, error) {
  try {
    unlinkSync(queued.file)
  } catch {
    return false
  }
  const id = path.basename(queued.file).slice(0, -REQUEST.length)
  writeWhole(path.join(dir, `${id}${RESULT}`), {
    v: 1,
    ok: false,
    op: queued.op,
    name: queued.name,
    withdrawn: true,
    error
  })
  return true
}

/** Writes a file whole, owner-only: written beside, then renamed. */
function writeWhole(file, value) {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
  renameSync(tmp, file)
}

/** The requests still waiting in the inbox, oldest first. */
function queuedRequests(dir) {
  const requests = []
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith(REQUEST)) continue
    const file = path.join(dir, entry)
    let parsed = null
    try {
      if (!lstatSync(file).isFile()) continue
      parsed = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      parsed = null
    }
    if (!parsed || typeof parsed !== 'object' || typeof parsed.name !== 'string') continue
    requests.push({
      file,
      name: parsed.name.trim(),
      op: parsed.op === 'remove' ? 'remove' : 'add',
      url: typeof parsed.url === 'string' ? parsed.url : null,
      at: typeof parsed.at === 'string' ? parsed.at : null
    })
  }
  return requests.sort(
    (a, b) => String(a.at).localeCompare(String(b.at)) || a.file.localeCompare(b.file)
  )
}

/** Whether the app watches its inbox now: its `app.json` names a live pid. */
function appRunning(dir) {
  if (!dir) return false
  let pid
  try {
    pid = JSON.parse(readFileSync(path.join(dir, 'app.json'), 'utf8'))?.pid
  } catch {
    return false
  }
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

/** Writes one request, whole: the app never reads a half file. */
function writeRequest(dir, request) {
  const id = randomBytes(16).toString('hex')
  const tmp = path.join(dir, `${id}.tmp`)
  const file = path.join(dir, `${id}${REQUEST}`)
  writeFileSync(tmp, JSON.stringify({ v: 1, ...request, at: new Date().toISOString() }), {
    mode: 0o600,
    flag: 'wx'
  })
  renameSync(tmp, file)
  return { id, file }
}

const delay = (ms) => new Promise((done) => setTimeout(done, ms))

/** The app's answer to one request, read and deleted; null when none came in time. */
async function awaitResult(dir, id, io) {
  const file = path.join(dir, `${id}${RESULT}`)
  const deadline = Date.now() + io.resultWaitMs
  for (;;) {
    let text = null
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      text = null
    }
    if (text !== null) {
      unlinkQuietly(file)
      let parsed = null
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = null
      }
      if (!parsed || typeof parsed !== 'object')
        throw new Refusal('The Clave app answered a result this command cannot read.')
      return parsed
    }
    if (Date.now() >= deadline) return null
    await delay(io.resultPollMs)
  }
}

const savedServerOut = (s) => ({ id: s.id, name: s.name, url: s.url, enabled: s.enabled === true })

/** Sends one request and answers what came of it: the app's result, or
 *  `null` when it stays queued (the app closed, or no answer in time while
 *  the request still waits in the inbox). A request the app took without
 *  answering in time is a refusal: the command cannot say it was saved. */
async function deliver(dir, request, io) {
  const { id, file } = writeRequest(dir, request)
  if (!appRunning(dir)) return { result: null, file }
  let result = await awaitResult(dir, id, io)
  if (!result && !existsSync(file)) {
    // Taken (or withdrawn) meanwhile: its answer is on its way.
    result = await awaitResult(dir, id, { ...io, resultWaitMs: io.takenWaitMs })
    if (!result)
      throw new Refusal(
        `The Clave app (${path.dirname(dir)}) took the request for ${request.name} but did not answer: run clave server list to see whether it was done.`,
        1,
        'unanswered'
      )
  }
  if (result && result.ok !== true)
    throw new Refusal(
      endSentence(
        typeof result.error === 'string' && result.error
          ? result.error
          : 'The Clave app refused the request'
      ),
      1,
      result.withdrawn === true ? 'withdrawn' : 'refused'
    )
  return { result, file }
}

const appOf = (dataDir) => `the Clave app (${dataDir})`

async function serverAdd(args, io) {
  const name = serverName(args.value)
  const url = normalizeServerUrl(args.url)
  const dataDir = appDataDir(args, io)
  const token = checkToken(await readSecret(io, 'server token'))
  try {
    const dir = inboxDir(dataDir, true)
    housekeep(dir, Date.now())
    clearRefusals(dir, name, Date.now(), io)
    // The latest wins: an older request for the same name is withdrawn first,
    // and a command still waiting on it hears so.
    for (const queued of queuedRequests(dir))
      if (queued.name === name)
        withdraw(
          dir,
          queued,
          `A newer clave server add for "${name}" replaced this request: its address and token are the ones the app saves.`
        )
    const { result, file } = await deliver(dir, { op: 'add', name, url, token }, io)
    const app = { dataDir, running: appRunning(dir) }
    if (!result)
      return {
        app,
        json: { queued: true, server: { name, url } },
        text: app.running
          ? `Queued for ${appOf(dataDir)}: the app is running but has not taken the request yet (it may be waiting on an earlier one); it adds ${name} when it does. Until then the token waits in ${file}, readable by you only.`
          : `Queued for ${appOf(dataDir)}: it adds ${name} when it next starts. Until then the token waits in ${file}, readable by you only.`
      }
    if (!result.server || typeof result.server.id !== 'string')
      throw new Refusal('The Clave app did not answer the server it saved.')
    const server = savedServerOut(result.server)
    const created = result.created === true
    return {
      app,
      json: { queued: false, created, server },
      text: created
        ? `Added the server ${server.name} (${server.url}) to ${appOf(dataDir)}.`
        : `Replaced the address and token of the server ${server.name} (${server.url}) in ${appOf(dataDir)}.`
    }
  } catch (error) {
    // A sentence never carries the token out, the app's or a file error's.
    const refusal =
      error instanceof Refusal ? error : new Refusal(`clave: ${error?.message ?? 'failed'}`)
    refusal.message = refusal.message.split(token).join('[the token]')
    throw refusal
  }
}

/** `<dataDir>/server-connections.json`: the saved servers, never a credential. */
function savedServers(dataDir) {
  const file = path.join(dataDir, 'server-connections.json')
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw new Refusal(`${file} could not be read.`)
  }
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = null
  }
  if (!parsed || parsed.v !== 1 || !Array.isArray(parsed.connections))
    throw new Refusal(`${file} could not be read.`)
  return parsed.connections
    .filter((c) => c && typeof c.id === 'string' && typeof c.name === 'string')
    .map((c) => ({
      id: c.id,
      name: c.name,
      url: typeof c.url === 'string' ? c.url : null,
      enabled: c.enabled === true
    }))
}

async function serverRm(args, io) {
  const name = serverName(args.value)
  const dataDir = appDataDir(args, io)
  let dir = inboxDir(dataDir, false)
  if (dir) {
    housekeep(dir, Date.now())
    clearRefusals(dir, name, Date.now(), io)
  }
  let dequeued = 0
  for (const queued of dir ? queuedRequests(dir) : [])
    if (
      queued.name === name &&
      withdraw(dir, queued, `clave server rm "${name}" withdrew this request.`)
    )
      dequeued++
  const saved = savedServers(dataDir).some((s) => s.name === name)
  if (!saved) {
    if (dequeued === 0)
      throw new Refusal(`No server named "${name}" in ${appOf(dataDir)}.`, 1, 'not-found')
    return {
      app: { dataDir, running: appRunning(dir) },
      json: { queued: false, dequeued, server: { name } },
      text: `Removed "${name}" from the queue of ${appOf(dataDir)}.`
    }
  }
  dir ??= inboxDir(dataDir, true)
  const { result } = await deliver(dir, { op: 'remove', name }, io)
  const app = { dataDir, running: appRunning(dir) }
  if (!result)
    return {
      app,
      json: { queued: true, dequeued, server: { name } },
      text: `Queued for ${appOf(dataDir)}: it removes ${name} when it next starts.`
    }
  const server =
    result.server && typeof result.server.id === 'string' ? savedServerOut(result.server) : { name }
  return {
    app,
    json: { queued: false, dequeued, server },
    text: `Removed the server ${name} from ${appOf(dataDir)}.`
  }
}

const AGE_UNITS = [
  [86_400, 'd'],
  [3_600, 'h'],
  [60, 'min'],
  [1, 's']
]
const ageText = (seconds) => {
  const [size, unit] = AGE_UNITS.find(([size]) => seconds >= size) ?? [1, 's']
  return `${Math.floor(seconds / size)} ${unit}`
}

async function serverList(args, io) {
  const dataDir = appDataDir(args, io)
  const dir = inboxDir(dataDir, false)
  const now = Date.now()
  if (dir) housekeep(dir, now)
  const servers = savedServers(dataDir)
  const queued = (dir ? queuedRequests(dir) : []).map((q) => {
    const at = q.at ? Date.parse(q.at) : NaN
    return {
      name: q.name,
      op: q.op,
      url: q.op === 'add' ? q.url : null,
      queuedAt: q.at,
      ageSeconds: Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 1000)) : null
    }
  })
  const refused = (dir ? unreadRefusals(dir) : []).map((r) => ({
    name: r.name,
    op: r.op,
    error: r.error,
    refusedAt: new Date(r.mtimeMs).toISOString(),
    ageSeconds: Math.max(0, Math.floor((now - r.mtimeMs) / 1000))
  }))
  const lines = [
    ...servers.map(
      (s) => `${s.id}  ${s.name}  ${s.url ?? '-'}  ${s.enabled ? 'enabled' : 'disconnected'}`
    ),
    ...queued.map(
      (q) =>
        `queued ${q.op}  ${q.name}${q.url ? `  ${q.url}` : ''}  ${q.ageSeconds === null ? 'queued' : `queued ${ageText(q.ageSeconds)} ago`}`
    ),
    ...refused.map((r) => `refused ${r.op}  ${r.name}  ${ageText(r.ageSeconds)} ago: ${r.error}`)
  ]
  return {
    app: { dataDir, running: appRunning(dir) },
    json: { servers, queued, refused },
    text:
      lines.length === 0
        ? `No server is saved in ${appOf(dataDir)}.`
        : [`Servers of ${appOf(dataDir)}:`, ...lines].join('\n')
  }
}

const SERVER_HANDLERS = {
  'server add': serverAdd,
  'server list': serverList,
  'server rm': serverRm
}

const HANDLERS = {
  'workspace add': workspaceAdd,
  'workspace list': workspaceList,
  'account add': accountAdd,
  'account list': accountList,
  'account rm': accountRm,
  status,
  'addon add': addonAdd,
  'addon list': addonList,
  'addon rm': addonRemove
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
    fetch: globalThis.fetch,
    resultWaitMs: RESULT_WAIT_MS,
    takenWaitMs: TAKEN_WAIT_MS,
    resultPollMs: RESULT_POLL_MS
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
    if (args.verb in SERVER_HANDLERS) {
      // The inbox's checks (owner-only files, the app's data folder) are
      // written for macOS and Linux (PRDCT-6217).
      if (io.platform === 'win32')
        throw new Refusal(
          'clave server is not served on Windows yet: add the server in the Clave app, Settings → Servers.'
        )
      const result = await SERVER_HANDLERS[args.verb](args, io)
      if (args.json) io.out(`${JSON.stringify({ ok: true, app: result.app, ...result.json })}\n`)
      else io.out(`${result.text}\n`)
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
      const reason = refusal.reason ? { reason: refusal.reason } : {}
      const field = refusal.field !== undefined ? { field: refusal.field } : {}
      io.out(`${JSON.stringify({ ok: false, error: refusal.message, ...reason, ...field })}\n`)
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
