import type { HandoverLaunch, HandoverPlan } from '@clave/contract/handover-rules'
import { withNested, type NestRecord } from '@clave/contract/nest-rules'
import type { LauncherFamily } from './agent-launch'
import { runtimeChoices, type RuntimeRecord } from './runtime-choices'

/**
 * What a handover (PRDCT-5678) asks for and answers, the same way on every
 * road: the Mac's served tools (`src/main/mcp/served-session-tools.ts`,
 * `served-work-tools.ts`), a Clave server's own (`standalone-mcp.ts`) and the
 * window's (`mcp-dispatcher.ts`). Each road keeps its own reach check, its own
 * calls to `PreviewHandOver` and `HandOverSession` and its own layout; this
 * file holds the words every road shows an agent (`clave_open_session`'s
 * `handover`, `clave_hand_over`, `clave_set_work`), the refusals of the open
 * call, the arguments a successor inherits from the tab it takes over from,
 * and the answer. A bad argument is an error in words, before any call.
 */

export const HANDOVER_ARG_DESCRIPTION =
  'Open the new tab as the successor of a tab ("hand over", "open my successor", "continue in a fresh tab"): "mine" for your own tab, or a tab\'s session id. The new tab takes that tab\'s name and its place in the sidebar; that tab and the earlier sessions folded under it are nested under the new one and renamed (k/N) <name>; "parent" from the new tab reaches the tab the old one answered, and the tabs the old one opened answer the new one. For a tab that holds a role in a wave or a lane, the role is handed over instead, offered and accepted in this one call: the new tab holds the role, the old one is renamed (k/N) <name>, nothing is nested. Folder, harness, model, launch profile, permission flags and writing style default to that tab\'s when you omit them; the connection never does. Not with attachToParent: true, groupId, workspace or resume. The answer\'s handover says what was renamed, nested and re-parented.'

export const HAND_OVER_DESCRIPTION =
  'Hand a tab\'s role over to a successor tab that exists ("hand over to that tab", "make it my successor"), or take over a role handed to you. A tab that works on no wave or lane hands over at once: pass to: the successor\'s session id, and it takes the tab\'s name and its place in the sidebar, the tab and its earlier sessions nested under it as (k/N) <name>, "parent" re-pointed both ways. To open the successor and hand over in one call, use clave_open_session with handover instead. A tab that holds a role in a wave or lane offers it: the successor shows as taking over and the holder keeps the role until the successor passes accept: true; cancel: true withdraws the offer. sessionId names the tab that hands over, accepts or cancels ("mine", the default, or any tab\'s session id).'

/** `clave_hand_over`'s `to`, one wording on every road: « mine » is the
 *  caller's own tab, as for `sessionId` (a successor that makes sure of the
 *  fold itself names its predecessor and itself). */
export const HAND_OVER_TO_DESCRIPTION =
  'The successor\'s session id, or "mine" when you are the successor'

export const SET_WORK_DESCRIPTION =
  'Say which wave or lane a tab works on and its role, so the sidebar shows one stable entry per lane with its current lead, its verifier and its history, instead of one row per session. Use it when you coordinate a wave or lead a lane: for yourself ("mine", the default) or for any other tab you can reach. A unit is a stable key you choose (a workstream stem, a run and lane id) with a short label; a lane may name its wave. Roles: coordinator (holds a wave), lead (holds a lane), verifier, worker. A role someone else holds is refused unless replace is true; to pass your own role to a successor use clave_hand_over. action "complete" marks your assignment done, "leave" removes it. clave_list shows every tab\'s assignment as work.'

/** What a window is answered when it asks for a handover before main has
 *  named the server to it, as a nesting is (`NEST_SERVER_NOT_NAMED`): the
 *  command is the server's alone. Not a refusal: the call can be made again. */
export const HANDOVER_SERVER_NOT_NAMED = 'Clave server is not available'

/** A handover between a tab of this Mac and a tab of a connected server, or
 *  of two servers: each machine keeps its own records, so it is refused
 *  before any server is asked. */
export const HANDOVER_DIFFERENT_MACHINES =
  'The two tabs are on different machines: a tab hands over to a tab of its own machine'

/** A server's own tools, when a handover names an id none of its tabs has
 *  (PRDCT-5678): most often a tab of another machine, which a server cannot
 *  see, so the answer says the rule rather than only « unknown ». */
export const HANDOVER_TAB_NOT_ON_SERVER = (id: string): string =>
  `No tab of this server has the id "${id}": a tab hands over to a tab of its own machine`

/** What a tab the server no longer knows is answered with. */
export const HANDOVER_TAB_GONE = 'That tab is gone'

/** A connected Clave server older than the handover: it does not know the
 *  command, and says so in words rather than as a transport error. */
export const HANDOVER_SERVER_TOO_OLD = 'That Clave server cannot hand a tab over yet: update it'
/** The window's road, when the tab's server is too old to say the launch it
 *  read off the record (PRDCT-5678): the successor took this window's copy. */
export const HANDOVER_LAUNCH_UNREAD =
  'That Clave server does not say what the tab was running on: the successor started on the launch this window knows, and its permission mode and effort could not be read from that server. Update it'

/**
 * A handover the server ANSWERED with a no (the rule's refusal, a tab that is
 * gone), as opposed to one it never answered. It crosses the context bridge
 * as a nesting's does (`nest-tools.ts`): an Error keeps its message alone, so
 * the sentence travels in the message, marked; nothing is read off the
 * sentence's own words.
 */
export const HANDOVER_REFUSAL_MARK = '[handover refused] '
export const handoverRefusalMessage = (sentence: string): string => HANDOVER_REFUSAL_MARK + sentence
/** The server's sentence when `message` is a marked refusal, else null. */
export function handoverRefusalIn(message: string): string | null {
  return message.startsWith(HANDOVER_REFUSAL_MARK)
    ? message.slice(HANDOVER_REFUSAL_MARK.length)
    : null
}

/** The refusal as the renderer throws and catches it, once unmarked. */
export class HandoverRefused extends Error {
  override readonly name = 'HandoverRefused'
}

/** The error a tagged answer of the server becomes on its way to a window:
 *  the rule's refusal, a tab that is gone and a server older than the
 *  handover (the client's `HandoverMissing`) marked with their sentence,
 *  anything else as it came (a server that cannot is not a no). */
export function handoverAnswerError(error: unknown): unknown {
  const tagged = error as { _tag?: unknown; message?: unknown } | null
  if (!tagged || typeof tagged !== 'object') return error
  if (tagged._tag === 'HandoverRefused' && typeof tagged.message === 'string')
    return new Error(handoverRefusalMessage(tagged.message))
  if (tagged._tag === 'SessionNotFound') return new Error(handoverRefusalMessage(HANDOVER_TAB_GONE))
  if (tagged._tag === 'HandoverMissing')
    return new Error(handoverRefusalMessage(HANDOVER_SERVER_TOO_OLD))
  return error
}

/** The refusals of an open that names a `handover`, in the order they are
 *  checked: each argument the successor's place or its new conversation
 *  rules out. */
export const HANDOVER_WITH_ATTACH =
  'handover and attachToParent: true do not go together: a successor is never nested under the tab it takes over from'
export const HANDOVER_WITH_GROUP =
  'handover and groupId do not go together: the successor takes the place of the tab it takes over from'
export const HANDOVER_WITH_RESUME =
  'handover and resume do not go together: a successor starts a new conversation'
export const HANDOVER_WITH_WORKSPACE =
  'handover and workspace do not go together: the successor starts in the workspace of the tab it takes over from'

/** Why an open with `handover` cannot be made with the other arguments it
 *  carries, or null when it can. */
export function handoverOpenRefusal(args: {
  attachToParent?: boolean | undefined
  groupId?: string | undefined
  resume?: string | undefined
  /** Any value the call names: a successor's workspace is never the call's. */
  workspace?: unknown
}): string | null {
  if (args.attachToParent === true) return HANDOVER_WITH_ATTACH
  if (args.groupId !== undefined) return HANDOVER_WITH_GROUP
  if (args.resume !== undefined) return HANDOVER_WITH_RESUME
  if (args.workspace !== undefined) return HANDOVER_WITH_WORKSPACE
  return null
}

/** The predecessor's launch, as its record says it: the contract's
 *  `HandoverLaunch`, which `PreviewHandOver` carries. */
export type HandoverSource = HandoverLaunch

/**
 * The predecessor's launch read off its record, `mode` the record's: the
 * model, the permission flags and the effort it was RUNNING on
 * (`runtimeChoices`, what a Resume brings back), its launch profile and its
 * writing style. A session with no record gives its folder. Read once, by
 * the host that keeps the record (`handoverLaunch`, PRDCT-5678), and handed
 * to every road in `PreviewHandOver`'s answer.
 */
export function handoverSource(
  record: RuntimeRecord & {
    readonly cwd: string
    readonly launchProfileId?: string | undefined
    readonly writingStyle?: string | undefined
  },
  mode: string
): HandoverSource {
  const runtime = runtimeChoices(record)
  return {
    cwd: record.cwd,
    mode,
    ...(runtime.model !== undefined ? { model: runtime.model } : {}),
    ...(record.launchProfileId ? { profile: record.launchProfileId } : {}),
    dangerous: runtime.dangerousMode,
    ...(runtime.permissionMode !== undefined ? { permissionMode: runtime.permissionMode } : {}),
    // Launched with the skip flag, left for this mode: the way back stays
    // open, as a Resume keeps it.
    ...(runtime.allowDangerous ? { allowDangerous: true } : {}),
    ...(runtime.effort !== undefined ? { effort: runtime.effort } : {}),
    ...(record.writingStyle ? { style: record.writingStyle } : {})
  }
}

/** The arguments of `clave_open_session` a successor inherits. */
export interface InheritableOpenArgs {
  cwd?: string | undefined
  mode?: string | undefined
  model?: string | undefined
  profile?: string | undefined
  chat?: boolean | undefined
  dangerous?: boolean | undefined
  permissionMode?: string | undefined
  /** Never an argument of the tool: a successor's alone, with its mode. */
  allowDangerous?: boolean | undefined
  effort?: string | undefined
  style?: string | undefined
}

/** A mode as the open reads it: the agents' view of Claude is Claude, and
 *  the old name of Antigravity is Antigravity. */
const openMode = (mode: string): string =>
  mode === 'claude-agents' ? 'claude' : mode === 'gemini' ? 'antigravity' : mode

/**
 * The arguments an open with `handover` runs on: the call's own, each one it
 * omits taken from the predecessor's record. The folder, the harness and the
 * writing style always (a terminal takes no style). The model, the skip flag,
 * the permission mode and the effort only when the harness is the
 * predecessor's own, since they are that harness's values. The skip flag,
 * the permission mode and the way back to the skip mode go together, as a
 * Resume brings them back, and only when the call names neither a mode nor
 * the skip flag: a call that names one chose the mode itself. The launch
 * profile only when the call names neither a profile nor `chat` and the
 * profile is of that harness (`profileFamily`), the rule a remembered
 * conversation follows on a Clave server. The connection never: a successor
 * opens where the pool says, the predecessor's connection being the one it
 * ran out on.
 */
export function inheritedOpenArgs<T extends InheritableOpenArgs>(
  args: T,
  from: HandoverSource,
  profileFamily: (id: string) => LauncherFamily | undefined
): T {
  const own = openMode(from.mode)
  const mode = args.mode !== undefined ? args.mode : own
  const same = openMode(mode) === own
  const agent = own !== 'terminal'
  const next: T = { ...args, cwd: args.cwd ?? from.cwd, mode }
  if (args.style === undefined && openMode(mode) !== 'terminal' && from.style !== undefined)
    next.style = from.style
  if (!same || !agent) return next
  if (args.model === undefined && from.model !== undefined) next.model = from.model
  if (args.dangerous === undefined && args.permissionMode === undefined) {
    if (from.dangerous !== undefined) next.dangerous = from.dangerous
    if (from.permissionMode !== undefined) next.permissionMode = from.permissionMode
    if (from.allowDangerous) next.allowDangerous = true
  }
  if (args.effort === undefined && from.effort !== undefined) next.effort = from.effort
  if (
    args.profile === undefined &&
    args.chat === undefined &&
    from.profile !== undefined &&
    profileFamily(from.profile) === own
  )
    next.profile = from.profile
  return next
}

/** The open's (and `clave_hand_over`'s) answer about the handover: who was
 *  taken over from, the name the successor holds, what was renamed and
 *  nested, and the tab "parent" reaches from the successor now. */
export function handoverAnswer(
  plan: Pick<HandoverPlan, 'from' | 'name' | 'kind' | 'changed' | 'renamed' | 'nested'>,
  parentId: string | null
): {
  from: string
  name: string
  kind: 'fold' | 'role'
  changed: boolean
  renamed: { sessionId: string; name: string }[]
  nested: string[]
  parentId: string | null
} {
  return {
    from: plan.from,
    name: plan.name,
    kind: plan.kind,
    changed: plan.changed,
    renamed: plan.renamed.map((r) => ({ sessionId: r.id, name: r.name })),
    nested: plan.nested.map((n) => n.id),
    parentId
  }
}

/**
 * What moves when a successor is placed against the tab it takes over from,
 * on every road: the successor with the tabs nested under it, as an attach
 * places a tab (a successor that existed before may have helpers of its own,
 * whose rows must not stay behind), never a row the fold then places after
 * it, and never `from` nor the rows nested under it: they are what the move
 * is made against, and a fold already made names no rows to leave out while
 * `from` sits under `to` (PRDCT-5678). `all` is the rows of the layout the
 * move is made in, linked as the records say, before or after the handover
 * alike.
 */
export function successorRows(
  all: ReadonlyArray<NestRecord>,
  to: string,
  from: string,
  fold: ReadonlyArray<string>
): string[] {
  const folded = new Set(withNested(all, [from, ...fold]))
  return withNested(all, [to]).filter((id) => id === to || !folded.has(id))
}

/**
 * The tab "parent" reaches from a tab, the same rule on every road
 * (PRDCT-5678). For a tab whose record this host keeps, the record is the
 * only word: its opener, else the tab it is nested under, else nobody. A
 * handover re-points the record by every road and in every server mode, and
 * the record is read fresh at each call, so nothing has to hear an event. The
 * memory of the opens (`remembered`) speaks only for a tab this host keeps no
 * record of: a tab of another machine, or one whose record is not written yet.
 */
export function answeredBy(
  record:
    | { openedBy?: string | null | undefined; spawnedBy?: string | null | undefined }
    | null
    | undefined,
  remembered: string | null | undefined
): string | null {
  if (record) return record.openedBy ?? record.spawnedBy ?? null
  return remembered ?? null
}

/** The warning an open with `handover` carries when the tab started and the
 *  handover then failed, in one wording on every road. */
export function handoverNotMade(err: unknown): string {
  return `The tab is open but the handover was not made: ${err instanceof Error ? err.message : String(err)}. Make it with clave_hand_over.`
}
