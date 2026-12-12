/**
 * What a Clave server may be called (PRDCT-4241): the name a routine's
 * `runsOn` field places it by, so it is matched trimmed and case-insensitively
 * and must be one word of letters, digits, dots, underscores and dashes, up
 * to 63 (the install script's own rule for `--server-name`). `every` is
 * reserved: it is the word that places a routine on every machine. Pure and
 * free of Effect on purpose: the server entry applies it at boot, where no
 * Effect module may load (`src/main/server/lazy-load.test.ts`);
 * `server-info.ts` re-exports it.
 */
const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/

/** The word that places a routine on every machine that reads its file. */
export const RUNS_EVERYWHERE = 'every'

/** Whether `value` may name a server: one word, the install script's rule, not `every`. */
export function isServerName(value: unknown): value is string {
  return (
    typeof value === 'string' && SERVER_NAME.test(value) && value.toLowerCase() !== RUNS_EVERYWHERE
  )
}

/** The sentence a refused name gets. */
export const SERVER_NAME_RULE =
  'A server name is one word of letters, digits, dots, underscores and dashes, up to 63, and not "every".'

/** The prefix of a placement on a workspace (PRDCT-6246): `workspace:<key>`
 *  runs the routine on the server whose registry holds a workspace with
 *  exactly that key, compared case-sensitively. */
export const WORKSPACE_PLACEMENT_PREFIX = 'workspace:'

/** What a workspace key may be (PRDCT-5822), the registry's own rule. */
const WORKSPACE_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/** The key a `workspace:<key>` placement names; null when `runsOn` is not
 *  such a placement, `false` when it is one whose key breaks the rule. */
export function workspacePlacementKey(runsOn: string): string | null | false {
  const value = runsOn.trim()
  if (!value.toLowerCase().startsWith(WORKSPACE_PLACEMENT_PREFIX)) return null
  const key = value.slice(WORKSPACE_PLACEMENT_PREFIX.length)
  return WORKSPACE_KEY.test(key) ? key : false
}

/** The workspace id a routine of the machine itself is listed with
 *  (PRDCT-6246): an add-on's `for: machine` routine, read once per server
 *  outside any workspace. Never empty, so an app from before it keys it as a
 *  workspace no window has and leaves it out, rather than failing on an empty
 *  id; no registry gives a workspace this id (a registry id is a UUID). */
export const MACHINE_ROUTINE_WORKSPACE = '@machine'

/** A routine's workspace as its declaration gives it, or undefined when it
 *  has none: the machine's own routine, or the empty id a server from before
 *  `MACHINE_ROUTINE_WORKSPACE` lists it with. Every lookup of a routine's
 *  workspace (its settings, its account, the tab its run opens) goes through it. */
export function routineWorkspace(id: string | null | undefined): string | undefined {
  return id && id !== MACHINE_ROUTINE_WORKSPACE ? id : undefined
}
