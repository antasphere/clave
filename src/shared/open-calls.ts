import type { SessionEvent } from './session-model'

/**
 * The calls a conversation's own turn is still waiting on (PRDCT-5397): a tool
 * call of the main thread with no result yet. A subagent's own calls are its
 * activity, never the turn's work; a call answered at once because it runs in
 * the background ("running in background") leaves here at once, the provider's
 * background list taking it over. The host keeps them as the stream goes
 * (`SessionManager`) and tells them whole to a view that subscribes
 * (`open_calls`), so a view whose connection dropped while a subagent ended,
 * or that opens while one runs, draws the work the turn waits on as it is,
 * however long the turn ran meanwhile. One rule, read by the host only: a view
 * builds its cards from the calls it is told (`terminal-status.ts`).
 */
export interface OpenCall {
  id: string
  name: string
  input: unknown
  /** When the call was made, on the host's clock. */
  startedAt: number
  /** When its subagent last showed a sign of work (a call of its own, a
   *  reading of its context); the call's own time until then. */
  lastActiveAt: number
  /** How many calls its subagent has made. */
  toolCount: number
  /** Tokens in its subagent's own context after its last call. */
  contextUsed: number | null
  /** The model its subagent's first answer named. */
  model: string | null
}

/** A turn waits on a handful of calls at once; past this many the oldest go. */
export const OPEN_CALLS_MAX = 64

const touch = (
  calls: readonly OpenCall[],
  id: string,
  patch: (call: OpenCall) => OpenCall
): readonly OpenCall[] =>
  calls.some((call) => call.id === id)
    ? calls.map((call) => (call.id === id ? patch(call) : call))
    : calls

/** The calls after one event of the stream, `now` the host's clock. The same
 *  array when the event changes nothing. */
export function reduceOpenCalls(
  calls: readonly OpenCall[],
  event: SessionEvent,
  now: number
): readonly OpenCall[] {
  switch (event.type) {
    case 'tool_call':
      if (event.parent)
        return touch(calls, event.parent, (call) => ({
          ...call,
          lastActiveAt: now,
          toolCount: call.toolCount + 1
        }))
      if (calls.some((call) => call.id === event.id)) return calls
      return [
        ...calls,
        {
          id: event.id,
          name: event.name,
          input: event.input,
          startedAt: now,
          lastActiveAt: now,
          toolCount: 0,
          contextUsed: null,
          model: null
        }
      ].slice(-OPEN_CALLS_MAX)
    case 'tool_result':
      return calls.some((call) => call.id === event.id)
        ? calls.filter((call) => call.id !== event.id)
        : calls
    case 'context_usage':
      return event.parent
        ? touch(calls, event.parent, (call) => ({
            ...call,
            contextUsed: event.used,
            lastActiveAt: now
          }))
        : calls
    case 'subagent_model':
      return touch(calls, event.parent, (call) => ({ ...call, model: event.model }))
    case 'state_change':
      // Nothing the turn waited on outlives it, on whichever word it rests
      // (Claude's done, Codex's idle), nor the process.
      return event.state !== 'working' && event.state !== 'blocked' && calls.length ? [] : calls
    case 'turn_interrupted':
      return calls.length ? [] : calls
    default:
      return calls
  }
}
