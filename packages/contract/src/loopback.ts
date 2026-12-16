/**
 * The loopback domain (PRDCT-4500): a web page on this server's own loopback
 * (a tab's page, a group's view on `http://localhost:3000`), carried to a
 * window attached to the server. The window holds the page's port for as
 * long as it shows the page, renewing the hold before its time runs out,
 * and gets a page lease its requests travel under (`forward.ts`).
 *
 * - `HoldLoopbackForward`: hold (or renew `holdId` on) a loopback port. Only
 *   a port this server's own records name as a page is held: a tab's page, a
 *   group's view, a group terminal's declared address, or a page's extra
 *   `ports`. Any other is `LoopbackForwardRefused`.
 * - `ReleaseLoopbackForward`: let go of a hold; an unknown one is ignored.
 *
 * A server with nothing behind the domain answers `CapabilityUnavailable`.
 */
import { Schema } from 'effect'
import { Command } from '@structure-ai/cqrs'
import { ApiGroup, HttpCqrs } from '@structure-ai/http'
import { CapabilityUnavailable } from './errors'
import { isForwardLease } from './forward'

/** No page of this server names the port: nothing is carried. */
export class LoopbackForwardRefused extends Schema.TaggedError<LoopbackForwardRefused>()(
  'LoopbackForwardRefused',
  {
    port: Schema.Number,
    message: Schema.String
  }
) {}

const HoldId = Schema.String.pipe(Schema.minLength(1), Schema.maxLength(128))

/** A hold on a loopback port: the lease to reach it under, and how long the
 *  hold lives unless it is renewed. */
export const LoopbackForwardHold = Schema.Struct({
  holdId: Schema.String,
  lease: Schema.String.pipe(
    Schema.filter(isForwardLease, { message: () => 'Not a forward lease' })
  ),
  ttlMs: Schema.Number
})
export type LoopbackForwardHold = typeof LoopbackForwardHold.Type

export const HoldLoopbackForward = Command.define('HoldLoopbackForward', {
  payload: Schema.Struct({
    port: Schema.Number.pipe(Schema.int(), Schema.between(1, 65535)),
    holdId: Schema.optional(HoldId)
  }),
  success: LoopbackForwardHold,
  failure: Schema.Union(LoopbackForwardRefused, CapabilityUnavailable)
})

export const ReleaseLoopbackForward = Command.define('ReleaseLoopbackForward', {
  payload: Schema.Struct({ holdId: HoldId }),
  success: Schema.Void,
  failure: CapabilityUnavailable
})

export const loopbackGroup = ApiGroup.make('loopback')
  .add(HttpCqrs.commandEndpoint('hold', '/loopback/hold', HoldLoopbackForward))
  .add(HttpCqrs.commandEndpoint('release', '/loopback/release', ReleaseLoopbackForward))
