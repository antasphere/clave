import type {
  BackgroundTask,
  HistoryItem,
  SessionEvent,
  SessionGoal
} from '../../../src/shared/session-model'
import { describeToolHead } from './tools'
import { claudeModelName } from '../../../src/shared/claude-models'
import { commandTitle } from '../../../src/shared/command-title'

/** The Terminal view's status line, read off the same session stream the
 *  transcript is: how full the context is (`context_usage`), and the work
 *  running now — subagents, followed through the `parent` a subagent's own
 *  tool calls carry, and background shells. A provider that sends none of it
 *  leaves the line empty. The provider's raw frames never reach a window
 *  (sessions/ipc.ts), so nothing here reads them. */
export interface SubAgent {
  /** The tool call that started it (a subagent's frames name it as their
   *  parent), else the task's own id when no call is named. */
  id: string
  /** The background task it runs as, which is what stopping it names; null
   *  for an agent the turn waits on. */
  taskId: string | null
  /** A subagent, or a shell command left running. */
  kind: 'agent' | 'shell'
  /** Started by Claude's Agent tool: the call a relaunch asks for again. */
  fromAgentTool: boolean
  /** A command whose call asked to run in the background (Claude's Bash
   *  `run_in_background`), not yet in the provider's background list: its
   *  "running in background" result does not end it, the list or the turn's
   *  end does. */
  requestedBackground: boolean
  /** What the agent is (`general-purpose`, `Explore`, …), as the call asked;
   *  `shell` for a command. */
  type: string
  /** What the row says: the agent's task, or a command's title (the call's
   *  own `description` when it gives one, else the command shortened). */
  description: string
  /** A command's full text, for the row's tooltip; null for an agent. */
  command: string | null
  /** Where the provider writes a command's output, when it says (Claude's
   *  background shells); null for an agent, or a command it names none for. */
  outputFile: string | null
  /** Run in the background (the CLI's default) rather than waited on by the turn. */
  background: boolean
  startedAt: number
  /** What it did last, as the transcript would name the call; null until it acts. */
  lastAction: string | null
  /** When it last showed a sign of work (a call, a reading of its context). */
  lastActiveAt: number
  toolCount: number
  /** Tokens in its own context after its last call; null until it has made one. */
  contextUsed: number | null
  /** The model it runs on: the one its first answer names, else the alias its
   *  call asked for, else null (it inherits, and has not answered yet). */
  model: string | null
}
export interface TerminalStatus {
  /** Tokens in the main conversation's context after its last call. */
  contextUsed: number | null
  /** The model's context window, once a turn's result has named it. */
  contextWindow: number | null
  /** The goal the agent works on by itself, as it last said it (PRDCT-6853);
   *  null while the conversation has none. Told live at each change, by the
   *  host to a window that subscribes (`SessionManager.current`), and read
   *  off the newest page of the past by a view opened later in a window that
   *  was subscribed already, which the host tells nothing (`standingStatus`). */
  goal: SessionGoal | null
  agents: SubAgent[]
  /** Activity seen for a parent before the agent itself was known. */
  activity: Record<
    string,
    Partial<Pick<SubAgent, 'lastAction' | 'lastActiveAt' | 'toolCount' | 'contextUsed' | 'model'>>
  >
}
export const emptyStatus: TerminalStatus = {
  contextUsed: null,
  contextWindow: null,
  goal: null,
  agents: [],
  activity: {}
}

/** What a page of the past says of the status that outlives its turns: its
 *  last word on how full the context is, and, from the newest page alone
 *  (`newest`: the one that replaces what the view held), its last word on the
 *  goal. An earlier page a reader scrolls back to holds an earlier goal, and
 *  must never say it over the current one. */
export function standingStatus(items: readonly HistoryItem[], newest: boolean): SessionEvent[] {
  const last = (type: SessionEvent['type']): SessionEvent[] => {
    const item = items.findLast((entry) => entry.event.type === type)
    return item ? [item.event] : []
  }
  return [...last('context_usage'), ...(newest ? last('goal') : [])]
}

/** The goal's status as the chip says it. */
export const GOAL_STATUS_LABEL: Readonly<Record<SessionGoal['status'], string>> = {
  active: 'Goal active',
  paused: 'Goal paused',
  blocked: 'Goal blocked',
  complete: 'Goal complete',
  limited: 'Goal stopped by a limit',
  stopped: 'Goal stopped'
}

const AGENT_TOOLS = new Set(['agent', 'task'])
/** The Codex adapter's name for a command call. Every command it runs is
 *  followed while it runs, waited on or not: Codex does not say, mid-turn,
 *  which ones were left running. One that outlives the turn comes back in the
 *  background list under the same id, keeps its row, and shows from then. */
const CODEX_COMMAND = 'commandExecution'
/** Claude's command tool. A main-thread call is followed from its tool_use,
 *  waited on or not, and shows once it is background work: asked for with
 *  `run_in_background`, or named by the background list. */
const CLAUDE_BASH = 'Bash'
const isAgentTool = (name: string): boolean => AGENT_TOOLS.has(name.toLowerCase())
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** A Codex command as Codex parsed it, else as it ran. */
function commandOf(input: Record<string, unknown>): string {
  const actions = Array.isArray(input.commandActions) ? input.commandActions.map(record) : []
  return (actions.length === 1 && text(actions[0].command)) || text(input.command)
}

/** One call, the way a row of the transcript names it: "Read reducer.ts". */
function actionOf(name: string, input: unknown): string {
  const head = describeToolHead({ kind: 'tool', id: '', name, input, complete: false, at: 0 })
  return head.target ? `${head.label} ${head.target}` : head.label
}

function withActivity(agent: SubAgent, status: TerminalStatus): SubAgent {
  const seen = status.activity[agent.id]
  return seen ? { ...agent, ...seen } : agent
}

function fromBackground(task: BackgroundTask, known: SubAgent | undefined): SubAgent {
  const kind = task.kind === 'shell' ? 'shell' : 'agent'
  return {
    id: task.toolUseId ?? task.id,
    taskId: task.id,
    kind,
    fromAgentTool: known?.fromAgentTool ?? false,
    requestedBackground: false,
    type: known?.type ?? kind,
    // A command keeps the title its card opened with (its call's own
    // description, else the command shortened), so a promotion never renames
    // it. A task with no card of its own, and an agent, read as the provider
    // says (the adapters title a shell the same way).
    description:
      (known?.kind === 'shell' && known.description) ||
      task.description ||
      known?.description ||
      '',
    command: known?.command ?? task.command ?? null,
    outputFile: task.outputFile ?? known?.outputFile ?? null,
    background: true,
    startedAt: known?.startedAt ?? task.startedAt,
    lastAction: known?.lastAction ?? null,
    lastActiveAt: known?.lastActiveAt ?? task.startedAt,
    toolCount: known?.toolCount ?? 0,
    contextUsed: known?.contextUsed ?? null,
    model: known?.model ?? task.model ?? null
  }
}
/** Note what a subagent did, on the agent when it is listed and in the
 *  activity record for when it is listed later. */
function noteActivity(
  status: TerminalStatus,
  parent: string,
  patch: TerminalStatus['activity'][string]
): TerminalStatus {
  const activity = { ...status.activity[parent], ...patch }
  return {
    ...status,
    activity: { ...status.activity, [parent]: activity },
    agents: status.agents.map((agent) => (agent.id === parent ? { ...agent, ...activity } : agent))
  }
}

export function reduceStatus(
  status: TerminalStatus,
  event: SessionEvent,
  now: number = Date.now()
): TerminalStatus {
  switch (event.type) {
    case 'tool_call': {
      if (event.parent)
        // A subagent at work: what it did last, and how much it has done.
        return noteActivity(status, event.parent, {
          lastAction: actionOf(event.name, event.input),
          lastActiveAt: now,
          toolCount: (status.activity[event.parent]?.toolCount ?? 0) + 1
        })
      if (status.agents.some((a) => a.id === event.id)) return status
      const input = record(event.input)
      if (event.name === CODEX_COMMAND || event.name === CLAUDE_BASH) {
        // A poll of a running process (write_stdin) is a call of its own but
        // no task of its own: the command it polls already has its row.
        if (input.source === 'unifiedExecInteraction') return status
        const claude = event.name === CLAUDE_BASH
        const line = claude ? text(input.command) : commandOf(input)
        const command: SubAgent = {
          id: event.id,
          taskId: null,
          kind: 'shell',
          fromAgentTool: false,
          requestedBackground: claude && input.run_in_background === true,
          type: 'shell',
          // Claude writes a title for each call; a call without one, and
          // every Codex command, reads by the command shortened.
          description: (claude && text(input.description).trim()) || commandTitle(line),
          command: line,
          outputFile: null,
          background: false,
          startedAt: now,
          lastAction: null,
          lastActiveAt: now,
          toolCount: 0,
          contextUsed: null,
          model: null
        }
        return { ...status, agents: [...status.agents, command] }
      }
      if (!isAgentTool(event.name)) return status
      const agent: SubAgent = {
        id: event.id,
        taskId: null,
        kind: 'agent',
        fromAgentTool: true,
        requestedBackground: false,
        type: text(input.subagent_type) || 'agent',
        description: text(input.description),
        command: null,
        outputFile: null,
        background: input.run_in_background === true,
        startedAt: now,
        lastAction: null,
        lastActiveAt: now,
        toolCount: 0,
        contextUsed: null,
        model: text(input.model) || null
      }
      return { ...status, agents: [...status.agents, withActivity(agent, status)] }
    }
    case 'tool_result': {
      const agent = status.agents.find((a) => a.id === event.id)
      // A background agent's or command's call answers at once ("running in
      // background"); it stays until the background list drops it. A command
      // whose answer comes before the list names it waits for the list, or
      // for the turn's end.
      if (!agent || agent.background) return status
      // Asked for the background but failed or was refused before any list
      // confirmed it: nothing runs. The provider's word is the error flag,
      // never the text.
      if (agent.requestedBackground && event.error !== true) return status
      return { ...status, agents: status.agents.filter((a) => a.id !== event.id) }
    }
    case 'background_tasks': {
      // Work of a kind the stack cannot name stays off it.
      const running = event.tasks.filter((task) => task.kind !== 'other')
      const byId = new Map(status.agents.map((agent) => [agent.id, agent]))
      const background = running.map((task) => {
        const agent = withActivity(
          fromBackground(task, byId.get(task.toolUseId ?? task.id)),
          status
        )
        // A sign of work from an earlier run (an agent given more work after
        // it finished) never dates this one: a run is active from its start.
        return { ...agent, lastActiveAt: Math.max(agent.lastActiveAt, agent.startedAt) }
      })
      // A card the list names is replaced where it stands (a running command
      // promoted to background work keeps its place), a background card it no
      // longer names goes, and a task new to the stack is added after.
      const listed = new Map(background.map((agent) => [agent.id, agent]))
      return {
        ...status,
        agents: [
          ...status.agents.flatMap((agent) => {
            const replaced = listed.get(agent.id)
            return replaced ? [replaced] : agent.background ? [] : [agent]
          }),
          ...background.filter((agent) => !byId.has(agent.id))
        ]
      }
    }
    case 'open_calls': {
      // The calls the turn waits on, as the host holds them, told whole when
      // this view subscribed (PRDCT-5397): a card of a call the turn waited
      // on that the host no longer holds has ended, while this view was away
      // or before it opened; a call it holds with no card yet started then;
      // a card it holds takes the host's figures where they are newer (its
      // steps go on from the host's count). Background work stays the
      // background list's, and a command asked for the background waits for
      // that list or the turn's end, as it does live. The host's clock is not
      // this Mac's: its times are read as ages at the moment it told them.
      const offset = now - event.now
      const open = new Map(event.calls.map((call) => [call.id, call]))
      let next: TerminalStatus = {
        ...status,
        agents: status.agents.filter(
          (agent) => agent.background || agent.requestedBackground || open.has(agent.id)
        )
      }
      for (const call of event.calls) {
        if (!next.agents.some((agent) => agent.id === call.id))
          next = reduceStatus(
            next,
            { type: 'tool_call', id: call.id, name: call.name, input: call.input },
            call.startedAt + offset
          )
        const agent = next.agents.find((card) => card.id === call.id)
        // A call the view gives no card (a read, a poll) has no figures.
        if (!agent) continue
        const figures = {
          lastActiveAt: Math.max(agent.lastActiveAt, call.lastActiveAt + offset),
          toolCount: Math.max(agent.toolCount, call.toolCount),
          // The host's word, newer than the call: the model its first answer
          // named wins over the alias the call asked.
          contextUsed: call.contextUsed ?? agent.contextUsed,
          model: call.model ?? agent.model
        }
        if (
          figures.lastActiveAt === agent.lastActiveAt &&
          figures.toolCount === agent.toolCount &&
          figures.contextUsed === agent.contextUsed &&
          figures.model === agent.model
        )
          continue
        next = {
          ...next,
          // Kept in the activity too: the next step counts on from it.
          activity: { ...next.activity, [call.id]: { ...next.activity[call.id], ...figures } },
          agents: next.agents.map((card) => (card.id === call.id ? { ...card, ...figures } : card))
        }
      }
      return next.agents.length === status.agents.length &&
        next.agents.every((agent, i) => agent === status.agents[i])
        ? status
        : next
    }
    case 'context_usage':
      if (event.parent)
        return noteActivity(status, event.parent, { contextUsed: event.used, lastActiveAt: now })
      return {
        ...status,
        contextUsed: event.used,
        contextWindow: event.window ?? status.contextWindow
      }
    case 'goal':
      return { ...status, goal: event.goal }
    case 'subagent_model':
      return noteActivity(status, event.parent, { model: event.model })
    case 'state_change':
      // Nothing the turn waited on outlives it; background agents stay listed
      // by their own event.
      if (event.state === 'done')
        return { ...status, agents: status.agents.filter((agent) => agent.background) }
      return event.state === 'ended' ? { ...status, agents: [] } : status
    case 'turn_interrupted':
      return { ...status, agents: status.agents.filter((agent) => agent.background) }
    default:
      return status
  }
}

/** The work the status line shows: every subagent, and a command only as
 *  background work (asked for the background, or listed by the provider once
 *  it outlived its call). A command the turn waits on is still followed, so a
 *  promotion keeps the text and the start its call gave it, but it shows in
 *  the transcript alone. */
export function shownWork(agents: SubAgent[]): SubAgent[] {
  return agents.filter(
    (agent) => agent.kind !== 'shell' || agent.background || agent.requestedBackground
  )
}

/** The count of the work running now, in the Terminal view's own words:
 *  the subagents and the commands counted apart, each by its own word
 *  ("3 agents · 4 commands"), since a command left running is no agent;
 *  empty when nothing runs. The Terminal view's status line said it until
 *  6 November 2026, when the work cards took over; Folio's work dock says
 *  it at the head of its card and in its pill's label. */
export function runningLabel(work: SubAgent[], separator = ' · '): string {
  const agents = work.filter((item) => item.kind === 'agent').length
  const commands = work.filter((item) => item.kind === 'shell').length
  return [
    agents > 0 ? `${agents} agent${agents === 1 ? '' : 's'}` : '',
    commands > 0 ? `${commands} command${commands === 1 ? '' : 's'}` : ''
  ]
    .filter(Boolean)
    .join(separator)
}

/** "12k", "1M": the status line's own compact count. */
export function compactTokens(value: number): string {
  if (value >= 1_000_000) return `${+(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`
  return String(value)
}

/** What the reader's relaunch says to the conversation: which agent was
 *  stopped and on which model to launch it again. Sent as the reader's own
 *  message, so the transcript shows what was asked. */
export const relaunchRequest = (agent: SubAgent, alias: string): string =>
  `I stopped the subagent “${agent.description || agent.type}” (${agent.type}) to run it on ${claudeModelName(alias) ?? alias}. ` +
  `Launch it again with the Agent tool: same subagent_type, same prompt, model "${alias}". Nothing else changes.`
