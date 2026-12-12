/**
 * The holds of the previews a server runs (PRDCT-4472), factored out of the
 * artefact service so a group's pages are served by the same machinery
 * (PRDCT-6246): the first hold of a target starts its preview and registers
 * its port with the forwarder (`ForwardRegistry`), a hold lives `HOLD_TTL_MS`
 * unless renewed, a target that lost its last hold is kept `LINGER_MS` when
 * someone may come back to it (`awaited`) and stopped at once otherwise, and
 * a preview that dies under its holders is said to their owners (`exited`).
 *
 * An owner is whoever holds: a session id for an artefact, `page:<key>` for
 * a page. Several sets of holds may share one `PreviewServers`; each knows
 * only the targets it started. Imports no Electron.
 */
import { randomUUID } from 'node:crypto'
import type { ForwardRegistry } from '@clave/server/forward-registry'
import type { PreviewServers } from './preview-servers'
import { ArtefactRefusal } from './refusal'

/** How long a hold lives unless it is renewed. */
export const HOLD_TTL_MS = 90_000
/** How often the holds past their time are dropped. */
export const SWEEP_MS = 15_000
/** How long a preview nobody holds is kept running: a person who looks at
 *  another tab and comes back finds the page at once, where a stop at the
 *  last release would start the preview again at every return. */
export const LINGER_MS = 60_000

export interface PreviewHoldsDeps {
  readonly servers: Pick<PreviewServers, 'serve' | 'release'>
  readonly forwards: ForwardRegistry
  readonly now: () => number
  /** Run before the first serve (the artefacts write their preview host). */
  readonly beforeServe?: () => void
  /** Whether a target nobody holds is worth keeping a minute. */
  readonly awaited: (target: string) => boolean
  /** A preview died under its holders: the owners that held it, told once each. */
  readonly onExited: (target: string, owners: ReadonlySet<string>) => void
}

export interface PreviewLease {
  readonly holdId: string
  readonly lease: string
  readonly url: string
  readonly ttlMs: number
}

export interface PreviewHolds {
  /** Hold a target for an owner, or renew the owner's hold `holdId` on it. */
  hold(owner: string, holdId: string | undefined, target: string): Promise<PreviewLease>
  /** Drop one hold of the owner's; another owner's hold is left alone. */
  release(owner: string, holdId: string): void
  /** Every hold of the owner, or only those on `target`. */
  dropOwner(owner: string, target?: string): void
  /** The target may have lost its last hold: kept a minute or stopped. */
  noteIfUnheld(target: string): void
  /** The preview of the target exited: forget it, tell its holders' owners. */
  exited(target: string): void
  /** Whether a preview of the target runs under these holds. */
  serving(target: string): boolean
  sweep(): void
  clear(): void
}

interface Hold {
  readonly owner: string
  readonly target: string
  expiresAt: number
}

interface Preview {
  readonly target: string
  /** What `PreviewServers` named this hold on the child. */
  readonly holder: string
  readonly url: string
  readonly lease: string
  readonly releaseLease: () => void
}

const portOf = (url: string): number => Number(new URL(url).port)

export function createPreviewHolds(deps: PreviewHoldsDeps): PreviewHolds {
  const { servers, now } = deps
  const holds = new Map<string, Hold>()
  const previews = new Map<string, Preview>()
  /** A target → when its last hold went; stopped by the sweep `LINGER_MS` later. */
  const idleSince = new Map<string, number>()
  const starting = new Map<string, Promise<Preview>>()

  const previewFor = (target: string): Promise<Preview> => {
    const running = previews.get(target)
    if (running) return Promise.resolve(running)
    const pending = starting.get(target)
    if (pending) return pending
    const start = (async (): Promise<Preview> => {
      deps.beforeServe?.()
      let served: { url: string; holder: string }
      try {
        served = await servers.serve(target)
      } catch (error) {
        throw new ArtefactRefusal(error instanceof Error ? error.message : String(error))
      }
      // The first hold of a running preview registers its port: the window
      // reaches it through the forwarder, never on this machine's loopback.
      const { lease, release } = deps.forwards.register(portOf(served.url))
      const preview: Preview = {
        target,
        holder: served.holder,
        url: served.url,
        lease,
        releaseLease: release
      }
      previews.set(target, preview)
      return preview
    })().finally(() => starting.delete(target))
    starting.set(target, start)
    return start
  }

  /** The preview's end, whatever ended it: its lease goes with it. */
  const forgetPreview = (target: string): Preview | undefined => {
    const preview = previews.get(target)
    if (!preview) return undefined
    previews.delete(target)
    preview.releaseLease()
    return preview
  }

  const stopNow = (target: string): void => {
    idleSince.delete(target)
    const preview = forgetPreview(target)
    if (preview) servers.release(target, preview.holder)
  }

  const noteIfUnheld = (target: string): void => {
    for (const hold of holds.values()) if (hold.target === target) return
    if (!previews.has(target)) return
    if (!deps.awaited(target)) stopNow(target)
    else if (!idleSince.has(target)) idleSince.set(target, now())
  }

  const dropHold = (holdId: string): void => {
    const hold = holds.get(holdId)
    if (!hold) return
    holds.delete(holdId)
    noteIfUnheld(hold.target)
  }

  return {
    hold: async (owner, holdId, target) => {
      const known = holdId === undefined ? undefined : holds.get(holdId)
      const preview = await previewFor(target)
      // Held again: a preview that was waiting out its minute stays.
      idleSince.delete(target)
      if (known && known.owner === owner && known.target === target) {
        known.expiresAt = now() + HOLD_TTL_MS
        return { holdId: holdId!, lease: preview.lease, url: preview.url, ttlMs: HOLD_TTL_MS }
      }
      const id = randomUUID()
      holds.set(id, { owner, target, expiresAt: now() + HOLD_TTL_MS })
      return { holdId: id, lease: preview.lease, url: preview.url, ttlMs: HOLD_TTL_MS }
    },
    release: (owner, holdId) => {
      if (holds.get(holdId)?.owner === owner) dropHold(holdId)
    },
    dropOwner: (owner, target) => {
      for (const [holdId, hold] of [...holds])
        if (hold.owner === owner && (target === undefined || hold.target === target))
          dropHold(holdId)
    },
    noteIfUnheld,
    exited: (target) => {
      idleSince.delete(target)
      forgetPreview(target)
      const told = new Set<string>()
      for (const [holdId, hold] of [...holds]) {
        if (hold.target !== target) continue
        holds.delete(holdId)
        told.add(hold.owner)
      }
      deps.onExited(target, told)
    },
    serving: (target) => previews.has(target),
    sweep: () => {
      const at = now()
      for (const [holdId, hold] of [...holds]) if (hold.expiresAt <= at) dropHold(holdId)
      for (const [target, since] of [...idleSince]) if (at - since >= LINGER_MS) stopNow(target)
    },
    clear: () => {
      holds.clear()
      idleSince.clear()
      for (const target of [...previews.keys()]) forgetPreview(target)
    }
  }
}
