/**
 * What a provider's own limit report says about WHICH cap stopped the turn
 * (ADR 0002, PRDCT-4302). The CLI used to reach the window as a bare yes;
 * the policy then knew one lever, the account. A quota is per account and
 * model family, so the report carries its scope and the policy picks its
 * rung from it: a family's cap offers another model of the same account
 * first, a shared cap or the org's credits offer another account.
 *
 * Shared by main (which parses the frame), the preload (which carries the
 * report on both transports) and the renderer (which resolves `unknown` and
 * `shared` against the forced read of the session's own view, since the
 * CLI's enum has no Fable value and types a Fable rejection as a plain week).
 */
export type LimitScope =
  /** A cap every model of the account draws on: the 5-hour block, the week. */
  | 'shared'
  /** One model family's weekly cap (`Fable`, `Opus`, `Sonnet`), as the service names it. */
  | { family: string }
  /** The org's or the seat's usage credits: the account as a whole. */
  | 'credits'
  /** The CLI said it was refused and nothing more. */
  | 'unknown'

export interface LimitReport {
  scope: LimitScope
  /** When the cap comes back, in milliseconds since the epoch, when the report says. */
  resetsAt?: number
}

/** The family a scope names, or null for a shared, credits or unknown one. */
export function scopeFamily(scope: LimitScope): string | null {
  return typeof scope === 'object' ? scope.family : null
}

/** Whether two scopes say the same thing. */
export function sameScope(a: LimitScope, b: LimitScope): boolean {
  if (typeof a === 'object' || typeof b === 'object') {
    return typeof a === 'object' && typeof b === 'object' && a.family === b.family
  }
  return a === b
}

/** Whether two reports say the same thing: the store keeps the one it has. */
export function sameReport(a: LimitReport | null, b: LimitReport | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return sameScope(a.scope, b.scope) && a.resetsAt === b.resetsAt
}

/** A report as it crosses the wire (the IPC payload and the server event
 *  carry `scope` and an optional `resetsAt` flat): the report, with no
 *  `resetsAt` key when the wire had none. */
export function reportFromWire(wire: { scope: LimitScope; resetsAt?: number }): LimitReport {
  return wire.resetsAt !== undefined
    ? { scope: wire.scope, resetsAt: wire.resetsAt }
    : { scope: wire.scope }
}

/** The scope as one word, for a key or a log line: `shared`, `credits`,
 *  `unknown`, `family:Fable`. */
export function scopeKey(scope: LimitScope): string {
  return typeof scope === 'object' ? `family:${scope.family}` : scope
}

/** The longest family name a kept report may carry: the service's names are
 *  a word ("Fable", "Opus"); anything longer is not one of them. */
const FAMILY_MAX = 64

/**
 * A report as a tab's record keeps it (PRDCT-5399), read back from a file
 * anyone could have edited: the report whole when its scope is one of the
 * four and its return a finite time, else nothing. A malformed one is
 * dropped alone and the record loads whole, the rule the record's work
 * assignment follows (`withValidWork`): the wire refuses a whole listing
 * for one record it cannot decode.
 */
export function sanitizeLimitReport(value: unknown): LimitReport | undefined {
  if (!value || typeof value !== 'object') return undefined
  const v = value as { scope?: unknown; resetsAt?: unknown }
  let scope: LimitScope
  if (v.scope === 'shared' || v.scope === 'credits' || v.scope === 'unknown') scope = v.scope
  else if (v.scope && typeof v.scope === 'object') {
    const family = (v.scope as { family?: unknown }).family
    if (typeof family !== 'string' || !family.trim() || family.length > FAMILY_MAX) return undefined
    scope = { family }
  } else return undefined
  if (v.resetsAt === undefined) return { scope }
  return typeof v.resetsAt === 'number' && Number.isFinite(v.resetsAt)
    ? { scope, resetsAt: v.resetsAt }
    : undefined
}
