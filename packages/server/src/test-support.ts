/**
 * What the server tests stand on: a session host the test drives by hand,
 * and a WebSocket peer that hands frames back one at a time. Test-only; the
 * tests import it, nothing else does.
 */
import { WebSocket } from 'ws'
import {
  type AccountOverride,
  type CommandOption,
  type SessionControl,
  type DraftHandling,
  type HistoryPage,
  type ModelOption,
  type ReleaseOutcome,
  type RestartedSession,
  type Session,
  type SessionInfo,
  type SessionPage,
  type SessionRecordFields,
  type SessionRecord,
  type SessionScreen,
  SessionScreenUnavailable,
  type SessionStream,
  type SessionWrite
} from '@clave/contract/sessions'
import {
  applyWorkChange,
  type WorkAssignment,
  type WorkChange,
  takeoverOf,
  takeoverRenames,
  type WorkChangeResult
} from '@clave/contract/work-rules'
import { applyNest, type NestResult } from '@clave/contract/nest-rules'
import {
  chainRenames,
  handoverOpeners,
  handoverPlan,
  handoverPreview,
  type HandoverPlan,
  type HandoverLaunch,
  type HandoverPreview,
  type HandoverRecord
} from '@clave/contract/handover-rules'
import {
  type ServerFrame,
  decodeServerFrame,
  encodeClientFrame,
  type ClientFrame
} from '@clave/contract/push'
import { Either } from 'effect'
import type { RenameOutcome, SessionHostService, StartInput, Unsubscribe } from './ports'

export const aSession = (id: string, windowKey = 'w1'): Session => ({
  id,
  provider: 'echo',
  transport: 'events',
  cwd: '/work',
  windowKey,
  state: 'idle',
  createdAt: 1,
  adapterId: 'echo',
  title: id
})

/** A plain record of a session, for the tests of the records' road. */
export const aRecord = (id: string, windowKey?: string): SessionRecord => ({
  id,
  cwd: '/work',
  folderName: 'work',
  claudeMode: false,
  antigravityMode: false,
  codexMode: false,
  piMode: false,
  opencodeMode: false,
  claudeAgentsMode: false,
  dangerousMode: false,
  ...(windowKey !== undefined && windowKey !== '' && { windowKey })
})

/** A host whose sessions the test emits into and exits by hand. Every
 *  call is recorded; a start mints a record under the cwd's last segment. */
export class FakeSource implements SessionHostService {
  readonly sessions = new Map<string, Session>()
  readonly streams = new Map<string, Set<(stream: SessionStream) => void>>()
  readonly exits = new Map<string, Set<(code: number) => void>>()
  readonly writes: Array<{ id: string; input: unknown }> = []
  readonly starts: StartInput[] = []
  readonly stops: string[] = []
  readonly views: Array<{ id: string; viewId: string | null }> = []
  readonly resizes: Array<{ id: string; cols: number; rows: number }> = []
  readonly controls: Array<{ id: string; request: SessionControl }> = []
  /** What `models`, `commands`, `control` and `history` answer. */
  modelsOf: ModelOption[] = [{ id: 'm1', label: 'Model one' }]
  commandsOf: CommandOption[] = [{ name: 'help', insert: '/help ' }]
  historyOf: HistoryPage = { items: [], before: null }
  controlOf: Record<string, unknown> = { mcpServers: [] }
  /** Set to make the next write or start refuse. */
  refuse: Error | null = null

  constructor(...sessions: Session[]) {
    for (const session of sessions) this.sessions.set(session.id, session)
  }
  list = (windowKey?: string): Session[] =>
    [...this.sessions.values()].filter((s) => windowKey === undefined || s.windowKey === windowKey)
  get = (id: string): Session | undefined => this.sessions.get(id)
  subscribe = (id: string, listener: (stream: SessionStream) => void): Unsubscribe => {
    if (!this.sessions.has(id)) throw new Error(`Unknown session: ${id}`)
    const set = this.streams.get(id) ?? new Set()
    set.add(listener)
    this.streams.set(id, set)
    return () => {
      set.delete(listener)
    }
  }
  subscribeExit = (id: string, listener: (code: number) => void): Unsubscribe => {
    if (!this.sessions.has(id)) throw new Error(`Unknown session: ${id}`)
    const set = this.exits.get(id) ?? new Set()
    set.add(listener)
    this.exits.set(id, set)
    return () => {
      set.delete(listener)
    }
  }
  write = async (id: string, input: SessionWrite): Promise<void> => {
    if (!this.sessions.has(id)) throw new Error(`Unknown session: ${id}`)
    if (this.refuse) throw this.refuse
    this.writes.push({ id, input })
  }
  start = async (input: StartInput): Promise<SessionInfo> => {
    if (this.refuse) throw this.refuse
    this.starts.push(input)
    const id = `started-${this.starts.length}`
    const folderName = input.cwd.split('/').pop() || input.cwd
    this.sessions.set(id, {
      ...aSession(id, input.windowKey ?? ''),
      cwd: input.cwd,
      title: folderName
    })
    return { id, cwd: input.cwd, folderName, alive: true, claudeSessionId: null, piSessionId: null }
  }
  stop = async (id: string): Promise<void> => {
    this.stops.push(id)
    this.sessions.delete(id)
  }
  resize = (id: string, cols: number, rows: number): void => {
    if (!this.sessions.has(id)) throw new Error(`Unknown session: ${id}`)
    if (this.refuse) throw this.refuse
    this.resizes.push({ id, cols, rows })
  }
  setView = (id: string, viewId: string | null): Session => {
    const session = this.sessions.get(id)
    if (!session) throw new Error(`Unknown session: ${id}`)
    if (viewId !== null && viewId.split('/').length !== 2)
      throw new Error(`Invalid view id: ${viewId}`)
    this.views.push({ id, viewId })
    const next = viewId === null ? { ...session, viewId: undefined } : { ...session, viewId }
    if (viewId === null) delete (next as { viewId?: string }).viewId
    this.sessions.set(id, next)
    return next
  }
  models = async (id: string): Promise<ModelOption[]> => {
    if (!this.sessions.has(id)) throw new Error(`Unknown session: ${id}`)
    return this.modelsOf
  }
  commands = async (id: string): Promise<CommandOption[]> => {
    if (!this.sessions.has(id)) throw new Error(`Unknown session: ${id}`)
    return this.commandsOf
  }
  control = async (id: string, request: SessionControl): Promise<Record<string, unknown>> => {
    if (!this.sessions.has(id)) throw new Error(`Unknown session: ${id}`)
    this.controls.push({ id, request })
    if (this.refuse) throw this.refuse
    return this.controlOf
  }
  capabilities = (id: string): { images: boolean } => {
    if (!this.sessions.has(id)) throw new Error(`Unknown session: ${id}`)
    return { images: true }
  }
  history = (id: string, before?: number, limit?: number): HistoryPage => {
    if (!this.sessions.has(id)) throw new Error(`Unknown session: ${id}`)
    this.historyAsked.push({ id, before, limit })
    return this.historyOf
  }
  readonly historyAsked: Array<{ id: string; before?: number; limit?: number }> = []
  // ── Wave 4, lane C: the records, kept by hand ──
  /** The adoptable records this host would list; a test seeds them. */
  readonly records: SessionRecord[] = []
  readonly discards: string[] = []
  readonly releases: Array<{ ids: ReadonlyArray<string>; fallbackWindowKey?: string }> = []
  /** Which of the live sessions are tmux-backed (released on a move). */
  readonly tmuxBacked = new Set<string>()
  listAdoptableRecords = (ids?: ReadonlyArray<string>): SessionRecord[] => {
    if (ids === undefined) return [...this.records]
    const wanted = new Set(ids)
    const found = this.records.filter((r) => wanted.has(r.id))
    for (const id of wanted) {
      if (found.some((r) => r.id === id)) continue
      const session = this.sessions.get(id)
      if (session) found.push({ ...aRecord(id, session.windowKey), live: true, running: true })
    }
    return found
  }
  discardRecord = (key: string): void => {
    this.discards.push(key)
    const at = this.records.findIndex((r) => (r.tmuxName ?? r.id) === key)
    if (at >= 0) this.records.splice(at, 1)
  }
  release = (ids: ReadonlyArray<string>, fallbackWindowKey?: string): ReleaseOutcome => {
    this.releases.push(fallbackWindowKey === undefined ? { ids } : { ids, fallbackWindowKey })
    const released: string[] = []
    const refused: ReleaseOutcome['refused'][number][] = []
    for (const id of ids) {
      const session = this.sessions.get(id)
      if (!session) refused.push({ sessionId: id, reason: 'not-live' })
      else if (!this.tmuxBacked.has(id)) refused.push({ sessionId: id, reason: 'not-tmux' })
      else {
        this.sessions.delete(id)
        this.records.push({
          ...aRecord(id, session.windowKey),
          tmuxName: `clave-${id}`,
          live: true
        })
        released.push(id)
      }
    }
    return { released, refused }
  }
  // ── Wave 4, lane D: the last agent tools ──
  readonly renames: Array<{ id: string; name: string }> = []
  readonly pages: Array<{ id: string; page: SessionPage | null }> = []
  readonly typed: Array<{ id: string; text: string }> = []
  readonly restarts: Array<{ id: string; account: AccountOverride; resendRejected: boolean }> = []
  /** What `screen` answers; null makes it refuse as a chat tab does. */
  screenOf: SessionScreen | null = { lines: ['$ ls', 'a  b'], cols: 80, rows: 24 }
  /** What `type` answers. */
  typeOutcome: { submitted: boolean; draftHandling: DraftHandling } = {
    submitted: true,
    draftHandling: 'none'
  }
  rename = (id: string, name: string): RenameOutcome => {
    const session = this.sessions.get(id)
    if (!session) throw new Error(`Unknown session: ${id}`)
    this.renames.push({ id, name })
    const next = { ...session, title: name.trim() || session.title }
    // The chain the rename carries (PRDCT-5678), read before the tab's own
    // name is written, as the app's host reads it.
    const chain = chainRenames(this.handoverRecords(), id, session.title, next.title)
    this.sessions.set(id, next)
    this.renamedByHand.add(id)
    for (const r of chain) {
      const renamed = this.sessions.get(r.id)
      if (renamed) this.sessions.set(r.id, { ...renamed, title: r.name })
      this.renamedByHand.add(r.id)
    }
    return { session: next, chain }
  }
  setPage = (id: string, page: SessionPage | null): void => {
    if (!this.sessions.has(id)) throw new Error(`Unknown session: ${id}`)
    this.pages.push({ id, page })
  }
  // ── Wave 6, lane A: what the window keeps on a record ──
  readonly kept: Array<{ id: string; fields: SessionRecordFields }> = []
  /** The sessions whose name a rename gave (`userRenamed` on the record):
   *  an automatic title over one of them is dropped, as the record drops it. */
  readonly renamedByHand = new Set<string>()
  keepOnRecord = (
    id: string,
    fields: SessionRecordFields
  ): ReadonlyArray<{ id: string; name: string }> => {
    this.kept.push({ id, fields })
    // A name write that changes the name the tab shows carries the chain,
    // whatever `userRenamed` says, as the app's host carries it (PRDCT-5678):
    // a person's rename, the reset a `/clear` makes (the folder's name back),
    // an automatic title the record keeps. A title the record drops carries
    // nothing.
    const session = this.sessions.get(id)
    if (!session || !fields.name) return []
    const incoming = fields.name.displayName?.trim() || null
    if (incoming !== null && !fields.name.userRenamed && this.renamedByHand.has(id)) return []
    if (fields.name.userRenamed) this.renamedByHand.add(id)
    else this.renamedByHand.delete(id)
    const after = incoming ?? (session.cwd.split('/').pop() || session.cwd)
    const chain = chainRenames(this.handoverRecords(), id, session.title, after)
    this.sessions.set(id, { ...session, title: after })
    for (const r of chain) {
      const renamed = this.sessions.get(r.id)
      if (renamed) this.sessions.set(r.id, { ...renamed, title: r.name })
      this.renamedByHand.add(r.id)
    }
    return chain
  }
  // ── PRDCT-4123: which work a session does, kept by hand ──
  /** Each live session's assignment, as its record would keep it; the rule
   *  is the real one, applied over every session this host has. */
  readonly works = new Map<string, WorkAssignment>()
  changeWork = (id: string, change: WorkChange): WorkChangeResult => {
    // As the app's host: a session it does not know is the rule's
    // `WorkSessionUnknown`, answered by the server as its not-found.
    const all = [...this.sessions.keys()].map((sid) => ({ id: sid, work: this.works.get(sid) }))
    const updates = applyWorkChange(all, id, change, Date.now())
    for (const u of updates) {
      if (u.work) this.works.set(u.id, u.work)
      else this.works.delete(u.id)
    }
    // The names an accepted handover gives, as the app's host writes them.
    const renamed = takeoverRenames(
      all,
      updates,
      id,
      change,
      (sid) => this.sessions.get(sid)?.title,
      new Set([...this.sessions.values()].map((s) => s.title))
    )
    for (const r of renamed) {
      const session = this.sessions.get(r.id)
      if (session) this.sessions.set(r.id, { ...session, title: r.name })
      this.renamedByHand.add(r.id)
    }
    // The openers an accepted handover re-points (PRDCT-5678), after the names.
    const takeover = takeoverOf(updates, id, change)
    const openers = takeover
      ? handoverOpeners(this.handoverRecords(), takeover.predecessor, id)
      : []
    for (const o of openers) {
      if (o.openedBy) this.openers.set(o.id, o.openedBy)
      else this.openers.delete(o.id)
    }
    return { changed: updates, renamed, openers }
  }
  // ── PRDCT-4997: which tab a tab is nested under, kept by hand ──
  /** Each live session's link, as its record's `spawnedBy` would keep it;
   *  the rule is the real one, applied over every session this host has. */
  readonly nested = new Map<string, string>()
  nest = (id: string, under: string | null): NestResult => {
    const all = [...this.sessions.values()].map((s) => {
      const work = this.works.get(s.id)
      return {
        id: s.id,
        under: this.nested.get(s.id) ?? null,
        windowKey: s.windowKey,
        work: work ? { label: work.label, kind: work.kind } : null
      }
    })
    const result = applyNest(all, id, under)
    if (result.changed) {
      if (result.under) this.nested.set(id, result.under)
      else this.nested.delete(id)
    }
    return result
  }
  // ── PRDCT-5678: a tab hands over to a successor, kept by hand ──
  /** Each live session's opener, as its record's `openedBy` would keep it. */
  readonly openers = new Map<string, string>()
  private handoverRecords = (): HandoverRecord[] =>
    [...this.sessions.values()].map((s) => ({
      id: s.id,
      name: s.title,
      under: this.nested.get(s.id) ?? null,
      openedBy: this.openers.get(s.id) ?? null,
      windowKey: s.windowKey,
      work: this.works.get(s.id) ?? null
    }))
  /** The launch is the session's folder and harness: no record keeps more. */
  previewHandOver = (from: string): HandoverPreview & { launch: HandoverLaunch } => {
    const preview = handoverPreview(this.handoverRecords(), from)
    const session = this.sessions.get(from)
    return { ...preview, launch: { cwd: session?.cwd ?? '', mode: session?.provider ?? '' } }
  }
  handOver = (from: string, to: string, options: { name?: string }): HandoverPlan => {
    // The rule is the real one; the plan is written as the app's host
    // writes it, in its order, and not at all when nothing changed.
    const plan = handoverPlan(this.handoverRecords(), from, to, options, Date.now())
    if (!plan.changed) return plan
    for (const u of plan.work) {
      if (u.work) this.works.set(u.id, u.work)
      else this.works.delete(u.id)
    }
    for (const r of plan.renamed) {
      const session = this.sessions.get(r.id)
      if (session) this.sessions.set(r.id, { ...session, title: r.name })
      this.renamedByHand.add(r.id)
    }
    for (const n of plan.nested) {
      if (n.under) this.nested.set(n.id, n.under)
      else this.nested.delete(n.id)
    }
    for (const o of plan.openers) {
      if (o.openedBy) this.openers.set(o.id, o.openedBy)
      else this.openers.delete(o.id)
    }
    return plan
  }
  screen = async (id: string): Promise<SessionScreen> => {
    if (!this.sessions.has(id)) throw new Error(`Unknown session: ${id}`)
    if (!this.screenOf)
      throw new SessionScreenUnavailable({ id, message: 'This session has no terminal screen' })
    return this.screenOf
  }
  type = async (
    id: string,
    text: string
  ): Promise<{ submitted: boolean; draftHandling: DraftHandling }> => {
    if (!this.sessions.has(id)) throw new Error(`Unknown session: ${id}`)
    if (this.refuse) throw this.refuse
    this.typed.push({ id, text })
    return this.typeOutcome
  }
  /** Runs inside `restart`, before it answers: a test reads what the server
   *  had already published by then. */
  onRestart: (() => Promise<void>) | null = null
  restart = async (
    id: string,
    account: AccountOverride,
    resendRejected: boolean
  ): Promise<RestartedSession> => {
    const session = this.sessions.get(id)
    if (!session) throw new Error(`Unknown session: ${id}`)
    if (this.refuse) throw this.refuse
    await this.onRestart?.()
    this.restarts.push({ id, account, resendRejected })
    return {
      id,
      cwd: session.cwd,
      folderName: session.title,
      alive: true,
      claudeSessionId: null,
      piSessionId: null,
      resumed: true
    }
  }
  /** What the test does to a session. */
  emit(id: string, stream: SessionStream): void {
    for (const listener of [...(this.streams.get(id) ?? [])]) listener(stream)
  }
  exit(id: string, code: number): void {
    for (const listener of [...(this.exits.get(id) ?? [])]) listener(code)
  }
  listeners(id: string): number {
    return (this.streams.get(id)?.size ?? 0) + (this.exits.get(id)?.size ?? 0)
  }
}

/** A WebSocket peer whose frames and close are read one at a time. */
export class Peer {
  readonly ws: WebSocket
  private readonly frames: ServerFrame[] = []
  private readonly waiting: Array<(frame: ServerFrame) => void> = []
  readonly closed: Promise<{ code: number; reason: string }>
  readonly opened: Promise<void>

  constructor(url: string, headers?: Record<string, string>) {
    this.ws = new WebSocket(url, { headers })
    this.opened = new Promise((resolve, reject) => {
      this.ws.once('open', () => resolve())
      this.ws.once('error', reject)
    })
    this.closed = new Promise((resolve) =>
      this.ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() }))
    )
    this.ws.on('message', (data) => {
      const decoded = decodeServerFrame(data.toString())
      if (Either.isLeft(decoded)) throw new Error(`Undecodable server frame: ${data.toString()}`)
      const next = this.waiting.shift()
      if (next) next(decoded.right)
      else this.frames.push(decoded.right)
    })
  }
  send(frame: ClientFrame): void {
    this.ws.send(encodeClientFrame(frame))
  }
  raw(text: string): void {
    this.ws.send(text)
  }
  next(timeoutMs = 2000): Promise<ServerFrame> {
    const queued = this.frames.shift()
    if (queued) return Promise.resolve(queued)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No frame within the timeout')), timeoutMs)
      this.waiting.push((frame) => {
        clearTimeout(timer)
        resolve(frame)
      })
    })
  }
  /** Proves nothing arrives for a while. */
  async silence(ms = 150): Promise<boolean> {
    await new Promise((resolve) => setTimeout(resolve, ms))
    return this.frames.length === 0
  }
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))
