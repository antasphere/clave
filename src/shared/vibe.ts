/**
 * Mistral Vibe's words as Clave needs them, pure: its approval policies, the
 * flags a profile sets one with, and where its CLI keeps a session. Measured
 * on vibe 3.2.7, 19 December 2026.
 *
 * The rule fails closed. Vibe starts on the `default_approval_policy` of its
 * own config when no flag names one, and that default may be `auto-approve`:
 * so a word somebody named is never dropped (a word this does not know reads
 * as Ask), and a pick never runs looser than the profile it runs on. Only
 * where nothing was said does Vibe's own default apply.
 */
import type { ModeLadder } from './mode-ladder'
import type { CommandOption, SessionGoal } from './session-model'

/** The policies, the strictest first: Vibe's own order (`vibe --help`). */
export const VIBE_MODES = ['ask', 'accept-edits', 'smart-approve', 'auto-approve'] as const
export type VibeMode = (typeof VIBE_MODES)[number]

/** The policy that never asks: what Cmd+Y and `dangerous: true` force. */
export const VIBE_BYPASS_MODE: VibeMode = 'auto-approve'

export const isVibeMode = (value: unknown): value is VibeMode =>
  (VIBE_MODES as readonly unknown[]).includes(value)

/** A word a launch names, as Vibe's policy: its own four, and the two Claude
 *  spells differently (`default` is Ask, `acceptEdits` is Accept edits).
 *  Anything else asks. Undefined only when nothing was said. */
export function vibeMode(said: string | null | undefined): VibeMode | undefined {
  if (said === undefined || said === null) return undefined
  if (isVibeMode(said)) return said
  if (said === 'acceptEdits') return 'accept-edits'
  return 'ask'
}

/** The strictest of those given; undefined when none was said. */
export function stricterVibeMode(
  ...modes: readonly (string | null | undefined)[]
): VibeMode | undefined {
  let found: VibeMode | undefined
  for (const said of modes) {
    const mode = vibeMode(said)
    if (mode && (!found || VIBE_MODES.indexOf(mode) < VIBE_MODES.indexOf(found))) found = mode
  }
  return found
}

export interface VibeProfileFlags {
  /** The policy the profile's own flags name, the last one winning as on the
   *  command line; a value that is no policy is kept as written. Undefined
   *  when no flag names one. */
  policy?: string
  /** Every other token, in order. */
  rest: string[]
}

/** The flags of a profile that set its approval policy, apart from the rest:
 *  `--approval-policy <name>` (and `=`), `--auto-approve` and its alias
 *  `--yolo`, `--smart-approve`, and `--agent <name>` when the name is a
 *  policy's (`vibe --help`: "an approval policy name still selects that
 *  policy"). An `--agent` that names a real agent stays in the rest. */
export function vibeProfileFlags(tokens: readonly string[]): VibeProfileFlags {
  const out: VibeProfileFlags = { rest: [] }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === '--auto-approve' || token === '--yolo') {
      out.policy = VIBE_BYPASS_MODE
      continue
    }
    if (token === '--smart-approve') {
      out.policy = 'smart-approve'
      continue
    }
    const flag = /^--(approval-policy|agent)(?:=([\s\S]*))?$/.exec(token)
    if (!flag) {
      out.rest.push(token)
      continue
    }
    const inline = flag[2] !== undefined
    const value = inline ? flag[2] : (tokens[i + 1] ?? '')
    if (flag[1] === 'agent' && !isVibeMode(value)) {
      out.rest.push(token)
      continue
    }
    if (!inline) i++
    out.policy = value
  }
  return out
}

/**
 * A profile's own arguments with the policy a terminal tab runs on, in the
 * words the CLI takes. Never throws: a restart kills the tab before it builds
 * these, and a throw would lose the tab.
 *
 *  - `dangerous` (Cmd+Y, `dangerous: true`) runs on auto-approve, whatever
 *    the profile says: the person asked for it for this launch.
 *  - A mode that was named runs, or the profile's own when that one asks
 *    more: neither loosens the other.
 *  - Nothing named: the profile's own tokens, untouched, and with no flag of
 *    its own Vibe's default.
 */
export function vibeModeArgv(
  tokens: readonly string[],
  input: { dangerous?: boolean; mode?: string | null }
): string[] {
  const { policy, rest } = vibeProfileFlags(tokens)
  if (input.dangerous === true) return [...rest, '--approval-policy', VIBE_BYPASS_MODE]
  const named = vibeMode(input.mode)
  if (!named) return [...tokens]
  return [...rest, '--approval-policy', stricterVibeMode(named, policy) ?? named]
}

/** The ladder as the chat adapter takes it (`shared/mode-ladder.ts`): a word
 *  it does not know reads as Ask. A session that offers no mode option runs
 *  on a policy nobody can read, which may be auto-approve: counted as that,
 *  so a chat that was to ask never runs on it. */
export const VIBE_LADDER: ModeLadder = {
  rungs: VIBE_MODES,
  ask: 'ask',
  unsaid: VIBE_BYPASS_MODE
}

/**
 * The policy a chat starts on, by the terminal's rule (`vibeModeArgv`), as a
 * value of the `mode` option `vibe-acp` offers:
 *
 *  - `dangerous` runs on auto-approve, whatever the profile says;
 *  - a mode that was named runs, or the profile's own when that one asks more;
 *  - nothing named: the profile's own policy (a word that is none asks), and
 *    with no flag of its own, undefined. Vibe then decides: its config's
 *    default for a new session, the mode it kept for one loaded back.
 */
export function vibeChatMode(
  tokens: readonly string[],
  input: { dangerous?: boolean; mode?: string | null }
): VibeMode | undefined {
  if (input.dangerous === true) return VIBE_BYPASS_MODE
  const { policy } = vibeProfileFlags(tokens)
  const named = vibeMode(input.mode)
  if (named) return stricterVibeMode(named, policy) ?? named
  return vibeMode(policy)
}

/** The policy a chat's record keeps as picked: the one it starts on when
 *  somebody named it (a mode, or the dangerous flag), and none when it came
 *  from the profile alone or from Vibe itself. A record that pinned a default
 *  would outlive a change of the profile or of Vibe's own config. */
export function vibeChatPick(
  start: VibeMode | undefined,
  input: { dangerous?: boolean; mode?: string | null }
): VibeMode | undefined {
  return input.dangerous === true || vibeMode(input.mode) !== undefined ? start : undefined
}

/** The program that speaks the Agent Client Protocol, beside the CLI a
 *  profile names: `vibe-acp`, in the folder of a `vibe` given by its path.
 *  Any other program (a wrapper of the person's own) says nothing of where
 *  the protocol binary is: the one on the PATH. */
export function vibeAcpProgram(program: string | undefined): string {
  if (!program) return 'vibe-acp'
  const slash = program.lastIndexOf('/')
  return slash >= 0 && program.slice(slash + 1) === 'vibe'
    ? `${program.slice(0, slash + 1)}vibe-acp`
    : 'vibe-acp'
}

/**
 * What a chat says of a folder Vibe does not trust, from the
 * `_meta.workspace_trust` of the answer that opened the session
 * (`session/new`, `session/load`; vibe-acp 3.2.7). Vibe then leaves the
 * folder's own files unread (its instructions, its `.vibe` configuration),
 * and says which in `details`; a folder with none of them has nothing to
 * trust and gets no sentence. Clave writes nothing to Vibe's trust store: the
 * sentence says where the person decides. Vibe's terminal asks once and
 * never again about a folder that was declined, so the file that keeps the
 * choice is named too (`details.settingsPath`). Null when there is nothing
 * to say.
 */
export function vibeTrustNotice(meta: unknown): string | null {
  if (!meta || typeof meta !== 'object') return null
  const trust = (meta as Record<string, unknown>).workspace_trust
  if (!trust || typeof trust !== 'object') return null
  const { status, details } = trust as Record<string, unknown>
  if (status !== 'untrusted' || !details || typeof details !== 'object') return null
  const said = details as Record<string, unknown>
  const names = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
  // The details as vibe-acp writes them on the wire (camelCase).
  const files = [...new Set([...names(said.detectedFiles), ...names(said.repoDetectedFiles)])]
  if (!files.length) return null
  const shown = files.slice(0, 3).map((file) => file.slice(file.lastIndexOf('/') + 1))
  const more = files.length - shown.length
  const kept =
    typeof said.settingsPath === 'string' && said.settingsPath
      ? ` A folder declined earlier is not asked about again: that choice is kept in ${said.settingsPath}.`
      : ''
  return `Vibe does not trust this folder, so it runs without the folder's own files (${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}). To trust it, run vibe in this folder in a terminal and accept its question, then open the chat again.${kept}`
}

/** What a chat says when Vibe refuses to open a session for lack of a
 *  sign-in: Clave starts no sign-in over the protocol, so the way is the
 *  CLI's own (`vibe --setup`, `vibe --help`). */
export const VIBE_SIGN_IN_HINT =
  'Run vibe --setup in a terminal to sign in, then open the chat again.'

/** The rows a launcher and the agents' launch listing offer: Vibe's own
 *  default (the `active_model` of its config), then each model it lists, by
 *  the alias `vibe --model` and the chat's model option take. The list is
 *  the account's, read from Vibe (`main/vibe-facts.ts`), never written here. */
export function vibeLaunchModels(
  models: readonly { id: string; label: string }[]
): { id: string | null; label: string; family: string }[] {
  return [
    { id: null, label: 'Default', family: 'Default' },
    ...models.map(({ id, label }) => ({ id, label, family: label }))
  ]
}

/** Where the CLI keeps a session it has written, under its home (`VIBE_HOME`,
 *  else `~/.vibe`): a folder named by the session's id. A session that never
 *  ran a turn has none, and `vibe --resume <id>` then answers "Session not
 *  found" and exits. */
export function vibeSessionDir(home: string, sessionId: string): string {
  return `${home.replace(/\/+$/, '')}/logs/session/unified/${sessionId}`
}

/** Vibe's goals as its protocol binary carries them (PRDCT-6853; measured on
 *  vibe-acp 3.2.7, 21 December 2026). Its command list does not name `/goal`,
 *  and no method reaches its `goal/set`: the text `/goal <objective>` reaches
 *  the model as a plain message, and the model sets the goal with its own
 *  tool. So the composer offers the command on Vibe's behalf, and the text it
 *  inserts is sent as it is. */
export const VIBE_OWN_COMMANDS: readonly CommandOption[] = [
  {
    name: 'goal',
    description: 'Set a goal Vibe keeps working on, turn after turn, until it is met',
    insert: '/goal '
  }
]

/** The tools Vibe's model reads and changes the session's goal with, as a
 *  call's `_meta.tool_name` names them. */
const VIBE_GOAL_TOOLS: ReadonlySet<string> = new Set([
  'vibe.create_goal',
  'vibe.update_goal',
  'vibe.get_goal'
])
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

/** Vibe's word for where a goal stands, as Clave's. A budget and a plan's
 *  allowance both read `limited`; a word this does not know reads `stopped`,
 *  never `active`: a goal is shown as worked on only on Vibe's own word. */
function vibeGoalStatus(said: unknown): SessionGoal['status'] {
  switch (said) {
    case 'active':
    case 'paused':
    case 'blocked':
    case 'complete':
      return said
    case 'budget_limited':
    case 'usage_limited':
      return 'limited'
    default:
      return 'stopped'
  }
}

/** The session's goal as a finished goal tool call says it, from the call's
 *  `tool_call_update`: the goal, null when the tool says the session has
 *  none, undefined when the update is not a goal tool's result (another
 *  tool's, a call still running, one that failed). The result carries the
 *  whole goal under `rawOutput.structured_content.goal`. */
export function vibeGoal(update: unknown): SessionGoal | null | undefined {
  const frame = record(update)
  if (frame.status !== 'completed') return undefined
  const tool = record(frame._meta).tool_name
  if (typeof tool !== 'string' || !VIBE_GOAL_TOOLS.has(tool)) return undefined
  const structured = record(record(frame.rawOutput).structured_content)
  if (!('goal' in structured)) return undefined
  if (structured.goal === null) return null
  const goal = record(structured.goal)
  if (typeof goal.objective !== 'string' || !goal.objective) return undefined
  return { objective: goal.objective, status: vibeGoalStatus(goal.status) }
}

/** What the chat says when a stop paused the goal: Vibe resumes a goal on
 *  the person's word alone, and its protocol binary carries none. */
export const VIBE_GOAL_PAUSED_NOTICE =
  "Vibe paused the goal when it was stopped. Only Vibe's own terminal or desktop app can resume it: a chat in Clave cannot, and Vibe refuses a new goal while this one is unfinished."

/** What the chat says when Vibe went quiet on a goal it had not ended: a
 *  budget, a plan's allowance or a run of turns without progress stops a
 *  goal on Vibe's side, and its protocol binary says none of them. */
export const VIBE_GOAL_STOPPED_NOTICE =
  'Vibe stopped working on the goal and did not say why (a budget reached, a usage limit, or turns without progress). Ask it for the status of the goal.'

/** What the chat says under a message written while Vibe is at work on a
 *  turn it started itself: Vibe ends that turn before it reads the message,
 *  and nothing on the stream says where that turn stops. */
export const VIBE_GOAL_BUSY_NOTICE =
  'Vibe finishes the turn it is on before it reads this message. What it writes until then belongs to that turn, not to an answer.'
