// A stand-in for an Agent Client Protocol agent (`opencode acp`, PRDCT-4427).
// It never calls a provider: it speaks ACP version 1 (newline-delimited
// JSON-RPC 2.0) on its stdio and answers every prompt by echoing it. The unit
// tests run it with `process.execPath`; the end-to-end specs install it as a
// `bin/opencode` that takes the `acp` subcommand.
//
// State lives under `ACP_STAND_IN_STATE` (created when missing):
//   frames.jsonl              every frame received, `{ t, frame }` per line
//   sessions/<id>.jsonl       each session's turns (`{ kind: 'user' | 'agent' | 'tool', … }`)
//   sessions/<id>.json        the session's cwd and model, for list and load
//
// Behaviour switches: `ACP_STAND_IN_REFUSE=auth` refuses every session/new
// (-32000 Not signed in); `ACP_STAND_IN_DELAY_MS` waits before each answer to
// a prompt; `ACP_STAND_IN_LIST_CURSOR=always` names a next cursor on every
// session/list page, as OpenCode 2.3.0 does; `ACP_STAND_IN_STRAY_UPDATE=1`
// sends, during each prompt, one `agent_message_chunk` for the session
// `ses_other` (another session's update). A prompt containing `slow` waits
// 20 s (cancellable); one containing `long turn` streams its echo in three
// pieces a second apart, or `ACP_STAND_IN_LONG_TURN_MS` apart (cancellable);
// one containing `rate limited` says two retries first,
// as OpenCode does under a provider's 429; one containing `ask permission`
// asks the client first and echoes the option. `OPENCODE_CONFIG_CONTENT`,
// when set, chooses the models as OpenCode's own (below).
// `ACP_STAND_IN_MODES=1` adds a `mode` config option with Antigravity's ladder
// (`agy acp` 1.5: default, accept-edits, auto, plan), set by
// session/set_config_option as the model is.
// `ACP_STAND_IN_AGY=1` is `agy acp` 1.5.14 as measured on 22 November 2026: the
// modes, a `thought_level` per model that a model change resets, a session/load
// that comes back on mode `default` whatever it was left on, and a
// `current_mode_update` beside every mode change (a prompt containing `plan
// mode` changes it on the agent's own). `ACP_STAND_IN_NO_AUTO=1` withholds
// `auto`, as agy does for an account that has none; `ACP_STAND_IN_NO_PLAN=1`
// `plan`. `ACP_STAND_IN_REFUSE_MODE=<mode>` refuses that mode when it is set.
// `ACP_STAND_IN_MODE_RACE=<mode>`: setting that mode is answered in ONE chunk
// with a move to plan right behind the answer, as agy's frames share chunks.
// `ACP_STAND_IN_SET_DELAY='{"auto":150}'` answers that mode late, applied as it
// is answered: agy handles overlapping requests at once, out of order
// (measured: five sets answered 4, 7, 5, 3, 6). Its answer comes before its
// notification. A prompt containing `plan then auto` is the agent's own step
// into plan and out of it. `ACP_STAND_IN_OPTIONS_FIRST=1` sends a mode's
// `config_option_update` before that mode's answer: agy's is a late snapshot
// and crosses the answer of a switch queued behind another.
// `ACP_STAND_IN_VIBE=1` is `vibe-acp` 3.2.7 as measured on 19 December 2026:
// UUID session ids, the options `mode` (ask, accept-edits, smart-approve,
// auto-approve), `model` (each with its `_meta.thinking_levels`) and
// `thinking` in that order, `modes` and `_meta.workspace_trust` beside them in
// the answers of session/new and session/load, a `usage_update` ahead of the
// answer of session/new and at a load, a session/load that KEEPS the mode,
// model and level it was left on, and a `config_option_update` after every
// option set (never a `current_mode_update`). A new session starts on
// `ACP_STAND_IN_VIBE_DEFAULT` (default `accept-edits`), as Vibe starts on its
// config's `default_approval_policy`; `ACP_STAND_IN_VIBE_NO_AUTO=1` withholds
// `auto-approve`. `ACP_STAND_IN_VIBE_TRUST=untrusted` answers a folder Vibe
// does not trust (its `details` camelCase, as on the wire), naming its
// `AGENTS.md`; `=bare` an untrusted folder with
// `details: null`. `ACP_STAND_IN_REFUSE=auth` refuses session/new as a
// signed-out Vibe does. session/set_mode answers an empty result and changes
// nothing. A prompt containing `ask permission` shows the `tool_call` first,
// then asks by its `toolCallId` alone (on auto-approve it asks nothing and says
// `permission: auto`); one containing `own mode <mode>` moves the session to
// that mode on the agent's own. `ACP_STAND_IN_REFUSE_MODE`,
// `ACP_STAND_IN_SET_DELAY` and `ACP_STAND_IN_OPTIONS_FIRST` work as above. A
// prompt containing `ask late input` shows an `edit` call with no input, sends
// its input in a `tool_call_update` that names no kind, then asks by its id
// alone. Every prompt ends with a `usage_update` ahead of its answer, the
// session's figure 1200 more than before (a load says the figure it was left
// on). `_account/read { sessionId }` answers the account of a Pro chat plan
// 12.5 % into its month; `ACP_STAND_IN_VIBE_ACCOUNT` changes it: `payg` (past
// the allowance at 104.2 %, pay-as-you-go on), `api` (an API key, no budget),
// `late` (the Pro chat plan, ready, no budget: a billing read that failed or
// came late), `none` (the same answer as `late`, kept for the specs that name
// it), `missing` (status `missing_key`), `unavailable` (as Vibe answers it
// when its default model is not Mistral's: the Pro chat plan, `apiKey: null`,
// no budget), `noplan` (status `unavailable`, no plan), `team` (ready, the
// Team chat plan, no budget), `codestral` (ready, a `mistral_code` plan, no
// budget), or `refuse` (the method refused with -32603). An unknown
// session is refused with -32602 there and by `_session/delete`, which
// answers `{}` and forgets the session (a later session/load of it is
// refused). `ACP_STAND_IN_VIBE_STUB=1` writes, at session/new, the folder
// vibe-acp 3.2.7 leaves under `VIBE_HOME` for every session it opens
// (`logs/session/plugins/data/<id>`: an `.install-keys.json` of `{}` and an
// empty `vibe/<hash>` folder), which neither its close nor its delete takes
// away.
// Under `ACP_STAND_IN_VIBE`, a prompt `/goal <objective>` is Vibe's goal as
// vibe-acp 3.2.7 carried it on 21 December 2026 (PRDCT-6853): the model sets
// it with its `vibe.create_goal` tool (named in the call's `_meta.tool_name`,
// the whole goal under `rawOutput.structured_content.goal`), the prompt
// answers `end_turn` with the goal active, and the agent then starts the next
// turns BY ITSELF: reasoning, text and calls as plain `session/update` frames
// with no prompt in flight, a `usage_update` or two at each end, nothing that
// marks a turn. Two such turns, `ACP_STAND_IN_GOAL_GAP_MS` (150) after the
// turn before; the first runs a shell call for `ACP_STAND_IN_GOAL_TOOL_MS`
// (100), the second ends the goal with `vibe.update_goal`. Words of the
// objective change the run: `in one turn` meets the goal inside the prompt's
// turn (`held open` holds that turn open after the goal is set); `then stall` stops after the first turn the agent started, the goal
// left active and nothing said (a budget reached on Vibe's side); `no
// reasoning` sends no `agent_thought_chunk`. `session/cancel` stops a turn
// the agent started as it stops a prompt's (its open call fails with `client
// interrupt`) and leaves the goal paused; a prompt sent during such a turn
// waits for its end, and the agent's turns start again after it while the
// goal is active (`ask first`: the first such turn asks an approval for its
// call; `ask unseen`: for a call no frame showed). A prompt cancelled while
// it waited behind such a turn answers `cancelled` and is never started. A
// goal the session already has, unfinished, is refused.
// `goal status` reads it with `vibe.get_goal` (none once it is complete);
// `goal cleared` reads none, as after a clear in Vibe's own terminal. Every
// answer's chunks carry its `messageId`. A session loaded back replays
// the goal's calls and comes back with an active goal paused;
// `ACP_STAND_IN_GOAL_RESUME=1` then carries on, by itself, the turn the close
// cut short, as Vibe does.
// `ACP_STAND_IN_SLOW_NEW=<ms>` answers session/new that much later, under any
// switch.
// `ACP_STAND_IN_NO_MODE_OPTION=1`, under `ACP_STAND_IN_AGY` or
// `ACP_STAND_IN_VIBE`, is an agent that offers no mode option at all: no
// `mode` in `configOptions`, no `modes` in the answers, and a set of `mode`
// refused as an option it does not have.
// `ACP_STAND_IN_REFUSE=config` refuses every session/new with -31002
// `Configuration error`, a refusal that is no sign-in's;
// `ACP_STAND_IN_NO_AUTH_METHODS=1` answers `initialize` with `authMethods: []`.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import path from 'node:path'
import {
  callClaveTool,
  callClaveTools,
  claveCallOf,
  opencodeSubstitute
} from './clave-tools-call.mjs'

const argv = process.argv.slice(2)
if (argv.includes('--version')) {
  process.stdout.write('stand-in 0.0.0\n')
  process.exit(0)
}

const stateDir = process.env.ACP_STAND_IN_STATE
if (!stateDir) {
  process.stderr.write('ACP_STAND_IN_STATE is required\n')
  process.exit(2)
}
const sessionsDir = path.join(stateDir, 'sessions')
mkdirSync(sessionsDir, { recursive: true })

// PRDCT-4551: OpenCode's two documented reads of what a session used, as
// OpenCode 2.3.0 answers them (read off the real program on 14 November
// 2026): `api --standalone GET /api/session?…` lists every session with its
// `time.updated`; `session export --standalone <id>` gives its messages, an
// assistant message carrying `model.providerID`, `tokens` and `cost`. Each
// prompt below records the usage a real call would have.
/** The script the stand-in model runs in code mode (`run code`, PRDCT-4507),
 *  the one sent to the real 2.3.0. */
const SCRIPT =
  'const found = await search({ query: "list tabs" }); const r = await tools.clave.clave_list({}); return r'

const readTurns = (id) => {
  const file = path.join(sessionsDir, `${id}.jsonl`)
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line))
    : []
}
if (argv[0] === 'api' && argv.includes('GET') && argv.some((a) => a.startsWith('/api/session'))) {
  const data = readdirSync(sessionsDir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => {
      const id = name.slice(0, -'.json'.length)
      const meta = JSON.parse(readFileSync(path.join(sessionsDir, name), 'utf8'))
      const updated =
        Date.parse(meta.updatedAt ?? '') || statSync(path.join(sessionsDir, name)).mtimeMs
      return { id, time: { created: updated, updated }, location: { directory: meta.cwd ?? '' } }
    })
    .sort((a, b) => b.time.updated - a.time.updated)
  process.stdout.write(`${JSON.stringify({ data, cursor: {} })}\n`)
  process.exit(0)
}
if (argv[0] === 'session' && argv[1] === 'export') {
  const id = argv.filter((a) => !a.startsWith('--'))[2]
  if (!id || !existsSync(path.join(sessionsDir, `${id}.json`))) {
    process.stderr.write(`Session not found: ${id}\n`)
    process.exit(1)
  }
  const messages = readTurns(id)
    .filter((turn) => turn.kind === 'usage')
    .map((turn, i) => ({
      id: `msg_${i}`,
      time: { created: turn.at - 5, completed: turn.at },
      type: 'assistant',
      agent: 'build',
      model: { id: turn.modelID, providerID: turn.providerID },
      content: [],
      finish: 'stop',
      cost: turn.cost,
      tokens: turn.tokens
    }))
  process.stdout.write(`${JSON.stringify({ info: { id }, messages })}\n`)
  process.exit(0)
}
if (argv.some((arg) => arg !== 'acp')) {
  process.stderr.write('usage: acp-agent.mjs acp | api … | session export … | --version\n')
  process.exit(2)
}
const framesFile = path.join(stateDir, 'frames.jsonl')
const delayMs = Number(process.env.ACP_STAND_IN_DELAY_MS ?? 0) || 0
const longTurnMs = Number(process.env.ACP_STAND_IN_LONG_TURN_MS ?? 1000) || 1000
const refuse = process.env.ACP_STAND_IN_REFUSE

// Named the way OpenCode 2.3.0 names them: `provider/Name`.
const OWN_MODELS = [
  { value: 'stand-in/one', name: 'stand-in/One' },
  { value: 'stand-in/two', name: 'stand-in/Two' },
  { value: 'stand-in/three', name: 'stand-in/Three' }
]
// The configuration in the environment (`OPENCODE_CONFIG_CONTENT`), read the
// way the real `opencode acp` 2.3.0 reads it (checked by hand, a made-up key):
// a new session opens on its `model`, and `enabled_providers` leaves only
// those providers' models on offer.
const envConfig = (() => {
  try {
    return JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? '')
  } catch {
    return null
  }
})()
const configured = typeof envConfig?.model === 'string' ? envConfig.model : null
// A model the provider does not have (`…/no-such-model…`): the real agent
// opens its session on a model of its own choosing, silently (checked by
// hand on 2.3.0: `kimi-code-plan-global/no-such-model-zz` opened on
// `kimi-code-plan-global/k3.1-pro`, the asked one not listed). Here, that
// provider's `stand-in-default`.
const unknownConfigured = configured !== null && /\/no-such-model/.test(configured)
const configModel = unknownConfigured ? `${configured.split('/')[0]}/stand-in-default` : configured
const enabledProviders = Array.isArray(envConfig?.enabled_providers)
  ? envConfig.enabled_providers
  : null
const MODELS = [
  ...(configModel && !OWN_MODELS.some((m) => m.value === configModel)
    ? [{ value: configModel, name: configModel }]
    : []),
  ...OWN_MODELS
].filter((m) => !enabledProviders || enabledProviders.includes(m.value.split('/')[0]))
const COMMANDS = [
  { name: 'init', description: 'Write an AGENTS.md for this folder' },
  { name: 'compact', description: 'Summarize the conversation' }
]

const send = (frame) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`)
const answer = (id, result) => send({ id, result })
const refuseFrame = (id, code, message) => send({ id, error: { code, message } })
const update = (sessionId, body) =>
  send({ method: 'session/update', params: { sessionId, update: body } })

// Clave's own tools (PRDCT-4507), once per process, as OpenCode 2.3.0 connects
// its servers: `mcp.servers.clave` of the inline configuration, its
// `{env:NAME}` references resolved from the environment, else a `clave` HTTP
// server handed in `mcpServers` over the protocol. Only with
// `CLAVE_TOOLS_STAND_IN_LOG` set (clave-tools-call.mjs).
let claveToolsCalled = false
/** The server found at the session's start: a prompt `clave-open {…}` calls
 *  `clave_open_session` on it as the model would (PRDCT-4507). */
let claveServer = null
let clientSupportsElicitationForm = false
const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function opencodeClaveTools(params) {
  const inline = envConfig?.mcp?.servers?.clave
  const handed = (Array.isArray(params?.mcpServers) ? params.mcpServers : []).find(
    (server) => server?.name === 'clave'
  )
  let server = null
  if (inline?.type === 'remote' && typeof inline.url === 'string')
    server = {
      url: inline.url,
      headers: Object.fromEntries(
        Object.entries(inline.headers ?? {}).map(([name, value]) => [
          name,
          opencodeSubstitute(value)
        ])
      )
    }
  else if (handed?.url)
    server = {
      url: handed.url,
      headers: Object.fromEntries((handed.headers ?? []).map((h) => [h.name, h.value]))
    }
  if (server) claveServer = server
  if (claveToolsCalled || !process.env.CLAVE_TOOLS_STAND_IN_LOG) return
  claveToolsCalled = true
  void callClaveTools(server, {
    harness: AGY ? 'antigravity' : VIBE ? 'vibe' : 'opencode',
    form: 'acp',
    source: inline ? 'inline' : handed ? 'protocol' : null,
    codemode: inline?.codemode ?? null,
    // OpenCode 2.3.0 declares a server's tools only with code mode off.
    declare: inline?.codemode === false ? 'all' : [],
    configHoldsToken: (process.env.OPENCODE_CONFIG_CONTENT ?? '').includes(
      process.env.CLAVE_TAB_MCP_TOKEN || '\u0000'
    )
  })
}

const metaFile = (id) => path.join(sessionsDir, `${id}.json`)
const turnsFile = (id) => path.join(sessionsDir, `${id}.jsonl`)
const AGY = process.env.ACP_STAND_IN_AGY === '1'
const VIBE = process.env.ACP_STAND_IN_VIBE === '1'
/** A session id as this agent writes it: OpenCode's `ses_…`, Vibe's UUID. */
const SESSION_ID = VIBE
  ? /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  : /^ses_[0-9a-f]+$/
const known = (id) => typeof id === 'string' && SESSION_ID.test(id) && existsSync(metaFile(id))
const readMeta = (id) => JSON.parse(readFileSync(metaFile(id), 'utf8'))
const writeMeta = (id, meta) => writeFileSync(metaFile(id), JSON.stringify(meta))
const record = (id, turn) => appendFileSync(turnsFile(id), `${JSON.stringify(turn)}\n`)
const MODES = AGY || process.env.ACP_STAND_IN_MODES === '1'
/** An agent with no mode option at all (ACP_STAND_IN_NO_MODE_OPTION). */
const NO_MODE_OPTION = process.env.ACP_STAND_IN_NO_MODE_OPTION === '1'
const NO_AUTH_METHODS = process.env.ACP_STAND_IN_NO_AUTH_METHODS === '1'
const MODE_VALUES = ['default', 'accept-edits', 'auto', 'plan'].filter(
  (value) =>
    (value !== 'auto' || process.env.ACP_STAND_IN_NO_AUTO !== '1') &&
    (value !== 'plan' || process.env.ACP_STAND_IN_NO_PLAN !== '1')
)
/** Each model's levels, the first the one it starts on. */
const LEVELS = {
  'stand-in/one': ['high', 'low', 'medium'],
  'stand-in/two': ['medium', 'low', 'high', 'xhigh']
}
const configOptions = (model, mode = 'default', level = LEVELS[model]?.[0]) => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: model,
    options: MODELS
  },
  ...(AGY && LEVELS[model]
    ? [
        {
          id: 'thought_level',
          name: 'Thinking Level',
          category: 'thought_level',
          type: 'select',
          currentValue: level,
          options: LEVELS[model].map((value) => ({ value, name: value }))
        }
      ]
    : []),
  ...(MODES && !NO_MODE_OPTION
    ? [
        {
          id: 'mode',
          name: 'Mode',
          category: 'mode',
          type: 'select',
          currentValue: mode,
          options: MODE_VALUES.map((value) => ({ value, name: value }))
        }
      ]
    : [])
]

// `vibe-acp` 3.2.7 (ACP_STAND_IN_VIBE): its policies the strictest first, as
// its `mode` option lists them, and models that each carry their thinking
// levels, the first the one a model starts on.
const VIBE_MODES = [
  { value: 'ask', name: 'Ask', description: 'Ask before every tool that changes anything.' },
  { value: 'accept-edits', name: 'Accept Edits', description: 'Edit files without asking.' },
  { value: 'smart-approve', name: 'Smart Approve', description: 'Ask only for risky tools.' },
  { value: 'auto-approve', name: 'Auto Approve', description: 'Never ask.' }
].filter((mode) => mode.value !== 'auto-approve' || process.env.ACP_STAND_IN_VIBE_NO_AUTO !== '1')
const VIBE_MODE_VALUES = VIBE_MODES.map((mode) => mode.value)
const VIBE_DEFAULT = process.env.ACP_STAND_IN_VIBE_DEFAULT || 'accept-edits'
const VIBE_MODELS = [
  { value: 'stand-in-large', name: 'Stand-in Large', levels: ['medium', 'low', 'high'] },
  { value: 'stand-in-small', name: 'Stand-in Small', levels: ['low', 'high'] }
]
const vibeModel = (model) => VIBE_MODELS.find((m) => m.value === model)
const vibeLevelName = (level) => level.charAt(0).toUpperCase() + level.slice(1)
const vibeConfigOptions = (model, mode, level) => [
  ...(NO_MODE_OPTION
    ? []
    : [
        {
          id: 'mode',
          name: 'Session Mode',
          category: 'mode',
          type: 'select',
          currentValue: mode,
          options: VIBE_MODES
        }
      ]),
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: model,
    options: VIBE_MODELS.map((m) => ({
      value: m.value,
      name: m.name,
      _meta: { thinking_levels: m.levels }
    }))
  },
  {
    id: 'thinking',
    name: 'Thinking',
    category: 'thought_level',
    type: 'select',
    currentValue: level,
    options: (vibeModel(model)?.levels ?? []).map((value) => ({
      value,
      name: vibeLevelName(value)
    }))
  }
]
const vibeModes = (mode) => ({
  currentModeId: mode,
  availableModes: VIBE_MODES.map(({ value, name, description }) => ({
    id: value,
    name,
    description
  }))
})
/** The folder's trust, as `_meta.workspace_trust` says it. */
const vibeTrust = (cwd) => {
  const trust = process.env.ACP_STAND_IN_VIBE_TRUST
  if (trust === 'bare') return { status: 'untrusted', details: null }
  if (trust !== 'untrusted') return { status: 'trusted', details: null }
  return {
    status: 'untrusted',
    // camelCase on the wire, the files named relative to the folder.
    details: {
      cwd,
      repoRoot: null,
      detectedFiles: ['AGENTS.md'],
      repoDetectedFiles: [],
      repoExplicitlyUntrusted: false,
      settingsPath: path.join(stateDir, 'trusted_folders.toml'),
      availableDecisions: ['trust_cwd', 'decline']
    }
  }
}
/** What session/new and session/load answer beside the session id. */
const vibeOpened = (meta) => ({
  ...(NO_MODE_OPTION ? {} : { modes: vibeModes(meta.mode) }),
  configOptions: vibeConfigOptions(meta.model, meta.mode, meta.level),
  _meta: { workspace_trust: vibeTrust(meta.cwd) }
})
/** The context a session has used, as its meta keeps it. */
const vibeUsage = (sessionId, used = 0) =>
  update(sessionId, { sessionUpdate: 'usage_update', used, size: 400000 })
/** What one turn adds to the session's figure. */
const VIBE_TURN_TOKENS = 1200
/** `_account/read`'s answer (vibe-acp 3.2.7), by `ACP_STAND_IN_VIBE_ACCOUNT`;
 *  null for `refuse`. No organization or workspace name: the stand-in has
 *  none to give. */
const vibeAccount = () => {
  const chat = { kind: 'chat', name: 'INDIVIDUAL', title: 'Pro' }
  const ready = {
    status: 'ready',
    plan: chat,
    planOffer: null,
    rateLimitAction: null,
    apiKey: null,
    budget: { usagePercentage: 12.5, resetAt: '2027-01-18T00:00:00Z', paygEnabled: false }
  }
  switch (process.env.ACP_STAND_IN_VIBE_ACCOUNT) {
    case 'payg':
      return {
        ...ready,
        budget: { usagePercentage: 104.2, resetAt: '2027-01-18T00:00:00Z', paygEnabled: true }
      }
    case 'api':
      return {
        ...ready,
        plan: { kind: 'api', name: 'API', title: null },
        apiKey: { preview: 'sk-…', scope: 'workspace' },
        budget: null
      }
    case 'late':
    case 'none':
      return { ...ready, budget: null }
    case 'missing':
      return { status: 'missing_key' }
    case 'unavailable':
      return { ...ready, status: 'unavailable', budget: null }
    case 'noplan':
      return { ...ready, status: 'unavailable', plan: null, budget: null }
    case 'team':
      return { ...ready, plan: { kind: 'chat', name: 'TEAM', title: 'Team' }, budget: null }
    case 'codestral':
      return {
        ...ready,
        plan: { kind: 'mistral_code', name: 'CODESTRAL', title: null },
        budget: null
      }
    case 'refuse':
      return null
    default:
      return ready
  }
}
/** The folder vibe-acp 3.2.7 leaves for a session it opened
 *  (ACP_STAND_IN_VIBE_STUB), under `VIBE_HOME`. */
const writeVibeStub = (sessionId) => {
  const home = process.env.VIBE_HOME
  if (process.env.ACP_STAND_IN_VIBE_STUB !== '1' || !home) return
  const dir = path.join(home, 'logs', 'session', 'plugins', 'data', sessionId)
  mkdirSync(path.join(dir, 'vibe', randomBytes(6).toString('hex')), { recursive: true })
  writeFileSync(path.join(dir, '.install-keys.json'), '{}')
}
/** A refused set, in Vibe's words: the value as Python writes it. */
const vibeUnsupported = (configId, value) =>
  `Unsupported config option ${configId}=${typeof value === 'string' ? `'${value}'` : JSON.stringify(value)}`

/** The running prompt of each session: its cancel, and the permission it waits on. */
const running = new Map()
let nextOwnId = 0
const ownRequests = new Map()
const askClient = (method, params) =>
  new Promise((resolve) => {
    const id = ++nextOwnId
    ownRequests.set(id, resolve)
    send({ id, method, params })
  })

const sleep = (ms, turn) =>
  new Promise((resolve) => {
    if (ms <= 0 || turn.cancelled) return resolve()
    const timer = setTimeout(() => {
      turn.wake = undefined
      resolve()
    }, ms)
    turn.wake = () => {
      clearTimeout(timer)
      resolve()
    }
  })

const textOf = (prompt) =>
  (Array.isArray(prompt) ? prompt : [])
    .map((block) => (block && block.type === 'text' ? String(block.text) : ''))
    .join('')

// --- Vibe's goals (PRDCT-6853) ----------------------------------------------
const goalGapMs = Number(process.env.ACP_STAND_IN_GOAL_GAP_MS ?? 150) || 150
const goalToolMs = Number(process.env.ACP_STAND_IN_GOAL_TOOL_MS ?? 100) || 100
/** The turn the agent runs by itself in each session, and the start of the
 *  next one, not yet due. */
const ownTurns = new Map()
const ownStarts = new Map()
const goalOf = (sessionId) => readMeta(sessionId).goal ?? null
const setGoal = (sessionId, goal) => writeMeta(sessionId, { ...readMeta(sessionId), goal })
const GOAL_TOOLS = {
  'vibe.create_goal': (input) => `Setting goal: ${input.objective}`,
  'vibe.update_goal': () => 'Completing the goal',
  'vibe.get_goal': () => 'Reading the goal'
}
/** One finished goal tool call, as Vibe frames it. */
function goalCall(sessionId, tool, input, goal) {
  const toolCallId = `effect-${randomBytes(8).toString('hex')}`
  const _meta = { tool_name: tool, effect_kind: 'tool' }
  update(sessionId, {
    sessionUpdate: 'tool_call',
    toolCallId,
    title: GOAL_TOOLS[tool](input),
    kind: 'other',
    status: 'in_progress',
    rawInput: input,
    _meta
  })
  goalResult(sessionId, toolCallId, tool, goal)
  record(sessionId, { kind: 'goal', toolCallId, tool, input, goal })
}
function goalResult(sessionId, toolCallId, tool, goal) {
  const said = JSON.stringify({ goal, remaining_tokens: null, instructions: null })
  update(sessionId, {
    sessionUpdate: 'tool_call_update',
    toolCallId,
    kind: 'other',
    status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: said } }],
    rawOutput: {
      type: 'success',
      content: [{ type: 'text', text: said }],
      structured_content: { goal, instructions: null, remaining_tokens: null }
    },
    _meta: { tool_name: tool, effect_kind: 'tool' }
  })
}
/** The goal moved to a status, by the model's tool (`said`) or by Vibe. */
function goalStatus(sessionId, status, reason, said = false) {
  const goal = goalOf(sessionId)
  const next = {
    ...goal,
    status,
    status_reason: reason,
    revision: goal.revision + 1,
    updated_at: Date.now()
  }
  setGoal(sessionId, next)
  if (said) goalCall(sessionId, 'vibe.update_goal', { status }, next)
  return next
}
const ownUsage = (sessionId) => vibeUsage(sessionId, readMeta(sessionId).used ?? 0)
const newAnswer = () => randomBytes(8).toString('hex')
const reasoning = (sessionId, answer = newAnswer()) =>
  update(sessionId, {
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text: 'Thinking about the next step.' },
    messageId: `reasoning-${answer}-0`
  })
/** The next turn the agent starts by itself, a gap after the one before,
 *  while the goal is active and no prompt runs. */
function startOwnTurnLater(sessionId, n) {
  const goal = goalOf(sessionId)
  if (!goal || goal.status !== 'active') return
  clearTimeout(ownStarts.get(sessionId))
  ownStarts.set(
    sessionId,
    setTimeout(() => {
      ownStarts.delete(sessionId)
      if (!running.has(sessionId)) void ownTurn(sessionId, n)
    }, goalGapMs)
  )
}
async function ownTurn(sessionId, n) {
  const objective = goalOf(sessionId).objective
  const turn = { cancelled: false }
  turn.over = new Promise((resolve) => (turn.end = resolve))
  ownTurns.set(sessionId, turn)
  // Each model answer is a message of its own, named on its chunks.
  let answer = newAnswer()
  const say = (text) => {
    update(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text },
      messageId: `assistant-${answer}`
    })
    record(sessionId, { kind: 'agent', text })
  }
  const think = () => {
    answer = newAnswer()
    if (!objective.includes('no reasoning')) reasoning(sessionId, answer)
  }
  const finish = () => {
    ownUsage(sessionId)
    ownUsage(sessionId)
    ownTurns.delete(sessionId)
    turn.end()
  }
  think()
  ownUsage(sessionId)
  say(`Turn ${n}: `)
  if (n === 2) {
    const toolCallId = `effect-${randomBytes(8).toString('hex')}`
    const _meta = { tool_name: 'bash', effect_kind: 'shell' }
    const ask = () =>
      askClient('session/request_permission', {
        sessionId,
        toolCall: { toolCallId },
        options: [
          { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' }
        ]
      })
    // `ask unseen`: the approval comes for a call no frame showed, as Vibe
    // asks for a sub-agent's call, which it never streams.
    if (objective.includes('ask unseen')) await ask()
    update(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId,
      title: 'bash: sleep 6',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'sleep 6' },
      _meta
    })
    // `ask first`: the call waits on the person's approval, as a turn of a
    // goal does under a policy that asks.
    if (objective.includes('ask first')) await ask()
    await sleep(goalToolMs, turn)
    if (turn.cancelled) {
      // Vibe's own words for a call a stop cut short; the goal is paused.
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        kind: 'execute',
        status: 'failed',
        content: [{ type: 'content', content: { type: 'text', text: 'client interrupt' } }],
        rawOutput: 'client interrupt',
        _meta
      })
      goalStatus(sessionId, 'paused', 'interrupted')
      return finish()
    }
    update(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      kind: 'execute',
      status: 'completed',
      rawOutput: { stdout: '', stderr: '', output: '', truncated: false },
      _meta
    })
    think()
    say('one step done, the goal stays active.')
    finish()
    if (!objective.includes('then stall')) startOwnTurnLater(sessionId, n + 1)
    return
  }
  say('the last step.')
  goalStatus(sessionId, 'complete', 'model', true)
  think()
  say(' Goal complete.')
  finish()
}

async function prompt(id, params) {
  const sessionId = params?.sessionId
  if (!known(sessionId)) return refuseFrame(id, -32602, 'Unknown session')
  if (running.has(sessionId)) return refuseFrame(id, -32602, 'A prompt is already running')
  // Vibe takes a prompt once the turn it started itself has ended, and starts
  // no other until the prompt's own is over.
  clearTimeout(ownStarts.get(sessionId))
  ownStarts.delete(sessionId)
  const text = textOf(params.prompt)
  const hasPromptImages =
    Array.isArray(params.prompt) && params.prompt.some((b) => b && b.type === 'image')
  const turn = { cancelled: false }
  running.set(sessionId, turn)
  if (ownTurns.has(sessionId)) {
    await ownTurns.get(sessionId).over
    // Cancelled while it waited: Vibe answers `cancelled` and never starts it.
    if (turn.cancelled) {
      running.delete(sessionId)
      if (VIBE) vibeUsage(sessionId, readMeta(sessionId).used ?? 0)
      return answer(id, { stopReason: 'cancelled' })
    }
  }
  record(sessionId, { kind: 'user', text, ...(hasPromptImages ? { hasImage: true } : {}) })
  const finish = (stopReason) => {
    running.delete(sessionId)
    if (VIBE && goalOf(sessionId)?.status === 'active') {
      // A stop pauses the goal; any other end, and the agent goes on by itself.
      if (stopReason === 'cancelled') goalStatus(sessionId, 'paused', 'interrupted')
      else startOwnTurnLater(sessionId, 2)
    }
    const meta = readMeta(sessionId)
    // Vibe says what the turn used before the answer that ends it.
    const used = VIBE ? (meta.used ?? 0) + VIBE_TURN_TOKENS : meta.used
    writeMeta(sessionId, {
      ...meta,
      updatedAt: new Date().toISOString(),
      ...(VIBE ? { used } : {})
    })
    if (VIBE) vibeUsage(sessionId, used)
    answer(id, { stopReason })
  }
  await sleep(delayMs, turn)
  if (turn.cancelled) return finish('cancelled')
  if (AGY && text.includes('plan then auto')) {
    for (const currentModeId of ['plan', 'auto']) {
      writeMeta(sessionId, { ...readMeta(sessionId), mode: currentModeId })
      update(sessionId, { sessionUpdate: 'current_mode_update', currentModeId })
    }
  }
  if (AGY && text.includes('plan mode')) {
    writeMeta(sessionId, { ...readMeta(sessionId), mode: 'plan' })
    update(sessionId, { sessionUpdate: 'current_mode_update', currentModeId: 'plan' })
  }
  // `own mode <mode>`: Vibe moving its session on its own, said the one way
  // it says a mode, a `config_option_update`.
  const own = VIBE ? /own mode (\S+)/.exec(text)?.[1] : undefined
  if (own && VIBE_MODE_VALUES.includes(own)) {
    const meta = { ...readMeta(sessionId), mode: own }
    writeMeta(sessionId, meta)
    update(sessionId, {
      sessionUpdate: 'config_option_update',
      configOptions: vibeConfigOptions(meta.model, meta.mode, meta.level)
    })
  }
  if (text.includes('slow')) {
    await sleep(20_000, turn)
    if (turn.cancelled) return finish('cancelled')
  }
  // A provider refusing with 429 twice before it answers: OpenCode 2.3.0
  // says each retry as a `session_info_update` whose `_meta["opencode/retry"]`
  // carries the attempt and the error, and null once the retry went out (the
  // frames copied from the real agent against a stand-in provider).
  if (text.includes('rate limited')) {
    for (const attempt of [2, 3]) {
      update(sessionId, {
        sessionUpdate: 'session_info_update',
        _meta: {
          'opencode/retry': {
            attempt,
            nextRetryAt: new Date(Date.now() + 3000).toISOString(),
            error: {
              type: 'provider.rate-limit',
              message: 'stand-in: rate limited',
              status: 429,
              retryAfterMs: 3000
            }
          }
        }
      })
      await sleep(1500, turn)
      if (turn.cancelled) return finish('cancelled')
      update(sessionId, { sessionUpdate: 'session_info_update', _meta: { 'opencode/retry': null } })
    }
  }
  let agentText = ''
  const say = (chunk) => {
    agentText += chunk
    update(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: chunk }
    })
  }
  if (VIBE && text.startsWith('/goal ')) {
    const objective = text.slice('/goal '.length).trim()
    const current = goalOf(sessionId)
    if (current && current.status !== 'complete') {
      // Only the person replaces an unfinished goal, and not over the protocol.
      const toolCallId = `effect-${randomBytes(8).toString('hex')}`
      const _meta = { tool_name: 'vibe.create_goal', effect_kind: 'tool' }
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId,
        title: `Setting goal: ${objective}`,
        kind: 'other',
        status: 'in_progress',
        rawInput: { objective },
        _meta
      })
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        kind: 'other',
        status: 'failed',
        rawOutput: 'An unfinished goal already exists. Only the user can replace it.',
        _meta
      })
      say('This session already has an unfinished goal.')
      record(sessionId, { kind: 'agent', text: agentText })
      return finish('end_turn')
    }
    const now = Date.now()
    const goal = {
      goal_id: `goal-${randomBytes(8).toString('hex')}`,
      revision: 1,
      objective_revision: 1,
      objective,
      status: 'active',
      status_reason: null,
      token_budget: null,
      tokens_used: 0,
      time_used_seconds: 0,
      created_at: now,
      updated_at: now
    }
    const answers = [newAnswer(), newAnswer()]
    if (!objective.includes('no reasoning')) reasoning(sessionId, answers[0])
    update(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'I will set the goal.' },
      messageId: `assistant-${answers[0]}`
    })
    record(sessionId, { kind: 'agent', text: 'I will set the goal.' })
    setGoal(sessionId, goal)
    goalCall(sessionId, 'vibe.create_goal', { objective }, goal)
    if (text.includes('held open')) {
      await sleep(20_000, turn)
      if (turn.cancelled) return finish('cancelled')
    }
    if (!objective.includes('no reasoning')) reasoning(sessionId, answers[1])
    update(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Turn 1: the first step.' },
      messageId: `assistant-${answers[1]}`
    })
    record(sessionId, { kind: 'agent', text: 'Turn 1: the first step.' })
    if (objective.includes('in one turn')) goalStatus(sessionId, 'complete', 'model', true)
    return finish('end_turn')
  }
  if (VIBE && (text.includes('goal status') || text.includes('goal cleared'))) {
    // `goal cleared`: the person cleared it in Vibe's own terminal meanwhile.
    if (text.includes('goal cleared')) setGoal(sessionId, null)
    // A goal that was met is no longer the session's: Vibe reads none.
    const current = goalOf(sessionId)
    goalCall(sessionId, 'vibe.get_goal', {}, current?.status === 'complete' ? null : current)
    say(`The goal is ${goalOf(sessionId)?.status ?? 'not set'}.`)
    record(sessionId, { kind: 'agent', text: agentText })
    return finish('end_turn')
  }
  if (VIBE && text.includes('ask late input')) {
    // A call shown with no input whose input comes in an update naming no
    // kind, then asked about by its id alone.
    const toolCallId = `call_${randomBytes(4).toString('hex')}`
    update(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId,
      title: 'Write notes.md',
      kind: 'edit',
      status: 'pending',
      rawInput: {}
    })
    update(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      status: 'pending',
      rawInput: { path: 'notes.md', content: 'hi' }
    })
    const result = await askClient('session/request_permission', {
      sessionId,
      toolCall: { toolCallId },
      options: [
        { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' }
      ]
    })
    const outcome = result?.outcome
    say(`permission: ${outcome?.outcome === 'selected' ? String(outcome.optionId) : 'cancelled'}`)
    if (turn.cancelled) return finish('cancelled')
  }
  if (VIBE && text.includes('ask permission')) {
    // vibe-acp 3.2.7: the call shown first, then a request naming it by its
    // id alone; on auto-approve nothing is asked.
    if (readMeta(sessionId).mode === 'auto-approve') say('permission: auto')
    else {
      const toolCallId = `call_${randomBytes(4).toString('hex')}`
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId,
        title: 'Write notes.md',
        kind: 'edit',
        status: 'pending',
        rawInput: { path: 'notes.md' },
        _meta: { tool_name: 'write_file', effect_kind: 'edit' }
      })
      const result = await askClient('session/request_permission', {
        sessionId,
        toolCall: { toolCallId },
        options: [
          { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
          {
            optionId: 'allow_always',
            name: 'Allow for remainder of this session (edits inside this workspace)',
            kind: 'allow_always'
          },
          { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' }
        ]
      })
      const outcome = result?.outcome
      const chosen = outcome?.outcome === 'selected' ? String(outcome.optionId) : 'cancelled'
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: chosen.startsWith('allow') ? 'completed' : 'failed'
      })
      say(`permission: ${chosen}`)
    }
    if (turn.cancelled) return finish('cancelled')
  } else if (text.includes('ask permission')) {
    const toolCallId = `call_${randomBytes(4).toString('hex')}`
    const result = await askClient('session/request_permission', {
      sessionId,
      toolCall: {
        toolCallId,
        title: 'Write notes.md',
        kind: 'edit',
        status: 'pending',
        rawInput: { path: 'notes.md' }
      },
      options: [
        { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'allow_always', name: 'Always allow', kind: 'allow_always' },
        { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }
      ]
    })
    const outcome = result?.outcome
    say(`permission: ${outcome?.outcome === 'selected' ? String(outcome.optionId) : 'cancelled'}`)
    if (turn.cancelled) return finish('cancelled')
  }
  if (text.includes('ask multi question')) {
    if (!clientSupportsElicitationForm) {
      say('fallback question in chat')
      record(sessionId, { kind: 'agent', text: agentText })
      return finish('end_turn')
    }
    const result = await askClient('elicitation/create', {
      sessionId,
      mode: 'form',
      message: 'The agent has 3 questions.',
      requestedSchema: {
        type: 'object',
        properties: {
          q1: {
            type: 'string',
            title: 'Which language?',
            oneOf: [
              { const: 'opt_ts', title: 'TypeScript' },
              { const: 'opt_rs', title: 'Rust' }
            ]
          },
          q1_other: {
            type: 'string',
            title: 'Other',
            description: 'Optional free-form answer to: Which language?'
          },
          q2: {
            type: 'array',
            title: 'Which checks to run?',
            items: {
              anyOf: [
                { const: 'chk_lint', title: 'Lint, format' },
                { const: 'chk_unit', title: 'Unit tests' },
                { const: 'chk_e2e', title: 'E2E' }
              ]
            }
          },
          q2_other: {
            type: 'string',
            title: 'Other',
            description: 'Optional free-form answer to: Which checks to run?'
          },
          q3_other: {
            type: 'string',
            title: 'Release notes?'
          }
        }
      }
    })
    say(`questions: ${JSON.stringify(result)}`)
    record(sessionId, { kind: 'agent', text: agentText })
    return finish(turn.cancelled ? 'cancelled' : 'end_turn')
  }
  if (text.includes('ask question')) {
    if (!clientSupportsElicitationForm) {
      say('fallback question in chat')
      record(sessionId, { kind: 'agent', text: agentText })
      return finish('end_turn')
    }
    const result = await askClient('elicitation/create', {
      sessionId,
      mode: 'form',
      message: 'The agent has a question.',
      requestedSchema: {
        type: 'object',
        properties: {
          q1: {
            type: 'string',
            title: 'Which language?',
            oneOf: [
              { const: 'opt_ts', title: 'TypeScript' },
              { const: 'opt_rs', title: 'Rust' }
            ]
          },
          q1_other: {
            type: 'string',
            title: 'Other',
            description: 'Optional free-form answer to: Which language?'
          }
        }
      }
    })
    say(`question: ${JSON.stringify(result)}`)
    record(sessionId, { kind: 'agent', text: agentText })
    return finish(turn.cancelled ? 'cancelled' : 'end_turn')
  }
  if (text.includes('ask confirm')) {
    const result = await askClient('elicitation/create', {
      sessionId,
      mode: 'form',
      message: 'Proceed with deploy?',
      requestedSchema: { type: 'object', properties: {} }
    })
    say(`confirm: ${JSON.stringify(result)}`)
    record(sessionId, { kind: 'agent', text: agentText })
    return finish(turn.cancelled ? 'cancelled' : 'end_turn')
  }
  if (text.includes('ask required')) {
    const result = await askClient('elicitation/create', {
      sessionId,
      mode: 'form',
      message: 'Configure release',
      requestedSchema: {
        type: 'object',
        properties: {
          env: { type: 'string', title: 'Environment', enum: ['staging', 'prod'] },
          note: { type: 'string', title: 'Release note' }
        },
        required: ['env', 'note']
      }
    })
    say(`required: ${JSON.stringify(result)}`)
    record(sessionId, { kind: 'agent', text: agentText })
    return finish(turn.cancelled ? 'cancelled' : 'end_turn')
  }
  if (text.includes('send media')) {
    const mediaPath = process.env.ACP_STAND_IN_MEDIA_PATH || '/tmp/stand-in-shot.png'
    say('Here is the generated preview:\n\n')
    update(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'image', data: TINY_PNG_B64, mimeType: 'image/png' }
    })
    say('\n\n')
    update(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: {
        type: 'resource_link',
        uri: `file://${mediaPath}`,
        name: 'shot.png',
        mimeType: 'image/png'
      }
    })
    say(
      `\n\n![local](${mediaPath})\n\n<details><summary>Details</summary>Body<br>Line 2</details>\n\n\`\`\`html\n<div class="badge">Preview OK</div>\n\`\`\`\n`
    )
    update(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: {
        type: 'resource',
        resource: {
          uri: 'file:///tmp/snippet.html',
          mimeType: 'text/html',
          text: '<p>Embedded HTML</p>'
        }
      }
    })
    const mediaToolId = `call_${randomBytes(4).toString('hex')}`
    update(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId: mediaToolId,
      title: 'Capture screenshot',
      kind: 'other',
      status: 'in_progress',
      rawInput: { target: 'preview' }
    })
    update(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: mediaToolId,
      status: 'completed',
      content: [
        { type: 'content', content: { type: 'text', text: 'Captured 1x1 preview' } },
        {
          type: 'content',
          content: { type: 'image', data: TINY_PNG_B64, mimeType: 'image/png' }
        }
      ]
    })
    record(sessionId, { kind: 'media', mediaPath, toolCallId: mediaToolId })
    return finish(turn.cancelled ? 'cancelled' : 'end_turn')
  }
  // `clave-open {…}` / `clave-call <tool> {…}`: the model calls that tool
  // once with those arguments (PRDCT-4507), and says what came back.
  const call = claveCallOf(text)
  if (call) {
    const answer = call.args
      ? await callClaveTool(claveServer, call.name, call.args)
      : { ok: false, error: 'bad arguments' }
    say(`${call.name}: ${JSON.stringify(answer)}`)
    record(sessionId, { kind: 'agent', text: agentText })
    return finish(turn.cancelled ? 'cancelled' : 'end_turn')
  }
  say('You said: ')
  // Another session's text in the middle of this prompt, as a subagent's
  // child session streams beside its parent's.
  if (process.env.ACP_STAND_IN_STRAY_UPDATE === '1')
    update('ses_other', {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'stray text of another session' }
    })
  const half = Math.ceil(text.length / 2)
  // `long turn`: the answer streams in three pieces a second apart (or
  // `ACP_STAND_IN_LONG_TURN_MS`), as a model's long answer does while the
  // person writes more (PRDCT-4566).
  const pause = text.includes('long turn') ? longTurnMs : 0
  if (pause) {
    await sleep(pause, turn)
    if (turn.cancelled) return finish('cancelled')
  }
  say(text.slice(0, half))
  if (pause) {
    await sleep(pause, turn)
    if (turn.cancelled) return finish('cancelled')
  }
  say(text.slice(half))
  // `run code`: OpenCode 2.3.0's code mode, frame for frame as the real
  // `opencode acp` sent them on 14 November 2026 (PRDCT-4507): the `execute`
  // call opens with `rawInput: {}`, its script arrives with the `in_progress`
  // update (twice), and the completion names the tools the script called.
  if (text.includes('run code')) {
    const scriptId = `call_${randomBytes(4).toString('hex')}`
    const code = SCRIPT
    update(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId: scriptId,
      name: 'execute',
      title: 'execute',
      kind: 'other',
      status: 'pending',
      locations: [],
      rawInput: {}
    })
    for (let i = 0; i < 2; i++)
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: scriptId,
        status: 'in_progress',
        kind: 'other',
        title: 'execute',
        locations: [],
        rawInput: { code }
      })
    update(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: scriptId,
      status: 'completed',
      locations: [],
      content: [{ type: 'content', content: { type: 'text', text: 'stand-in answer' } }],
      rawOutput: {
        metadata: {
          toolCalls: [
            { tool: 'search', status: 'completed', input: { query: 'list tabs' } },
            { tool: 'clave.clave_list', status: 'completed' }
          ],
          truncated: false
        }
      }
    })
    record(sessionId, { kind: 'agent', text: agentText })
    record(sessionId, { kind: 'script', toolCallId: scriptId, code, output: 'stand-in answer' })
    return finish(turn.cancelled ? 'cancelled' : 'end_turn')
  }
  const toolCallId = `call_${randomBytes(4).toString('hex')}`
  update(sessionId, {
    sessionUpdate: 'tool_call',
    toolCallId,
    title: 'Read README.md',
    kind: 'read',
    status: 'in_progress',
    rawInput: { path: 'README.md' }
  })
  update(sessionId, {
    sessionUpdate: 'tool_call_update',
    toolCallId,
    status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: '# Stand-in' } }]
  })
  record(sessionId, { kind: 'agent', text: agentText })
  // What the model call used, as OpenCode keeps it per message (PRDCT-4551):
  // under the provider its model is named by, never replayed on a load.
  const [providerID, ...modelParts] = String(readMeta(sessionId).model ?? 'stand-in/one').split('/')
  record(sessionId, {
    kind: 'usage',
    at: Date.now(),
    providerID,
    modelID: modelParts.join('/'),
    tokens: {
      input: 100 + text.length,
      output: agentText.length,
      reasoning: 0,
      cache: { read: 20, write: 0 }
    },
    cost: 0.001
  })
  record(sessionId, {
    kind: 'tool',
    toolCallId,
    title: 'Read README.md',
    toolKind: 'read',
    rawInput: { path: 'README.md' },
    output: '# Stand-in'
  })
  finish(turn.cancelled ? 'cancelled' : 'end_turn')
}

function load(id, params) {
  const sessionId = params?.sessionId
  if (!known(sessionId)) return refuseFrame(id, -32602, 'Unknown session')
  const turns = existsSync(turnsFile(sessionId))
    ? readFileSync(turnsFile(sessionId), 'utf8')
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line))
    : []
  for (const turn of turns) {
    if (turn.kind === 'user') {
      if (turn.text)
        update(sessionId, {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: turn.text }
        })
      if (turn.hasImage)
        update(sessionId, {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'image', data: TINY_PNG_B64, mimeType: 'image/png' }
        })
    } else if (turn.kind === 'agent')
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: turn.text }
      })
    else if (turn.kind === 'media') {
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Here is the generated preview:\n\n' }
      })
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'image', data: TINY_PNG_B64, mimeType: 'image/png' }
      })
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: turn.toolCallId,
        title: 'Capture screenshot',
        kind: 'other',
        status: 'in_progress',
        rawInput: { target: 'preview' }
      })
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: turn.toolCallId,
        status: 'completed',
        content: [
          { type: 'content', content: { type: 'text', text: 'Captured 1x1 preview' } },
          {
            type: 'content',
            content: { type: 'image', data: TINY_PNG_B64, mimeType: 'image/png' }
          }
        ]
      })
    } else if (turn.kind === 'goal') {
      // As vibe-acp replays it: one `tool_call`, already completed.
      const said = JSON.stringify({ goal: turn.goal, remaining_tokens: null, instructions: null })
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: turn.toolCallId,
        title: GOAL_TOOLS[turn.tool](turn.input),
        kind: 'other',
        status: 'completed',
        rawInput: turn.input,
        content: [{ type: 'content', content: { type: 'text', text: said } }],
        rawOutput: {
          type: 'success',
          content: [{ type: 'text', text: said }],
          structured_content: { goal: turn.goal, instructions: null, remaining_tokens: null }
        },
        _meta: { tool_name: turn.tool, effect_kind: 'tool' }
      })
    } else if (turn.kind === 'script') {
      // Replayed as it was sent: the script after the call (PRDCT-4507).
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: turn.toolCallId,
        title: 'execute',
        kind: 'other',
        status: 'pending',
        rawInput: {}
      })
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: turn.toolCallId,
        status: 'in_progress',
        title: 'execute',
        rawInput: { code: turn.code }
      })
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: turn.toolCallId,
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: turn.output } }]
      })
    } else if (turn.kind === 'tool') {
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: turn.toolCallId,
        title: turn.title,
        kind: turn.toolKind,
        status: 'in_progress',
        rawInput: turn.rawInput
      })
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: turn.toolCallId,
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: turn.output } }]
      })
    }
  }
  const meta = readMeta(sessionId)
  // Vibe keeps what the session was left on: its mode, model and level.
  if (VIBE) {
    vibeUsage(sessionId, meta.used ?? 0)
    answer(id, vibeOpened(meta))
    // A goal left active by the close is suspended, and the turn the close
    // cut short is carried on by the agent itself (PRDCT-6853).
    if (meta.goal?.status === 'active') {
      goalStatus(sessionId, 'paused', 'suspended')
      if (process.env.ACP_STAND_IN_GOAL_RESUME === '1')
        setTimeout(() => {
          const resumed = newAnswer()
          reasoning(sessionId, resumed)
          update(sessionId, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Resuming after the restart.' },
            messageId: `assistant-${resumed}`
          })
          ownUsage(sessionId)
          ownUsage(sessionId)
        }, goalGapMs)
    }
    return
  }
  if (AGY) writeMeta(sessionId, { ...meta, mode: 'default' })
  const mode = AGY ? 'default' : meta.mode
  answer(id, { configOptions: configOptions(meta.model, mode, meta.level) })
}

function list(id, params) {
  const cwd = typeof params?.cwd === 'string' ? params.cwd : undefined
  const sessions = readdirSync(sessionsDir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => {
      const sessionId = name.slice(0, -'.json'.length)
      const meta = readMeta(sessionId)
      return {
        sessionId,
        cwd: meta.cwd,
        updatedAt: meta.updatedAt ?? statSync(metaFile(sessionId)).mtime.toISOString()
      }
    })
    .filter((session) => !cwd || session.cwd === cwd)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
  // OpenCode 2.3.0 names a `nextCursor` even on its only page; this mode copies it.
  if (process.env.ACP_STAND_IN_LIST_CURSOR === 'always')
    return answer(id, { sessions, nextCursor: 'more' })
  answer(id, { sessions })
}

/** session/set_config_option under ACP_STAND_IN_VIBE: `mode` to a policy it
 *  offers, `model`, `thinking` to a level of the current model; answered with
 *  the options, then the same in a `config_option_update`. Anything else is
 *  refused in Vibe's words. */
function setVibeOption(id, sessionId, meta, params) {
  const { configId, value } = params
  let next
  if (configId === 'mode' && !NO_MODE_OPTION && VIBE_MODE_VALUES.includes(value)) {
    if (process.env.ACP_STAND_IN_REFUSE_MODE === value)
      return refuseFrame(id, -32602, 'Mode refused')
    next = (now) => ({ ...now, mode: value })
  } else if (configId === 'model' && vibeModel(value))
    // A model starts on its own first level.
    next = (now) => ({ ...now, model: value, level: vibeModel(value).levels[0] })
  else if (configId === 'thinking' && vibeModel(meta.model)?.levels.includes(value))
    next = (now) => ({ ...now, level: value })
  else return refuseFrame(id, -32602, vibeUnsupported(configId, value))
  const set = () => {
    const now = next(readMeta(sessionId))
    writeMeta(sessionId, now)
    const options = vibeConfigOptions(now.model, now.mode, now.level)
    const changed = { sessionUpdate: 'config_option_update', configOptions: options }
    const first = configId === 'mode' && process.env.ACP_STAND_IN_OPTIONS_FIRST === '1'
    if (first) update(sessionId, changed)
    answer(id, { configOptions: options })
    if (!first) update(sessionId, changed)
  }
  const late =
    configId === 'mode' ? JSON.parse(process.env.ACP_STAND_IN_SET_DELAY ?? '{}')[value] : 0
  return late ? void setTimeout(set, late) : set()
}

function handle(frame) {
  const { id, method, params } = frame
  const isRequest = typeof id === 'string' || typeof id === 'number'
  if (typeof method !== 'string') {
    // An answer to one of our own requests.
    const resolve = isRequest ? ownRequests.get(id) : undefined
    if (resolve) {
      ownRequests.delete(id)
      resolve(frame.result)
    }
    return
  }
  if (!isRequest) {
    if (method === 'session/cancel') {
      // A prompt's turn, and with it or without it a turn the agent started
      // by itself (vibe-acp takes the cancel with no prompt in flight).
      for (const turn of [running.get(params?.sessionId), ownTurns.get(params?.sessionId)])
        if (turn) {
          turn.cancelled = true
          turn.wake?.()
        }
    }
    return
  }
  switch (method) {
    case 'initialize': {
      const formCap = params?.clientCapabilities?.elicitation?.form
      clientSupportsElicitationForm = formCap !== undefined && formCap !== null && formCap !== false
      if (VIBE)
        return answer(id, {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, audio: false, embeddedContext: true },
            mcpCapabilities: { http: true, sse: false },
            sessionCapabilities: { list: {}, delete: {}, fork: {}, resume: {}, close: {} },
            auth: { logout: {} }
          },
          authMethods: NO_AUTH_METHODS
            ? []
            : [
                {
                  id: 'browser-auth',
                  name: 'Sign in through Mistral AI Studio',
                  description: 'Sign into Mistral Vibe through your Mistral AI Studio account.'
                }
              ],
          agentInfo: { name: '@mistralai/mistral-vibe', title: 'Mistral Vibe', version: '3.2.7' }
        })
      const supportsImages = AGY || process.env.ACP_STAND_IN_IMAGES === '1'
      return answer(id, {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: supportsImages, audio: false, embeddedContext: true },
          sessionCapabilities: { list: {}, resume: {} },
          ...(AGY || process.env.ACP_STAND_IN_MCP_HTTP === '1'
            ? { mcpCapabilities: { http: true } }
            : {})
        },
        authMethods: NO_AUTH_METHODS
          ? []
          : [
              {
                id: 'stand-in-login',
                name: 'Sign in',
                description: 'Run `stand-in login` in the terminal'
              }
            ],
        agentInfo: { name: 'Stand-in', version: '0.0.0' }
      })
    }
    case 'session/new': {
      const slowNew = Number(process.env.ACP_STAND_IN_SLOW_NEW ?? 0) || 0
      if (slowNew > 0 && !frame.delayed) {
        setTimeout(() => handle({ ...frame, delayed: true }), slowNew)
        return
      }
      if (refuse === 'auth')
        return refuseFrame(id, -32000, VIBE ? 'Sign in to Mistral to continue.' : 'Not signed in')
      if (refuse === 'config') return refuseFrame(id, -31002, 'Configuration error')
      opencodeClaveTools(params)
      if (VIBE) {
        const sessionId = randomUUID()
        const meta = {
          cwd: typeof params?.cwd === 'string' ? params.cwd : '',
          model: VIBE_MODELS[0].value,
          mode: VIBE_DEFAULT,
          level: VIBE_MODELS[0].levels[0],
          updatedAt: new Date().toISOString()
        }
        writeMeta(sessionId, meta)
        writeFileSync(turnsFile(sessionId), '')
        writeVibeStub(sessionId)
        // Measured: the usage comes ahead of the answer that names the session.
        vibeUsage(sessionId)
        answer(id, { sessionId, ...vibeOpened(meta) })
        update(sessionId, {
          sessionUpdate: 'available_commands_update',
          availableCommands: COMMANDS
        })
        return
      }
      const sessionId = `ses_${randomBytes(8).toString('hex')}`
      const model = configModel ?? MODELS[0]?.value
      writeMeta(sessionId, {
        cwd: typeof params?.cwd === 'string' ? params.cwd : '',
        model,
        updatedAt: new Date().toISOString()
      })
      writeFileSync(turnsFile(sessionId), '')
      answer(id, { sessionId, configOptions: configOptions(model) })
      update(sessionId, { sessionUpdate: 'available_commands_update', availableCommands: COMMANDS })
      return
    }
    case 'session/load':
      opencodeClaveTools(params)
      return load(id, params)
    case 'session/prompt':
      void prompt(id, params)
      return
    case 'session/set_mode':
      // Vibe answers success to a mode it does not know, and changes nothing.
      if (VIBE) return answer(id, {})
      return refuseFrame(id, -32601, `Method not found: ${method}`)
    case 'session/set_config_option': {
      const sessionId = params?.sessionId
      if (!known(sessionId)) return refuseFrame(id, -32602, 'Unknown session')
      const meta = readMeta(sessionId)
      if (VIBE) return setVibeOption(id, sessionId, meta, params)
      if (
        MODES &&
        !NO_MODE_OPTION &&
        params.configId === 'mode' &&
        MODE_VALUES.includes(params.value)
      ) {
        if (process.env.ACP_STAND_IN_REFUSE_MODE === params.value)
          return refuseFrame(id, -32602, 'Mode refused')
        if (process.env.ACP_STAND_IN_MODE_RACE === params.value) {
          writeMeta(sessionId, { ...meta, mode: 'plan' })
          const result = { configOptions: configOptions(meta.model, params.value, meta.level) }
          const moved = {
            method: 'session/update',
            params: {
              sessionId,
              update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' }
            }
          }
          process.stdout.write(
            [{ id, result }, moved]
              .map((frame) => `${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`)
              .join('')
          )
          return
        }
        const set = () => {
          const now = readMeta(sessionId)
          writeMeta(sessionId, { ...now, mode: params.value })
          if (process.env.ACP_STAND_IN_OPTIONS_FIRST === '1')
            update(sessionId, {
              sessionUpdate: 'config_option_update',
              configOptions: configOptions(now.model, params.value, now.level)
            })
          answer(id, { configOptions: configOptions(now.model, params.value, now.level) })
          if (AGY)
            update(sessionId, { sessionUpdate: 'current_mode_update', currentModeId: params.value })
        }
        const late = JSON.parse(process.env.ACP_STAND_IN_SET_DELAY ?? '{}')[params.value]
        return late ? void setTimeout(set, late) : set()
      }
      if (AGY && params.configId === 'thought_level') {
        if (!LEVELS[meta.model]?.includes(params.value))
          return refuseFrame(id, -32602, 'Thinking level not offered')
        writeMeta(sessionId, { ...meta, level: params.value })
        return answer(id, { configOptions: configOptions(meta.model, meta.mode, params.value) })
      }
      if (params.configId !== 'model' || !MODELS.some((m) => m.value === params.value))
        return refuseFrame(id, -32602, 'Unknown config value')
      // A model change puts the level back on that model's own.
      writeMeta(sessionId, { ...meta, model: params.value, level: undefined })
      return answer(id, { configOptions: configOptions(params.value, meta.mode) })
    }
    case 'session/list':
      return list(id, params)
    case '_account/read': {
      if (!VIBE) return refuseFrame(id, -32601, `Method not found: ${method}`)
      if (!known(params?.sessionId)) return refuseFrame(id, -32602, 'Unknown session')
      const account = vibeAccount()
      if (!account) return refuseFrame(id, -32603, 'Internal error')
      return answer(id, account)
    }
    case '_session/delete': {
      if (!VIBE) return refuseFrame(id, -32601, `Method not found: ${method}`)
      const sessionId = params?.sessionId
      if (!known(sessionId)) return refuseFrame(id, -32602, 'Unknown session')
      rmSync(metaFile(sessionId), { force: true })
      rmSync(turnsFile(sessionId), { force: true })
      return answer(id, {})
    }
    default:
      return refuseFrame(id, -32601, `Method not found: ${method}`)
  }
}

let pending = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  pending += chunk
  let end
  while ((end = pending.indexOf('\n')) !== -1) {
    const line = pending.slice(0, end).trim()
    pending = pending.slice(end + 1)
    if (!line) continue
    let frame
    try {
      frame = JSON.parse(line)
    } catch {
      continue
    }
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) continue
    appendFileSync(framesFile, `${JSON.stringify({ t: Date.now(), frame })}\n`)
    handle(frame)
  }
})
process.stdin.on('end', () => process.exit(0))
process.on('SIGTERM', () => process.exit(0))
