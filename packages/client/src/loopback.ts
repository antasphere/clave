/**
 * The loopback domain of the client (PRDCT-4500): a web page on the server's
 * own loopback, held by a window for as long as it shows it. `hold` answers
 * the page lease the window's requests travel under (and is renewed with its
 * `holdId` before `ttlMs` runs out), `release` lets go. A port no page of the
 * server names is thrown as the contract's `LoopbackForwardRefused`, a server
 * that carries no such page as `CapabilityUnavailable`.
 */
import type { LoopbackForwardHold } from '@clave/contract/loopback'
import type { Call } from './call'

export interface LoopbackClient {
  readonly hold: (port: number, holdId?: string) => Promise<LoopbackForwardHold>
  readonly release: (holdId: string) => Promise<void>
}

export const loopbackClient = (call: Call): LoopbackClient => ({
  hold: (port, holdId) =>
    call((c) => c.loopback.hold({ payload: { port, ...(holdId !== undefined && { holdId }) } })),
  release: (holdId) =>
    call((c) => c.loopback.release({ payload: { holdId } })).then(() => undefined)
})
