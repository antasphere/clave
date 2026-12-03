/**
 * A tab hands over to a successor (PRDCT-5678).
 *
 * A wave or a lane is a chain of agent sessions: when one fills its context
 * it opens a successor that continues the same role. A handover is the one
 * operation that makes the successor `to` take over from the tab `from`,
 * whichever road an agent takes (the server's `HandOverSession`, a Clave
 * server's own tools, the Mac's served tools). Before it, the session that
 * ran out folded its row by hand (a rename, a nesting, one call per earlier
 * session) and its successor landed at the bottom of the group.
 *
 * Two shapes, read off `from`'s record:
 * - the FOLD, when `from` works on no wave or lane: `to` takes `from`'s name
 *   and its place in the tree, `from` and the earlier sessions folded under
 *   it are nested under `to` and numbered `(k/N) <name>` (`handover-names.ts`),
 *   and the tabs `from` opened answer `to` from now on;
 * - the ROLE, when `from` holds a role in a wave or a lane now: the role is
 *   transferred by the work rules (`work-rules.ts`: an offer and its accept,
 *   or the accept alone of a successor already offered it), and the accept
 *   names the chain the same way (`takeoverRenames`). Nothing is nested: the
 *   unit's entry shows its members.
 *
 * What this module decides: whether the handover is refused (in words an
 * agent or a person can act on), what each record becomes, and the order the
 * rows take in the layout. Plain TypeScript with no Effect, as `nest-rules.ts`
 * is; pure: the host writes the records, the server tells the windows, the
 * road places the rows. A handover already made answers `changed: false` and
 * nothing to write, so a retried call is harmless.
 */
import { numbered, numberedName } from './handover-names'
import {
  applyWorkChange,
  takeoverRenames,
  WorkChangeRefusal,
  type WorkAssignment,
  type WorkRecord,
  type WorkUpdate
} from './work-rules'

/** A session as the rule reads it. */
export interface HandoverRecord {
  id: string
  /** The name the tab shows: its record's display name, else its folder
   *  name, else its title. */
  name: string
  /** The tab it is nested under now: the record's `spawnedBy`. */
  under?: string | null
  /** The tab that opened it, which "parent" reaches: the record's `openedBy`. */
  openedBy?: string | null
  workspaceId?: string | null
  /** The window that holds the tab: the record's `windowKey`. */
  windowKey?: string | null
  /** A session that is no tab of the sidebar (its record carries a `link`). */
  hidden?: boolean
  /** The wave or lane it works on (PRDCT-4123). */
  work?: WorkAssignment | null
}

export type HandoverKind = 'fold' | 'role'

/** What a successor not opened yet will inherit from `from`. */
export interface HandoverPreview {
  /** The name the successor will take (unless the handover passes another). */
  name: string
  /** The tab it will be nested under, `from`'s place. */
  under: string | null
  /** The tab "parent" will reach from it, `from`'s opener. */
  openedBy: string | null
  /** The workspace it starts in, `from`'s as the records read it (PRDCT-5678:
   *  a record with none reads as its folder's), null for none. */
  workspaceId: string | null
  kind: HandoverKind
  /** The launch the successor inherits where the open says nothing, read off
   *  `from`'s record on the machine that keeps it, once for every road
   *  (PRDCT-5678): the model, the skip flag, the permission mode and the
   *  effort it was RUNNING on, not the ones it was launched with. Absent from
   *  a server released before it. */
  launch?: HandoverLaunch
}

/** A predecessor's launch as its record says it. `mode` is the record's
 *  harness (`claude-agents` included); `profile` and `style` that machine's
 *  own launch profile and writing style. */
export interface HandoverLaunch {
  cwd: string
  mode: string
  model?: string | undefined
  profile?: string | undefined
  dangerous?: boolean | undefined
  permissionMode?: string | undefined
  /** The way back to the skip mode, kept open as a Resume keeps it: the tab
   *  was launched with the skip flag and its person then chose this mode. */
  allowDangerous?: boolean | undefined
  effort?: string | undefined
  style?: string | undefined
}

/** What a handover does, each list only what differs from the records. */
export interface HandoverPlan {
  from: string
  to: string
  kind: HandoverKind
  /** The name `to` holds once it took over. */
  name: string
  /** False when the handover was already made: nothing to write or to tell. */
  changed: boolean
  /** The names to write, in this order. */
  renamed: { id: string; name: string }[]
  /** The nest links to write, in this order: `to`'s, the children's, `from`'s. */
  nested: { id: string; under: string | null }[]
  /** The openers to write, `to`'s first. */
  openers: { id: string; openedBy: string | null }[]
  /** The work rules' updates (a role), the first one first. */
  work: WorkUpdate[]
  /** The rows to place right after `to`, in order (a fold). */
  fold: string[]
  /** Where `to`'s row goes against `from`'s, before the fold is placed. */
  placeSuccessor: 'before' | 'after'
}

/** A handover the records refuse, in words an agent or a person can act on. */
export class HandoverRefusal extends Error {
  override readonly name = 'HandoverRefusal'
}

/** The handover names a session no record and no running session knows
 *  (`id` says which). A plain class, as `NestSessionUnknown` is: the server
 *  answers it as its declared not-found, about that id. */
export class HandoverSessionUnknown extends Error {
  override readonly name = 'HandoverSessionUnknown'
  readonly id: string
  constructor(id: string) {
    super(`No session with id "${id}"`)
    this.id = id
  }
}

const same = (a: string | null | undefined, b: string | null | undefined): boolean =>
  (a ?? null) === (b ?? null)

const refuse = (message: string): never => {
  throw new HandoverRefusal(message)
}

/** The sessions folded under `holder` already: tabs nested directly under it
 *  whose name is numbered under its name, by ascending rank (the records'
 *  order between equal ranks). */
function earlierOf(
  all: ReadonlyArray<HandoverRecord>,
  holder: HandoverRecord
): { record: HandoverRecord; rank: number; total: number }[] {
  const out: { record: HandoverRecord; rank: number; total: number }[] = []
  for (const r of all) {
    if (r.id === holder.id || r.hidden || r.under !== holder.id) continue
    const n = numbered(r.name)
    if (n && n.base === holder.name) out.push({ record: r, rank: n.rank, total: n.total })
  }
  return out.sort((a, b) => a.rank - b.rank)
}

const holdsRole = (r: HandoverRecord): boolean => r.work?.standing === 'current'

function hiddenRefusal(from: HandoverRecord): void {
  if (from.hidden) refuse('This session is not a tab of the sidebar: only a tab hands over')
}

/** A fold already handed over to a tab other than `to`: the tab it is
 *  nested under holds its name, and it is numbered under that name. */
function handedOverTo(
  byId: Map<string, HandoverRecord>,
  from: HandoverRecord,
  to: string | null
): void {
  const holder = from.under ? byId.get(from.under) : undefined
  if (!holder || holder.id === to) return
  const n = numbered(from.name)
  if (n && n.base === holder.name)
    refuse(
      `That tab already handed over: "${holder.name}" (${holder.id}) holds its role now. Hand over from that tab`
    )
}

function standingRefusal(from: HandoverRecord): void {
  const work = from.work
  if (work && work.standing !== 'current')
    refuse(
      `That tab does not hold its role in "${work.label}" now (its standing is ${work.standing}): hand over from the tab that holds it`
    )
}

/**
 * What a successor opened to take over from `from` will inherit: its name,
 * its place in the tree, its opener, and the shape the handover will take.
 * Throws what `handoverPlan` would throw on `from`'s side alone, so a road
 * that opens the successor refuses before anything starts.
 */
export function handoverPreview(all: ReadonlyArray<HandoverRecord>, from: string): HandoverPreview {
  const byId = new Map(all.map((r) => [r.id, r]))
  const subject = byId.get(from)
  if (!subject) throw new HandoverSessionUnknown(from)
  hiddenRefusal(subject)
  handedOverTo(byId, subject, null)
  standingRefusal(subject)
  return {
    name: subject.name,
    under: subject.under ?? null,
    openedBy: subject.openedBy ?? null,
    workspaceId: subject.workspaceId ?? null,
    kind: holdsRole(subject) ? 'role' : 'fold'
  }
}

/** Whether `to` sits above `from` in the tree, however far: `to` then never
 *  goes under `from`'s parent, which would put it under its own descendant. */
function isAbove(byId: Map<string, HandoverRecord>, to: string, from: HandoverRecord): boolean {
  const seen = new Set<string>([from.id])
  let above = from.under ?? null
  while (above && !seen.has(above)) {
    if (above === to) return true
    seen.add(above)
    above = byId.get(above)?.under ?? null
  }
  return false
}

/** Openers, both shapes (point 4): `to` answers `from`'s opener, unless that
 *  opener is `to` itself, and every tab `from` opened answers `to`. */
export function handoverOpeners(
  all: ReadonlyArray<HandoverRecord>,
  fromId: string,
  toId: string
): { id: string; openedBy: string | null }[] {
  const from = all.find((r) => r.id === fromId)
  const to = all.find((r) => r.id === toId)
  if (!from || !to) return []
  const out: { id: string; openedBy: string | null }[] = []
  if (from.openedBy !== to.id && !same(to.openedBy, from.openedBy))
    out.push({ id: to.id, openedBy: from.openedBy ?? null })
  for (const r of all)
    if (r.id !== to.id && r.openedBy === from.id) out.push({ id: r.id, openedBy: to.id })
  return out
}

function unchanged(from: string, to: string, kind: HandoverKind, name: string): HandoverPlan {
  return {
    from,
    to,
    kind,
    name,
    changed: false,
    renamed: [],
    nested: [],
    openers: [],
    work: [],
    fold: [],
    placeSuccessor: kind === 'fold' ? 'before' : 'after'
  }
}

/**
 * The handover of `from`'s place (a fold) or role (a role) to `to`, against
 * every record that exists. Throws `HandoverSessionUnknown` for an id nobody
 * knows and `HandoverRefusal` when the rule says no (the work rules' refusal
 * of a role in its own words). `options.name` is the name `to` takes, else
 * `from`'s. Pure: answers what to write, the caller writes it.
 */
export function handoverPlan(
  all: ReadonlyArray<HandoverRecord>,
  from: string,
  to: string,
  options: { name?: string },
  now: number
): HandoverPlan {
  if (from === to) refuse('A tab cannot hand over to itself')
  const byId = new Map(all.map((r) => [r.id, r]))
  const holder = byId.get(from)
  if (!holder) throw new HandoverSessionUnknown(from)
  const successor = byId.get(to)
  if (!successor) throw new HandoverSessionUnknown(to)
  hiddenRefusal(holder)
  if (successor.hidden)
    refuse('That session is not a tab of the sidebar: a tab hands over to a tab')
  if (!same(holder.workspaceId, successor.workspaceId))
    refuse(
      'The two tabs are in different workspaces: a tab hands over to a tab of its own workspace'
    )
  if (!same(holder.windowKey, successor.windowKey))
    refuse(
      'The two tabs are in different windows: move the successor into the other window first, then hand over'
    )

  // Already made: the same call again answers the facts as they stand. A
  // tab folded under `to` (nested under it, its name numbered) is never
  // numbered again, whatever name it is numbered under: a rename of `to`
  // renames its chain (`chainRenames`), and a name a person gave one of them
  // is theirs.
  if (holder.under === to && numbered(holder.name))
    return unchanged(from, to, 'fold', successor.name)
  const mine = successor.work
  const theirs = holder.work
  if (
    mine?.standing === 'current' &&
    mine.from === from &&
    theirs?.standing === 'superseded' &&
    theirs.unit === mine.unit &&
    theirs.role === mine.role
  )
    return unchanged(from, to, 'role', successor.name)

  handedOverTo(byId, holder, to)
  standingRefusal(holder)
  const name = options.name?.trim() || holder.name
  if (holdsRole(holder)) return rolePlan(all, holder, successor, name, now)

  if (successor.work)
    refuse(
      `That tab works on the ${successor.work.kind} "${successor.work.label}": a tab that works on no wave or lane cannot hand over to it`
    )
  if (earlierOf(all, successor).some((e) => e.record.id !== from))
    refuse(
      `"${successor.name}" already has earlier sessions folded under it: a tab takes over from one tab. Nest this tab under it with clave_attach_session instead`
    )
  return foldPlan(all, byId, holder, successor, name)
}

function foldPlan(
  all: ReadonlyArray<HandoverRecord>,
  byId: Map<string, HandoverRecord>,
  from: HandoverRecord,
  to: HandoverRecord,
  name: string
): HandoverPlan {
  const earlier = earlierOf(all, from)
  // The rank `from` takes: past every rank folded under it and never below a
  // count one of them bears, so a chain with gaps keeps its ranks.
  const rank = Math.max(1, ...earlier.map((e) => e.rank + 1), ...earlier.map((e) => e.total))
  const total = rank + 1

  const renamed: { id: string; name: string }[] = []
  const rename = (r: HandoverRecord, next: string): void => {
    if (r.name !== next) renamed.push({ id: r.id, name: next })
  }
  for (const e of earlier) rename(e.record, numberedName(e.rank, total, name))
  rename(from, numberedName(rank, total, name))
  rename(to, name)

  // `to` takes `from`'s place, unless it sits above `from` already: under
  // its own descendant it would close a loop, so it keeps its own.
  const nested: { id: string; under: string | null }[] = []
  const nest = (r: HandoverRecord, under: string | null): void => {
    if (!same(r.under, under)) nested.push({ id: r.id, under })
  }
  if (!isAbove(byId, to.id, from)) nest(to, from.under ?? null)
  const folded = new Set(earlier.map((e) => e.record.id))
  const others = all.filter(
    (r) =>
      r.under === from.id && r.id !== from.id && r.id !== to.id && !r.hidden && !folded.has(r.id)
  )
  for (const e of earlier) nest(e.record, to.id)
  for (const r of others) nest(r, to.id)
  nest(from, to.id)

  const openers = handoverOpeners(all, from.id, to.id)
  return {
    from: from.id,
    to: to.id,
    kind: 'fold',
    name,
    changed: renamed.length + nested.length + openers.length > 0,
    renamed,
    nested,
    openers,
    work: [],
    fold: [...earlier.map((e) => e.record.id), from.id, ...others.map((r) => r.id)],
    placeSuccessor: 'before'
  }
}

/**
 * The names a rename of the tab `id` from `from` to `to` carries along
 * (PRDCT-5678): the chain is read by name (`earlierOf`, the « already handed
 * over » refusal, `takeoverRenames`), so a rename of the tab that holds it
 * renames, in the same act, the sessions numbered under its old name, and the
 * sidebar shows one name per chain. Those are the tabs nested directly under
 * `id`, not hidden, named `(k/N) <from>`, and, when `id` holds a role now, the
 * tabs superseded in that role of the same unit and named so; each becomes
 * `(k/N) <to>`, its rank and count kept. A tab numbered under another name is
 * never touched. Nothing when the name does not change or `to` is empty.
 */
export function chainRenames(
  all: ReadonlyArray<HandoverRecord>,
  id: string,
  from: string,
  to: string
): { id: string; name: string }[] {
  if (from === to || to.trim() === '') return []
  const holder = all.find((r) => r.id === id)
  const role = holder?.work?.standing === 'current' ? holder.work : null
  const out: { id: string; name: string }[] = []
  for (const r of all) {
    if (r.id === id) continue
    const n = numbered(r.name)
    if (!n || n.base !== from) continue
    const folded = r.under === id && !r.hidden
    const superseded =
      role !== null &&
      r.work?.standing === 'superseded' &&
      r.work.unit === role.unit &&
      r.work.role === role.role
    if (folded || superseded) out.push({ id: r.id, name: numberedName(n.rank, n.total, to) })
  }
  return out
}

/** A fact a handover tells the windows, as the server's events spell it. */
export type HandoverEvent =
  | { _tag: 'session.work_changed'; id: string; work: WorkAssignment | null }
  | { _tag: 'session.renamed'; id: string; name: string }
  | { _tag: 'session.nested'; id: string; under: string | null }
  | { _tag: 'session.opener_changed'; id: string; openedBy: string | null }

/**
 * The facts a written plan tells the windows, in the order the host wrote
 * them: a `session.work_changed` per work update, a `session.renamed` per
 * name, a `session.nested` per nest link, a `session.opener_changed` per
 * opener. The server's `HandOverSession` publishes them, and so does every
 * road that calls the host past the bus (a Clave server's own tools); none
 * for a plan already made.
 */
export function handoverEvents(
  plan: Pick<HandoverPlan, 'changed' | 'work' | 'renamed' | 'nested' | 'openers'>
): HandoverEvent[] {
  if (!plan.changed) return []
  return [
    ...plan.work.map(
      (u): HandoverEvent => ({ _tag: 'session.work_changed', id: u.id, work: u.work })
    ),
    ...plan.renamed.map(
      (r): HandoverEvent => ({ _tag: 'session.renamed', id: r.id, name: r.name })
    ),
    ...plan.nested.map(
      (n): HandoverEvent => ({ _tag: 'session.nested', id: n.id, under: n.under })
    ),
    ...plan.openers.map(
      (o): HandoverEvent => ({ _tag: 'session.opener_changed', id: o.id, openedBy: o.openedBy })
    )
  ]
}

/** Merge two lists of updates: each id where it first appears, with the
 *  later write's value. */
function merged(first: WorkUpdate[], second: WorkUpdate[]): WorkUpdate[] {
  const out = first.map((u) => ({ ...u }))
  for (const u of second) {
    const at = out.findIndex((o) => o.id === u.id)
    if (at === -1) out.push({ ...u })
    else out[at] = { ...u }
  }
  return out
}

function rolePlan(
  all: ReadonlyArray<HandoverRecord>,
  from: HandoverRecord,
  to: HandoverRecord,
  name: string,
  now: number
): HandoverPlan {
  const records: WorkRecord[] = all.map((r) => ({ id: r.id, work: r.work ?? undefined }))
  const pending = to.work
  const held = from.work!
  let work: WorkUpdate[]
  try {
    if (
      pending?.standing === 'pending' &&
      pending.from === from.id &&
      pending.unit === held.unit &&
      pending.role === held.role
    )
      work = applyWorkChange(records, to.id, { type: 'accept' }, now)
    else {
      const offered = applyWorkChange(records, from.id, { type: 'offer', to: to.id }, now)
      const after = records.map((r) => {
        const u = offered.find((o) => o.id === r.id)
        return u ? { id: r.id, work: u.work ?? undefined } : r
      })
      work = merged(offered, applyWorkChange(after, to.id, { type: 'accept' }, now))
    }
  } catch (error) {
    if (error instanceof WorkChangeRefusal) throw new HandoverRefusal(error.message)
    throw error
  }
  // The accept names the chain as any accept does; the name the handover
  // passes is read as `from`'s, the name the chain is numbered under.
  const names = new Map(all.map((r) => [r.id, r.name]))
  const renamed = takeoverRenames(
    records,
    work,
    to.id,
    { type: 'accept' },
    (id) => (id === from.id ? name : names.get(id)),
    new Set(all.filter((r) => !r.hidden).map((r) => r.name))
  ).filter((r) => names.get(r.id) !== r.name)
  return {
    from: from.id,
    to: to.id,
    kind: 'role',
    name,
    changed: true,
    renamed,
    nested: [],
    openers: handoverOpeners(all, from.id, to.id),
    work,
    fold: [],
    placeSuccessor: 'after'
  }
}
