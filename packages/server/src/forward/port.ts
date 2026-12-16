/**
 * The loopback port (PRDCT-4500): what the server needs from whoever lets a
 * window hold a web page on this machine's loopback. The entries give a
 * `LoopbackHolds` (`loopback-holds.ts`) built on the same `ForwardRegistry`
 * the forward route reads; a server with nothing behind it runs on
 * `LoopbackForwardPort.none`, which refuses every call as unavailable.
 */
import { Context, Layer } from 'effect'
import { CapabilityUnavailable } from '@clave/contract/errors'
import type { LoopbackForwardHold } from '@clave/contract/loopback'

export interface LoopbackForwardService {
  /** Hold (or renew `holdId` on) a loopback port a page of this server names.
   *  Throws `LoopbackForwardRefusal` for any other port. */
  readonly hold: (
    port: number,
    holdId?: string
  ) => LoopbackForwardHold | Promise<LoopbackForwardHold>
  /** Let go of a hold; an unknown one is ignored. */
  readonly release: (holdId: string) => void | Promise<void>
}

const NO_LOOPBACK = new CapabilityUnavailable({
  capability: 'loopback',
  message: 'This server carries no page of its own loopback.'
})
const refuse = (): Promise<never> => Promise.reject(NO_LOOPBACK)

export class LoopbackForwardPort extends Context.Tag('@clave/server/LoopbackForward')<
  LoopbackForwardPort,
  LoopbackForwardService
>() {
  static layer(service: LoopbackForwardService): Layer.Layer<LoopbackForwardPort> {
    return Layer.succeed(LoopbackForwardPort, service)
  }
  /** A server with no loopback pages behind it: every call says so. */
  static readonly none: LoopbackForwardService = { hold: refuse, release: refuse }
}
