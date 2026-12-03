/**
 * The two work tools of PRDCT-4123, served by the server: `clave_set_work`
 * says which wave or lane a tab works on and in which role, `clave_hand_over`
 * offers a role to a successor, takes it over, or withdraws the offer. Each
 * maps onto the server's `ChangeSessionWork` through the typed client: the
 * rule that decides (`@clave/contract/work-rules`) runs there, the records
 * are rewritten there, and the windows follow through `session.work_changed`.
 * Any tab may assign or hand over to any tab of the server, as the messaging
 * tools reach any tab (PRDCT-4236); the call must carry a tab identity.
 * Since PRDCT-5678 `clave_hand_over` names its subject (`sessionId`, the
 * caller by default), and a subject that works on no wave or lane hands
 * over at once through `HandOverSession` (`served-handover.ts`).
 */
import type { WorkChange, WorkChangeResult } from '@clave/contract/work-rules'
import {
  handOverChange,
  handOverRequest,
  setWorkChange,
  workToolAnswer
} from '../../shared/work-tools'
import { handoverAnswer } from '../../shared/handover-tools'
import { ownSessionRef } from '../../shared/own-session-ref'
import { type Ctx, type Payload, getSession, str, tagOf } from './served-core'
import { handOver as handOverTab, placeHandover } from './served-handover'
import { parentOfSession } from './served-session-tools'

function callerOf(ctx: Ctx, tool: string): string {
  if (!ctx.callerSessionId)
    throw new Error(
      `${tool} must be called from inside a Clave agent tab — this request has no tab identity.`
    )
  return ctx.callerSessionId
}

async function changeWork(ctx: Ctx, id: string, change: WorkChange): Promise<WorkChangeResult> {
  try {
    return await ctx.api.sessions.changeWork(id, change)
  } catch (err) {
    const tag = tagOf(err)
    if (tag === 'WorkChangeRefused')
      throw new Error((err as { message?: string }).message || 'The records refused the change')
    if (tag === 'SessionNotFound') throw new Error(`No session with id "${id}"`)
    throw err
  }
}

async function setWork(ctx: Ctx, _key: string, p: Payload): Promise<unknown> {
  const caller = callerOf(ctx, 'clave_set_work')
  const ref = str(p.sessionId) ?? 'mine'
  const target = await getSession(ctx, ownSessionRef(ref, caller), ref)
  const change = setWorkChange(p, ctx.shell.record(caller)?.work?.unit)
  return workToolAnswer(target.id, await changeWork(ctx, target.id, change))
}

async function handOver(ctx: Ctx, key: string, p: Payload): Promise<unknown> {
  const caller = callerOf(ctx, 'clave_hand_over')
  const ref = str(p.sessionId) ?? 'mine'
  const subject = (await getSession(ctx, ownSessionRef(ref, caller), ref)).id
  const request = handOverRequest(p)
  if (request.type !== 'offer')
    return workToolAnswer(subject, await changeWork(ctx, subject, handOverChange(request)))
  // « mine » names the caller's own tab here as in sessionId (PRDCT-5678): a
  // successor that makes sure of the fold itself names its predecessor.
  const successor = await getSession(ctx, ownSessionRef(request.to, caller, 'to'), request.to)
  // A tab that works on no wave or lane hands over at once (PRDCT-5678): the
  // fold, remembered and placed as an open with handover is.
  if (!ctx.shell.record(subject)?.work) {
    const plan = await handOverTab(ctx, subject, successor.id, {})
    await ctx.shell.syncRecords?.()
    const groupId = await placeHandover(ctx, key, subject, successor.id, plan)
    return {
      sessionId: subject,
      to: successor.id,
      groupId,
      handover: handoverAnswer(plan, parentOfSession(ctx, successor.id))
    }
  }
  return workToolAnswer(
    subject,
    await changeWork(ctx, subject, handOverChange(request, successor.id))
  )
}

export const workTools = { setWork, handOver } as const
