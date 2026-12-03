/**
 * The sessions domain on the server: every command and query of
 * `@clave/contract/sessions`, answered from the session host the entry
 * provides. The stream itself goes over the push channel (`push/hub.ts`),
 * never over a request. What the host throws becomes a declared failure
 * here, so a client reads a 422 it knows and never a 500.
 */
import { GetSessionTimeline, TimelineReadFailed } from '@clave/contract/timeline'
import { Effect } from 'effect'
import { CommandHandler, QueryHandler } from '@structure-ai/cqrs'
import { CapabilityUnavailable } from '@clave/contract/errors'
import {
  ReadSessionScreen,
  RenameSession,
  KeepOnSessionRecord,
  RestartSession,
  SessionScreenUnavailable,
  SetSessionPage,
  TypeIntoSession,
  ControlSession,
  GetSession,
  GetSessionCapabilities,
  GetSessionCommands,
  GetSessionHistory,
  GetSessionModels,
  ListSessions,
  type Session,
  SessionNotFound,
  SessionStartFailed,
  SessionStopFailed,
  SessionWriteRefused,
  SessionWriteUnknown,
  SetSessionView,
  StartSession,
  StopSession,
  ResizeSession,
  WriteSession,
  // ── Wave 4, lane C: the session records and a session's release ──
  DiscardSessionRecord,
  ListAdoptableRecords,
  ReleaseSessions,
  // ── PRDCT-4123: which work a session does ──
  ChangeSessionWork,
  // ── PRDCT-4997: which tab a tab is nested under ──
  NestRefused,
  NestSession,
  // ── PRDCT-5678: a tab hands over to a successor ──
  HandOverSession,
  HandoverRefused,
  PreviewHandOver,
  // ── The mobile wave, lane B: whether a client's message landed ──
  GetSessionWriteStatus
} from '@clave/contract/sessions'
import { WorkChangeRefused } from '@clave/contract/work'
import { WorkChangeRefusal, WorkSessionUnknown } from '@clave/contract/work-rules'
import { NestRefusal, NestSessionUnknown } from '@clave/contract/nest-rules'
import {
  HandoverRefusal,
  HandoverSessionUnknown,
  handoverEvents
} from '@clave/contract/handover-rules'
import { SessionHost, type SessionHostService } from './port'
import { ServerEvents } from '../events'
import { SessionWrites, sanitizeReason } from './writes'
import { deviceIdOfActor } from '../devices/actor'
import { UnconfirmedSessionWrite } from '@clave/contract/session-write-error'

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** Whether the host keeps a record of that id, running or not; false where
 *  it keeps none or cannot list them. */
const recorded = (host: SessionHostService, id: string): boolean => {
  try {
    return host.listAdoptableRecords([id]).length > 0
  } catch {
    return false
  }
}

/** The record, or the declared failure for an id this host does not know. */
const known = (host: SessionHostService, id: string): Effect.Effect<Session, SessionNotFound> => {
  const session = host.get(id)
  return session ? Effect.succeed(session) : Effect.fail(new SessionNotFound({ id }))
}

/** What the host threw on a handover, as the declared failure (PRDCT-5678). */
const handoverFailure = (
  error: unknown,
  from: string
): SessionNotFound | HandoverRefused | CapabilityUnavailable =>
  error instanceof HandoverSessionUnknown
    ? new SessionNotFound({ id: error.id })
    : error instanceof HandoverRefusal
      ? new HandoverRefused({ id: from, message: error.message })
      : error instanceof SessionNotFound || error instanceof CapabilityUnavailable
        ? error
        : new CapabilityUnavailable({ capability: 'sessions', message: messageOf(error) })

export const sessionHandlers = [
  QueryHandler.make(ListSessions, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      Effect.try({
        try: () => host.list(payload.windowKey),
        catch: (error) =>
          error instanceof CapabilityUnavailable
            ? error
            : // Anything else a host throws on a list is a bug in the host.
              new CapabilityUnavailable({ capability: 'sessions', message: messageOf(error) })
      })
    )
  ),
  QueryHandler.make(GetSession, (payload) =>
    Effect.flatMap(SessionHost, (host) => known(host, payload.id))
  ),
  CommandHandler.make(StartSession, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      Effect.tryPromise({
        try: () => host.start(payload),
        catch: (error) =>
          error instanceof CapabilityUnavailable
            ? error
            : new SessionStartFailed({ message: messageOf(error) })
      })
    )
  ),
  CommandHandler.make(StopSession, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      Effect.tryPromise({
        try: () => host.stop(payload.id),
        catch: (error) =>
          error instanceof CapabilityUnavailable
            ? error
            : // What the kill threw, as its own failure: a stop that fails for
              // a reason of its own is not "this server runs no sessions".
              new SessionStopFailed({ id: payload.id, message: messageOf(error) })
      })
    )
  ),
  // ── The mobile wave, lane B: a user message carrying a client message id is
  // written once (`writes.ts`, the seam of 29 October): `received` is
  // persisted before the session is even checked, `dispatched` right before
  // the hand-off, then `accepted` or `rejected`; a second write of a held id
  // answers by its state and writes nothing. ──
  CommandHandler.make(WriteSession, (payload, dispatch) =>
    Effect.gen(function* () {
      const host = yield* SessionHost
      const input = payload.input
      // A phone reads an acknowledgement of every write; the owner's desktop, of
      // any version, reads the old empty answer for a write it did not identify.
      const phone = deviceIdOfActor(dispatch.actor) !== null
      const id = payload.id
      const refused = (error: unknown, text?: string): SessionWriteRefused =>
        new SessionWriteRefused({ id, message: sanitizeReason(error, text) })
      if (input.type !== 'user_message' || input.clientMessageId === undefined) {
        yield* known(host, id)
        yield* Effect.tryPromise({ try: () => host.write(id, input), catch: refused })
        return phone ? ({ status: 'accepted', at: Date.now() } as const) : undefined
      }
      const ledger = yield* SessionWrites
      const clientMessageId = input.clientMessageId
      const arrival = yield* Effect.try({
        try: () => ledger.receive(id, clientMessageId),
        catch: refused
      })
      if ('held' in arrival) {
        const held = arrival.held
        switch (held.status) {
          case 'accepted':
            return { status: 'accepted', at: held.at } as const
          case 'received':
          case 'dispatched':
            return { status: 'pending' } as const
          case 'rejected':
            return yield* Effect.fail(new SessionWriteRefused({ id, message: held.reason }))
          case 'unknown':
            return yield* Effect.fail(
              new SessionWriteUnknown({ id, clientMessageId, message: held.reason })
            )
        }
      }
      const session = host.get(id)
      if (!session) {
        ledger.reject(id, clientMessageId, 'no session with that id')
        return yield* Effect.fail(new SessionNotFound({ id }))
      }
      try {
        ledger.dispatch(id, clientMessageId)
      } catch (error) {
        const entry = ledger.reject(id, clientMessageId, sanitizeReason(error))
        return yield* Effect.fail(
          new SessionWriteRefused({ id, message: entry.status === 'rejected' ? entry.reason : '' })
        )
      }
      // Answered by the hand-off: `accepted`, unless the session holds the
      // message in its waiting list (an OpenCode or a Pi agent at work): then
      // it is pending until the agent takes it, or rejected if handed back.
      const settled = yield* Effect.tryPromise({
        try: () => host.write(id, input).then(() => ledger.delivered(id, clientMessageId)),
        catch: (error) => {
          if (error instanceof SessionWriteUnknown || error instanceof UnconfirmedSessionWrite) {
            const reason = sanitizeReason(error, input.text)
            ledger.unknown(id, clientMessageId, reason)
            return new SessionWriteUnknown({ id, clientMessageId, message: reason })
          }
          const reason = sanitizeReason(error, input.text)
          ledger.reject(id, clientMessageId, reason)
          return new SessionWriteRefused({ id, message: reason })
        }
      })
      switch (settled.status) {
        case 'accepted':
          return { status: 'accepted', at: settled.at } as const
        case 'rejected':
          return yield* Effect.fail(new SessionWriteRefused({ id, message: settled.reason }))
        case 'unknown':
          return yield* Effect.fail(
            new SessionWriteUnknown({ id, clientMessageId, message: settled.reason })
          )
        default:
          return { status: 'pending' } as const
      }
    })
  ),
  QueryHandler.make(GetSessionWriteStatus, (payload) =>
    Effect.map(SessionWrites, (ledger) => ledger.status(payload.id, payload.clientMessageId))
  ),
  CommandHandler.make(ResizeSession, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      known(host, payload.id).pipe(
        Effect.flatMap(() =>
          Effect.try({
            try: () => host.resize(payload.id, payload.cols, payload.rows),
            catch: (error) =>
              error instanceof CapabilityUnavailable
                ? error
                : new SessionWriteRefused({ id: payload.id, message: messageOf(error) })
          })
        )
      )
    )
  ),
  CommandHandler.make(SetSessionView, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      known(host, payload.id).pipe(
        Effect.flatMap(() =>
          Effect.try({
            try: () => host.setView(payload.id, payload.viewId),
            catch: (error) => new SessionWriteRefused({ id: payload.id, message: messageOf(error) })
          })
        )
      )
    )
  ),
  QueryHandler.make(GetSessionModels, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      known(host, payload.id).pipe(
        Effect.flatMap(() => Effect.promise(() => host.models(payload.id)))
      )
    )
  ),
  QueryHandler.make(GetSessionCommands, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      known(host, payload.id).pipe(
        Effect.flatMap(() => Effect.promise(() => host.commands(payload.id)))
      )
    )
  ),
  CommandHandler.make(ControlSession, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      known(host, payload.id).pipe(
        Effect.flatMap(() =>
          Effect.tryPromise({
            try: () => host.control(payload.id, payload.request),
            catch: (error) => new SessionWriteRefused({ id: payload.id, message: messageOf(error) })
          })
        )
      )
    )
  ),
  QueryHandler.make(GetSessionCapabilities, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      known(host, payload.id).pipe(Effect.map(() => host.capabilities(payload.id)))
    )
  ),
  QueryHandler.make(GetSessionHistory, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      known(host, payload.id).pipe(
        Effect.map(() => host.history(payload.id, payload.before, payload.limit))
      )
    )
  ),
  // ── Wave 4, lane C: the session records, and a session's release (PRDCT-3376) ──
  // The host keeps the records (the terminal layer's documents under its
  // storage); what it throws beyond the declared failure is a bug in the
  // host, said as the capability rather than as a 500.
  QueryHandler.make(ListAdoptableRecords, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      Effect.try({
        try: () => host.listAdoptableRecords(payload.ids),
        catch: (error) =>
          error instanceof CapabilityUnavailable
            ? error
            : new CapabilityUnavailable({ capability: 'sessions', message: messageOf(error) })
      })
    )
  ),
  CommandHandler.make(DiscardSessionRecord, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      Effect.try({
        try: () => host.discardRecord(payload.key),
        catch: (error) =>
          error instanceof CapabilityUnavailable
            ? error
            : new CapabilityUnavailable({ capability: 'sessions', message: messageOf(error) })
      })
    )
  ),
  CommandHandler.make(ReleaseSessions, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      Effect.try({
        try: () => host.release(payload.ids, payload.fallbackWindowKey),
        catch: (error) =>
          error instanceof CapabilityUnavailable
            ? error
            : new CapabilityUnavailable({ capability: 'sessions', message: messageOf(error) })
      })
    )
  ),
  // ── Wave 4, lane D: the last agent tools (PRDCT-3377). What an agent did
  // to a session is a fact the windows follow, so each handler publishes it
  // once the host took it. ──
  CommandHandler.make(RenameSession, (payload) =>
    Effect.gen(function* () {
      const host = yield* SessionHost
      yield* known(host, payload.id)
      const { session, chain } = host.rename(payload.id, payload.name)
      const events = yield* ServerEvents
      yield* events.publish({ _tag: 'session.renamed', id: payload.id, name: session.title })
      // The sessions numbered under the tab's old name, renamed with it
      // (PRDCT-5678), told after the tab's own.
      for (const r of chain)
        yield* events.publish({ _tag: 'session.renamed', id: r.id, name: r.name })
      return session
    })
  ),
  // ── Wave 6, lane A: the window's name and page, on the record only ──
  CommandHandler.make(KeepOnSessionRecord, (payload) =>
    Effect.gen(function* () {
      const host = yield* SessionHost
      const chain = yield* Effect.try({
        try: () => {
          const { id, ...fields } = payload
          return host.keepOnRecord(id, fields)
        },
        catch: (error) =>
          error instanceof CapabilityUnavailable
            ? error
            : new CapabilityUnavailable({ capability: 'sessions', message: messageOf(error) })
      })
      // A person's rename carries the chain (PRDCT-5678): each session it
      // renamed is told as a rename is. The tab itself is told nothing, as
      // before: its window renamed it.
      if (chain.length > 0) {
        const events = yield* ServerEvents
        for (const r of chain)
          yield* events.publish({ _tag: 'session.renamed', id: r.id, name: r.name })
      }
    })
  ),
  CommandHandler.make(SetSessionPage, (payload) =>
    Effect.gen(function* () {
      const host = yield* SessionHost
      yield* known(host, payload.id)
      host.setPage(payload.id, payload.page)
      const events = yield* ServerEvents
      yield* events.publish({
        _tag: 'session.page_changed',
        id: payload.id,
        page: payload.page,
        servingSessionId: payload.servingSessionId
      })
    })
  ),
  // ── PRDCT-4123: which work a session does. The host applies the rule over
  // every record it keeps; each record it rewrote is a fact the windows
  // follow, published once the host wrote them all. A refusal is the rule's
  // own words, and nothing is published. The subject need not be running:
  // its record is enough (a person settles a lane whose candidate's process
  // ended), and the host says when there is no record either. ──
  CommandHandler.make(ChangeSessionWork, (payload) =>
    Effect.gen(function* () {
      const host = yield* SessionHost
      const result = yield* Effect.try({
        try: () => host.changeWork(payload.id, payload.change),
        catch: (error) =>
          error instanceof WorkSessionUnknown
            ? new SessionNotFound({ id: payload.id })
            : error instanceof WorkChangeRefusal
              ? new WorkChangeRefused({ id: payload.id, message: error.message })
              : error instanceof SessionNotFound || error instanceof CapabilityUnavailable
                ? error
                : new CapabilityUnavailable({ capability: 'sessions', message: messageOf(error) })
      })
      const events = yield* ServerEvents
      for (const update of result.changed)
        yield* events.publish({ _tag: 'session.work_changed', id: update.id, work: update.work })
      // The names an accepted handover gave, told as any rename is.
      for (const rename of result.renamed)
        yield* events.publish({ _tag: 'session.renamed', id: rename.id, name: rename.name })
      // The openers an accepted handover re-pointed (PRDCT-5678), after the
      // names, told as a handover made in one call tells them.
      for (const o of result.openers)
        yield* events.publish({ _tag: 'session.opener_changed', id: o.id, openedBy: o.openedBy })
      return { changed: result.changed, renamed: result.renamed, openers: result.openers }
    })
  ),
  // ── PRDCT-4997: which tab a tab is nested under. The host applies the rule
  // over every record it keeps and writes the subject's `spawnedBy`; the
  // windows follow through `session.nested`, published only when the record
  // changed, so a drop on the row a tab already sits under says nothing. A
  // refusal is the rule's own words, and nothing is published. The not-found
  // is about the id the rule names: the tab, or the tab it would go under. ──
  CommandHandler.make(NestSession, (payload) =>
    Effect.gen(function* () {
      const host = yield* SessionHost
      const result = yield* Effect.try({
        try: () => host.nest(payload.id, payload.under),
        catch: (error) =>
          error instanceof NestSessionUnknown
            ? new SessionNotFound({ id: error.id })
            : error instanceof NestRefusal
              ? new NestRefused({ id: payload.id, message: error.message })
              : error instanceof SessionNotFound || error instanceof CapabilityUnavailable
                ? error
                : new CapabilityUnavailable({ capability: 'sessions', message: messageOf(error) })
      })
      if (result.changed) {
        const events = yield* ServerEvents
        yield* events.publish({ _tag: 'session.nested', id: result.id, under: result.under })
      }
      return { id: result.id, under: result.under, changed: result.changed }
    })
  ),
  // ── PRDCT-5678: a tab hands over to a successor. The host applies the rule
  // over every record it keeps and writes the plan; once it wrote everything,
  // each fact is published in the plan's order (the work, the names, the nest
  // links, the openers), and only when the records changed, so the same call
  // again says nothing. A refusal is the rule's own words, and nothing is
  // published. The not-found is about the id the rule names. ──
  CommandHandler.make(HandOverSession, (payload) =>
    Effect.gen(function* () {
      const host = yield* SessionHost
      const plan = yield* Effect.try({
        try: () =>
          host.handOver(
            payload.from,
            payload.to,
            payload.name !== undefined ? { name: payload.name } : {}
          ),
        catch: (error) => handoverFailure(error, payload.from)
      })
      if (plan.changed) {
        const events = yield* ServerEvents
        for (const event of handoverEvents(plan)) yield* events.publish(event)
      }
      return plan
    })
  ),
  QueryHandler.make(PreviewHandOver, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      Effect.try({
        try: () => host.previewHandOver(payload.from),
        catch: (error) => handoverFailure(error, payload.from)
      })
    )
  ),
  QueryHandler.make(ReadSessionScreen, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      known(host, payload.id).pipe(
        Effect.flatMap(() =>
          Effect.tryPromise({
            try: () => host.screen(payload.id, payload.lines ?? 100),
            catch: (error) =>
              error instanceof SessionScreenUnavailable
                ? error
                : new SessionScreenUnavailable({ id: payload.id, message: messageOf(error) })
          })
        )
      )
    )
  ),
  CommandHandler.make(TypeIntoSession, (payload) =>
    Effect.gen(function* () {
      const host = yield* SessionHost
      yield* known(host, payload.id)
      const outcome = yield* Effect.tryPromise({
        try: () => host.type(payload.id, payload.text),
        catch: (error) => new SessionWriteRefused({ id: payload.id, message: messageOf(error) })
      })
      const events = yield* ServerEvents
      yield* events.publish({ _tag: 'session.typed', id: payload.id, from: payload.from ?? null })
      return outcome
    })
  ),
  CommandHandler.make(RestartSession, (payload) =>
    Effect.gen(function* () {
      const host = yield* SessionHost
      // A Resume reaches a session the host runs AND one it only keeps the
      // record of: a tab the restore placed stopped because its start was
      // refused (PRDCT-4236). Known by its record, the host's restart builds
      // the spawn from it; unknown both ways, the id is nobody's.
      if (!host.get(payload.id) && !recorded(host, payload.id))
        return yield* Effect.fail(new SessionNotFound({ id: payload.id }))
      const events = yield* ServerEvents
      // A Resume of a session still running is refused HERE, before anything
      // is announced: a `session.restarting` with no `session.restarted`
      // after it would leave every window marking the tab as moving
      // (PRDCT-4193, round 4). The host refuses it too, for its other callers.
      const current = host.get(payload.id)
      if (payload.onlyIfStopped === true && current && current.state !== 'ended')
        return yield* Effect.fail(
          new SessionStartFailed({
            message: 'This session is running; there is nothing to resume.'
          })
        )
      // Said before the kill: the window hears the exit of the old process
      // first otherwise, and announces the tab as ended.
      yield* events.publish({ _tag: 'session.restarting', id: payload.id })
      const restarted = yield* Effect.tryPromise({
        try: () =>
          host.restart(
            payload.id,
            payload.account,
            payload.resendRejected === true,
            payload.onlyIfStopped === true,
            payload.provider
          ),
        catch: (error) =>
          error instanceof CapabilityUnavailable
            ? error
            : new SessionStartFailed({ message: messageOf(error) })
      })
      yield* events.publish({
        _tag: 'session.restarted',
        id: payload.id,
        ...(payload.requestId !== undefined && { requestId: payload.requestId }),
        resumed: restarted.resumed,
        account: payload.account
      })
      return {
        ...restarted,
        ...(payload.requestId !== undefined && { requestId: payload.requestId })
      }
    })
  ),
  QueryHandler.make(GetSessionTimeline, (payload) =>
    Effect.flatMap(SessionHost, (host) =>
      known(host, payload.id).pipe(
        Effect.flatMap(() =>
          Effect.try({
            try: () => {
              if (!host.timeline)
                throw new CapabilityUnavailable({
                  capability: 'session timeline',
                  message: 'This host does not provide ordered conversation history.'
                })
              return host.timeline(payload.id, payload.before, payload.limit)
            },
            catch: (error) =>
              error instanceof CapabilityUnavailable
                ? error
                : new TimelineReadFailed({
                    id: payload.id,
                    message: 'Conversation history could not be read.'
                  })
          })
        )
      )
    )
  )
] as const
