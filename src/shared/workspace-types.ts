/** Workspace model shared between main and renderer.
 *
 * A workspace is a ROOT FOLDER (e.g. ~/.antasphere), not a .clave file: each
 * workspace carries one chosen profile file (.clave/workspaces/<name>.clave)
 * that defines its pinned groups and toolbar. Each WINDOW shows one workspace
 * at a time and scopes everything visible in it (sessions, groups, pins,
 * toolbar); a window's `activeWorkspaceId === null` if and only if no
 * workspaces are registered (the app then behaves as if the feature didn't
 * exist). Any number of windows may show the same workspace: a window is the
 * whole app once more, on whatever workspace the user picks for it.
 */
export interface Workspace {
  /** Stable uuid — sessions, groups, and pins are stamped with it. */
  id: string
  /** Display name; defaults to the cleaned basename of rootDir ("Antasphere"). */
  name: string
  /** Absolute, realpath-normalized root folder. Unique across the registry;
   *  nested roots are rejected at registration. */
  rootDir: string
  /** Absolute path to the chosen profile .clave file, or null for a bare
   *  workspace with no pins (sessions still scope to it). */
  profileFile: string | null
  createdAt: number
  /** The registry hint that names the same tree on another machine
   *  (PRDCT-5822): a laptop copy and a server copy carrying one key are
   *  proposed as a pair. Optional, unique in a registry, `isWorkspaceKey`. */
  key?: string
  /** The Claude account the workspace's sessions run on when none is picked
   *  (PRDCT-6183): the account's LABEL, which travels between machines where
   *  an id does not. Optional, `isClaudeAccountLabel`. Strict: never rotated
   *  away or replaced by the recommendation, and a label that no longer
   *  names exactly one account refuses the start (`workspaceAccountRefusal`).
   *  Registry only, never a `.clave` field. */
  claudeAccount?: string
}

/** What a workspace key may be (PRDCT-5822): a letter or a digit, then up
 *  to 127 letters, digits, dots, dashes and underscores. */
export const WORKSPACE_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export function isWorkspaceKey(value: unknown): value is string {
  return typeof value === 'string' && WORKSPACE_KEY_PATTERN.test(value)
}

/** What a workspace's Claude account label may be (PRDCT-6183): not blank,
 *  120 characters at most, no control character. */
export function isClaudeAccountLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 120 &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f]/.test(value)
  )
}

/** The label of the machine's own login, in any case: never a workspace's
 *  account (PRDCT-6183), as `clave account` refuses it too. */
export const isDefaultAccountLabel = (label: string): boolean =>
  label.trim().toLowerCase() === 'default'

/** The account a workspace's label names among a pool's (PRDCT-6183): the
 *  one account whose label is exactly that one (case-sensitive, as `clave
 *  account` matches), never the machine's own login (`default`), which is
 *  what a workspace naming no account runs on. `none` and `many` say why a
 *  label does not resolve. */
export function matchWorkspaceAccount<A extends { id: string; label: string }>(
  accounts: readonly A[],
  label: string
):
  | { ok: true; account: A }
  | { ok: false; why: 'none' }
  | { ok: false; why: 'many'; count: number } {
  const named = accounts.filter((a) => a.id !== 'default' && a.label === label)
  if (named.length === 1) return { ok: true, account: named[0] }
  return named.length === 0
    ? { ok: false, why: 'none' }
    : { ok: false, why: 'many', count: named.length }
}

/** What an agent's `clave_switch_account` with `any` answers on a tab of a
 *  workspace naming a Claude account, already on it (PRDCT-6183): `any` is
 *  not a pick, so the tab stays. */
export function workspaceAccountStays(workspace: string, label: string): string {
  return `The workspace "${workspace}" names the Claude account "${label}": "any" stays on it. Name another account to move this tab.`
}

/** Whether a start's failure is that refusal (`workspaceAccountRefusal`),
 *  so a window says the server's own sentence rather than a generic one. */
export const isWorkspaceAccountRefusal = (text: string): boolean =>
  /^The workspace ".*" names the Claude account ".*", which /.test(text)

/** The one sentence of a start refused because the workspace's label no
 *  longer names exactly one account (PRDCT-6183): the workspace's account is
 *  strict, so the start never falls back to Default or to another account.
 *  `workspace` is the workspace's name, or its id when the caller has none.
 *  Every path words it here: the spawn, both MCP servers, routines, a window. */
export function workspaceAccountRefusal(
  workspace: string,
  label: string,
  match: { why: 'none' } | { why: 'many'; count: number }
): string {
  return match.why === 'none'
    ? `The workspace "${workspace}" names the Claude account "${label}", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).`
    : `The workspace "${workspace}" names the Claude account "${label}", which ${match.count} accounts carry: rename one in Clave, then start again.`
}

/** The sentences of a refused add (PRDCT-5822), one per reason, plain
 *  English: the server answers them (`WorkspaceManager.add`) and a window
 *  shows them as they are (`serverWorkspaceError` in
 *  `renderer/src/lib/workspace-actions.ts`). */
export const ADD_WORKSPACE_REFUSALS = {
  notAbsolute: 'Choose an absolute folder.',
  notAFolder: 'That path is not a folder.',
  overlap: 'That folder overlaps a workspace already on this server.',
  invalidKey:
    'A workspace key starts with a letter or a digit and holds only letters, digits, dots, dashes and underscores, 128 at most.',
  invalidProfile: 'That profile file cannot be read as a .clave file.',
  tooBroad: 'Choose a project folder, not the root of the disk.',
  keyTaken: (key: string, root: string): string =>
    `The key ${key} already names the workspace at ${root}.`,
  keyOnRoot: (held: string, given: string): string =>
    `That folder is already a workspace with the key ${held}, not ${given}.`,
  keyNotProfile: (inFile: string, given: string): string =>
    `The profile file carries the key ${inFile}, not ${given}.`,
  // PRDCT-6183: the workspace's Claude account.
  invalidAccount:
    'A Claude account label is not blank, holds no control character and is 120 characters at most.',
  defaultAccount:
    "Default is the machine's own login, what a workspace naming no account already runs on: name another account.",
  accountUnknown: (label: string): string =>
    `No Claude account is labelled "${label}" on this server: add it first (clave account add).`,
  accountAmbiguous: (count: number, label: string): string =>
    `${count} Claude accounts are labelled "${label}": rename one in Clave, then run this again.`
} as const

/** Two workspaces of one list carrying the same key: a registry that may
 *  not be written (PRDCT-5822). */
export function hasDuplicateKey(workspaces: readonly { key?: string }[]): boolean {
  const seen = new Set<string>()
  for (const w of workspaces) {
    if (w.key === undefined) continue
    if (seen.has(w.key)) return true
    seen.add(w.key)
  }
  return false
}

/** A workspace that lives on a connected Clave server (#241): its id is the
 *  server's own id wrapped as a remote key, `resourceKey('workspace',
 *  serverId, id)` in `@clave/contract/fleet`. This Mac's registry never holds
 *  one, so main takes it on trust for a window to show and persists it on
 *  the window; the renderer reads the server's registry for everything else. */
export function isServerWorkspaceId(id: unknown): id is string {
  return typeof id === 'string' && id.startsWith('clave-owner:workspace:')
}

/** Everything persisted in <userData>/workspace-state.json. The main process
 *  stores `pins` opaquely (the renderer's pinned-store owns their shape), the
 *  same way the sidebar layouts store groups — main is dumb, crash-safe
 *  storage; the renderer is the source of truth during a run. */
/** What a renderer learns about the window it runs in — and only that
 *  window. `windowId` is runtime truth from the main-process WindowRegistry
 *  (BrowserWindow ids restart at 1 on every launch); `windowKey` is the
 *  persisted identity that survives a restart, the name of the window's own
 *  sidebar layout file and the stamp on the session records it opened. */
export interface WindowIdentity {
  windowId: number
  windowKey: string
  /** The workspace this window SHOWS; null only in no-workspace mode. */
  workspaceId: string | null
  /** The lowest-id live window, re-elected when it closes: takes in what a
   *  closing window leaves behind and adopts orphans at boot (records and
   *  layouts whose window no longer exists), and carries app-level fallbacks. */
  isPrimary: boolean
}

/** One entry of <userData>/windows.json — a window to bring back at boot. */
export interface PersistedWindow {
  key: string
  workspaceId: string | null
  bounds?: { x: number; y: number; width: number; height: number }
}

export interface WorkspaceStateFile {
  version: 1
  workspaces: Workspace[]
  /** What the FIRST window of a run opens on; updated whenever any window
   *  switches to or opens a workspace. Informational only while running — a
   *  window's own workspace lives in the WindowRegistry, never here. */
  lastActiveWorkspaceId: string | null
  /** Legacy mirror of `lastActiveWorkspaceId`, read by releases before the
   *  multi-window build. Written for one release so a downgrade keeps its
   *  active workspace; read only when the new key is absent. */
  activeWorkspaceId: string | null
  pins: unknown[]
  /** False right after the main-side registry migration (Phase A); the
   *  renderer imports localStorage pins (Phase B) and flips it true. */
  pinsMigrated: boolean
}

/** Where a copy of the registry and the pins stands (PRDCT-3405). `revision`
 *  is bumped by the process holding the state at every registry or pins
 *  write; `instance` names that process, minted when it starts and never
 *  written to disk. Two copies compare by revision only within one
 *  instance: an attached window that booted on main's copy and reached the
 *  server later meets a second instance, whose stamp it adopts. The window
 *  keeps the last stamp it loaded, wrote or took in and drops any fold that
 *  is not newer, which is what keeps a catch-up read older than the
 *  window's own write from resetting the pins that write just loaded. */
export interface WorkspaceStamp {
  revision: number
  instance: string
}

/** The state as `workspace:load` answers it: the file, stamped. */
export interface WorkspaceState extends WorkspaceStateFile, WorkspaceStamp {}

/** Legacy records have no workspace stamp. Infer from their own path before
 * consulting whichever workspace the window happens to show now. */
export function workspaceForPath(
  workspaces: readonly { id: string; rootDir: string }[],
  cwd: string | undefined
): string | undefined {
  if (!cwd) return undefined
  const path = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  return workspaces
    .filter((w) => {
      const root = w.rootDir.replace(/\\/g, '/').replace(/\/+$/, '')
      return path === root || path.startsWith(`${root}/`)
    })
    .sort((a, b) => b.rootDir.length - a.rootDir.length)[0]?.id
}
