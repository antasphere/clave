/**
 * The session host: the shell's sessions as the server's `SessionHost` port
 * (`packages/server/src/sessions/port.ts`), and the one place the session
 * calls are answered whatever transport brought them. The IPC handlers
 * (`ipc.ts`, for a window the server has not reached yet) and the server's
 * handlers (through `src/main/server/clave-server.ts`) both call this object,
 * so a write prepares its attachments, remembers a model pick and asks for a
 * title the same way over either.
 *
 * The object is plain and its methods are looked up at call time, which is
 * what lets the end-to-end hook (`e2e-hooks.ts`) wrap one of them under
 * `--test-no-activate`, the way the specs used to wrap an IPC handler.
 *
 * Nothing here imports Electron (PRDCT-3293): a window is its key, and the
 * standalone server builds the same host over the same manager and lifecycle
 * (`standalone-host.ts`).
 */
import type { SessionHostService, StartInput } from '@clave/server'
import { readScreen, restartSession, typeIntoSession } from './lifecycle'
import { ptyManager } from '../pty-manager'
import type {
  HistoryPage,
  Session,
  SessionCapabilities,
  SessionInfo,
  SessionStream,
  SessionWrite
} from '@clave/contract/sessions'
import type { SessionInput } from '../../shared/session-model'
import {
  applyWorkChange,
  takeoverOf,
  takeoverRenames,
  WorkChangeRefusal,
  type WorkAssignment
} from '@clave/contract/work-rules'
import { applyNest, NestRefusal, type NestRecord } from '@clave/contract/nest-rules'
import {
  chainRenames,
  handoverOpeners,
  handoverPlan,
  handoverPreview,
  HandoverRefusal,
  type HandoverRecord
} from '@clave/contract/handover-rules'
import type { PtySpawnOptions } from '../pty-manager'
import { type SessionManager, sessionManager } from './session-manager'
import { preparePrompt } from './attachments'
import * as titleGenerator from '../title-generator'
import { rememberChatEffort, rememberChatModel } from './chat-model-default'
import { sameModelId } from '../../shared/model-name'
import { rememberChatView } from './chat-view-default'
import {
  type SessionInfoResult,
  resizeSession,
  spawnSession,
  stopSession,
  writeTerminal
} from './lifecycle'
import { type SessionRecordsSource, sessionRecords } from './records'
import { handoverLaunch } from './handover-launch'

type SessionEvent = Extract<SessionStream, { kind: 'event' }>['event']

/** How long a pick written to a session waits for the session's word that it
 *  runs on it before it is let go, unremembered (PRDCT-5505). A Claude CLI
 *  started by the switch itself answers within seconds. */
const PICK_WORD_MS = 60_000

/** Built-in adapters whose `provider_event` is the CLI's own frame, verbatim. */
const RAW_WIRE_PROVIDERS: ReadonlySet<string> = new Set(['claude', 'codex'])

/** The built-in CLIs' raw wire frames stay in main. No view renders them,
 *  and they are most of the stream: a Claude turn that writes one file sends
 *  hundreds of tool-input chunks, and every event a window receives
 *  re-renders its chat; the flood froze the window under long lanes. A
 *  plugin provider's own events still pass: its view may read them. */
export const isRawWireFrame = (value: SessionStream): boolean =>
  value.kind === 'event' &&
  value.event.type === 'provider_event' &&
  RAW_WIRE_PROVIDERS.has(value.event.provider)

export interface SessionLifecycle {
  readonly spawn: (
    windowKey: string | null,
    cwd: string,
    options?: PtySpawnOptions
  ) => Promise<SessionInfoResult>
  readonly stop: (id: string) => Promise<void>
  readonly resize: (id: string, cols: number, rows: number) => void
  /** Terminal bytes, as text: the `/clear` watch and the test journal sit
   *  on this road, so the server's bytes take it as the IPC bytes do. */
  readonly writeTerminal: (id: string, text: string) => void
}

export interface SessionHostDeps {
  readonly manager: SessionManager
  readonly lifecycle: SessionLifecycle
  /** Wave 4, lane C: the records a window brings back, their discard and a
   *  session's release (`records.ts`). A host built without one, the tests',
   *  keeps no records and says so. */
  readonly records?: SessionRecordsSource
  /** Exact current record metadata, independent of the adoptable-record listing. */
  readonly workspaceIdOf?: (id: string) => string | undefined
}

const NO_RECORDS = (): never => {
  throw new Error('This host keeps no session records')
}
const noRecords: SessionRecordsSource = {
  listAdoptableRecords: NO_RECORDS,
  discardRecord: NO_RECORDS,
  release: NO_RECORDS
}

const asInfo = (result: SessionInfoResult): SessionInfo => ({
  id: result.id,
  cwd: result.cwd,
  folderName: result.folderName,
  alive: result.alive,
  claudeSessionId: result.claudeSessionId,
  piSessionId: result.piSessionId,
  ...(result.launchProfileId !== undefined && { launchProfileId: result.launchProfileId }),
  ...(result.model !== undefined && { model: result.model }),
  ...(result.piProvider !== undefined && { piProvider: result.piProvider }),
  ...(result.piThinking !== undefined && { piThinking: result.piThinking }),
  // The style the agent was given (PRDCT-5166): picked here like the rest,
  // so a field this list does not name never reaches a window.
  ...(result.writingStyle !== undefined && { writingStyle: result.writingStyle })
})

const bytesDecoder = new TextDecoder()

export function createSessionHost(deps: SessionHostDeps): SessionHostService {
  const { manager } = deps
  const records = deps.records ?? noRecords
  const project = (session: Session): Session => {
    const current = { ...session }
    // The manager's launch snapshot may predate a workspace move or clear.
    delete current.workspaceId
    const workspaceId = deps.workspaceIdOf?.(session.id)
    if (workspaceId !== undefined) current.workspaceId = workspaceId
    return current
  }
  /** The records the handover rule reads (PRDCT-5678): every record this
   *  host keeps, its name the live title when it keeps none of its own, plus
   *  each live session whose record is not on disk yet. A windowless key is
   *  empty on a session and absent on a record: both read as none. */
  const handoverRecords = (): HandoverRecord[] => {
    const all = new Map<string, HandoverRecord>()
    for (const r of ptyManager.listHandoverRecords())
      all.set(r.id, r.name ? r : { ...r, name: manager.get(r.id)?.title ?? '' })
    for (const s of manager.list())
      if (!all.has(s.id))
        all.set(s.id, {
          id: s.id,
          name: s.title,
          windowKey: s.windowKey || null,
          workspaceId: s.workspaceId || null
        })
    return [...all.values()]
  }
  /** The key of the window the session's record names, for the per-window
   *  arm of its news when no server publishes them. */
  const windowOf = (id: string): string | null => manager.get(id)?.windowKey ?? null
  // A model or an effort picked in a composer becomes the next chat's
  // default once the session says it runs on it, never before (Valentin's
  // report #423, PRDCT-5505): remembered as it was written, a pick the
  // provider refused, or applied as another level (Claude Code acknowledges
  // any effort and runs at what the model takes), became the default all the
  // same. The word is the session's own on its stream, naming the very
  // value: an error first, the end of the session or a minute of silence
  // leaves the default as it was, and a newer pick of the same kind on the
  // same tab replaces one still waiting, so the older's answer is not taken
  // for it. Listening starts before the write: some adapters answer inside it.
  const waitingPicks = new Map<string, () => void>()
  const rememberOnWord = (
    id: string,
    kind: 'model' | 'effort',
    names: (event: SessionEvent) => boolean,
    remember: () => void
  ): (() => void) => {
    const key = `${id}\u0000${kind}`
    waitingPicks.get(key)?.()
    let offStream = (): void => {}
    let offExit = (): void => {}
    const letGo = (): void => {
      offStream()
      offExit()
      clearTimeout(timer)
      if (waitingPicks.get(key) === letGo) waitingPicks.delete(key)
    }
    const timer = setTimeout(letGo, PICK_WORD_MS)
    timer.unref?.()
    waitingPicks.set(key, letGo)
    offExit = manager.subscribeExit(id, letGo)
    offStream = manager.subscribe(id, (stream) => {
      if (stream.kind !== 'event') return
      if (stream.event.type === 'error') letGo()
      else if (names(stream.event)) {
        letGo()
        remember()
      }
    })
    return letGo
  }
  /** The write itself, awaited: a write that fails at once or later reaches
   *  the caller, and its pick is never remembered. */
  const writeOrLetGo = async (
    id: string,
    value: SessionInput,
    letGo: (() => void) | undefined
  ): Promise<void> => {
    try {
      await manager.write(id, value)
    } catch (error) {
      letGo?.()
      throw error
    }
  }
  const host: SessionHostService = {
    list: (windowKey) => manager.list(windowKey).map(project),
    get: (id) => {
      const session = manager.get(id)
      return session && project(session)
    },
    subscribe: (id, listener) => {
      const off = manager.subscribe(id, (value) => {
        if (!isRawWireFrame(value)) listener(value)
      })
      // What the session holds now, each piece whole, the empty ones too
      // (`SessionManager.current`): a pane that subscribes after a piece
      // last changed would otherwise show none of it until the next change
      // (what runs in the background, the model OpenCode and Pi say once at
      // the handshake, a message waiting for the agent, PRDCT-4566), and a
      // pane subscribing again after its connection dropped would keep
      // showing what ended meanwhile (PRDCT-5396, PRDCT-5397).
      for (const event of manager.current(id)) listener({ kind: 'event', event })
      manager.ready(id)
      return off
    },
    subscribeExit: (id, listener) => manager.subscribeExit(id, listener),
    start: async (input: StartInput) => {
      // `initialInput` is main's own (a restart's resend): a caller's start
      // never carries one, and the wire does not know the field.
      const options = input.options as PtySpawnOptions | undefined
      return asInfo(await deps.lifecycle.spawn(input.windowKey ?? null, input.cwd, options))
    },
    stop: (id) => deps.lifecycle.stop(id),
    write: async (id: string, input: SessionWrite) => {
      if (input.type === 'bytes') {
        if (!manager.get(id)) throw new Error(`Unknown session: ${id}`)
        return deps.lifecycle.writeTerminal(id, bytesDecoder.decode(input.data))
      }
      const value = input as SessionInput
      if (value.type === 'set_model') {
        // The composer's pick is the next chat's default too, once the
        // session says it runs on it (`rememberOnWord`). A move the policy
        // makes at a cap says `remember: false` (PRDCT-4302): Opus at the
        // Fable cap is this tab's way on, not the person's pick.
        const { adapterId, provider } = manager.get(id) ?? {}
        // An OpenCode or Pi pick stays the tab's (PRDCT-4427): its models are
        // its connection's provider's, which the next chat may not run on.
        const own = provider === 'opencode' || provider === 'pi'
        const picked = value.model
        const letGo =
          adapterId && !own && value.remember !== false
            ? rememberOnWord(
                id,
                'model',
                // Back to the provider's default names no model to wait for:
                // the session's next word on its model, whichever, answers it.
                (event) =>
                  event.type === 'session_meta' &&
                  (picked === null || (event.model !== null && sameModelId(event.model, picked))),
                () => rememberChatModel(adapterId, picked)
              )
            : undefined
        return writeOrLetGo(id, value, letGo)
      }
      if (value.type === 'set_effort') {
        const adapterId = manager.get(id)?.adapterId
        const picked = value.effort
        const letGo = adapterId
          ? rememberOnWord(
              id,
              'effort',
              (event) => event.type === 'effort' && event.effort === picked,
              () => rememberChatEffort(adapterId, picked)
            )
          : undefined
        return writeOrLetGo(id, value, letGo)
      }
      if (value.type !== 'user_message') return manager.write(id, value)
      // A chat tab is named by its first message, and this is where that
      // message is first seen in main; the title comes back as a server event
      // (or on `session:auto-title:<id>` to the tab's window without a server).
      // A form's outcome written to the agent (PRDCT-4157) is nobody's first
      // words: it names no tab.
      if (!value.form) titleGenerator.notifyChatMessage(id, value.text, windowOf(id))
      // The id the sending client minted rides with the message into the
      // event it becomes (the mobile wave, lane B): the history carries it.
      const minted =
        value.clientMessageId !== undefined ? { clientMessageId: value.clientMessageId } : {}
      // A user message's prepared prompt is main's to build, from the attachment
      // records and the files they name, never the caller's to supply: the
      // files are read here, at send time, against the adapter's capabilities,
      // and a failure rejects the write so the composer keeps its draft.
      const form = value.form ? { form: value.form } : {}
      const attachments = value.attachments?.length ? value.attachments : undefined
      if (!attachments)
        return manager.write(id, { type: 'user_message', text: value.text, ...form, ...minted })
      const prepared = await preparePrompt(value.text, attachments, manager.capabilities(id).images)
      return manager.write(id, {
        type: 'user_message',
        text: value.text,
        attachments,
        prepared,
        ...form,
        ...minted
      })
    },
    resize: (id, cols, rows) => {
      if (!manager.get(id)) throw new Error(`Unknown session: ${id}`)
      deps.lifecycle.resize(id, cols, rows)
    },
    setView: (id, viewId) => {
      const updated = manager.setView(id, viewId)
      rememberChatView(viewId)
      return project(updated)
    },
    models: (id) => manager.models(id),
    commands: (id) => manager.commands(id),
    control: (id, request) => manager.control(id, request),
    capabilities: (id): SessionCapabilities => manager.capabilities(id),
    history: (id, before, limit): HistoryPage => manager.history(id, before, limit),
    timeline: (id, before, limit) => manager.timeline(id, before, limit),
    // ── Wave 4, lane C: the session records (PRDCT-3376) ──
    listAdoptableRecords: (ids) => records.listAdoptableRecords(ids),
    // A chat's record is keyed by its id, which also names its run's file
    // (PRDCT-4666); a terminal's key is its tmux name, which names none.
    discardRecord: (key) => {
      records.discardRecord(key)
      manager.forgetTimeline(key)
    },
    release: (ids, fallbackWindowKey) => records.release(ids, fallbackWindowKey),
    // ── Wave 4, lane D: the last agent tools (PRDCT-3377) ──
    rename: (id, name) => {
      const session = manager.get(id)
      if (!session) throw new Error(`Unknown session: ${id}`)
      const folderName = ptyManager.getSession(id)?.folderName ?? ''
      const next = name.trim() || folderName
      // The chain is read by name, so a rename carries it (PRDCT-5678): the
      // sessions numbered under the name the tab showed before are renamed
      // under the new one (`chainRenames`), read before the tab's own write.
      const records = handoverRecords()
      const before = records.find((r) => r.id === id)?.name ?? session.title
      const chain = chainRenames(records, id, before, next)
      // The name on the record, as the sidebar's rename keeps it: equal to
      // the folder name means "no name", and a rename protects it from the
      // auto-title (`userRenamed`).
      ptyManager.setSessionDisplayName(id, next === folderName ? null : next, true)
      const written = chain.filter((r) => ptyManager.setSessionDisplayName(r.id, r.name, true))
      return { session: project(manager.get(id) ?? session), chain: written }
    },
    // ── Wave 6, lane A: the window's name and page, on the record only ──
    keepOnRecord: (id, { name, page, claudeSessionId, workspaceId, window }) => {
      // A name write that changes the name the tab shows carries the chain,
      // as `rename` does, whatever `userRenamed` says (PRDCT-5678): a
      // person's rename, the reset a `/clear` makes (the folder's name back)
      // and an automatic title the record keeps. The name the tab shows is
      // read before the write and after it (its display name, else its live
      // title), and the sessions numbered under the old one are renamed
      // under the new. A title the record drops (an automatic title over a
      // name a rename gave) changes nothing, so it carries nothing. Every
      // record is read only when the incoming name differs from the one the
      // tab's record holds: the same name again, the common case, reads none.
      let chain: { id: string; name: string }[] = []
      if (name) {
        const held = ptyManager.getSessionRecord(id)?.displayName?.trim() || null
        const incoming = name.displayName?.trim() || null
        const records = incoming !== held ? handoverRecords() : []
        const before = records.find((r) => r.id === id)?.name
        const written = ptyManager.setSessionDisplayName(id, name.displayName, name.userRenamed)
        if (written && before !== undefined) {
          const after = handoverRecords().find((r) => r.id === id)?.name ?? before
          chain = chainRenames(records, id, before, after).filter((r) =>
            ptyManager.setSessionDisplayName(r.id, r.name, true)
          )
        }
      }
      if (page !== undefined) ptyManager.setSessionViewRecord(id, page)
      if (claudeSessionId !== undefined) ptyManager.setSessionClaudeSessionId(id, claudeSessionId)
      if (workspaceId !== undefined) ptyManager.setSessionWorkspace(id, workspaceId)
      if (window) {
        const record = ptyManager.getSessionRecord(id)
        if (record && (record.windowKey || null) === window.expectedKey)
          ptyManager.setSessionWindowKey(id, window.key)
      }
      return chain
    },
    // ── PRDCT-4123: which work a session does, on the records ──
    // The rule (`work-rules.ts`) reads every record this host keeps, the
    // live sessions' and those waiting to be brought back, so a role's
    // holder and both ends of a handover are known whichever of them runs.
    // They are read as they are, never through the restore listing: that
    // one runs tmux and prunes records, a boot's business, not a change's.
    // The first record the rule answers is written first: it is the one
    // that may have no record to keep it (a session joining a unit, the
    // successor offered a role), and then nothing at all is written. Every
    // other record it answers carries an assignment already, so it exists.
    changeWork: (id, change) => {
      const all = new Map<string, WorkAssignment | undefined>()
      for (const r of ptyManager.listWorkAssignments()) all.set(r.id, r.work)
      // A live session whose record is not on disk yet still counts.
      for (const s of manager.list()) if (!all.has(s.id)) all.set(s.id, undefined)
      // A session neither listed nor running is unknown: the rule says so
      // (`WorkSessionUnknown`), and the server answers its declared not-found.
      const before = [...all].map(([sid, work]) => ({ id: sid, work }))
      const updates = applyWorkChange(before, id, change, Date.now())
      const [first, ...rest] = updates
      // A refusal in words, not a failure of the host: an answer the server
      // turns into `CapabilityUnavailable` is the window-wide server notice.
      if (first && !ptyManager.setSessionWork(first.id, first.work))
        throw new WorkChangeRefusal(
          first.id === id
            ? 'This session keeps no record, so its work cannot be kept'
            : `The session ${first.id} keeps no record, so its work cannot be kept`
        )
      for (const update of rest) ptyManager.setSessionWork(update.id, update.work)
      // An accepted handover renames (`takeoverRenames`, one naming with the
      // fold, PRDCT-5678): the earlier holders renumbered `(k/N) <name>`,
      // then the predecessor becoming `(g/N) <name>`, g past every rank an
      // open tab already bears, then the successor taking the name, so no two
      // open tabs share the name for a moment. Written as a rename is,
      // protected from the auto-title.
      const renamed = takeoverRenames(
        before,
        updates,
        id,
        change,
        (sid) => manager.get(sid)?.title,
        new Set(manager.list().map((s) => s.title))
      )
      for (const r of renamed) ptyManager.setSessionDisplayName(r.id, r.name, true)
      // The openers follow the accepted handover as they follow a handover
      // made in one call (PRDCT-5678, `handoverOpeners`): the successor
      // answers the predecessor's opener, the tabs the predecessor opened
      // answer the successor. After the names.
      const takeover = takeoverOf(updates, id, change)
      const openers = takeover ? handoverOpeners(handoverRecords(), takeover.predecessor, id) : []
      for (const o of openers) ptyManager.setSessionOpenedBy(o.id, o.openedBy)
      return { changed: updates, renamed, openers }
    },
    // ── PRDCT-4997: which tab a tab is nested under, on the records ──
    // The rule (`nest-rules.ts`) reads every record this host keeps, as the
    // work change does, plus each live session whose record is not on disk
    // yet. Only the subject's record is written, and only when the link
    // changed; a session with no record cannot keep it, said in words.
    nest: (id, under) => {
      const all = new Map<string, NestRecord>()
      for (const r of ptyManager.listNestRecords()) all.set(r.id, r)
      // A windowless session's key is empty, a record's is absent: both read
      // as none, or the rule would say two such tabs sit in different windows.
      for (const s of manager.list())
        if (!all.has(s.id))
          all.set(s.id, {
            id: s.id,
            windowKey: s.windowKey || null,
            workspaceId: s.workspaceId || null
          })
      // A session neither listed nor running is unknown: the rule says so
      // (`NestSessionUnknown`), and the server answers its declared not-found.
      const result = applyNest([...all.values()], id, under)
      if (result.changed && !ptyManager.setSessionSpawnedBy(id, result.under))
        throw new NestRefusal('This session keeps no record, so where it is nested cannot be kept')
      return result
    },
    // ── PRDCT-5678: a tab hands over to a successor, on the records ──
    // The rule (`handover-rules.ts`) reads every record this host keeps, as
    // the nesting does, plus each live session whose record is not on disk
    // yet. Both tabs must keep a record before anything is written: a
    // handover half written (the names without the links) would be worse
    // than none. Then the plan is written in its order: the work first, as
    // `changeWork` writes it, the names, the nest links (the successor's,
    // the children's, the holder's), the openers. A plan already made writes
    // nothing. The preview carries the launch `from` was running on, read
    // here off its record once for every road (`handover-launch.ts`).
    previewHandOver: (from) => ({
      ...handoverPreview(handoverRecords(), from),
      launch: handoverLaunch(ptyManager.getSessionRecord(from) ?? undefined, manager.get(from))
    }),
    handOver: (from, to, options) => {
      const plan = handoverPlan(handoverRecords(), from, to, options, Date.now())
      if (!plan.changed) return plan
      const kept = new Set(ptyManager.listHandoverRecords().map((r) => r.id))
      for (const id of [from, to])
        if (!kept.has(id))
          throw new HandoverRefusal(
            id === from
              ? 'This session keeps no record, so the handover cannot be kept'
              : `The session ${id} keeps no record, so the handover cannot be kept`
          )
      // Listed is not enough: the writers must reach both records now. A
      // terminal this process has not taken back (a restored tab whose start
      // was refused) keeps its record under its tmux name, which only a
      // session the backend holds gives, so nothing could be written for it
      // and the plan would be answered as made with nothing kept. The same
      // holds for a few seconds after the app's start when its server runs
      // apart and is still taking the tabs back, which is why the words say
      // to try again before they say to resume. A terminal whose agent has
      // exited is still held, and a Clave server's terminals are keyed by
      // their id: both are written as any other tab.
      for (const id of [from, to])
        if (!ptyManager.getSessionRecord(id))
          throw new HandoverRefusal(
            id === from
              ? "This tab's record cannot be written right now: try again in a moment, and if the tab is stopped, resume it first"
              : `The record of the tab ${id} cannot be written right now: try again in a moment, and if that tab is stopped, resume it first`
          )
      // Both records are writable, and a plan that changed always holds a
      // name or a link for one of them, so its `changed` stands. The lists
      // hold what the records hold now, nothing more: an earlier session or
      // a helper whose record cannot be written is left out of the answer,
      // so the server tells the windows nothing about it and no road places
      // a row the records do not nest (PRDCT-5678).
      const work = plan.work.filter((u) => ptyManager.setSessionWork(u.id, u.work))
      const renamed = plan.renamed.filter((r) =>
        ptyManager.setSessionDisplayName(r.id, r.name, true)
      )
      const nested = plan.nested.filter((n) => ptyManager.setSessionSpawnedBy(n.id, n.under))
      const openers = plan.openers.filter((o) => ptyManager.setSessionOpenedBy(o.id, o.openedBy))
      const unnested = new Set(plan.nested.filter((n) => !nested.includes(n)).map((n) => n.id))
      return {
        ...plan,
        work,
        renamed,
        nested,
        openers,
        fold: plan.fold.filter((id) => !unnested.has(id))
      }
    },
    setPage: (id, page) => {
      if (!manager.get(id)) throw new Error(`Unknown session: ${id}`)
      // The page lives on the tab's record: a tab that keeps none cannot keep
      // a page, and says so rather than answering as if it had (PRDCT-4513).
      if (ptyManager.setSessionViewRecord(id, page) === false && page !== null)
        throw new Error('This tab keeps no record, so a page cannot be attached to it')
    },
    screen: (id, lines) => readScreen(id, lines),
    type: async (id, text) => {
      const session = manager.get(id)
      if (!session) throw new Error(`Unknown session: ${id}`)
      if (session.transport === 'events') {
        // A chat tab takes the message as a user message, as the composer's
        // own road does; its draft is the view's and is never in the way.
        await host.write(id, { type: 'user_message', text })
        return { submitted: true, draftHandling: 'none' }
      }
      return typeIntoSession(id, text)
    },
    restart: (id, account, resendRejected, onlyIfStopped, provider) =>
      restartSession(id, { ...account, ...provider, resendRejected, onlyIfStopped })
  }
  return host
}

let host: SessionHostService | null = null

/** The app's own host, over the session manager and the PTY lifecycle, built
 *  on first use. */
export function getSessionHost(): SessionHostService {
  if (!host) {
    host = createSessionHost({
      manager: sessionManager,
      lifecycle: {
        spawn: spawnSession,
        stop: stopSession,
        resize: resizeSession,
        writeTerminal
      },
      records: sessionRecords,
      workspaceIdOf: (id) => ptyManager.getSessionRecord(id)?.workspaceId
    })
  }
  return host
}

/** For the tests: a host over their own manager, in place of the app's. */
export function setSessionHost(next: SessionHostService | null): void {
  host = next
}

export type { Session }
