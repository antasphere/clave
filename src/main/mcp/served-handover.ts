/**
 * A handover on the Mac's served tools (PRDCT-5678): what `clave_open_session`
 * with `handover` and `clave_hand_over` on a tab that works on no wave or lane
 * share. The rule that decides (`@clave/contract/handover-rules`) runs on the
 * server through the typed client, which writes the records and tells the
 * windows; what is left here is main's own memory of the openers and the
 * rows. A refusal comes back as the tool's error in the rule's own words.
 */
import type { HandoverPlan, HandoverPreview } from '@clave/contract/handover-rules'
import { withNested } from '@clave/contract/nest-rules'
import { layoutRowIds } from '@clave/contract/sidebar/ops'
import { successorRows } from '../../shared/handover-tools'
import { type Ctx, tagOf } from './served-core'

function refusal(err: unknown, id: string): unknown {
  const tag = tagOf(err)
  if (tag === 'HandoverRefused')
    return new Error((err as { message?: string }).message || 'The records refused the handover')
  if (tag === 'SessionNotFound')
    return new Error(`No session with id "${(err as { id?: string }).id ?? id}"`)
  return err
}

/** What a successor of `from` will inherit; refused as the handover would
 *  refuse on `from`'s side. */
export async function previewHandOver(ctx: Ctx, from: string): Promise<HandoverPreview> {
  try {
    return await ctx.api.sessions.previewHandOver(from)
  } catch (err) {
    throw refusal(err, from)
  }
}

/**
 * The handover made on the server, then main's memory brought in line with
 * the records: each opener the plan re-pointed (forgotten when cleared), and
 * every tab main remembers `from` opening answers `to` now, a tab this Mac
 * opened on a Clave server among them, which only that memory names.
 */
export async function handOver(
  ctx: Ctx,
  from: string,
  to: string,
  options: { name?: string }
): Promise<HandoverPlan> {
  let plan: HandoverPlan
  try {
    plan = await ctx.api.sessions.handOver(from, to, options)
  } catch (err) {
    throw refusal(err, from)
  }
  if (!plan.changed) return plan
  for (const o of plan.openers)
    if (o.openedBy) ctx.shell.setParent(o.id, o.openedBy)
    else ctx.shell.forgetParent(o.id)
  // A link the record never carried, `to` answering `from` in main's memory
  // alone: `to` takes what `from` answers there, or nobody.
  if (ctx.shell.parentOf(to) === from) {
    const above = ctx.shell.parentOf(from)
    if (above) ctx.shell.setParent(to, above)
    else ctx.shell.forgetParent(to)
  }
  for (const child of ctx.shell.childrenOf(from)) if (child !== to) ctx.shell.setParent(child, to)
  return plan
}

/**
 * The rows placed in the window that holds `from`: `to`'s, with the tabs
 * nested under it, against `from`'s,
 * then, for a fold, the folded rows with the tabs nested under them right
 * after `to`, only the rows of that window's layout (`withNested`: a tab
 * nested from another window stays in that window). Best effort, as after
 * an open: the handover is the tool's work. Answers the group `to` sits in,
 * null when none or when the placement failed. A handover already made
 * moves no row (PRDCT-5678).
 */
export async function placeHandover(
  ctx: Ctx,
  key: string,
  from: string,
  to: string,
  plan: HandoverPlan
): Promise<string | null> {
  try {
    const fromSession = await ctx.api.sessions.get(from)
    const windowKey = fromSession.windowKey || key
    const rowsOf = async (rows: Set<string>): Promise<{ id: string; under: string | null }[]> =>
      (await ctx.api.sessions.list())
        .filter((s) => rows.has(s.id))
        .map((s) => ({ id: s.id, under: ctx.shell.record(s.id)?.spawnedBy ?? null }))
    // `to` with the tabs nested under it, as an attach places a tab.
    const current = await ctx.api.sidebar.getLayout(windowKey)
    // A handover already made moves no row: the rows are where it put them.
    if (!plan.changed) return current.groups.find((g) => g.sessionIds.includes(to))?.id ?? null
    const before = new Set(layoutRowIds(current))
    let layout = await ctx.api.sidebar.moveItems({
      windowKey,
      itemIds: successorRows(await rowsOf(before), to, from, plan.fold),
      targetId: from,
      position: plan.placeSuccessor
    })
    if (plan.kind === 'fold') {
      const rows = new Set(layoutRowIds(layout))
      const records = await rowsOf(rows)
      layout = await ctx.api.sidebar.moveItems({
        windowKey,
        itemIds: withNested(
          records,
          plan.fold.filter((id) => rows.has(id))
        ),
        targetId: to,
        position: 'after'
      })
    }
    return layout.groups.find((g) => g.sessionIds.includes(to))?.id ?? null
  } catch {
    // The handover is written; where the rows sit is left as it was.
    return null
  }
}
