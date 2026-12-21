import { EventEmitter } from 'node:events'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import {
  SessionInputSchema,
  providerPrompt,
  userMessageEvent,
  type CommandOption,
  type HistoryItem,
  type ModelOption,
  type SessionEvent,
  type SessionGoal,
  type SessionInput,
  type UserMessage,
  type WaitingMessage
} from '../../../shared/session-model'
import { isFileAttachment } from '../../../shared/attachments'
import { splitModelLevel } from '../../../shared/antigravity'
import { holdsRung, isRung, strictestRung, type ModeLadder } from '../../../shared/mode-ladder'
import { findExecutable, resolvePosixShellLaunch, shellSingleQuote } from '../../shell-launch'
import type {
  SessionAdapter,
  SessionAdapterEvents,
  SessionHandle,
  SpawnSpec,
  Unsubscribe
} from '../adapter'
import {
  AcpConnection,
  AcpRpcError,
  JSON_RPC_METHOD_NOT_FOUND,
  object,
  type RpcId,
  type RpcNotification,
  type RpcRequest
} from './acp-client'
import { lastWords, startRefusal } from './start-refusal'
import { splitUnsent } from './unsent'
import { connectionHandover } from '../../connection-handover'
import { lazyTerminalPorts } from '../../ports/terminals'
import {
  readClaveMcpEndpoint,
  withOpencodeClaveTools,
  type ClaveMcpEndpoint
} from '../../clave-tools-launch'
import { OPENCODE_CONFIG_ENV } from '../../provider-injection'
import {
  parseAcpElicitation,
  serializeAcpElicitationAnswers,
  type ParsedAcpElicitation
} from './acp-elicitation'
import {
  STYLE_SUPPORT,
  messageWithoutStyle,
  styleAsFirstMessage
} from '../../../shared/writing-styles'
import type { LauncherFamily } from '../../../shared/agent-launch'

/**
 * A chat over the Agent Client Protocol (version 1): one agent process per
 * session (`opencode acp` in the app), driven as JSON-RPC 2.0 over its stdio
 * through `AcpConnection`. The agent's `session/update` notifications become
 * Clave's session events, its `session/request_permission` the permission
 * card, and a resumed session's `session/load` replay its history.
 */

interface AcpAgentBase {
  id: string
  provider: string
  label: string
  /** PRDCT-4507: hand every chat Clave's own tools: in OpenCode's inline
   *  configuration (`opencode`), or over ACP HTTP `mcpServers` (`acp-http`,
   *  when the agent advertises `mcpCapabilities.http`); none otherwise. */
  claveTools?: 'opencode' | 'acp-http'
  /** Static fallback for image support before or without `promptCapabilities.image`. */
  images?: boolean
  /** What the answer that opened a session (`session/new`, `session/load`)
   *  says under `_meta` that the person should read, in one sentence, or
   *  null: an agent's own word (Vibe's, on a folder it does not trust). */
  openNotice?: (meta: unknown) => string | null
  /** What to do when the agent refuses a session for lack of a sign-in, said
   *  in place of the agent's own sign-in method: Clave starts none over the
   *  protocol. */
  signInHint?: string
  /** A session loaded back keeps the model and the level it ran on, and the
   *  agent's own word on both is the one that holds (`vibe-acp`; its CLI says
   *  the same of `--model` and `--thinking`: new sessions only). Neither is
   *  set on a load: the launch's would undo a change made since in the
   *  agent's own terminal, and a level last picked in another chat is not
   *  this conversation's. Off, a load is set as a new session is (`agy acp`
   *  opens every session, a loaded one included, on its defaults). */
  keepsOnLoad?: boolean
  /** Commands the agent takes as a plain message and does not name in its
   *  own list (Vibe's `/goal`, PRDCT-6853): offered beside the list. */
  ownCommands?: readonly CommandOption[]
  /** The agent keeps working on a goal by itself (PRDCT-6853): see `AcpGoals`. */
  goals?: AcpGoals
}
/** An agent that works on a goal turn after turn without being prompted
 *  (`vibe-acp` 3.2.7, PRDCT-6853). Once a prompt's turn has ended with the
 *  goal unmet, the agent starts the next turns itself: their text and tool
 *  calls are ordinary `session/update` frames with no `session/prompt` in
 *  flight, and nothing on the stream marks where such a turn starts or ends.
 *  So the adapter reads the turn off the frames: the first one opens it, the
 *  tab works for as long as the goal is active, and the turn is over once the
 *  agent has gone quiet with no call open. */
export interface AcpGoals {
  /** The session's goal as a tool call's update says it: the goal, null when
   *  the agent says it has none, undefined when the update says nothing of it. */
  read: (update: unknown) => SessionGoal | null | undefined
  /** What the chat is told when a stop paused the goal. */
  pausedNotice: string
  /** What it is told when the agent went quiet on a goal it had not ended. */
  stoppedNotice: string
  /** How long the agent stays quiet, no call open, before a turn it started
   *  is over. Longer than the gap between two of a goal's turns never needs
   *  to be: an active goal keeps the tab working across them. */
  quietMs?: number
  /** The same while the goal is active: only a stop on the agent's side that
   *  it does not say (a budget, a limit, no progress) ends in such a silence. */
  goalQuietMs?: number
  /** What it is told under a message written while the agent is at work on
   *  a turn it started itself: the agent ends that turn before it reads it. */
  busyNotice: string
  /** How long after a stop the agent's last frames are waited for. */
  settleMs?: number
  /** How long a stop that nothing answered waits for the agent's next turn,
   *  to stop that one: a stop between two turns stops nothing at the agent
   *  (vibe-acp 3.2.7), and the gaps measured ran to 5.4 s. */
  stopWaitMs?: number
}
const OWN_TURN_QUIET_MS = 3_000
const OWN_TURN_GOAL_QUIET_MS = 60_000
const OWN_TURN_SETTLE_MS = 750
const OWN_TURN_STOP_WAIT_MS = 8_000
/** A stop is sent again to an agent still at work this long after the last one. */
const OWN_TURN_RESTOP_MS = 300
/** The frames a turn is made of: the agent's text, its reasoning, its calls. */
const TURN_FRAMES: ReadonlySet<string> = new Set([
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update'
])
/** The agent's `mode` option is its permission ladder and its `thought_level`
 *  option the model's effort, as `agy acp`'s and `vibe-acp`'s are: the chat
 *  shows and switches both. Off for OpenCode, whose modes are its agents. On,
 *  the agent's own ladder comes with it, the strictest rung first
 *  (`shared/mode-ladder.ts`): what says a session runs no looser than the
 *  mode it was to run in. */
export type AcpAgentSpec = AcpAgentBase &
  ({ sessionOptions?: false; ladder?: undefined } | { sessionOptions: true; ladder: ModeLadder })
export interface AcpLaunch {
  command: string[]
  env: NodeJS.ProcessEnv
  cwd?: string
  initialPrompt?: string
  /** A stored connection's own variables in `env`, carried past a login
   *  profile when the agent is started through the shell (PRDCT-4496). */
  connectionVariables?: readonly string[]
  /** A writing style's text (PRDCT-5166) for an agent that takes no
   *  instructions at launch (`STYLE_SUPPORT`'s `first-message`, Antigravity):
   *  sent with the first message of a conversation this spawn opens. An
   *  agent on another road (OpenCode's instruction file) never reads it. */
  styleText?: string
}
export interface AcpSpawnOptions {
  resume?: string
  model?: string
  /** The rung of the agent's own ladder the session starts on, a value of
   *  its `mode` config option (Antigravity's `accept-edits`, `plan`, …). */
  mode?: string
  /** The rung when the launch asks none: set where the agent offers it, left
   *  in silence where it does not (no Auto on a business account). */
  defaultMode?: string
  /** The rung somebody picked, when `mode` is one: what `chosenMode` starts
   *  on. A default is never a pick. */
  pickedMode?: string
  /** The level of the model's `thought_level` to start on, where it takes it. */
  effort?: string
  autoApprove?: boolean
  initialPrompt?: string
}
export interface AcpSessionSummary {
  sessionId: string
  cwd?: string
  updatedAt?: string
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
/** A prompt with the writing style before the person's text: its first text
 *  block carries `styleAsFirstMessage`, or one is put first when there is
 *  none. The other blocks (an attachment's link) are kept as they are. */
function withStyleFirst(prompt: unknown[], style: string): unknown[] {
  const at = prompt.findIndex((block) => object(block).type === 'text')
  if (at < 0) return [{ type: 'text', text: styleAsFirstMessage(style, '') }, ...prompt]
  const block = object(prompt[at])
  return prompt.map((entry, index) =>
    index === at ? { ...block, text: styleAsFirstMessage(style, text(block.text)) } : entry
  )
}
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

interface ConfigChoice {
  value: string
  name: string
  description: string
  /** The levels a model takes, where the agent says them of each model
   *  (`_meta.thinking_levels`, vibe-acp 3.2.7): what lets the chat offer a
   *  model's levels before the session is on it. */
  levels?: string[]
}
interface ConfigOption {
  id: string
  category: string
  currentValue: string
  values: string[]
  /** The same values with the names the agent gives them. */
  choices: ConfigChoice[]
}
interface AuthMethod {
  id: string
  name: string
  description: string
}
type PendingPermission =
  | {
      kind: 'permission'
      rpcId: RpcId
      options: { optionId: string; kind: string }[]
    }
  | {
      kind: 'elicitation'
      rpcId: RpcId
      elicitation: ParsedAcpElicitation
    }
type Queued = {
  [K in keyof SessionAdapterEvents]: { event: K; value: SessionAdapterEvents[K] }
}[keyof SessionAdapterEvents]

/** A message written to the chat, on its way to its own turn (PRDCT-4566). */
interface Outgoing {
  id: string
  /** What the conversation draws once the agent takes it. */
  event: UserMessage
  /** What the agent is sent. */
  prompt: unknown[]
  /** Withdrawn, or handed back by a stop or an end: its turn never goes. */
  dropped: boolean
  /** The switches written before it, and the failures known by then. */
  after: Promise<void>
  failedBefore: number
  stopsBefore: number
}
/** Why messages that waited leave unsent. */
type Returned = 'withdrawn' | 'stopped' | 'ended'
const waitingOf = (message: Outgoing): WaitingMessage => ({
  id: message.id,
  text: message.event.text,
  ...(message.event.attachments?.length ? { attachments: message.event.attachments } : {}),
  // The ledger keeps an identified message pending while it waits, and
  // records it rejected when it is handed back (`session-events.ts`).
  ...(message.event.clientMessageId !== undefined
    ? { clientMessageId: message.event.clientMessageId }
    : {})
})

interface HandleState {
  spec: SpawnSpec
  launch: AcpLaunch
  options: AcpSpawnOptions
  emitter: EventEmitter
  connection?: AcpConnection
  sessionId?: string
  agentCapabilities: Record<string, unknown>
  authMethods: AuthMethod[]
  configOptions: ConfigOption[]
  /** The mode and the level last said to the chat; unset until the handshake
   *  settles, so the agent's opening values never read as a switch. */
  said?: { mode?: string; effort: string | null }
  /** The mode picked: the launch's or the chip's. Never the default. */
  chosen?: string
  /** The mode the session settled on, what a step of the agent's own is
   *  measured from while nothing was picked. */
  base?: string
  /** A stricter mode the agent stepped to on its own (`/plan`), for as long
   *  as it stays in it. */
  step?: string
  /** The chip's switch on its way to the agent. */
  picking?: string
  /** The switches, one after another: agy handles requests at once and
   *  answers them out of order. A prompt waits for those written before it. */
  switches: Promise<void>
  /** Counts the stricter switches that failed: what was written behind one
   *  is not sent. */
  failedSwitches: number
  /** Counts the stops: what was written before one, and not yet sent, stays. */
  stops: number
  commands: CommandOption[]
  history: HistoryItem[]
  /** True while `session/load` replays the conversation into `history`. */
  loading: boolean
  /** Events emitted before `ready`, when no consumer is bound yet. */
  queue: Queued[] | null
  /** The handshake (initialize, then load or new). */
  started?: Promise<void>
  /** Serializes prompts: ACP runs one at a time per session. */
  turns: Promise<void>
  /** Prompts chained and not yet over, the running one included: a message
   *  written while there is one waits for its own turn (PRDCT-4566). */
  prompts: number
  /** The messages that wait for their turn, in the order written: outside
   *  the conversation until their prompt goes (PRDCT-4566). */
  waiting: Outgoing[]
  /** The last id given to a written message. */
  written: number
  /** A `session/prompt` awaiting its answer. */
  turnRunning: boolean
  /** The agent's text of the current message, streamed but not closed. */
  textOpen: boolean
  /** Tool calls already shown, by `toolCallId`. */
  toolCalls: Set<string>
  /** The input each shown call was shown with (its JSON), PRDCT-4507: OpenCode
   *  2.3.0 opens a call with `rawInput: {}` and sends what it runs (its
   *  `execute` script) in a later `tool_call_update`, so the card is told
   *  again when the input arrives or changes. The call's kind is kept with
   *  it: an approval request may name the call by its id alone. */
  toolInputs: Map<string, { name: string; json: string; kind: string }>
  permissions: Map<string, PendingPermission>
  /** The session's goal as last said to the chat (PRDCT-6853): undefined
   *  until the agent has said one. */
  goal?: SessionGoal | null
  /** The goal's status is Clave's own reading of a stop or of a silence, not
   *  the agent's word: work the agent then starts by itself says it is active. */
  goalRead: boolean
  /** A turn the agent started by itself is running, as far as its frames
   *  say (`AcpGoals`). Never true while a prompt of ours is in flight. */
  ownTurn: boolean
  /** The person stopped that turn: it ends as interrupted once the agent's
   *  last frames are in. */
  ownStopped: boolean
  /** The agent sent something since that stop: a turn was running, and the
   *  stop reached it. Nothing at all, and no turn was running to stop. */
  stopSeen: boolean
  /** When the stop was last sent, and until when one that nothing answered
   *  waits for the agent's next turn. */
  lastCancelAt: number
  stopBy: number
  /** The person's stop still stands: a turn the agent starts by itself after
   *  it is stopped as it starts. Until the person writes again. */
  stopStands: boolean
  /** The message the open text belongs to, where the agent names it. */
  textMessage?: string
  /** When the agent last sent a frame of the session. */
  lastFrameAt: number
  ownTimer?: ReturnType<typeof setTimeout>
  /** The calls shown and not finished: a turn waits on them, however quiet. */
  openCalls: Set<string>
  initialPrompt?: string
  /** The writing style still owed to the agent (PRDCT-5166): set when the
   *  handshake opened a new conversation (`session/new`), taken by the first
   *  `session/prompt`. Never set on a conversation loaded back. */
  styleOwed?: string
  /** The replayed user message in progress as the agent kept it, its chunks
   *  joined: the history shows it without the style it was sent with
   *  (PRDCT-5166), which can only be read off the whole opening. */
  replayedUserText?: string
  /** The exit code to report, when the adapter ended the session itself. */
  exitCode?: number
  /** PRDCT-4507: the tab's credential for Clave's tools was issued at this
   *  spawn, and is let go of when the process ends. */
  claveTools?: boolean
  /** Tab HTTP MCP endpoint handed to `session/new` & `session/load` when
   *  `claveTools === 'acp-http'` and `mcpCapabilities.http` is true. */
  claveMcpEndpoint?: ClaveMcpEndpoint
  ended: boolean
  closing: boolean
}

/** Shared structured tool-output shape consumed by chat-view `tools.ts` when
 *  a tool returns images alongside text. */
export type ToolOutputPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data?: string; uri?: string; alt?: string }

const SAFE_IMAGE_MIME = /^image\/(png|jpeg|jpg|gif|webp|svg\+xml)$/i
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg)$/i
const isSafeImageMime = (mime: string): boolean => SAFE_IMAGE_MIME.test(mime.trim())
const isImageUriOrName = (uri: string, mimeType: string, name: string): boolean =>
  isSafeImageMime(mimeType) || IMAGE_EXT.test(uri.split(/[?#]/, 1)[0]) || IMAGE_EXT.test(name)
const escapeMarkdownAlt = (value: string): string =>
  value.replace(/[[\]\r\n]/g, (ch) => (ch === '\r' || ch === '\n' ? ' ' : `\\${ch}`))
const markdownLinkTarget = (uri: string): string => (/[\s()]/.test(uri) ? `<${uri}>` : uri)

/** A tool call's input that says something: a non-empty object, or a value
 *  that is not one (an array, a string). `{}` and nothing say nothing. */
function hasInput(input: unknown): boolean {
  if (input === undefined || input === null) return false
  if (typeof input === 'object' && !Array.isArray(input)) return Object.keys(input).length > 0
  return true
}

/** Convert an ACP content block into Markdown for assistant messages (live and
 *  replayed): preserves text, inline/URI images, resource links, and embedded
 *  image or HTML resources. */
export function blockToMarkdown(block: unknown): string {
  const b = object(block)
  if (b.type === 'text') return text(b.text)
  if (b.type === 'image') {
    const uri = text(b.uri)
    const data = text(b.data)
    const mimeType = text(b.mimeType) || 'image/png'
    const alt = escapeMarkdownAlt(text(b.alt) || text(b.name) || 'image')
    if (uri) return `![${alt}](${markdownLinkTarget(uri)})`
    if (data && isSafeImageMime(mimeType)) return `![${alt}](data:${mimeType};base64,${data})`
    return ''
  }
  if (b.type === 'resource_link') {
    const uri = text(b.uri)
    const name = text(b.name)
    const mimeType = text(b.mimeType)
    if (uri) {
      if (isImageUriOrName(uri, mimeType, name))
        return `![${escapeMarkdownAlt(name || 'image')}](${markdownLinkTarget(uri)})`
      return `[${escapeMarkdownAlt(name || uri)}](${markdownLinkTarget(uri)})`
    }
    return name
  }
  if (b.type === 'resource') {
    const res = object(b.resource)
    const mimeType = text(res.mimeType)
    const uri = text(res.uri)
    const blob = text(res.blob)
    const resText = text(res.text)
    if (blob && isSafeImageMime(mimeType)) {
      const alt = escapeMarkdownAlt(text(res.name) || uri || 'image')
      return `![${alt}](data:${mimeType};base64,${blob})`
    }
    if (resText && /^text\/html\b/i.test(mimeType)) return `\n\`\`\`html\n${resText}\n\`\`\`\n`
    if (resText) return resText
    if (uri) {
      if (isImageUriOrName(uri, mimeType, '')) return `![image](${markdownLinkTarget(uri)})`
      return uri
    }
    return ''
  }
  return ''
}

function userReplayBlockText(block: unknown): string {
  const b = object(block)
  if (b.type === 'image') return '[Image]'
  return blockText(block)
}

/** Extract tool output from ACP `ToolContent[]` (falling back to `rawOutput`):
 *  returns structured `ToolOutputPart[]` when images are present, or a plain
 *  string when text-only for backward compatibility. */
export function toolOutput(content: unknown, rawOutput?: unknown): unknown {
  const parts: ToolOutputPart[] = []
  let hasImage = false
  for (const item of array(content)) {
    const entry = object(item)
    if (entry.type === 'content') {
      const b = object(entry.content)
      if (b.type === 'image') {
        const mimeType = text(b.mimeType) || 'image/png'
        const data = text(b.data) || undefined
        const uri = text(b.uri) || undefined
        const alt = text(b.alt) || text(b.name) || undefined
        if ((data && isSafeImageMime(mimeType)) || uri) {
          hasImage = true
          parts.push({
            type: 'image',
            mimeType,
            ...(data ? { data } : {}),
            ...(uri ? { uri } : {}),
            ...(alt ? { alt } : {})
          })
        }
        continue
      }
      if (b.type === 'resource') {
        const res = object(b.resource)
        const mimeType = text(res.mimeType)
        const blob = text(res.blob)
        const uri = text(res.uri)
        if (blob && isSafeImageMime(mimeType)) {
          hasImage = true
          parts.push({
            type: 'image',
            mimeType,
            data: blob,
            ...(uri ? { alt: uri } : {})
          })
          continue
        }
      }
      if (b.type === 'resource_link') {
        const uri = text(b.uri)
        const name = text(b.name)
        const mimeType = text(b.mimeType)
        if (uri && isImageUriOrName(uri, mimeType, name)) {
          hasImage = true
          parts.push({
            type: 'image',
            mimeType: mimeType || 'image/png',
            uri,
            ...(name ? { alt: name } : {})
          })
          continue
        }
      }
      const value = blockText(b)
      if (value) parts.push({ type: 'text', text: value })
    } else if (entry.type === 'diff') {
      const old = typeof entry.oldText === 'string' ? entry.oldText : ''
      const value = [text(entry.path), old, text(entry.newText)].join('\n')
      if (value) parts.push({ type: 'text', text: value })
    } else if (entry.type === 'terminal') {
      parts.push({ type: 'text', text: `terminal ${text(entry.terminalId)}` })
    }
  }
  if (hasImage) return parts
  if (parts.length > 0)
    return parts.map((part) => (part.type === 'text' ? part.text : '')).join('\n')
  if (rawOutput !== undefined && rawOutput !== null) {
    if (typeof rawOutput === 'string') return rawOutput
    if (typeof rawOutput === 'object') {
      if (Array.isArray(rawOutput) ? rawOutput.length > 0 : Object.keys(rawOutput).length > 0)
        return rawOutput
      return ''
    }
    return String(rawOutput)
  }
  return ''
}
function blockText(block: unknown): string {
  const b = object(block)
  if (b.type === 'text') return text(b.text)
  if (b.type === 'resource_link') return text(b.name) || text(b.uri)
  if (b.type === 'resource') return text(object(b.resource).text) || text(object(b.resource).uri)
  return ''
}
function parseConfigOptions(value: unknown): ConfigOption[] {
  return array(value).flatMap((raw) => {
    const option = object(raw)
    const id = text(option.id)
    if (!id) return []
    const choice = (entry: unknown): ConfigChoice => {
      const e = object(entry)
      const levels = object(e._meta).thinking_levels
      return {
        value: text(e.value),
        name: text(e.name),
        description: text(e.description),
        ...(Array.isArray(levels)
          ? {
              levels: levels.filter(
                (level): level is string => !!level && typeof level === 'string'
              )
            }
          : {})
      }
    }
    // Options may be flat or grouped (`{ group, options: [...] }`).
    const choices = array(option.options).flatMap((entry) => {
      const e = object(entry)
      if (Array.isArray(e.options)) return e.options.map(choice)
      return [choice(e)]
    })
    return [
      {
        id,
        category: text(option.category),
        currentValue: text(option.currentValue),
        values: choices.map((c) => c.value),
        choices
      }
    ]
  })
}
/** The models an agent's model option offers, as the chat's menu lists
 *  them: its value as the id (OpenCode's `provider/model`, what the session
 *  reports and `session/set_config_option` takes) and its name without the
 *  `provider/` OpenCode puts in front ("kimi-code-plan-global/Kimi K3" reads
 *  "Kimi K3"). */
function modelChoices(option: ConfigOption | undefined): ModelOption[] {
  return (option?.choices ?? []).flatMap((c) => {
    if (!c.value) return []
    const slash = c.value.indexOf('/')
    const prefix = slash > 0 ? `${c.value.slice(0, slash)}/` : ''
    const name = prefix && c.name.startsWith(prefix) ? c.name.slice(prefix.length) : c.name
    return [
      {
        id: c.value,
        label: name || c.value,
        ...(c.description ? { hint: c.description } : {}),
        ...(c.levels?.length ? { efforts: c.levels.map(levelOf) } : {})
      }
    ]
  })
}
/** A level an agent names by its word alone, as its own level option names
 *  it (`vibe-acp` capitalizes the word). */
const levelOf = (level: string): { id: string; label: string } => ({
  id: level,
  label: level.charAt(0).toUpperCase() + level.slice(1)
})
function parseAuthMethods(value: unknown): AuthMethod[] {
  return array(value).map((raw) => {
    const method = object(raw)
    return {
      id: text(method.id),
      name: text(method.name),
      description: text(method.description)
    }
  })
}
const findModelOption = (options: ConfigOption[]): ConfigOption | undefined =>
  options.find((option) => option.id === 'model') ??
  options.find((option) => option.category === 'model')
const modelOption = (state: HandleState): ConfigOption | undefined =>
  findModelOption(state.configOptions)
/** The models a `configOptions` answer offers, as the chat's menu lists them. */
export const acpModelOptions = (configOptions: unknown): ModelOption[] =>
  modelChoices(findModelOption(parseConfigOptions(configOptions)))
const modeOption = (state: HandleState): ConfigOption | undefined =>
  state.configOptions.find((option) => option.category === 'mode')
const levelOption = (state: HandleState): ConfigOption | undefined =>
  state.configOptions.find((option) => option.category === 'thought_level')
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** A chat that opened on another model than the one asked, in one sentence
 *  naming both (PRDCT-4427). */
export function modelMismatch(label: string, asked: string, current: string | undefined): string {
  return `${label} does not have the model ${asked}: this chat runs on ${current || `the model ${label} picks`}.`
}

/** The call an approval request is about, as its card reads it: what the
 *  request says of it, else what the `tool_call` that showed it said. An
 *  agent may name the call by its id alone (vibe-acp 3.2.7: the request's
 *  `toolCall` holds `toolCallId` and nothing else), and the card would then
 *  ask to approve nothing anyone can read. `shown` is that earlier call, as
 *  the adapter kept it; a call shown with no input (`{}`) gives none. */
export function permissionCall(
  toolCall: Record<string, unknown>,
  shown: { name: string; json: string; kind: string } | undefined
): { title: string; kind: string; input?: unknown } {
  const title = text(toolCall.title) || shown?.name || ''
  const kind = text(toolCall.kind) || shown?.kind || ''
  if (toolCall.rawInput !== undefined) return { title, kind, input: toolCall.rawInput }
  if (!shown || shown.json === '{}') return { title, kind }
  try {
    return { title, kind, input: JSON.parse(shown.json) as unknown }
  } catch {
    return { title, kind }
  }
}

/** The protocol's code for a request refused for lack of a sign-in. */
const ACP_AUTH_REQUIRED = -32000

/** The name of the retry notice: the latest stands for the ones before. */
const RETRY_NOTICE = 'retry'

/** OpenCode's retry (`_meta["opencode/retry"]` of a `session_info_update`,
 *  opencode 2.3.0: `{ attempt, nextRetryAt, error: { message, retryAfterMs } }`)
 *  in one sentence, in the Pi chat's words for its own: when, which attempt,
 *  and the provider's words, any credential value of `env` masked in them
 *  (`lastWords`). Null when the value names no retry (OpenCode sends null
 *  once the retry went out). */
export function retryNotice(
  label: string,
  value: unknown,
  env?: Readonly<Record<string, string | undefined>>,
  now = Date.now()
): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const retry = value as Record<string, unknown>
  const error = object(retry.error)
  const attempt =
    typeof retry.attempt === 'number' && Number.isFinite(retry.attempt) ? retry.attempt : null
  const waitMs =
    typeof error.retryAfterMs === 'number'
      ? error.retryAfterMs
      : Date.parse(text(retry.nextRetryAt)) - now
  const seconds = Number.isFinite(waitMs) && waitMs >= 500 ? Math.round(waitMs / 1000) : null
  const words = lastWords(text(error.message), env)
  return `${label} retries${seconds !== null ? ` in ${seconds} s` : ''}${attempt !== null ? ` (attempt ${attempt})` : ''}${words ? `: ${words}` : ''}`
}

/** The child under the launch's environment: directly when its command is on
 *  the environment's PATH, through the login shell otherwise (as the Claude
 *  and Codex adapters start theirs). */
function spawnAgent(launch: AcpLaunch, cwd: string): ChildProcessWithoutNullStreams {
  const [program, ...args] = launch.command
  if (!program) throw new Error('The agent launch names no command')
  const executable = findExecutable(program, launch.env.PATH)
  // Through the login shell, a profile runs before the agent: a stored
  // connection's variables cross it under Clave's private names (PRDCT-4496).
  const handover =
    !executable && launch.connectionVariables?.length
      ? connectionHandover(launch.connectionVariables, launch.env)
      : null
  const env = handover ? { ...launch.env, ...handover.env } : launch.env
  const file = executable
    ? { file: executable, args }
    : resolvePosixShellLaunch(
        env.SHELL || process.env.SHELL || '/bin/zsh',
        `${handover?.command ?? ''}exec ${launch.command.map(shellSingleQuote).join(' ')}`
      )
  return spawn(file.file, file.args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  })
}

/** A session opened to be asked, and never run. */
export interface AcpThrowawaySession {
  sessionId: string
  /** The answer that opened it (`session/new`): its `configOptions`. */
  opened: Record<string, unknown>
  /** One more request on the same connection (an agent's own method). */
  request(method: string, params: unknown): Promise<unknown>
}

/**
 * What an agent says of a session with no conversation: a throwaway process
 * does `initialize`, opens a session in `cwd` with none of Clave's tools,
 * hands it to `read`, and is closed, whatever `read` did. No prompt is ever
 * sent, so no turn is spent. For an agent that lists its models nowhere else
 * (`vibe-acp`): the caller removes the session, by the agent's own method.
 * Rejects as the agent refused (`AcpRpcError`: a sign-in it lacks is the
 * protocol's -32000), or when the whole of it took longer than `timeoutMs`:
 * the process is stopped either way.
 */
export async function withThrowawaySession<T>(
  launch: AcpLaunch,
  cwd: string,
  read: (session: AcpThrowawaySession) => Promise<T>,
  timeoutMs = 30_000
): Promise<T> {
  const child = spawnAgent(launch, cwd)
  // A program that is not there is said by the child, not thrown by the spawn.
  const missing = new Promise<never>((_, reject) => child.once('error', reject))
  missing.catch(() => {})
  const connection = new AcpConnection(child, {
    notification: () => {},
    request: (frame) => connection.reject(frame.id, JSON_RPC_METHOD_NOT_FOUND, 'Method not found'),
    error: () => {},
    exit: () => {}
  })
  const asked = (async (): Promise<T> => {
    await connection.request('initialize', initializeParams)
    const opened = object(await connection.request('session/new', { cwd, mcpServers: [] }))
    const sessionId = text(opened.sessionId)
    if (!sessionId) throw new Error('The agent returned no session id')
    return read({
      sessionId,
      opened,
      request: (method, params) => connection.request(method, params)
    })
  })()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The agent did not answer in time')), timeoutMs)
  })
  try {
    return await Promise.race([asked, missing, late])
  } finally {
    clearTimeout(timer)
    asked.catch(() => {})
    await connection.close()
  }
}

export class AcpAdapter implements SessionAdapter {
  readonly id: string
  readonly provider: string
  readonly label: string
  readonly transports = ['events'] as const
  readonly images: boolean
  private handles = new Map<string, HandleState>()
  private launches = new Map<string, AcpLaunch>()

  private readonly claveTools: 'opencode' | 'acp-http' | undefined
  private readonly sessionOptions: boolean
  /** The agent's ladder, with `sessionOptions` and never without. */
  private readonly ladder: ModeLadder | undefined
  private readonly openNotice: ((meta: unknown) => string | null) | undefined
  private readonly signInHint: string | undefined
  private readonly keepsOnLoad: boolean
  private readonly ownCommands: readonly CommandOption[]
  private readonly goals: AcpGoals | undefined

  constructor(spec: AcpAgentSpec) {
    this.id = spec.id
    this.provider = spec.provider
    this.label = spec.label
    this.images = spec.images === true
    this.claveTools = spec.claveTools
    this.sessionOptions = spec.sessionOptions === true
    this.ladder = spec.sessionOptions === true ? spec.ladder : undefined
    this.openNotice = spec.openNotice
    this.signInHint = spec.signInHint
    this.keepsOnLoad = spec.keepsOnLoad === true
    this.ownCommands = spec.ownCommands ?? []
    this.goals = spec.goals
  }

  /** Dynamic capabilities negotiated during `initialize` (falls back to static `images`). */
  capabilities(handle: SessionHandle): { images: boolean } {
    const state = this.require(handle)
    const promptCaps = object(
      state.agentCapabilities.promptCapabilities ?? state.agentCapabilities.prompt_capabilities
    )
    if (typeof promptCaps.image === 'boolean') return { images: promptCaps.image }
    return { images: this.images }
  }

  /** The spawn's command and environment, handed by the manager before the
   *  spawn; main-only, never part of the Session record or the wire. */
  configure(sessionId: string, launch: AcpLaunch): void {
    this.launches.set(sessionId, launch)
  }

  /** Whether this agent takes a writing style with its first message
   *  (`STYLE_SUPPORT`, PRDCT-5166): Antigravity's chat, never OpenCode's,
   *  which shares this adapter and reads its style from a file. */
  private styleByFirstMessage(): boolean {
    const support = STYLE_SUPPORT[this.provider as LauncherFamily] as
      | (typeof STYLE_SUPPORT)[LauncherFamily]
      | undefined
    return support?.chat === 'first-message'
  }

  async spawn(spec: SpawnSpec): Promise<SessionHandle> {
    if (this.handles.has(spec.id))
      throw new Error(`${this.label} session already exists: ${spec.id}`)
    const launch = this.launches.get(spec.id)
    if (!launch) throw new Error(`${this.label} session was not configured: ${spec.id}`)
    this.launches.delete(spec.id)
    const options = object(spec.options)
    const state: HandleState = {
      spec,
      launch,
      options: {
        ...(text(options.resume) ? { resume: text(options.resume) } : {}),
        ...(text(options.model) ? { model: text(options.model) } : {}),
        ...(text(options.mode) ? { mode: text(options.mode) } : {}),
        ...(text(options.defaultMode) ? { defaultMode: text(options.defaultMode) } : {}),
        ...(text(options.effort) ? { effort: text(options.effort) } : {}),
        ...(text(options.pickedMode) ? { pickedMode: text(options.pickedMode) } : {}),
        ...(options.autoApprove === true ? { autoApprove: true } : {}),
        ...(text(options.initialPrompt) ? { initialPrompt: text(options.initialPrompt) } : {})
      },
      emitter: new EventEmitter(),
      agentCapabilities: {},
      authMethods: [],
      configOptions: [],
      commands: [],
      history: [],
      loading: false,
      queue: [],
      turns: Promise.resolve(),
      switches: Promise.resolve(),
      failedSwitches: 0,
      stops: 0,
      prompts: 0,
      waiting: [],
      written: 0,
      turnRunning: false,
      textOpen: false,
      toolCalls: new Set(),
      toolInputs: new Map(),
      permissions: new Map(),
      goalRead: false,
      ownTurn: false,
      ownStopped: false,
      stopSeen: false,
      lastCancelAt: 0,
      stopBy: 0,
      stopStands: false,
      lastFrameAt: 0,
      openCalls: new Set(),
      ended: false,
      closing: false
    }
    state.chosen = state.options.pickedMode
    state.initialPrompt = state.options.initialPrompt ?? launch.initialPrompt
    let child: ChildProcessWithoutNullStreams
    try {
      // The launch as run, the token's variable included, is the one every
      // mask of the agent's last words reads.
      state.launch = this.withClaveTools(state, launch)
      child = spawnAgent(state.launch, spec.cwd)
    } catch (error) {
      this.letGoOfClaveTools(state)
      this.launches.set(spec.id, launch)
      throw error
    }
    this.handles.set(spec.id, state)
    state.connection = new AcpConnection(
      child,
      {
        notification: (frame) => this.notification(state, frame),
        request: (frame) => this.request(state, frame),
        error: (error) => this.notice(state, error.message),
        exit: (code, stderrTail) => this.exited(state, code, stderrTail)
      },
      undefined,
      state.claveMcpEndpoint ? [state.claveMcpEndpoint.token] : []
    )
    state.started = this.handshake(state)
    await state.started
    return { id: spec.id }
  }

  async attach(id: string): Promise<SessionHandle> {
    this.require({ id })
    return { id }
  }

  /** The events held since the spawn reach the consumers bound now, then the
   *  launch's prompt goes as the first message, once. */
  ready(handle: SessionHandle): void {
    const state = this.require(handle)
    const queued = state.queue
    state.queue = null
    for (const item of queued ?? []) state.emitter.emit(item.event, item.value)
    if (state.ended || state.closing) return
    const prompt = state.initialPrompt
    if (prompt === undefined) return
    state.initialPrompt = undefined
    this.write(handle, { type: 'user_message', text: prompt })
  }

  write(handle: SessionHandle, input: Uint8Array | SessionInput): void {
    // An events adapter: terminal bytes have nowhere to go.
    if (input instanceof Uint8Array) return
    const value = SessionInputSchema.parse(input)
    const state = this.require(handle)
    if (state.ended || state.closing) throw new Error(`${this.label} session has ended`)
    switch (value.type) {
      case 'user_message': {
        const prepared = providerPrompt(value)
        const prompt: unknown[] = [{ type: 'text', text: prepared.text }]
        for (const image of prepared.images)
          prompt.push({ type: 'image', data: image.data, mimeType: image.mimeType })
        const hasPreparedImages = prepared.images.length > 0
        for (const file of value.attachments ?? [])
          if (isFileAttachment(file) && !(hasPreparedImages && file.delivery === 'image'))
            prompt.push({
              type: 'resource_link',
              uri: pathToFileURL(file.path).href,
              name: file.name
            })
        const message: Outgoing = {
          id: `waiting-${++state.written}`,
          event: userMessageEvent(value),
          prompt,
          dropped: false,
          after: state.switches,
          failedBefore: state.failedSwitches,
          stopsBefore: state.stops
        }
        // The agent runs one prompt at a time and takes a message only once
        // the turns before it are over: written while one runs, it waits
        // outside the conversation and enters it as its own turn starts, so
        // each answer is drawn under the message it answers (PRDCT-4566).
        // The person writes again: a stop of theirs no longer stands.
        state.stopStands = false
        if (state.prompts > 0) {
          state.waiting.push(message)
          this.emitWaiting(state)
        } else {
          this.emit(state, message.event)
          // Written while the agent is at work on a turn it started itself
          // (PRDCT-6853): the agent ends that turn before it reads the
          // message, and nothing on the stream says where one stops and the
          // answer starts. So the message is drawn now, and the chat says
          // that what comes next is not its answer yet.
          if (this.goals && state.ownTurn && !state.ownStopped && this.atWork(state))
            this.quietNotice(state, this.goals.busyNotice)
          this.emit(state, { type: 'state_change', state: 'working' })
        }
        state.prompts++
        state.turns = state.turns.then(() => this.prompt(state, message))
        return
      }
      case 'withdraw_message':
        this.withdraw(state, value.id)
        return
      case 'permission_response':
        this.answerPermission(state, value.id, value.optionId, value.answers)
        return
      case 'interrupt':
        // A stop starts nothing by itself: what waited goes back to the
        // composer, unsent (PRDCT-4566).
        this.handBack(state, 'stopped')
        // A message held behind a switch is no turn to cancel yet.
        if (this.sessionOptions) state.stops++
        this.cancel(state)
        return
      case 'set_model':
        if (value.model === null) {
          this.emitMeta(state)
          return
        }
        {
          const { model } = value
          if (this.sessionOptions) this.inTurn(state, () => this.setModel(state, model))
          else void this.setModel(state, model)
        }
        return
      case 'set_permission_mode':
        if (this.sessionOptions) {
          const { mode } = value
          this.inTurn(state, () => this.switchMode(state, mode))
        }
        return
      case 'set_effort':
        if (this.sessionOptions) {
          const { effort } = value
          this.inTurn(state, () => this.switchEffort(state, effort))
        }
        return
      default:
        // stop_task, permission_draft: the protocol carries neither.
        return
    }
  }

  /** The mode picked in this chat, what its record keeps; undefined while it
   *  runs on the default. */
  chosenMode(id: string): string | undefined {
    const state = this.handles.get(id)
    return state?.step ?? state?.chosen
  }

  history(handle: SessionHandle): HistoryItem[] {
    return this.require(handle).history
  }

  /** The agent's own list, and before it the commands it takes without
   *  naming them (`ownCommands`), unless its list has come to name one. */
  async commands(handle: SessionHandle): Promise<CommandOption[]> {
    const listed = this.require(handle).commands
    const own = this.ownCommands.filter(
      (command) => !listed.some((other) => other.name === command.name)
    )
    return [...own, ...listed]
  }

  /** The models the agent's model option offers: under a stored connection,
   *  that connection's provider's alone (`enabled_providers`). */
  async models(handle: SessionHandle): Promise<ModelOption[]> {
    const state = this.require(handle)
    if (state.started) await state.started.catch(() => {})
    const option = modelOption(state)
    const models = modelChoices(option)
    if (!this.sessionOptions) return models
    // The level option says the levels of the model the session is on, in the
    // agent's own names; any other model keeps the levels the agent said of
    // it (`modelChoices`), and none where it said none (`agy acp`).
    const efforts = (levelOption(state)?.choices ?? []).map((choice) => ({
      id: choice.value,
      label: choice.name || choice.value
    }))
    return models.map((model) =>
      efforts.length && model.id === option?.currentValue ? { ...model, efforts } : model
    )
  }

  async kill(handle: SessionHandle): Promise<void> {
    const state = this.handles.get(handle.id)
    if (!state) return
    if (
      (state.turnRunning || state.ownTurn) &&
      state.sessionId &&
      state.connection &&
      !state.connection.closed
    )
      state.connection.notify('session/cancel', { sessionId: state.sessionId })
    this.dropOwnTurn(state)
    state.closing = true
    if (state.connection) await state.connection.close()
    this.handles.delete(handle.id)
    state.emitter.removeAllListeners()
  }

  on<K extends keyof SessionAdapterEvents>(
    handle: SessionHandle,
    event: K,
    callback: (value: SessionAdapterEvents[K]) => void
  ): Unsubscribe {
    const emitter = this.require(handle).emitter
    const safe = (value: SessionAdapterEvents[K]): void => {
      try {
        callback(value)
      } catch (error) {
        console.error(`${this.label} consumer failed:`, error)
      }
    }
    emitter.on(event, safe)
    return () => {
      emitter.off(event, safe)
    }
  }

  /** The agent's past sessions for a folder, read by a throwaway process:
   *  initialize, session/list (every page), close. */
  async listSessions(cwd: string, launch: AcpLaunch): Promise<AcpSessionSummary[]> {
    const child = spawnAgent(launch, launch.cwd ?? cwd)
    const connection = new AcpConnection(child, {
      notification: () => {},
      request: (frame) =>
        connection.reject(frame.id, JSON_RPC_METHOD_NOT_FOUND, 'Method not found'),
      error: () => {},
      exit: () => {}
    })
    try {
      await connection.request('initialize', initializeParams)
      const sessions: AcpSessionSummary[] = []
      const seen = new Set<string>()
      let cursor: string | undefined
      // OpenCode 2.3.0 answers a `nextCursor` even on its only page, so the
      // walk also stops on a page that adds no session it had not listed.
      for (let page = 0; page < 50; page++) {
        const result = object(
          await connection.request('session/list', { cwd, ...(cursor ? { cursor } : {}) })
        )
        const before = seen.size
        for (const raw of array(result.sessions)) {
          const row = object(raw)
          const sessionId = text(row.sessionId) || text(row.id)
          if (!sessionId || seen.has(sessionId)) continue
          seen.add(sessionId)
          const updated = row.updatedAt
          sessions.push({
            sessionId,
            ...(text(row.cwd) ? { cwd: text(row.cwd) } : {}),
            ...(typeof updated === 'string' && updated
              ? { updatedAt: updated }
              : typeof updated === 'number' && Number.isFinite(updated)
                ? { updatedAt: new Date(updated).toISOString() }
                : {})
          })
        }
        const next = text(result.nextCursor) || undefined
        if (!next || next === cursor || seen.size === before) break
        cursor = next
      }
      return sessions
    } finally {
      await connection.close()
    }
  }

  private async handshake(state: HandleState): Promise<void> {
    const connection = state.connection!
    try {
      const init = object(await connection.request('initialize', initializeParams))
      state.agentCapabilities = object(init.agentCapabilities)
      state.authMethods = parseAuthMethods(init.authMethods)
      const resume = state.options.resume
      let opened: Record<string, unknown> | undefined
      let loaded = false
      if (resume && state.agentCapabilities.loadSession === true) {
        state.loading = true
        try {
          opened = object(
            await connection.request(
              'session/load',
              {
                sessionId: resume,
                cwd: state.spec.cwd,
                mcpServers: this.sessionMcpServers(state)
              },
              { onResult: (result) => this.takeOptions(state, result) }
            )
          )
          state.sessionId = resume
          loaded = true
        } catch (error) {
          if (state.ended || state.closing) return
          state.history = []
          this.notice(
            state,
            `Could not resume the ${this.label} session (${errorMessage(error)}); a new one was started`
          )
        } finally {
          this.closeLoadedText(state)
          state.loading = false
          state.toolCalls.clear()
          state.toolInputs.clear()
        }
      }
      if (!opened) {
        try {
          opened = object(
            await connection.request(
              'session/new',
              { cwd: state.spec.cwd, mcpServers: this.sessionMcpServers(state) },
              { onResult: (result) => this.takeOptions(state, result) }
            )
          )
        } catch (error) {
          if (state.ended || state.closing) return
          this.refuse(state, error)
          return
        }
        state.sessionId = text(opened.sessionId)
        if (!state.sessionId) {
          this.refuse(state, new Error(`${this.label} returned no session id`))
          return
        }
        // A new conversation, the launch's style owed to its first message
        // (PRDCT-5166); a loaded one already had it at its own start.
        if (state.launch.styleText && this.styleByFirstMessage())
          state.styleOwed = state.launch.styleText
      }
      this.emitMeta(state)
      // The goal the replay read (PRDCT-6853). A session closed with its goal
      // active comes back with it paused (vibe-acp 3.2.7 suspends it: it
      // carries on the turn the close cut short, by itself, and starts no
      // other). That is the agent's own rule, not a reading: the turn it
      // carries on leaves the goal paused.
      if (loaded && state.goal) {
        if (state.goal.status === 'active') state.goal = { ...state.goal, status: 'paused' }
        this.emit(state, { type: 'goal', goal: state.goal })
      } else if (!loaded) state.goal = undefined
      // The agent's own word on the session it opened (a folder Vibe does not
      // trust): said once, at the start, before anything is sent.
      const opening = this.openNotice?.(opened._meta)
      if (opening) this.notice(state, opening)
      // The model asked for against the one the session opened on. OpenCode
      // opens on a model of its own, silently, when its configuration names
      // one it does not have (2.3.0): said once, and kept in the past, since
      // a pane drawn after the handshake (a tab opened in the background, the
      // separate server's queue let go first) reads only that.
      // A session loaded back that keeps its own (`keepsOnLoad`) is asked for
      // no model and no level: what it says it runs on is what the chat shows.
      const kept = loaded && this.keepsOnLoad
      const asked = kept ? undefined : state.options.model
      const option = modelOption(state)
      const variant =
        this.sessionOptions && asked && option && !option.values.includes(asked)
          ? splitModelLevel(asked, option.values)
          : null
      const wanted = variant?.model ?? asked
      if (wanted && wanted !== option?.currentValue) {
        if (option?.values.includes(wanted)) await this.setModel(state, wanted)
        else this.notice(state, modelMismatch(this.label, wanted, option?.currentValue))
      }
      // After the model, whose change puts the level back on that model's own.
      if (this.sessionOptions && !kept) await this.setStartEffort(state, variant?.level)
      await this.setStartMode(state)
      if (this.sessionOptions && !(await this.heldTheMode(state))) return
      if (this.sessionOptions && !state.ended && !state.closing) {
        state.said = { effort: null }
        state.base = modeOption(state)?.currentValue
        this.sayOptions(state, true)
      }
    } catch (error) {
      if (state.ended || state.closing) return
      this.refuse(state, error)
    }
  }

  /** The agent would not open a session (a sign-in it lacks, a protocol it
   *  does not speak): its word, the way to sign in when it names one, then
   *  the session ends with code 1. */
  private refuse(state: HandleState, error: unknown): void {
    const auth = state.authMethods.find((method) => method.description)
    // The way to sign in. An agent whose sign-in Clave does not start says
    // its own hint (`signInHint`), and only of a refusal for lack of a
    // sign-in (the protocol's -32000), whether or not the agent lists a
    // method: a configuration error is not answered with "sign in", and a
    // provider with no sign-in method of its own still is. Any other agent
    // says its own method beside whatever it refused with, as before.
    const way =
      this.signInHint !== undefined
        ? error instanceof AcpRpcError && error.code === ACP_AUTH_REQUIRED
          ? this.signInHint
          : ''
        : (auth?.description ?? '')
    this.notice(
      state,
      `${this.label} could not start a session: ${errorMessage(error).replace(/\.+$/, '')}${way ? `. ${way}` : ''}`
    )
    state.exitCode = 1
    if (state.connection && !state.connection.closed) void state.connection.close()
    else this.exited(state, 1)
  }

  /** The rung the launch asked for, else the default, set through the
   *  agent's `mode` config option once the session is open and before any
   *  prompt goes. A rung asked for that the agent does not offer is said
   *  once; the session stays on its own. */
  private async setStartMode(state: HandleState): Promise<void> {
    const { mode, defaultMode } = state.options
    const wanted = mode ?? defaultMode
    if (!wanted || !state.connection || !state.sessionId) return
    const option = modeOption(state)
    if (option?.currentValue === wanted) return
    if (!option?.values.includes(wanted)) {
      // An agent that offers no ladder at all runs on its own (agy in Ask):
      // nothing to say of a mode that asks no more than that (one that asks
      // more ends the chat, `heldTheMode`).
      const unsaid =
        !!this.ladder && !option && !!mode && holdsRung(this.ladder, this.ladder.unsaid, mode)
      if (mode && !unsaid)
        this.notice(state, `${this.label} has no mode ${mode}; the session starts in its own`)
      return
    }
    try {
      await this.setOption(state, option, wanted)
    } catch (error) {
      if (!state.ended && !state.closing)
        this.notice(
          state,
          `${this.label} could not start in mode ${wanted}: ${errorMessage(error)}`
        )
    }
  }

  /** The level to start on: the one the model's id named, else the one asked
   *  or last picked. One the model does not take is dropped in silence, as
   *  Codex drops it: the last pick was another model's. */
  private async setStartEffort(state: HandleState, named?: string): Promise<void> {
    const wanted = named ?? state.options.effort
    const option = levelOption(state)
    if (!wanted || !option?.values.includes(wanted) || option.currentValue === wanted) return
    try {
      await this.setOption(state, option, wanted)
    } catch (error) {
      if (!state.ended && !state.closing)
        this.notice(state, `${this.label} could not start at ${wanted}: ${errorMessage(error)}`)
    }
  }

  /** One switch at a time, each reading the options the one before left. */
  private inTurn(state: HandleState, change: () => Promise<void>): void {
    state.switches = state.switches
      .then(async () => {
        await state.started?.catch(() => {})
        if (!state.ended && !state.closing) await change()
      })
      .catch((error) => console.error(`${this.label} switch failed:`, error))
  }

  /** The chip's switch, mid-turn too. Whatever happens, the chat is told the
   *  mode the session is really on, and a failed move to a stricter one
   *  holds what was written behind it. */
  private async switchMode(state: HandleState, mode: string): Promise<void> {
    const option = modeOption(state)
    try {
      if (option?.values.includes(mode) && option.currentValue === mode) {
        // Already on it: now it is a pick, and is said as one.
        const known = state.chosen === mode && state.step === undefined
        state.chosen = mode
        state.step = undefined
        if (!known) this.sayOptions(state, true)
        return
      }
      if (!option?.values.includes(mode)) {
        this.notice(
          state,
          `${this.label} has no mode ${mode}; the session stays on ${option?.currentValue || 'its own'}`
        )
      } else {
        state.picking = mode
        await this.setOption(state, option, mode)
        this.sayOptions(state)
        return
      }
    } catch (error) {
      if (state.ended || state.closing) return
      this.notice(state, `${this.label} could not switch to ${mode}: ${errorMessage(error)}`)
    } finally {
      state.picking = undefined
    }
    const ladder = this.ladder
    const current = modeOption(state)?.currentValue || ladder?.unsaid
    if (ladder && isRung(ladder, mode) && !(current && holdsRung(ladder, current, mode)))
      state.failedSwitches++
    this.sayOptions(state, true)
  }

  private async switchEffort(state: HandleState, effort: string): Promise<void> {
    const option = levelOption(state)
    try {
      if (option?.values.includes(effort)) await this.setOption(state, option, effort)
      else this.notice(state, `${this.label} does not run this model at ${effort}`)
    } catch (error) {
      if (state.ended || state.closing) return
      this.notice(state, `${this.label} could not switch to ${effort}: ${errorMessage(error)}`)
    }
    this.sayOptions(state)
  }

  private async setOption(state: HandleState, option: ConfigOption, value: string): Promise<void> {
    await state.connection!.request(
      'session/set_config_option',
      { sessionId: state.sessionId, configId: option.id, value },
      {
        onResult: (answer) => {
          const { configOptions } = object(answer)
          if (Array.isArray(configOptions)) state.configOptions = parseConfigOptions(configOptions)
          else option.currentValue = value
          if (option.category !== 'mode' || state.picking !== value) return
          state.chosen = value
          state.step = undefined
        }
      }
    )
  }

  /** The options a session opened with, taken in wire order. */
  private takeOptions(state: HandleState, answer: unknown): void {
    state.configOptions = parseConfigOptions(object(answer).configOptions)
  }

  /** An update of the agent's own options, live or behind a load's answer.
   *  A step of its own toward asking more is kept while it lasts and let go
   *  when it leaves it; one toward asking less never becomes the pick. */
  private agentOptions(state: HandleState, update: Record<string, unknown>): void {
    const before = modeOption(state)?.currentValue
    if (update.sessionUpdate === 'current_mode_update') {
      const option = modeOption(state)
      const mode = text(update.currentModeId)
      if (!option?.values.includes(mode)) return
      option.currentValue = mode
    } else if (Array.isArray(update.configOptions)) {
      state.configOptions = parseConfigOptions(update.configOptions)
    } else return
    const now = modeOption(state)?.currentValue
    if (now && now !== before && state.said) {
      if (now === state.picking) {
        // The switch's own change, ahead of its answer (`config_option_update`
        // is a late snapshot): chosen before it is said, or the write-back
        // records the pick before it and is never corrected.
        state.chosen = now
        state.step = undefined
      } else {
        const held = state.chosen ?? state.base
        state.step =
          this.ladder && held && now !== held && strictestRung(this.ladder, now, held) === now
            ? now
            : undefined
      }
    }
    this.sayOptions(state)
  }

  /** Whether the session is no looser than the mode it was to start in. One
   *  that is ends before its first prompt: Plan asked and not set is never a
   *  turn run in Ask. */
  private async heldTheMode(state: HandleState): Promise<boolean> {
    const wanted = state.options.mode ?? state.options.defaultMode
    const ladder = this.ladder
    if (!ladder || !isRung(ladder, wanted) || state.ended || state.closing) return true
    const current = modeOption(state)?.currentValue || ladder.unsaid
    if (holdsRung(ladder, current, wanted)) return true
    this.notice(
      state,
      `${this.label} could not start in ${wanted}, so nothing was sent: the chat will not run in a mode that asks less`
    )
    state.exitCode = 1
    await state.connection?.close()
    return false
  }

  /** The mode, with the ladder the agent offers, and the level, as they now
   *  stand: each only when it changed, or both when `force`. */
  private sayOptions(state: HandleState, force = false): void {
    const said = state.said
    if (!said) return
    const mode = modeOption(state)
    if (mode && (force || said.mode !== mode.currentValue)) {
      said.mode = mode.currentValue
      this.emit(state, {
        type: 'permission_mode',
        mode: mode.currentValue,
        modes: mode.choices.map((choice) => ({
          id: choice.value,
          label: choice.name || choice.value
        }))
      })
    }
    const effort = levelOption(state)?.currentValue || null
    if (force || said.effort !== effort) {
      said.effort = effort
      this.emit(state, { type: 'effort', effort })
    }
  }

  private async setModel(state: HandleState, model: string): Promise<void> {
    const option = modelOption(state)
    if (!option || !option.values.includes(model)) {
      this.notice(
        state,
        `${this.label} does not offer the model ${model}; the session stays on ${option?.currentValue || 'its own'}`
      )
      return
    }
    if (!state.connection || !state.sessionId) return
    try {
      await state.connection.request(
        'session/set_config_option',
        { sessionId: state.sessionId, configId: option.id, value: model },
        {
          onResult: (answer) => {
            const { configOptions } = object(answer)
            if (Array.isArray(configOptions))
              state.configOptions = parseConfigOptions(configOptions)
            else option.currentValue = model
          }
        }
      )
      this.emitMeta(state)
      this.sayOptions(state)
    } catch (error) {
      if (!state.ended && !state.closing)
        this.notice(state, `${this.label} could not switch to ${model}: ${errorMessage(error)}`)
    }
  }

  private async prompt(state: HandleState, message: Outgoing): Promise<void> {
    try {
      await this.turn(state, message)
    } finally {
      state.prompts--
    }
  }

  private async turn(state: HandleState, message: Outgoing): Promise<void> {
    if (state.started) await state.started.catch(() => {})
    await message.after
    if (message.dropped) return
    if (state.ended || state.closing || !state.connection || !state.sessionId) return
    // A message that waited enters the conversation now, at the start of its
    // own turn: after the answer before it, never under it (PRDCT-4566).
    const waited = state.waiting.indexOf(message)
    if (waited >= 0) {
      state.waiting.splice(waited, 1)
      this.emitWaiting(state)
      this.emit(state, message.event)
      this.emit(state, { type: 'state_change', state: 'working' })
    }
    if (message.stopsBefore !== state.stops) {
      this.endTurn(state, true)
      return
    }
    if (message.failedBefore !== state.failedSwitches) {
      this.notice(
        state,
        `${this.label} could not take the stricter mode picked before this message, so it was not sent`
      )
      this.endTurn(state, false)
      return
    }
    // A turn the agent had started by itself gives way: it takes this prompt
    // once that turn has ended, and answers it when its own is over. A stop
    // of that turn the agent had answered paused the goal.
    if (state.ownStopped && state.stopSeen) this.goalStopped(state)
    this.dropOwnTurn(state)
    state.turnRunning = true
    let stopReason = ''
    // The style goes with the conversation's first prompt, once, in the text
    // the agent is sent; the message the views were streamed stays the one
    // the person wrote (PRDCT-5166).
    const style = state.styleOwed
    state.styleOwed = undefined
    const prompt = style ? withStyleFirst(message.prompt, style) : message.prompt
    try {
      const result = object(
        await state.connection.request(
          'session/prompt',
          { sessionId: state.sessionId, prompt },
          { timeout: null }
        )
      )
      stopReason = text(result.stopReason)
    } catch (error) {
      // A prompt the agent refused never took the style: still owed, so the
      // next prompt carries it, once.
      if (style && state.styleOwed === undefined) state.styleOwed = style
      if (state.ended || state.closing) return
      this.notice(state, `${this.label} turn failed: ${errorMessage(error)}`)
    } finally {
      state.turnRunning = false
    }
    if (state.ended || state.closing) return
    const cancelled = stopReason === 'cancelled'
    if (cancelled) this.goalStopped(state)
    // The turn ended with the goal unmet, and nothing else waits: the agent
    // starts the next one by itself, so the tab keeps working (PRDCT-6853).
    else if (
      this.goals &&
      stopReason === 'end_turn' &&
      state.goal?.status === 'active' &&
      state.prompts <= 1
    ) {
      this.settleTurn(state)
      state.ownTurn = true
      state.lastFrameAt = Date.now()
      this.armOwnTimer(state)
      return
    }
    this.endTurn(state, cancelled)
  }

  /** A frame arrived: the agent is at work. With no prompt of ours behind
   *  it, a frame of a turn opens a turn the agent started by itself
   *  (`AcpGoals`); a `usage_update` is said at any time and opens none. */
  private ownActivity(state: HandleState, kind: string): void {
    if (!this.goals || state.loading || state.ended || state.closing) return
    const now = Date.now()
    state.lastFrameAt = now
    if (state.prompts > 0) return
    const ofTurn = TURN_FRAMES.has(kind)
    if (!state.ownTurn) {
      if (!ofTurn) return
      state.ownTurn = true
      this.emit(state, { type: 'state_change', state: 'working' })
      // The person's stop still stands: it fell between two turns, where the
      // agent has nothing to stop, so the turn is stopped as it starts.
      if (state.stopStands) {
        this.cancel(state)
        // Its own first frame says the turn runs: the stop reached it.
        state.stopSeen = true
        this.armOwnTimer(state)
        return
      }
    }
    if (state.ownStopped) {
      // The agent answered the stop, or is still at work after it: the stop
      // is sent again to an agent that goes on.
      state.stopSeen = true
      if (ofTurn && now - state.lastCancelAt >= OWN_TURN_RESTOP_MS) this.sendCancel(state)
      this.armOwnTimer(state)
      return
    }
    // Work on a goal Clave had read as stopped after a silence: it is active.
    if (state.goalRead && state.goal?.status === 'stopped' && ofTurn)
      this.sayGoal(state, { ...state.goal, status: 'active' })
    this.armOwnTimer(state)
  }

  /** The agent showed work a moment ago, or a call of its turn is open. Text
   *  left open says nothing: a turn's last answer stays open until the next
   *  turn's first frame, through the whole quiet between the two. */
  private atWork(state: HandleState): boolean {
    return state.openCalls.size > 0 || Date.now() - state.lastFrameAt < 1_000
  }

  private sendCancel(state: HandleState): void {
    if (!state.connection || !state.sessionId || state.connection.closed) return
    state.lastCancelAt = Date.now()
    state.connection.notify('session/cancel', { sessionId: state.sessionId })
  }

  /** How long the agent may stay quiet before its own turn is over. */
  private ownLimit(state: HandleState): number {
    if (state.ownStopped) {
      const settle = this.goals?.settleMs ?? OWN_TURN_SETTLE_MS
      // A stop nothing answered waits for the next turn, to stop that one.
      return state.stopSeen ? settle : Math.max(settle, state.stopBy - state.lastFrameAt)
    }
    if (state.goal?.status === 'active') return this.goals?.goalQuietMs ?? OWN_TURN_GOAL_QUIET_MS
    return this.goals?.quietMs ?? OWN_TURN_QUIET_MS
  }

  private armOwnTimer(state: HandleState): void {
    if (state.ownTimer) clearTimeout(state.ownTimer)
    const wait = Math.max(0, state.lastFrameAt + this.ownLimit(state) - Date.now())
    state.ownTimer = setTimeout(() => this.ownQuiet(state), wait)
    state.ownTimer.unref?.()
  }

  /** The agent has been quiet: its own turn is over, unless it waits on a
   *  call or on the person, or a later frame moved the limit. */
  private ownQuiet(state: HandleState): void {
    state.ownTimer = undefined
    if (!state.ownTurn || state.ended || state.closing) return
    if (!state.ownStopped && (state.openCalls.size > 0 || state.permissions.size > 0)) {
      state.lastFrameAt = Date.now()
      this.armOwnTimer(state)
      return
    }
    if (Date.now() - state.lastFrameAt < this.ownLimit(state)) {
      this.armOwnTimer(state)
      return
    }
    const stopped = state.ownStopped
    const answered = state.stopSeen
    this.dropOwnTurn(state)
    if (stopped) {
      // Whatever the agent starts by itself from here is stopped as it starts.
      state.stopStands = true
      if (answered) this.goalStopped(state)
      // Nothing answered, and no turn came to stop: the agent is not at
      // work on the goal, and did not say where it stands.
      else if (state.goal?.status === 'active')
        this.sayGoal(state, { ...state.goal, status: 'stopped' }, true)
    } else if (this.goals && state.goal?.status === 'active') {
      // Quiet on a goal it never ended: the agent stopped on its own side.
      this.sayGoal(state, { ...state.goal, status: 'stopped' }, true)
      this.quietNotice(state, this.goals.stoppedNotice)
    }
    this.endTurn(state, stopped)
  }

  /** The agent's own turn is no longer tracked: over, or a prompt's now. */
  private dropOwnTurn(state: HandleState): void {
    if (state.ownTimer) clearTimeout(state.ownTimer)
    state.ownTimer = undefined
    state.ownTurn = false
    state.ownStopped = false
    state.stopSeen = false
  }

  /** A stop reached a turn while the goal was active: the agent pauses the
   *  goal and resumes it on the person's word alone, which the protocol does
   *  not carry (vibe-acp 3.2.7). Said once, with the goal shown paused. */
  private goalStopped(state: HandleState): void {
    const goal = state.goal
    // Active on the agent's word, or read as stopped by Clave after a stop
    // that nothing had answered yet.
    if (!this.goals || !goal) return
    if (goal.status !== 'active' && !(goal.status === 'stopped' && state.goalRead)) return
    this.sayGoal(state, { ...goal, status: 'paused' }, true)
    this.quietNotice(state, this.goals.pausedNotice)
  }

  /** The session's goal, told to the chat when it changed. `read`: the
   *  status is Clave's reading, not the agent's word. */
  private sayGoal(state: HandleState, goal: SessionGoal | null, read = false): void {
    state.goalRead = read
    const before = state.goal
    if (goal === null ? before === null || before === undefined : sameGoal(before, goal)) return
    state.goal = goal
    this.emit(state, { type: 'goal', goal })
  }

  /** A call shown and not finished is one the turn waits on. */
  private trackCall(state: HandleState, id: string, status: string): void {
    if (!id) return
    if (status === 'completed' || status === 'failed') state.openCalls.delete(id)
    else state.openCalls.add(id)
  }

  /** The person takes back a message that still waits (PRDCT-4566): it
   *  leaves the list and its turn never goes. One the agent has taken is
   *  part of the conversation already: nothing to take back. */
  private withdraw(state: HandleState, id: string): void {
    const index = state.waiting.findIndex((message) => message.id === id)
    if (index < 0) return
    const [message] = state.waiting.splice(index, 1)
    message.dropped = true
    this.letGo(state, 'withdrawn', [message])
  }

  /** Every message that still waits leaves unsent, back to the composer: the
   *  person stopped the turn, or the session ended (PRDCT-4566). */
  private handBack(state: HandleState, why: Exclude<Returned, 'withdrawn'>): void {
    if (!state.waiting.length) return
    const returned = state.waiting.splice(0)
    for (const message of returned) message.dropped = true
    this.letGo(state, why, returned)
  }

  /** Messages that left the list unsent (PRDCT-4566): the person's own back
   *  to the composer as `why`; another tab's never, dropped with one quiet
   *  line in the conversation naming its tab. */
  private letGo(state: HandleState, why: Returned, messages: Outgoing[]): void {
    const { own, notices } = splitUnsent(messages, (message) => message.event.text)
    this.emitWaiting(state, own.length ? why : undefined, own)
    for (const line of notices) this.quietNotice(state, line)
  }

  /** What waits for its turn, whole (PRDCT-4566): the agent takes a message
   *  once the running turn has ended. */
  private emitWaiting(state: HandleState, why?: Returned, returned: Outgoing[] = []): void {
    this.emit(state, {
      type: 'waiting_messages',
      messages: state.waiting.map(waitingOf),
      takes: 'turn',
      ...(why ? { returned: { why, messages: returned.map(waitingOf) } } : {})
    })
  }

  /** The turn's end as the Codex chat says it: the open text closed, any
   *  card the agent left unanswered withdrawn, `turn_interrupted` for a
   *  cancelled turn, then `done`. */
  private endTurn(state: HandleState, cancelled: boolean): void {
    this.settleTurn(state)
    state.openCalls.clear()
    if (cancelled) this.emit(state, { type: 'turn_interrupted' })
    this.emit(state, { type: 'state_change', state: 'done' })
  }

  /** What no turn leaves behind it: text still open, a card nobody answered. */
  private settleTurn(state: HandleState): void {
    this.closeText(state)
    for (const id of state.permissions.keys())
      this.emit(state, { type: 'permission_withdrawn', id })
    state.permissions.clear()
  }

  private cancel(state: HandleState): void {
    // A turn the agent started by itself is stopped as a prompt's is: the
    // agent takes `session/cancel` with no prompt in flight (PRDCT-6853).
    if (
      (!state.turnRunning && !state.ownTurn) ||
      !state.connection ||
      !state.sessionId ||
      state.connection.closed
    )
      return
    // The protocol asks the client to settle its open permission and
    // elicitation requests as cancelled once it cancels the turn.
    for (const [id, pending] of state.permissions) {
      if (pending.kind === 'elicitation')
        state.connection.respond(pending.rpcId, { action: 'cancel' })
      else state.connection.respond(pending.rpcId, { outcome: { outcome: 'cancelled' } })
      this.emit(state, { type: 'permission_withdrawn', id })
    }
    state.permissions.clear()
    this.sendCancel(state)
    // The agent's last frames (the call it was running, failed) are waited
    // for, then its own turn ends as interrupted. A stop that fell between
    // two turns gets no frame: the next turn is waited for, and stopped.
    if (state.ownTurn && !state.turnRunning) {
      if (!state.ownStopped) {
        state.ownStopped = true
        state.stopSeen = false
        state.stopBy = Date.now() + (this.goals?.stopWaitMs ?? OWN_TURN_STOP_WAIT_MS)
      }
      state.lastFrameAt = Date.now()
      this.armOwnTimer(state)
    }
  }

  private answerPermission(
    state: HandleState,
    id: string,
    answer: string,
    answers?: Record<string, string | string[]>
  ): void {
    const pending = state.permissions.get(id)
    if (!pending || !state.connection) return
    if (pending.kind === 'elicitation') {
      if (pending.elicitation.kind === 'confirm') {
        const result =
          answer === 'accept' ||
          answer === 'allow' ||
          answer === 'allow-once' ||
          answer === 'allow_once'
            ? { action: 'accept' }
            : answer === 'decline' ||
                answer === 'deny' ||
                answer === 'reject' ||
                answer === 'reject_once'
              ? { action: 'decline' }
              : answer === 'cancel'
                ? { action: 'cancel' }
                : null
        if (!result) return
        state.permissions.delete(id)
        state.connection.respond(pending.rpcId, result)
      } else if (answer === 'answer') {
        const fields = pending.elicitation.fields
        const knownKeys = new Set(fields.map((field) => field.key))
        const entries = answers ? Object.entries(answers) : []
        if (
          !entries.length ||
          entries.some(
            ([key, value]) =>
              !knownKeys.has(key) ||
              (typeof value === 'string'
                ? !value.trim()
                : !value.some((entry) => entry.trim().length > 0))
          )
        )
          throw new Error(`An answer is required for ${this.label} questions`)
        const content = serializeAcpElicitationAnswers(fields, answers!)
        const missingRequired = fields.some(
          (field) =>
            field.required &&
            !(field.selectKey && Object.hasOwn(content, field.selectKey)) &&
            !(field.writeInKey && Object.hasOwn(content, field.writeInKey))
        )
        if (missingRequired || !Object.keys(content).length)
          throw new Error(`An answer is required for each required ${this.label} question`)
        state.permissions.delete(id)
        state.connection.respond(pending.rpcId, { action: 'accept', content })
      } else if (
        answer === 'deny' ||
        answer === 'decline' ||
        answer === 'reject' ||
        answer === 'reject_once' ||
        answer === 'cancel'
      ) {
        state.permissions.delete(id)
        state.connection.respond(pending.rpcId, {
          action: answer === 'cancel' ? 'cancel' : 'decline'
        })
      } else {
        return
      }
      if (!state.permissions.size && (state.turnRunning || state.ownTurn))
        this.emit(state, { type: 'state_change', state: 'working' })
      return
    }
    const byKind = (kind: string): string | undefined =>
      pending.options.find((option) => option.kind === kind)?.optionId
    const optionId = pending.options.some((option) => option.optionId === answer)
      ? answer
      : answer === 'allow' || answer === 'allow-once' || answer === 'allow_once'
        ? byKind('allow_once')
        : answer === 'allow-always' || answer === 'allow_always'
          ? (byKind('allow_always') ?? byKind('allow_once'))
          : answer === 'deny' || answer === 'reject' || answer === 'reject_once'
            ? byKind('reject_once')
            : undefined
    if (!optionId) return
    state.permissions.delete(id)
    state.connection.respond(pending.rpcId, { outcome: { outcome: 'selected', optionId } })
    if (!state.permissions.size && (state.turnRunning || state.ownTurn))
      this.emit(state, { type: 'state_change', state: 'working' })
  }

  private request(state: HandleState, frame: RpcRequest): void {
    const connection = state.connection
    if (!connection || connection.closed) return
    if (state.ended) {
      connection.reject(frame.id, JSON_RPC_METHOD_NOT_FOUND, `Method not found: ${frame.method}`)
      return
    }
    if (frame.method === 'elicitation/create') {
      this.handleElicitation(state, frame)
      return
    }
    if (frame.method !== 'session/request_permission') {
      connection.reject(frame.id, JSON_RPC_METHOD_NOT_FOUND, `Method not found: ${frame.method}`)
      return
    }
    const p = object(frame.params)
    const toolCall = object(p.toolCall)
    const options = array(p.options).map((raw) => {
      const option = object(raw)
      return { optionId: text(option.optionId), name: text(option.name), kind: text(option.kind) }
    })
    if (state.options.autoApprove) {
      const chosen =
        options.find((option) => option.kind === 'allow_always') ??
        options.find((option) => option.kind === 'allow_once')
      connection.respond(
        frame.id,
        chosen
          ? { outcome: { outcome: 'selected', optionId: chosen.optionId } }
          : { outcome: { outcome: 'cancelled' } }
      )
      return
    }
    const id = JSON.stringify(frame.id)
    state.permissions.set(id, { kind: 'permission', rpcId: frame.id, options })
    this.closeText(state)
    const asked = permissionCall(toolCall, state.toolInputs.get(text(toolCall.toolCallId)))
    this.emit(state, {
      type: 'permission_request',
      id,
      description: asked.title || asked.kind || 'Permission requested',
      options: options.map((option) => ({
        id: option.optionId,
        label: option.name || option.optionId
      })),
      ...(asked.kind ? { toolName: asked.kind } : {}),
      ...(asked.input !== undefined ? { input: asked.input } : {})
    })
    this.emit(state, { type: 'state_change', state: 'blocked' })
  }

  private handleElicitation(state: HandleState, frame: RpcRequest): void {
    const connection = state.connection!
    const parsed = parseAcpElicitation(frame.params)
    if (!parsed || (state.sessionId && parsed.sessionId && parsed.sessionId !== state.sessionId)) {
      connection.reject(
        frame.id,
        JSON_RPC_METHOD_NOT_FOUND,
        `Unsupported elicitation request: ${frame.method}`
      )
      return
    }
    // Questions and interactive elicitations always go to the reader, even
    // when tool permissions are auto-approved.
    const id = JSON.stringify(frame.id)
    state.permissions.set(id, { kind: 'elicitation', rpcId: frame.id, elicitation: parsed })
    this.closeText(state)
    if (parsed.kind === 'questions') {
      this.emit(state, {
        type: 'permission_request',
        id,
        description:
          parsed.questions.length === 1
            ? parsed.questions[0].question
            : `${this.label} asks ${parsed.questions.length} questions`,
        toolName: 'elicitation/create',
        input: frame.params,
        questions: parsed.questions,
        options: [
          { id: 'answer', label: 'Submit' },
          { id: 'deny', label: 'Skip' }
        ]
      })
    } else {
      this.emit(state, {
        type: 'permission_request',
        id,
        description: parsed.message,
        toolName: 'elicitation/create',
        input: frame.params,
        options: [
          { id: 'accept', label: 'Accept' },
          { id: 'decline', label: 'Decline' }
        ]
      })
    }
    this.emit(state, { type: 'state_change', state: 'blocked' })
  }

  private notification(state: HandleState, frame: RpcNotification): void {
    if (frame.method !== 'session/update' || state.ended) return
    const p = object(frame.params)
    // Another session's update is not this chat's (a replay comes before
    // `sessionId` is set, so the load is exempt).
    if (!state.loading && state.sessionId && text(p.sessionId) !== state.sessionId) return
    const update = object(p.update)
    const kind = text(update.sessionUpdate)
    // How full the context is belongs to the session, not to its past: an
    // agent says it while a load replays (`vibe-acp`), and it is said to the
    // chat then as at any other time, never folded into the conversation.
    if (state.loading && kind !== 'usage_update') {
      this.replay(state, kind, update)
      return
    }
    if (TURN_FRAMES.has(kind) || kind === 'usage_update') this.ownActivity(state, kind)
    switch (kind) {
      case 'agent_message_chunk': {
        const delta = blockToMarkdown(update.content)
        if (!delta) return
        // Each answer is a message of its own where the agent names them
        // (vibe-acp's `messageId`): text of another message closes the one
        // open, which is what separates two turns the agent started itself.
        const message = text(update.messageId)
        if (this.goals && message && state.textOpen && state.textMessage !== message)
          this.closeText(state)
        if (message) state.textMessage = message
        state.textOpen = true
        this.emit(state, { type: 'assistant_text', delta, final: false })
        return
      }
      case 'agent_thought_chunk':
        // A model reasons before it answers: text still open is the answer
        // before, whole. What separates the turns an agent starts by itself,
        // which nothing else on the stream does (PRDCT-6853). The reasoning
        // itself is not shown, a Claude's or a Codex's no more.
        if (this.goals) this.closeText(state)
        return
      case 'tool_call': {
        const id = text(update.toolCallId)
        if (!id) return
        if (this.goals) this.trackCall(state, id, text(update.status))
        if (!state.toolCalls.has(id)) {
          state.toolCalls.add(id)
          this.closeText(state)
          this.emitToolCall(state, id, update)
        }
        this.toolEnd(state, id, update)
        return
      }
      case 'tool_call_update': {
        const id = text(update.toolCallId)
        if (this.goals && state.openCalls.has(id)) this.trackCall(state, id, text(update.status))
        // What the call runs, arrived after the call was shown (OpenCode
        // 2.3.0's `execute` script comes with its `in_progress` update).
        if (id && state.toolCalls.has(id)) this.toolInputArrived(state, id, update)
        this.toolEnd(state, id, update)
        return
      }
      case 'available_commands_update':
        this.storeCommands(state, update)
        return
      case 'config_option_update':
        if (Array.isArray(update.configOptions)) {
          const before = modelOption(state)?.currentValue
          if (this.sessionOptions) this.agentOptions(state, update)
          else state.configOptions = parseConfigOptions(update.configOptions)
          if (modelOption(state)?.currentValue !== before) this.emitMeta(state)
        }
        return
      case 'current_mode_update':
        // The agent's own change (its plan step, `/plan`), and the echo of ours.
        if (this.sessionOptions) this.agentOptions(state, update)
        return
      case 'usage_update': {
        const used = update.used
        const size = update.size
        if (typeof used !== 'number' || !Number.isFinite(used)) return
        this.emit(state, {
          type: 'context_usage',
          used,
          window: typeof size === 'number' && size > 0 ? size : null
        })
        return
      }
      case 'session_info_update': {
        // OpenCode's word that it retries a refused call (a rate limit, its
        // `_meta["opencode/retry"]`), else the chat reads "working" as a
        // hang. One notice, the latest standing for the ones before; null
        // (the retry went out) changes nothing on screen.
        const retry = retryNotice(
          this.label,
          object(update._meta)['opencode/retry'],
          state.launch.env
        )
        if (retry) this.notice(state, retry, RETRY_NOTICE)
        return
      }
      default:
        // user_message_chunk (we emitted the message ourselves), plan, modes
        // and anything newer: nothing to show.
        return
    }
  }

  private storeCommands(state: HandleState, update: Record<string, unknown>): void {
    state.commands = array(update.availableCommands).flatMap((raw) => {
      const command = object(raw)
      const name = text(command.name)
      if (!name) return []
      const description = text(command.description)
      return [{ name, ...(description ? { description } : {}), insert: `/${name} ` }]
    })
  }

  /** A call shown with the input it carries, remembered for a later one. */
  private emitToolCall(state: HandleState, id: string, update: Record<string, unknown>): void {
    const input = update.rawInput ?? {}
    const name = text(update.title) || text(update.kind) || 'tool'
    state.toolInputs.set(id, { name, json: JSON.stringify(input), kind: text(update.kind) })
    this.emit(state, { type: 'tool_call', id, name, input })
  }

  /** A shown call whose input arrived or changed since (PRDCT-4507): shown
   *  again under the same id, the card taking the new input. An empty input
   *  never replaces one already shown. */
  private toolInputArrived(state: HandleState, id: string, update: Record<string, unknown>): void {
    const input = update.rawInput
    if (!hasInput(input)) return
    const json = JSON.stringify(input)
    const shown = state.toolInputs.get(id)
    if (shown?.json === json) return
    const name = text(update.title) || shown?.name || text(update.kind) || 'tool'
    state.toolInputs.set(id, { name, json, kind: text(update.kind) || shown?.kind || '' })
    this.emit(state, { type: 'tool_call', id, name, input })
  }

  /** A completed or failed call becomes its result. */
  private toolEnd(state: HandleState, id: string, update: Record<string, unknown>): void {
    const status = text(update.status)
    if (!id || (status !== 'completed' && status !== 'failed')) return
    if (!state.toolCalls.has(id)) {
      state.toolCalls.add(id)
      this.emitToolCall(state, id, update)
    }
    this.emit(state, {
      type: 'tool_result',
      id,
      output: toolOutput(update.content, update.rawOutput),
      ...(status === 'failed' ? { error: true } : {})
    })
    const goal = this.goals?.read(update)
    // A goal that was met is no longer the session's for the agent (it reads
    // none once complete): the chat keeps what the last goal came to.
    if (goal === null && state.goal?.status === 'complete') return
    if (goal !== undefined) this.sayGoal(state, goal)
  }

  /** One replayed update into the history, shaped as `toHistoryItems` shapes
   *  a bridge replay: the person's messages, the agent's text closed per
   *  message, the tool calls and their results. */
  private replay(state: HandleState, kind: string, update: Record<string, unknown>): void {
    const history = state.history
    const last = history[history.length - 1]?.event
    if (kind === 'user_message_chunk') {
      const chunk = userReplayBlockText(update.content)
      if (!chunk) return
      this.closeLoadedText(state)
      // The agent kept what was SENT: on the first-message road, the style
      // and then the message. The views show what the person wrote
      // (PRDCT-5166); OpenCode's chat, never sent a style, is left as it is.
      const prev = last?.type === 'user_message' ? (state.replayedUserText ?? last.text) : ''
      const sep = prev && chunk === '[Image]' && !prev.endsWith('\n') ? '\n' : ''
      const sent = last?.type === 'user_message' ? prev + sep + chunk : chunk
      state.replayedUserText = sent
      const shown = this.styleByFirstMessage() ? messageWithoutStyle(sent) : sent
      if (last?.type === 'user_message')
        history[history.length - 1].event = { ...last, text: shown }
      else history.push({ event: { type: 'user_message', text: shown } })
      return
    }
    if (kind === 'agent_message_chunk') {
      const chunk = blockToMarkdown(update.content)
      if (!chunk) return
      if (state.textOpen && last?.type === 'assistant_text')
        history[history.length - 1].event = { ...last, delta: last.delta + chunk }
      else history.push({ event: { type: 'assistant_text', delta: chunk, final: false } })
      state.textOpen = true
      return
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const id = text(update.toolCallId)
      if (!id) return
      if (!state.toolCalls.has(id)) {
        if (kind === 'tool_call_update' && !['completed', 'failed'].includes(text(update.status)))
          return
        this.closeLoadedText(state)
        state.toolCalls.add(id)
        history.push({
          event: {
            type: 'tool_call',
            id,
            name: text(update.title) || text(update.kind) || 'tool',
            input: update.rawInput ?? {}
          }
        })
      }
      // An input that arrives later (PRDCT-4507) is the call's input.
      else if (hasInput(update.rawInput)) {
        const shown = history.find(
          (item) => item.event.type === 'tool_call' && item.event.id === id
        )
        if (shown?.event.type === 'tool_call')
          shown.event = { ...shown.event, input: update.rawInput }
      }
      const status = text(update.status)
      if (status === 'completed' || status === 'failed')
        history.push({
          event: {
            type: 'tool_result',
            id,
            output: toolOutput(update.content, update.rawOutput),
            ...(status === 'failed' ? { error: true } : {})
          }
        })
      // The goal as the conversation last said it, told once the load is
      // over. A goal that was met stays what the last goal came to when the
      // agent, asked later, read none: the rule of the live stream (`toolEnd`).
      const goal = this.goals?.read(update)
      if (goal !== undefined && !(goal === null && state.goal?.status === 'complete'))
        state.goal = goal
      return
    }
    if (kind === 'available_commands_update') this.storeCommands(state, update)
    if (this.sessionOptions && (kind === 'current_mode_update' || kind === 'config_option_update'))
      this.agentOptions(state, update)
  }

  /** The replayed message in progress is whole. */
  private closeLoadedText(state: HandleState): void {
    if (!state.textOpen) return
    state.textOpen = false
    const last = state.history[state.history.length - 1]
    if (last?.event.type === 'assistant_text') last.event = { ...last.event, final: true }
  }

  /** The live message in progress is whole: an empty final delta, as the
   *  Codex chat closes its own. */
  private closeText(state: HandleState): void {
    if (!state.textOpen) return
    state.textOpen = false
    this.emit(state, { type: 'assistant_text', delta: '', final: true })
  }

  private emitMeta(state: HandleState): void {
    this.emit(state, {
      type: 'session_meta',
      model: modelOption(state)?.currentValue || null,
      providerSessionId: state.sessionId ?? null
    })
  }

  /** The adapter's word to the reader: the model's non-fatal error, as the
   *  Codex chat reports a resume it could not replay. Said live and nowhere
   *  else, a refusal at start included: the session's timeline holds every
   *  word said since the spawn, heard or not, so a pane that binds after the
   *  queue was let go reads it there. Kept in the past as well (PRDCT-4427),
   *  a start notice stood twice in the conversation (PRDCT-4664). */
  private notice(state: HandleState, message: string, notice?: string): void {
    if (state.ended) return
    this.emit(state, { type: 'error', message, fatal: false, ...(notice ? { notice } : {}) })
  }

  /** A plain fact of the turn the person caused, where nothing failed
   *  (PRDCT-4566): the notice marked `quiet`, a quiet line of the
   *  conversation rather than a failure. */
  private quietNotice(state: HandleState, message: string): void {
    if (state.ended) return
    this.emit(state, { type: 'error', message, fatal: false, quiet: true })
  }

  /** PRDCT-4507: the launch with Clave's own tools: the tab's MCP config file
   *  from the one issuer. OpenCode receives it via inline configuration; an
   *  ACP HTTP agent (`acp-http`, Antigravity) receives it in `mcpServers` of
   *  `session/new` and `session/load` when `mcpCapabilities.http` is true. */
  private withClaveTools(state: HandleState, launch: AcpLaunch): AcpLaunch {
    if (!this.claveTools) return launch
    const endpoint = readClaveMcpEndpoint(lazyTerminalPorts.mcpConfig.write(state.spec.id))
    state.claveTools = true
    if (!endpoint) return launch
    if (this.claveTools === 'acp-http') {
      state.claveMcpEndpoint = endpoint
      return launch
    }
    const base: Record<string, string> = {}
    if (launch.env[OPENCODE_CONFIG_ENV]) base[OPENCODE_CONFIG_ENV] = launch.env[OPENCODE_CONFIG_ENV]
    const added = withOpencodeClaveTools(base, endpoint) ?? {}
    return {
      ...launch,
      env: { ...launch.env, ...added },
      connectionVariables: [
        ...new Set([...(launch.connectionVariables ?? []), ...Object.keys(added)])
      ]
    }
  }

  private sessionMcpServers(state: HandleState): unknown[] {
    if (this.claveTools !== 'acp-http' || !state.claveMcpEndpoint) return []
    const mcpCaps = object(
      state.agentCapabilities.mcpCapabilities ?? state.agentCapabilities.mcp_capabilities
    )
    if (mcpCaps.http !== true) return []
    return [
      {
        type: 'http',
        name: 'clave',
        url: state.claveMcpEndpoint.url,
        headers: [{ name: 'Authorization', value: `Bearer ${state.claveMcpEndpoint.token}` }]
      }
    ]
  }

  private letGoOfClaveTools(state: HandleState): void {
    state.claveMcpEndpoint = undefined
    if (!state.claveTools) return
    state.claveTools = false
    lazyTerminalPorts.mcpConfig.remove(state.spec.id)
  }

  private exited(state: HandleState, code: number, stderrTail?: string): void {
    if (state.ended) return
    this.letGoOfClaveTools(state)
    if (!state.sessionId && !state.closing && state.exitCode === undefined) {
      // The agent died before it opened a session: a refusal, said as one,
      // in its own last words and with its status (PRDCT-4427). Its pending
      // request fails after this, and the handshake finds the session ended.
      this.notice(state, startRefusal(this.label, code, stderrTail, state.launch.env))
      state.exitCode = code || 1
    } else if ((state.turnRunning || state.ownTurn) && !state.closing)
      this.notice(state, `${this.label} stopped during the turn (exit code ${code})`)
    // Nothing works on the goal of a process that is gone: the agent holds
    // it paused for the conversation's next start (PRDCT-6853).
    if (this.goals && state.goal?.status === 'active' && !state.closing)
      this.sayGoal(state, { ...state.goal, status: 'paused' }, true)
    // Nothing that waited is lost with the process: it goes back to the
    // composer, unsent (PRDCT-4566).
    this.handBack(state, 'ended')
    this.dropOwnTurn(state)
    state.ended = true
    state.turnRunning = false
    state.permissions.clear()
    this.emit(state, { type: 'state_change', state: 'ended' })
    this.raw(state, { event: 'exit', value: state.exitCode ?? code })
  }

  private emit(state: HandleState, event: SessionEvent): void {
    this.raw(state, { event: 'stream', value: { kind: 'event', event } })
  }
  private raw(state: HandleState, item: Queued): void {
    if (state.queue) state.queue.push(item)
    else state.emitter.emit(item.event, item.value)
  }

  private require(handle: SessionHandle): HandleState {
    const state = this.handles.get(handle.id)
    if (!state) throw new Error(`Unknown ${this.label} session: ${handle.id}`)
    return state
  }
}

const sameGoal = (a: SessionGoal | null | undefined, b: SessionGoal): boolean =>
  !!a && a.objective === b.objective && a.status === b.status

const initializeParams = {
  protocolVersion: 1,
  clientCapabilities: {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
    elicitation: { form: {} }
  }
}
