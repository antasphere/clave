/**
 * The holds a window keeps on a loopback port of this server it shows as a
 * web page (PRDCT-4500), modelled on the artefacts' preview holds
 * (`src/main/artefacts/preview-holds.ts`). A window that shows a tab's page
 * or a group's view on `http://localhost:<port>` holds that port, renews the
 * hold before its time runs out, and stops renewing it when it stops showing
 * the page (the hold then runs out; a release exists and a window may call
 * it, none does today); the hold answers a page lease (`ForwardRegistry.registerPage`) the
 * window's requests then travel under.
 *
 * Only a port this server's own records name as a page may be held
 * (`allowed`, read at each call, `allowed-ports.ts`): a caller holding the
 * server's token still cannot open a road to any other port of this
 * machine. One lease per port, shared by every holder of that port; when
 * the last hold of a port goes, released or expired, the lease goes too.
 * A port whose page was taken off loses its lease at the next sweep, within
 * `sweepMs`. A stream already open on it is not cut: the registry is read
 * when a request starts, so only the next request is refused.
 *
 * No Effect: the entries build it beside the registry.
 */
import { randomBytes } from 'node:crypto'
import type { ForwardLease, ForwardRegistry } from './registry'

/** How long a hold lives unless it is renewed. */
export const LOOPBACK_HOLD_TTL_MS = 90_000
/** How often the holds past their time, and the ports no longer allowed, are dropped. */
export const LOOPBACK_SWEEP_MS = 30_000

/** The refusal of a port no page of this server names. */
export class LoopbackForwardRefusal extends Error {
  readonly port: number
  constructor(port: number) {
    super(`No tab or group of this server has a page on port ${port}.`)
    this.name = 'LoopbackForwardRefusal'
    this.port = port
  }
}

export interface LoopbackHoldsDeps {
  readonly forwards: ForwardRegistry
  /** The loopback ports this server's own records name as pages, read at each call. */
  readonly allowed: () => ReadonlySet<number>
  readonly now?: () => number
  /** Default `LOOPBACK_HOLD_TTL_MS`. */
  readonly ttlMs?: number
  /** Default `LOOPBACK_SWEEP_MS`, an unref'd timer; 0 = no timer (tests). */
  readonly sweepMs?: number
}

export interface LoopbackHold {
  readonly holdId: string
  readonly lease: string
  readonly ttlMs: number
}

interface Hold {
  readonly port: number
  expiresAt: number
}

export class LoopbackHolds {
  private readonly forwards: ForwardRegistry
  private readonly allowed: () => ReadonlySet<number>
  private readonly now: () => number
  private readonly ttlMs: number
  private readonly holds = new Map<string, Hold>()
  private readonly leases = new Map<number, ForwardLease>()
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(deps: LoopbackHoldsDeps) {
    this.forwards = deps.forwards
    this.allowed = deps.allowed
    this.now = deps.now ?? Date.now
    this.ttlMs = deps.ttlMs ?? LOOPBACK_HOLD_TTL_MS
    const sweepMs = deps.sweepMs ?? LOOPBACK_SWEEP_MS
    if (sweepMs > 0) {
      this.timer = setInterval(() => this.sweep(), sweepMs)
      this.timer.unref?.()
    }
  }

  /** Hold `port`, or renew the hold `holdId` on it. Throws
   *  `LoopbackForwardRefusal` when no page of this server names the port. */
  hold(port: number, holdId?: string): LoopbackHold {
    const allowed = this.allowed()
    this.sweepWith(allowed)
    if (!allowed.has(port)) throw new LoopbackForwardRefusal(port)
    let lease = this.leases.get(port)
    if (!lease) {
      lease = this.forwards.registerPage(port)
      this.leases.set(port, lease)
    }
    const expiresAt = this.now() + this.ttlMs
    const known = holdId === undefined ? undefined : this.holds.get(holdId)
    if (known && known.port === port) {
      known.expiresAt = expiresAt
      return { holdId: holdId!, lease: lease.lease, ttlMs: this.ttlMs }
    }
    const id = randomBytes(16).toString('hex')
    this.holds.set(id, { port, expiresAt })
    return { holdId: id, lease: lease.lease, ttlMs: this.ttlMs }
  }

  /** Let go of a hold; an unknown one is ignored. */
  release(holdId: string): void {
    const hold = this.holds.get(holdId)
    if (hold) {
      this.holds.delete(holdId)
      this.releaseIfUnheld(hold.port)
    }
    this.sweep()
  }

  /** Every hold and every lease, and the timer: the server is stopping. */
  closeAll(): void {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    this.holds.clear()
    for (const lease of this.leases.values()) lease.release()
    this.leases.clear()
  }

  /** Drop the holds past their time, and the leases of the ports no page
   *  names any more. The records are not read when nothing is held. */
  sweep(): void {
    if (this.holds.size === 0 && this.leases.size === 0) return
    let allowed: ReadonlySet<number>
    try {
      allowed = this.allowed()
    } catch {
      // The records could not be read: the roads close rather than stay
      // open on a reading nobody made. The next hold opens them again.
      allowed = new Set()
    }
    this.sweepWith(allowed)
  }

  private sweepWith(allowed: ReadonlySet<number>): void {
    const at = this.now()
    for (const [id, hold] of [...this.holds])
      if (hold.expiresAt <= at || !allowed.has(hold.port)) this.holds.delete(id)
    for (const port of [...this.leases.keys()])
      if (!allowed.has(port)) this.dropLease(port)
      else this.releaseIfUnheld(port)
  }

  private releaseIfUnheld(port: number): void {
    for (const hold of this.holds.values()) if (hold.port === port) return
    this.dropLease(port)
  }

  private dropLease(port: number): void {
    const lease = this.leases.get(port)
    if (!lease) return
    this.leases.delete(port)
    lease.release()
  }
}
