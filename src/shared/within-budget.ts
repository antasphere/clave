/** `promise` if it settles in `ms`, else `fallback`: a listing under a
 *  caller's deadline (the agents' tool bridge allows ten seconds) must not
 *  wait on one slow CLI for every harness. The work keeps running, so the
 *  next call finds it cached. */
export function withinBudget<T, F>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms)
    promise.then(resolve, () => resolve(fallback)).finally(() => clearTimeout(timer))
  })
}

/** What a launch listing waits for `agy models`, about 1.5 s on a good day. */
export const ANTIGRAVITY_LISTING_BUDGET_MS = 3_000

/** What a launch listing waits for Vibe's list: no longer than for
 *  Antigravity's, so Vibe adds nothing to the time the listing takes. Vibe's
 *  first read of an app's life takes four to six seconds (a Python process
 *  and a session of `vibe-acp` that never runs, `main/vibe-facts.ts`) and
 *  misses it: that listing says unavailable, the read goes on and is kept,
 *  and every listing after it is answered from the last list read
 *  (`provider-models.ts`). */
export const VIBE_LISTING_BUDGET_MS = 3_000

/** The models an agent's own CLI lists, for a launch listing: what `read`
 *  gives within the harness's budget, else `unavailable` (late, failed, or
 *  an empty list). One rule for the three roads of the listing (the window's,
 *  the Mac's own MCP server, a Clave server), so none waits longer than
 *  another. */
const LISTING_BUDGET_MS = {
  antigravity: ANTIGRAVITY_LISTING_BUDGET_MS,
  vibe: VIBE_LISTING_BUDGET_MS
} as const
export async function cliListWithinBudget<M>(
  harness: keyof typeof LISTING_BUDGET_MS,
  read: Promise<readonly M[]> | undefined
): Promise<readonly M[] | 'unavailable'> {
  if (!read) return 'unavailable'
  const listed = await withinBudget(read, LISTING_BUDGET_MS[harness], [] as readonly M[])
  return listed.length > 0 ? listed : 'unavailable'
}

/** Antigravity's and Vibe's lists for a listing, each asked of its CLI
 *  through `read` (the window's `adaptersModels`) and waited for no longer
 *  than its budget. Both are started here, before either is awaited, so
 *  neither waits on the other, nor on whatever the caller reads beside them. */
export function cliListings<M>(
  read: (adapterId: 'antigravity-chat' | 'vibe-chat') => Promise<readonly M[]> | undefined
): {
  antigravity: Promise<readonly M[] | 'unavailable'>
  vibe: Promise<readonly M[] | 'unavailable'>
} {
  return {
    antigravity: cliListWithinBudget('antigravity', read('antigravity-chat')),
    vibe: cliListWithinBudget('vibe', read('vibe-chat'))
  }
}
