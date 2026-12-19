import { useEffect } from 'react'
import { create } from 'zustand'
import type { BackgroundTask, SessionEvent } from '../../../shared/session-model'
import { endIsCurrent } from './session-end'

/** One event as it arrived, with the moment it did: a view that groups turns by
 *  time needs the arrival, and the transport carries none. */
export interface LoggedEvent {
  event: SessionEvent
  at: number
}
/** What the host keeps for a session while its pane is mounted. The host keeps
 *  the LOG, not a reduction of it: reducing is a view's reading of the session,
 *  and two views of one plugin may read the same events differently. A view
 *  reduces this log with its own reducer and re-renders the same entries after
 *  a switch, because the log outlives every view. */
export interface SessionLog {
  events: LoggedEvent[]
  /** Set once the subscription is acknowledged; a view waits for it before writing. */
  ready: boolean
  /** The provider's exit code, once it has exited. */
  exitCode?: number
  /** A subscription that never came up, in the words the main process used. */
  error?: string
  /** The last `background_tasks` snapshot, kept as it arrives so a reader never
   *  scans the log for it: that scan ran on every event of every session. */
  background?: BackgroundTask[]
}
const empty: SessionLog = { events: [], ready: false }
interface ConversationState {
  logs: Record<string, SessionLog>
}
export const useConversationStore = create<ConversationState>(() => ({ logs: {} }))

interface BackgroundTaskState {
  bySession: Record<string, BackgroundTask[] | undefined>
}
export const useBackgroundTasksStore = create<BackgroundTaskState>(() => ({ bySession: {} }))

function syncBackground(sessionId: string, log: SessionLog | undefined): void {
  const next =
    !log || log.exitCode !== undefined || !log.background?.length ? undefined : log.background
  const current = useBackgroundTasksStore.getState().bySession[sessionId]
  if (current === next) return
  useBackgroundTasksStore.setState((state) => {
    const bySession = { ...state.bySession }
    if (next === undefined) delete bySession[sessionId]
    else bySession[sessionId] = next
    return { bySession }
  })
}

function patch(sessionId: string, change: (log: SessionLog) => SessionLog): void {
  let updated: SessionLog | undefined
  useConversationStore.setState((state) => {
    updated = change(state.logs[sessionId] ?? empty)
    return {
      logs: { ...state.logs, [sessionId]: updated }
    }
  })
  syncBackground(sessionId, updated)
}
/** Every consumer of one session shares one subscription, released by the last
 *  of them. The preload reference-counts the main-process subscription in turn,
 *  so a view of its own beside this log never detaches either. */
const attachments = new Map<string, { refs: number; recordRefs: number; release: () => void }>()

/** Hold a session's log open, imperatively; the returned function releases this
 *  holder's claim. `useSessionLog` is the React face of exactly this. Pass
 *  `{ recordEvents: false }` when the caller only needs subscription lifetime
 *  and background task snapshots without retaining every streamed event.
 *  Note: events arriving while only `recordEvents: false` holders exist are not
 *  retroactively buffered for a later `recordEvents: true` holder. */
export function attachSessionLog(
  sessionId: string,
  options?: { recordEvents?: boolean }
): () => void {
  // The host passes an empty id for a session that has no event transport at
  // all (a PTY pane), so the hook can be called unconditionally.
  if (!sessionId) return () => {}
  const recordEvents = options?.recordEvents !== false
  attach(sessionId, recordEvents)
  let released = false
  return () => {
    if (released) return
    released = true
    detach(sessionId, recordEvents)
  }
}
function attach(sessionId: string, recordEvents: boolean): void {
  const live = attachments.get(sessionId)
  if (live) {
    live.refs += 1
    if (recordEvents) live.recordRefs += 1
    return
  }
  patch(sessionId, () => ({ ...empty, events: [] }))
  let disposed = false
  const entryRef: { refs: number; recordRefs: number; release: () => void } = {
    refs: 1,
    recordRefs: recordEvents ? 1 : 0,
    release: () => {}
  }
  const append = (event: SessionEvent): void => {
    if (entryRef.recordRefs === 0) {
      if (event.type === 'background_tasks') {
        patch(sessionId, (log) => ({ ...log, background: event.tasks }))
      }
      return
    }
    const entry: LoggedEvent = { event, at: Date.now() }
    patch(sessionId, (log) => ({
      ...log,
      events: [...log.events, entry],
      ...(event.type === 'background_tasks' ? { background: event.tasks } : {})
    }))
  }
  // An end is taken only once the record confirms it: after a move to another
  // account the old process's end can arrive after the new one is up.
  const confirmed = (then: () => void): void =>
    void endIsCurrent(sessionId)
      .then((current) => {
        if (current && !disposed) then()
      })
      .catch(console.error)
  const stopStream = window.electronAPI.onSessionStream(sessionId, (value) => {
    if (value.kind !== 'event') return
    const event = value.event
    if (event.type === 'state_change' && event.state === 'ended') confirmed(() => append(event))
    else append(event)
  })
  const stopExit = window.electronAPI.onSessionStreamExit(sessionId, (code) =>
    confirmed(() => patch(sessionId, (log) => ({ ...log, exitCode: code })))
  )
  void window.electronAPI
    .sessionsSubscribe(sessionId)
    .then(() => {
      if (disposed) return
      patch(sessionId, (log) => ({ ...log, ready: true }))
    })
    .catch((error: unknown) => {
      if (!disposed) patch(sessionId, (log) => ({ ...log, error: String(error) }))
    })
  entryRef.release = () => {
    disposed = true
    stopStream()
    stopExit()
    void window.electronAPI.sessionsUnsubscribe(sessionId)
  }
  attachments.set(sessionId, entryRef)
}
function detach(sessionId: string, recordEvents: boolean): void {
  const live = attachments.get(sessionId)
  if (!live) return
  live.refs -= 1
  if (recordEvents) live.recordRefs = Math.max(0, live.recordRefs - 1)
  if (live.refs > 0) return
  attachments.delete(sessionId)
  live.release()
  // The log is dropped with the last consumer: the pane is gone, and a session
  // reopened later is a fresh subscription that reads its past from main again.
  useConversationStore.setState((state) => {
    const logs = { ...state.logs }
    delete logs[sessionId]
    return { logs }
  })
  syncBackground(sessionId, undefined)
}
/** Hold the session's subscription and background-task snapshots open for as
 *  long as this component is mounted, without retaining or subscribing to
 *  every streamed event. */
export function useAttachSessionLog(sessionId: string): void {
  useEffect(() => attachSessionLog(sessionId, { recordEvents: false }), [sessionId])
}
/** Keep the session's log alive for as long as this component is mounted, and
 *  read it. The host mounts this for the pane's lifetime, so the log spans
 *  every view switch inside it. */
export function useSessionLog(sessionId: string): SessionLog {
  useEffect(() => attachSessionLog(sessionId), [sessionId])
  return useConversationStore((state) => state.logs[sessionId] ?? empty)
}
