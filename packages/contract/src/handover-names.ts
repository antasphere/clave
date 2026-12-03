/**
 * The names a handover gives (PRDCT-5678). A tab that takes over from another
 * takes its name, and the sessions it took over from are numbered under it:
 * `(k/N) <name>`, k the rank of that session in the chain, N the number of
 * sessions the chain counts with the one that holds the name now. The name
 * alone is the tab a message is addressed by; a numbered one is history.
 *
 * Both the fold (`handover-rules.ts`) and the work rules' accept
 * (`takeoverRenames` in `work-rules.ts`) read and write names through this
 * module, so a chain is numbered one way whoever made it. It reads nothing
 * else: plain TypeScript, no import of either rule module.
 *
 * Before this module a work handover named its predecessor `<name> · gen <j>`
 * (`legacyGeneration` reads it), and a chain folded by hand was numbered as
 * here; both are continued, never renamed out of their ranks.
 */

/** A numbered name, read: its rank, the chain's count, and the name it is
 *  numbered under. */
export interface NumberedName {
  rank: number
  total: number
  base: string
}

const NUMBERED = /^\((\d{1,4})\/(\d{1,4})\) (.+)$/

/**
 * `(k/N) <base>` read, or null when the name is not one. A rank is never the
 * last of its chain (the last holds the name alone), so `1 <= k < N`; a name
 * that breaks it is a name a person chose, never a rank.
 */
export function numbered(name: string): NumberedName | null {
  const match = NUMBERED.exec(name)
  if (!match) return null
  const rank = Number(match[1])
  const total = Number(match[2])
  if (rank < 1 || rank >= total) return null
  return { rank, total, base: match[3] }
}

/** The name of the session of rank `rank` in a chain of `total` under `base`. */
export function numberedName(rank: number, total: number, base: string): string {
  return `(${rank}/${total}) ${base}`
}

/**
 * The rank of a name the work rules gave before the numbering,
 * `<base> · gen <j>` with j a whole number from 1, or null when the name is
 * not one of `base`'s.
 */
export function legacyGeneration(name: string, base: string): number | null {
  const prefix = `${base} · gen `
  if (!name.startsWith(prefix)) return null
  const rest = name.slice(prefix.length)
  if (!/^\d{1,4}$/.test(rest)) return null
  const j = Number(rest)
  return j >= 1 ? j : null
}
