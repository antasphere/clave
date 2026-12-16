/**
 * The loopback pages this server lets a client reach through
 * `/forward/<lease>/…` (PRDCT-4473). Whoever starts such a page on this
 * machine (a Slideless preview, later others) registers its port and hands
 * the lease to the client; the route resolves the lease and nothing else.
 *
 * The target is always this machine's own loopback: there is no way to
 * register a host, so a lease can never be turned into a road to another
 * machine. A lease is 16 random bytes, which a caller holding the server's
 * token still cannot guess for a page it was never told about.
 *
 * A lease has a mode. A PREVIEW lease (`register`) is a page this server
 * started itself: the route rewrites its `Host` and `Origin` and keeps every
 * credential away from it. A PAGE lease (`registerPage`, PRDCT-4500) is a
 * web page a tab or a group of this server shows (a dev server on
 * `localhost:3000`): the route relays the request the page's own browser
 * would send, its `Host`, `Origin`, cookie and authorization, and the
 * page's `Set-Cookie` lines back. Which ports may get a page lease is
 * `loopback-holds.ts`' rule, never the caller's.
 *
 * Imports `node:crypto` only, so the entries build it without Effect
 * (`@clave/server/forward-registry`).
 */
import { randomBytes } from 'node:crypto'

/** Which loopback address answered a page lease last: the app may listen on
 *  the IPv4 loopback only, or on the IPv6 one only. */
export type LoopbackAddress = '127.0.0.1' | '::1'

export interface ForwardTarget {
  readonly port: number
  readonly mode: 'preview' | 'page'
  /** Page mode only: the loopback address that last accepted a connection
   *  on `port`, remembered by the route and forgotten when it stops
   *  accepting. Absent until the route resolved it. */
  address?: LoopbackAddress
}

export interface ForwardLease {
  readonly lease: string
  readonly release: () => void
}

const checkPort = (port: number): void => {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error(`A forward needs a port between 1 and 65535, not ${String(port)}.`)
}

export class ForwardRegistry {
  private readonly targets = new Map<string, ForwardTarget>()

  /** Register a loopback port this server itself serves; the lease is 16 random bytes in hex. */
  register(port: number): ForwardLease {
    return this.add(port, 'preview')
  }

  /** Register a loopback port a page of this server names (PRDCT-4500): the
   *  same validation and the same lease, relayed in page mode. */
  registerPage(port: number): ForwardLease {
    return this.add(port, 'page')
  }

  resolve(lease: string): ForwardTarget | undefined {
    return this.targets.get(lease)
  }

  size(): number {
    return this.targets.size
  }

  private add(port: number, mode: ForwardTarget['mode']): ForwardLease {
    checkPort(port)
    const lease = randomBytes(16).toString('hex')
    const target: ForwardTarget = { port, mode }
    this.targets.set(lease, target)
    return {
      lease,
      // Idempotent, and it only ever removes its own entry.
      release: () => {
        if (this.targets.get(lease) === target) this.targets.delete(lease)
      }
    }
  }
}
