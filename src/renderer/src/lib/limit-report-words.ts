import type { UsageWindow } from '../../../preload/index.d'
import { scopeFamily, type LimitReport } from '../../../shared/limit-report'
import { capName, capOutLabel, formatResetIn } from '../store/usage-store'

/**
 * How a cap that is out is named on the proposal badge, in the first wave's
 * words (PRDCT-4254, `capOutLabel`): "Fable out · back in 2d 5h". The poll's
 * read of the session's own view names the cap when it shows one out; before
 * that read lands, the CLI's report does (PRDCT-4302): the family it named
 * and the return it gave, or the credits, or the bare word.
 */
export function limitOutLabel(
  report: LimitReport | null | undefined,
  stopping: UsageWindow | null,
  now: number = Date.now()
): string {
  if (stopping) return capOutLabel(stopping, { now })
  if (!report) return 'Out'
  const back = report.resetsAt ? formatResetIn(report.resetsAt, now) : null
  const family = scopeFamily(report.scope)
  if (family) return back ? `${family} out · back ${back}` : `${family} out`
  // The credits, the shared caps or an unnamed refusal: the account is out;
  // "out of usage credits" is retired (ADR 0002).
  return back ? `Out · back ${back}` : 'Out'
}

/** `limitOutLabel` in the three pieces the pane header's pill draws apart
 *  (PRDCT-5393): the cap that is out, the words that join the time to it,
 *  and the time. The pill shows "Fable out · 2d 5h" and keeps "back in " for
 *  screen readers and its tooltip; `out · back + when` is the label itself. */
export interface LimitOutWords {
  /** "Fable out", "Overall out", "Out". */
  out: string
  /** "back in " before a time in hours or days, "back " before "shortly",
   *  empty when no return is known. */
  back: string
  /** "2d 5h", "shortly", or null when no return is known. */
  when: string | null
}

export function limitOutWords(
  report: LimitReport | null | undefined,
  stopping: UsageWindow | null,
  now: number = Date.now()
): LimitOutWords {
  const words = (out: string, resetIn: string | null): LimitOutWords => {
    if (!resetIn) return { out, back: '', when: null }
    // `formatResetIn` writes "in 2d 5h", or "shortly" under a minute.
    const inTime = resetIn.startsWith('in ')
    return { out, back: inTime ? 'back in ' : 'back ', when: inTime ? resetIn.slice(3) : resetIn }
  }
  if (stopping) return words(`${capName(stopping)} out`, formatResetIn(stopping.resetsAt, now))
  if (!report) return words('Out', null)
  const family = scopeFamily(report.scope)
  return words(
    family ? `${family} out` : 'Out',
    report.resetsAt ? formatResetIn(report.resetsAt, now) : null
  )
}
