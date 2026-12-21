import type { TimelinePage } from '@clave/contract/timeline'
import { SessionTimeline, type Timeline } from './timeline'
import { JournalTimeline } from './journal-timeline'
import { removeTimelineFile, sweepTimelineFiles, writeTimelineFile } from './timeline-store'
import {
  SessionSchema,
  type AgentState,
  type Session,
  type SessionEvent,
  type SessionStream,
  type SessionInput,
  type ModelOption,
  type CommandOption,
  type SessionControl,
  type HistoryItem,
  type HistoryPage,
  type BackgroundTask
} from '../../shared/session-model'
import type { SessionEvent as ContractSessionEvent } from '@clave/contract/sessions'
import { historyPageOf, pageHistory } from './history'
import { finishesTurn } from '../../shared/turn-state'
import { reduceOpenCalls, type OpenCall } from '../../shared/open-calls'
import type { SessionAdapter, SessionHandle, SpawnSpec, Unsubscribe } from './adapter'

type Listener<T> = { callback: (value: T) => void; windowKey?: string }
interface Entry {
  session: Session
  handle: SessionHandle
  adapter: SessionAdapter
  off: Unsubscribe[]
  streams: Set<Listener<SessionStream>>
  exits: Set<Listener<number>>
  exited: boolean
  ready: boolean
  /** The provider's last `background_tasks` snapshot: what still runs past the
   *  turn. Held here, not only in a pane's log, so a pane that subscribes late
   *  reads the live list and a process that goes away takes its list with it. */
  background: BackgroundTask[]
  timeline: Timeline
  /** The provider's last `session_meta`: the model it said it runs on. Held
   *  the way `background` is, so a pane that subscribes after the adapter
   *  said it (OpenCode and Pi say it once, at the handshake) still names the
   *  model. */
  meta: Extract<SessionEvent, { type: 'session_meta' }> | null
  /** The provider's last word on the reasoning effort and on the permission
   *  mode, held the way `meta` is (#423, PRDCT-5505): a view opened late on
   *  a long chat reads a page that no longer holds the words said at its
   *  start, and showed neither until the next change. */
  effort: Extract<SessionEvent, { type: 'effort' }> | null
  mode: Extract<SessionEvent, { type: 'permission_mode' }> | null
  /** The goal the session works on by itself, as the adapter last said it
   *  (PRDCT-6853), held the way the mode is: a goal is said when it changes,
   *  which a long run puts pages behind the one a late view reads. */
  goal: Extract<SessionEvent, { type: 'goal' }> | null
  /** The messages the agent has not taken yet, as the adapter last listed
   *  them (PRDCT-4566), without what it handed back: held the way
   *  `background` is, so a view that opens while one waits shows it. */
  waiting: WaitingSnapshot | null
  /** When the adapter last said it takes a waiting message, kept once its
   *  list empties: the empty list a subscriber is told says it too. */
  takes: WaitingSnapshot['takes'] | null
  /** The calls the turn is still waiting on (`shared/open-calls.ts`,
   *  PRDCT-5397), kept as the stream goes, so a subscriber is told the work
   *  the turn waits on however long ago each call was made. */
  calls: readonly OpenCall[]
}
type WaitingSnapshot = Omit<Extract<SessionEvent, { type: 'waiting_messages' }>, 'returned'>
type CurrentFrame = Extract<SessionStream, { kind: 'event' }>['event']

/** What an adoption knows beyond the record. */
export interface AdoptMeta {
  model?: string | null
}

/** Process-independent registry: closing a view never kills its provider. */
export class SessionManager {
  private adapters = new Map<string, SessionAdapter>()
  private entries = new Map<string, Entry>()
  private pending = new Set<string>()
  /** How many processes ran under each id since this host started: the run
   *  a session and its `state_change` frames carry (PRDCT-4191). Kept past
   *  `forget`, since the next spawn under the id is the next run. */
  private runs = new Map<string, number>()
  private removed = new Set<(id: string) => void>()
  private all = new Set<(id: string, stream: SessionStream) => void>()
  private added = new Set<(session: Session, meta: AdoptMeta) => void>()
  /** Where each chat's run is kept whole (PRDCT-4666); none, the bounded
   *  in-memory timeline (the unit tests, the in-process dev mode). */
  private timelineDir: string | undefined

  /** From now on, a chat (`events`) session keeps its run whole, one file
   *  per session in `directory`, read by every late reader. */
  keepTimelines(directory: string): void {
    this.timelineDir = directory
  }

  /** Closes a live session's run file and removes it: the tab is gone for good. */
  forgetTimeline(id: string): void {
    const directory = this.timelineDir
    if (directory === undefined) return
    this.entries.get(id)?.timeline.close()
    // A key that is no session id (a terminal's record name) has no file.
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return
    removeTimelineFile(directory, id)
  }

  /** Removes the run file of every chat neither in `keep` (the ids with a
   *  record) nor live here: a running session's file is never swept. */
  sweepTimelines(keep: ReadonlySet<string>): void {
    const directory = this.timelineDir
    // No record at all may be a records folder that could not be read: sweep nothing.
    if (directory === undefined || keep.size === 0) return
    sweepTimelineFiles(directory, new Set([...keep, ...this.entries.keys()]))
  }

  private timelineOf(session: Session, past: () => readonly HistoryItem[]): Timeline {
    const directory = this.timelineDir
    if (directory === undefined || session.transport !== 'events') return new SessionTimeline(past)
    return new JournalTimeline(past, () => writeTimelineFile(directory, session.id), {
      name: `the timeline file of session ${session.id}`,
      discard: () => removeTimelineFile(directory, session.id)
    })
  }

  registerAdapter(adapter: SessionAdapter): void {
    const previous = this.adapters.get(adapter.id)
    if (previous && previous !== adapter)
      throw new Error(`Adapter already registered: ${adapter.id}`)
    this.adapters.set(adapter.id, adapter)
  }

  getAdapter(id: string): SessionAdapter | undefined {
    return this.adapters.get(id)
  }

  async create(spec: SpawnSpec): Promise<Session> {
    const session = SessionSchema.parse(spec)
    if (this.entries.has(session.id) || this.pending.has(session.id))
      throw new Error(`Session already exists: ${session.id}`)
    const adapter = this.adapters.get(session.adapterId)
    if (!adapter) throw new Error(`Unknown adapter: ${session.adapterId}`)
    if (!adapter.transports.includes(session.transport))
      throw new Error(`Unsupported transport: ${session.transport}`)
    this.pending.add(session.id)
    try {
      const handle = await adapter.spawn(spec)
      try {
        return this.adopt(session, handle, adapter)
      } catch (error) {
        await adapter.kill(handle)
        throw error
      }
    } finally {
      this.pending.delete(session.id)
    }
  }

  /** Registers an already prepared handle before its deferred PTY starts. */
  adopt(
    session: Session,
    handle: SessionHandle,
    adapter: SessionAdapter,
    meta: AdoptMeta = {}
  ): Session {
    if (this.entries.has(session.id)) throw new Error(`Session already exists: ${session.id}`)
    const run = (this.runs.get(session.id) ?? 0) + 1
    this.runs.set(session.id, run)
    const parsed = SessionSchema.parse({ ...session, run })
    if (!adapter.transports.includes(parsed.transport))
      throw new Error(`Unsupported transport: ${parsed.transport}`)
    if (handle.id !== parsed.id) throw new Error('Adapter handle must match session id')
    const entry: Entry = {
      session: parsed,
      handle,
      adapter,
      off: [],
      streams: new Set(),
      exits: new Set(),
      exited: false,
      ready: false,
      background: [],
      timeline: this.timelineOf(parsed, () => adapter.history?.(handle) ?? []),
      meta: null,
      effort: null,
      mode: null,
      goal: null,
      waiting: null,
      takes: null,
      calls: []
    }
    this.entries.set(parsed.id, entry)
    try {
      this.bind(entry)
    } catch (error) {
      this.forget(parsed.id)
      throw error
    }
    for (const callback of this.added) this.notify(() => callback({ ...parsed }, meta))
    return { ...parsed }
  }

  private bind(entry: Entry): void {
    const { adapter, handle, session } = entry
    entry.off = []
    entry.off.push(
      adapter.on(handle, 'stream', (stream) => {
        if (stream.kind === 'event' && stream.event.type === 'state_change') {
          this.setState(session.id, stream.event.state)
        } else {
          if (stream.kind === 'event')
            entry.calls = reduceOpenCalls(entry.calls, stream.event, Date.now())
          if (stream.kind === 'event' && stream.event.type === 'background_tasks')
            entry.background = stream.event.tasks
          if (stream.kind === 'event' && stream.event.type === 'session_meta')
            entry.meta = stream.event
          if (stream.kind === 'event' && stream.event.type === 'effort') entry.effort = stream.event
          if (stream.kind === 'event' && stream.event.type === 'permission_mode')
            entry.mode = stream.event
          if (stream.kind === 'event' && stream.event.type === 'goal') entry.goal = stream.event
          if (stream.kind === 'event' && stream.event.type === 'waiting_messages') {
            entry.takes = stream.event.takes
            entry.waiting = stream.event.messages.length
              ? {
                  type: 'waiting_messages',
                  messages: stream.event.messages,
                  takes: stream.event.takes
                }
              : null
          }
          this.publish(entry, stream)
        }
      })
    )
    entry.off.push(adapter.on(handle, 'state', (state) => this.setState(session.id, state)))
    entry.off.push(
      adapter.on(handle, 'exit', (code) => {
        if (entry.exited) return
        entry.exited = true
        this.clearBackground(entry)
        // Nothing waits for a process that is gone: its adapter handed what
        // waited back before its end (PRDCT-4566), and no call of its turn
        // will be answered.
        entry.waiting = null
        entry.calls = []
        this.setState(session.id, 'ended')
        for (const listener of [...entry.exits]) this.notify(() => listener.callback(code))
        for (const off of entry.off) off()
        entry.off = []
      })
    )
  }

  async attach(id: string): Promise<SessionHandle> {
    const entry = this.require(id)
    const handle = await entry.adapter.attach(id)
    for (const off of entry.off) off()
    // The old process's own end is no longer heard once its listeners are
    // off, so its background list would outlive it: the new process reports
    // its own.
    this.clearBackground(entry)
    entry.waiting = null
    entry.calls = []
    entry.handle = handle
    // The new run truncates the file the previous one still holds open.
    entry.timeline.close()
    entry.timeline = this.timelineOf(
      entry.session,
      () => entry.adapter.history?.(entry.handle) ?? []
    )
    entry.exited = false
    this.bind(entry)
    return handle
  }

  ready(id: string): void {
    const entry = this.require(id)
    if (entry.ready) return
    try {
      if (entry.session.transport === 'events') entry.timeline.initialize()
      entry.adapter.ready?.(entry.handle)
      entry.ready = true
    } catch (error) {
      this.publish(entry, {
        kind: 'event',
        event: {
          type: 'error',
          message: `Session readiness failed: ${error instanceof Error ? error.message : String(error)}`,
          fatal: false
        }
      })
    }
  }

  /** Whether the session was made ready and has not ended: for an adapter
   *  that starts its provider at ready (Claude, Codex), whether that provider
   *  was started at all. Registered is not started: a restored chat sits here
   *  unready until a view opens it (issue #183). */
  started(id: string): boolean {
    const entry = this.entries.get(id)
    return entry !== undefined && entry.ready && !entry.exited
  }

  write(id: string, input: Uint8Array | SessionInput): void | Promise<void> {
    const entry = this.require(id)
    if (entry.session.transport === 'events') entry.timeline.initialize()
    return entry.adapter.write(entry.handle, input)
  }
  async models(id: string): Promise<ModelOption[]> {
    const entry = this.require(id)
    return entry.adapter.models ? entry.adapter.models(entry.handle) : []
  }
  /** What the session's adapter can take beyond text. */
  capabilities(id: string): { images: boolean } {
    const entry = this.require(id)
    if (entry.adapter.capabilities) return entry.adapter.capabilities(entry.handle)
    return { images: entry.adapter.images === true }
  }
  async commands(id: string): Promise<CommandOption[]> {
    const entry = this.require(id)
    return entry.adapter.commands ? entry.adapter.commands(entry.handle) : []
  }
  /** One control request to the session's provider, from the closed set a view may send. */
  async control(id: string, request: SessionControl): Promise<Record<string, unknown>> {
    const entry = this.require(id)
    return entry.adapter.control
      ? entry.adapter.control(entry.handle, request)
      : Promise.reject(new Error('This session does not take control requests'))
  }

  /** The page of the session's past that ends at `before` (its end when
   *  absent), about `limit` events long. A chat's is read from its timeline,
   *  so it holds what happened since the launch replay too (PRDCT-4666):
   *  whole from its run's file, or bounded in memory without a directory. */
  history(id: string, before?: number, limit?: number): HistoryPage {
    const entry = this.require(id)
    if (entry.session.transport === 'events') {
      // The past alone: the live state the timeline also holds stays out.
      return historyPageOf(
        entry.timeline.read(before === undefined ? undefined : before + 1, limit)
      )
    }
    return pageHistory(entry.adapter.history?.(entry.handle) ?? [], before, limit)
  }

  timeline(id: string, before?: number, limit?: number): TimelinePage {
    return this.require(id).timeline.read(before, limit)
  }

  resize(id: string, cols: number, rows: number): void {
    const entry = this.require(id)
    entry.adapter.resize?.(entry.handle, cols, rows)
  }

  kill(id: string): void | Promise<void> {
    const entry = this.require(id)
    return entry.adapter.kill(entry.handle)
  }

  get(id: string): Session | undefined {
    const session = this.entries.get(id)?.session
    return session && { ...session }
  }

  list(windowKey?: string): Session[] {
    return [...this.entries.values()]
      .filter(({ session }) => windowKey === undefined || session.windowKey === windowKey)
      .map(({ session }) => ({ ...session }))
  }

  update(
    id: string,
    patch: Partial<Pick<Session, 'cwd' | 'windowKey' | 'groupId' | 'title' | 'viewId'>>
  ): void {
    const entry = this.require(id)
    entry.session = SessionSchema.parse({ ...entry.session, ...patch })
  }

  /** The view the session is read in. The shape is checked here
   *  (`<pluginId>/<viewId>`, both halves non-empty); whether a plugin still
   *  offers it is the renderer's resolution, which falls back rather than
   *  failing, so disabling a plugin never strands a session on a dead view.
   *  null clears the choice and hands the session back to that fallback. */
  setView(id: string, viewId: string | null): Session {
    const entry = this.require(id)
    if (viewId !== null) {
      const parts = viewId.split('/')
      if (parts.length !== 2 || parts.some((part) => part.length === 0))
        throw new Error(`Invalid view id: ${viewId}`)
    }
    // Clearing drops the key rather than leaving it undefined: the record
    // crosses IPC and a JSON round trip, where an absent field and an undefined
    // one stop being the same thing.
    const next: Record<string, unknown> = { ...entry.session }
    delete next.viewId
    if (viewId !== null) next.viewId = viewId
    entry.session = SessionSchema.parse(next)
    return { ...entry.session }
  }

  setState(id: string, state: AgentState): void {
    const entry = this.entries.get(id)
    if (!entry || entry.session.state === state || (entry.exited && state !== 'ended')) return
    // A turn come to rest is stamped on the session, by the rule the sidebar
    // marks a tab unread by: a client that was away while the whole turn ran
    // sees the stamp move in the list it reads at its reconnect (PRDCT-5397).
    if (finishesTurn(entry.session.state, state)) entry.session.turnEndedAt = Date.now()
    // The calls the turn waited on go with it (`shared/open-calls.ts`).
    entry.calls = reduceOpenCalls(entry.calls, { type: 'state_change', state }, Date.now())
    entry.session.state = state
    this.publish(entry, { kind: 'event', event: this.stateFrame(entry) })
  }

  /** The session's current state as a frame, stamped with its run: what a
   *  late subscriber is told, and what `setState` publishes. */
  private stateFrame(entry: Entry): Extract<SessionStream, { kind: 'event' }>['event'] {
    return {
      type: 'state_change',
      state: entry.session.state,
      ...(entry.session.run !== undefined ? { run: entry.session.run } : {})
    }
  }

  /** The session's current state and run, as a `state_change` frame, for a
   *  consumer that binds late (the server's host at bind and at resume):
   *  undefined for an unknown session. */
  currentState(id: string): Extract<SessionStream, { kind: 'event' }>['event'] | undefined {
    const entry = this.entries.get(id)
    return entry && this.stateFrame(entry)
  }

  subscribe(
    id: string,
    callback: (stream: SessionStream) => void,
    windowKey?: string
  ): Unsubscribe {
    const entry = this.require(id)
    const listener = { callback, windowKey }
    entry.streams.add(listener)
    return () => {
      entry.streams.delete(listener)
    }
  }

  subscribeExit(id: string, callback: (code: number) => void, windowKey?: string): Unsubscribe {
    const entry = this.require(id)
    const listener = { callback, windowKey }
    entry.exits.add(listener)
    return () => {
      entry.exits.delete(listener)
    }
  }

  /** Publish an event the HOST raised into a session's stream, as if the
   *  adapter had: a request an agent tool put to the person
   *  (`request-aware-host.ts`, PRDCT-4157) reaches every view of the session
   *  the way a native question does. A state change goes through `setState`,
   *  never here. */
  publishHostEvent(id: string, event: ContractSessionEvent): void {
    if (event.type === 'state_change')
      throw new Error('A state change is set with setState, not published')
    // The contract's event and the renderer's model are the same shape, held
    // together by packages/contract/src/sessions.test.ts.
    this.publish(this.require(id), { kind: 'event', event: event as SessionEvent })
  }

  subscribeAll(callback: (id: string, stream: SessionStream) => void): Unsubscribe {
    this.all.add(callback)
    return () => {
      this.all.delete(callback)
    }
  }

  /** Every adoption, whichever transport: the activity recorder's open row.
   *  `meta` carries what the record itself does not (the model asked for). */
  subscribeAdded(callback: (session: Session, meta: AdoptMeta) => void): Unsubscribe {
    this.added.add(callback)
    return () => {
      this.added.delete(callback)
    }
  }

  subscribeRemoved(callback: (id: string) => void): Unsubscribe {
    this.removed.add(callback)
    return () => {
      this.removed.delete(callback)
    }
  }

  detachWindow(windowKey: string): void {
    for (const entry of this.entries.values()) {
      for (const listener of entry.streams)
        if (listener.windowKey === windowKey) entry.streams.delete(listener)
      for (const listener of entry.exits)
        if (listener.windowKey === windowKey) entry.exits.delete(listener)
    }
  }

  /** Release the registry entry after the caller has killed or transferred it. */
  forget(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    for (const off of entry.off) off()
    entry.streams.clear()
    entry.exits.clear()
    // The run's file stays: a stopped tab is read from it.
    entry.timeline.close()
    this.entries.delete(id)
    for (const callback of this.removed) this.notify(() => callback(id))
  }

  private notify(callback: () => void): void {
    try {
      callback()
    } catch (error) {
      console.error('Session consumer failed:', error)
    }
  }

  /** What the session still runs in the background, as its provider last said. */
  background(id: string): BackgroundTask[] {
    return [...(this.entries.get(id)?.background ?? [])]
  }

  /** The provider's last word on the model, for a pane that subscribes after
   *  it was said; null until the provider has said one. */
  meta(id: string): Extract<SessionEvent, { type: 'session_meta' }> | null {
    const meta = this.entries.get(id)?.meta
    return meta ? { ...meta } : null
  }

  /** The messages the agent has not taken yet, for a view that subscribes
   *  while one waits (PRDCT-4566); null when none does. */
  waiting(id: string): WaitingSnapshot | null {
    const waiting = this.entries.get(id)?.waiting
    return waiting ? { ...waiting, messages: [...waiting.messages] } : null
  }

  /**
   * What the session holds now, as the frames a view that subscribes is told
   * before any of the session's own: what still runs in the background, the
   * model, the effort and the permission mode once the provider has said
   * each (PRDCT-5505), the messages still waiting for the agent, and the
   * calls the turn is still waiting on. A view keeps each as a snapshot that replaces the last, so
   * each is told whole and the empty ones too: a view subscribing again after
   * its connection dropped must learn that what it last saw has ended, and
   * an empty list told is the only word that says so (PRDCT-5396, a
   * background agent's card « quiet » for an hour; PRDCT-5397, a message the
   * agent took still shown as waiting). The model, the effort and the mode are
   * told only once said: until then the view has none to replace. The session's state is
   * the server-owned host's word at the same moment (`server-owned-host.ts`),
   * the questions still open the request-aware host's. Empty for a session
   * this manager does not hold.
   */
  current(id: string): CurrentFrame[] {
    const entry = this.entries.get(id)
    if (!entry) return []
    const waiting = entry.waiting
    return [
      { type: 'background_tasks', tasks: [...entry.background] },
      ...(entry.meta ? [{ ...entry.meta }] : []),
      ...(entry.effort ? [{ ...entry.effort }] : []),
      ...(entry.mode
        ? [{ ...entry.mode, modes: entry.mode.modes.map((option) => ({ ...option })) }]
        : []),
      ...(entry.goal
        ? [{ ...entry.goal, goal: entry.goal.goal ? { ...entry.goal.goal } : null }]
        : []),
      {
        type: 'waiting_messages',
        messages: waiting ? [...waiting.messages] : [],
        // A list never made is told empty all the same, on the word an
        // adapter that never said one would have to say: after the turn.
        takes: waiting?.takes ?? entry.takes ?? 'turn'
      },
      { type: 'open_calls', now: Date.now(), calls: entry.calls.map((call) => ({ ...call })) }
    ]
  }

  private clearBackground(entry: Entry): void {
    if (!entry.background.length) return
    entry.background = []
    this.publish(entry, { kind: 'event', event: { type: 'background_tasks', tasks: [] } })
  }

  private publish(entry: Entry, stream: SessionStream): void {
    const deliver = (value: SessionStream): void => {
      for (const listener of [...entry.streams]) this.notify(() => listener.callback(value))
      for (const callback of [...this.all]) this.notify(() => callback(entry.session.id, value))
    }
    if (stream.kind === 'event' && stream.event.type !== 'provider_event')
      entry.timeline.capture(stream.event, (position) => deliver({ ...stream, position }))
    else deliver(stream)
  }

  private require(id: string): Entry {
    const entry = this.entries.get(id)
    if (!entry) throw new Error(`Unknown session: ${id}`)
    return entry
  }
}

export const sessionManager = new SessionManager()
