import { create } from 'zustand'
import type { UsageError, UsageLimits, UsageWindow } from '../../../preload/index.d'
import { refreshHarnessUsage } from './harness-usage-store'
import type { Session } from './session-types'
import {
  isSharedWindow,
  splitWindows,
  tightestOf,
  usageWindowsForModel
} from '../../../shared/usage-summary'
import type { ScopedCap } from '../../../shared/account-pool'
import { createUsageResource, type UsageResource } from './usage-resource'
import { DEFAULT_CLAUDE_PROFILE_ID } from './claude-profile-store'
import { DEFAULT_CODEX_ACCOUNT_ID } from './codex-account-store'
import type { CapStatus as SharedCapStatus } from '../../../shared/cap-status'

// The words a read is put into live in `shared/cap-status.ts`, so that main
// and the daemon say exactly what the window says; re-exported here so every
// importer of the store keeps its names.
export {
  tightestWindow,
  shortLabel,
  isWeeklyWindow,
  formatResetAt,
  formatResetIn,
  formatAge,
  capLevel,
  columnLabel,
  capName,
  headroomWindow,
  headroomLabel,
  capOutLabel,
  capStatus,
  capStatusLine
} from '../../../shared/cap-status'
export type { CapWords } from '../../../shared/cap-status'
/** The parts of a readout, over the renderer's own windows. */
export type CapStatus = SharedCapStatus<UsageWindow>

export type UsageProvider = 'claude' | 'codex' | 'pi' | 'opencode' | 'antigravity' | 'vibe'
export const USAGE_PROVIDER_LABELS = {
  claude: 'Claude Code',
  codex: 'Codex',
  pi: 'Pi',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
  vibe: 'Vibe'
}

/** Local account data cannot describe a remote terminal's account. With no
 * selected tab we retain the default Claude overview; plain terminals have no quota. */
export function usageProviderForSession(
  session:
    | Pick<
        Session,
        | 'sessionType'
        | 'claudeMode'
        | 'claudeAgentsMode'
        | 'codexMode'
        | 'piMode'
        | 'opencodeMode'
        | 'antigravityMode'
        | 'vibeMode'
      >
    | undefined
): UsageProvider | null {
  if (!session) return null
  if (session.sessionType !== 'local') return null
  // A Vibe tab shows Vibe's plan, and is never counted as Claude's.
  if (session.vibeMode) return 'vibe'
  if (session.piMode) return 'pi'
  if (session.opencodeMode) return 'opencode'
  if (session.codexMode) return 'codex'
  if (session.antigravityMode) return 'antigravity'
  return session.claudeMode || session.claudeAgentsMode ? 'claude' : null
}

async function limits(result: Promise<UsageLimits | UsageError>): Promise<UsageLimits> {
  const value = await result
  if ('error' in value) throw new Error(value.error)
  return value
}

// One cache per provider and Pi range, shared by the pane and sidebar. Switching
// tabs cannot let an outstanding request overwrite another provider's data.
//
// Claude is one cache PER ACCOUNT: the foot follows the focused tab's account,
// the settings page shows every account, the launcher's rows show each
// account's headroom. Main polls every account on its own clock and pushes
// each read (`usage:claude-account`); a resource created here for an account
// main has already read takes that read from the snapshot.
type ClaudeUsageResource = ReturnType<typeof createUsageResource<UsageLimits>>
const claudeStores = new Map<string, ClaudeUsageResource>()

export function claudeUsageStore(
  accountId: string = DEFAULT_CLAUDE_PROFILE_ID
): ClaudeUsageResource {
  let store = claudeStores.get(accountId)
  if (!store) {
    store = createUsageResource(({ force }) =>
      limits(window.electronAPI.getUsageLimits(accountId, { force }))
    )
    claudeStores.set(accountId, store)
    store.subscribe((state) => mirrorAccount(accountId, state))
  }
  return store
}

/** The machine login's cache, the one every pre-account caller reads. */
export const useUsageStore = claudeUsageStore(DEFAULT_CLAUDE_PROFILE_ID)

// Codex is one cache per account too (ADR 0002): each account is a home of
// its own, read on its own clock by main and pushed (`usage:codex-account`).
const codexStores = new Map<string, ClaudeUsageResource>()

export function codexUsageStore(accountId: string = DEFAULT_CODEX_ACCOUNT_ID): ClaudeUsageResource {
  let store = codexStores.get(accountId)
  if (!store) {
    store = createUsageResource(({ force }) =>
      limits(window.electronAPI.getCodexUsageLimits(accountId, { force }))
    )
    codexStores.set(accountId, store)
    store.subscribe((state) => mirrorCodexAccount(accountId, state))
  }
  return store
}

/** The machine's own Codex home, the one every pre-account caller reads. */
export const useCodexUsageStore = codexUsageStore(DEFAULT_CODEX_ACCOUNT_ID)
/** Antigravity is one account, the CLI's own sign-in, read when a window looks. */
export const useAntigravityUsageStore = createUsageResource(({ force }) =>
  limits(window.electronAPI.getAntigravityUsageLimits({ force }))
)

/** A turn just ended: read again, at most once a minute (a read is two agy
 *  processes). */
export function refreshAntigravityUsageAfterTurn(now = Date.now()): void {
  const { data, fetchedAt, load } = useAntigravityUsageStore.getState()
  // A failed read counts: signed out, every turn would start two more processes.
  const readAt = data?.fetchedAt ?? fetchedAt
  if (readAt !== null && readAt !== undefined && now - readAt < 60_000) return
  void load({ force: true })
}

/** Vibe is one account too, the CLI's own sign-in, read when a window looks. */
export const useVibeUsageStore = createUsageResource(({ force }) =>
  limits(window.electronAPI.getVibeUsageLimits({ force }))
)

/** Five minutes between Vibe's reads after a turn: a read is a Python process
 *  start and a session opened and deleted (four to six seconds), and what it
 *  reads is a month's allowance, which one turn barely moves. */
const VIBE_TURN_READ_MS = 5 * 60_000

/** A turn just ended: read again, at most once every five minutes. */
export function refreshVibeUsageAfterTurn(now = Date.now()): void {
  const { data, fetchedAt, load } = useVibeUsageStore.getState()
  // A failed read counts: signed out, every turn would start another process.
  const readAt = data?.fetchedAt ?? fetchedAt
  if (readAt !== null && readAt !== undefined && now - readAt < VIBE_TURN_READ_MS) return
  void load({ force: true })
}

// Pi's and OpenCode's usage is per connection (PRDCT-4551): `harness-usage-store.ts`.
export const quotaUsageStores = { claude: useUsageStore, codex: useCodexUsageStore }

/** What one account's read says, for a row that cannot subscribe to each
 *  account's resource (the launcher's menu rows, the session's context menu). */
export interface AccountUsageSummary {
  status: UsageResource<UsageLimits>['status']
  /** The window about to stop the view this summary describes, or null when
   *  none is known: an account's tightest SHARED cap (the 5-hour block, the
   *  weekly all-models cap), a session's tightest among the shared caps and
   *  its own family's (`claudeUsageForModel`). A family cap out is never an
   *  account's exhaustion: it is under `scopedOut`. */
  tightest: UsageWindow | null
  /** All returned windows, including the 5-hour session window used for balancing. */
  windows?: UsageWindow[]
  /** The tightest shared cap. */
  shared?: UsageWindow | null
  /** One entry per family cap in the view, each with its own exhaustion. */
  scoped?: (ScopedCap & { window: UsageWindow })[]
  /** The families whose cap is out (`['Fable']`). */
  scopedOut?: string[]
  error: string | null
  /** When main actually read these numbers (not when this window received
   *  them), or null before the first read. */
  fetchedAt?: number | null
  /** A read is under way. */
  refreshing?: boolean
  /** The service's own word when a read came back with no windows. */
  message?: string
}

/** One subscription for every account's read, mirrored from the resources. */
export const useClaudeAccountsUsage = create<{ byAccount: Record<string, AccountUsageSummary> }>(
  () => ({ byAccount: {} })
)
export const useCodexAccountsUsage = create<{ byAccount: Record<string, AccountUsageSummary> }>(
  () => ({ byAccount: {} })
)

/** The account view's fields over a read's windows: `tightest` over the
 *  shared caps alone, every family cap under `scoped` (the split of
 *  `shared/usage-summary.ts`). What `summarize` and the server settings'
 *  `summarizeUsageRead` both build from. */
export function accountUsageFieldsOf(
  windows: UsageWindow[]
): Pick<AccountUsageSummary, 'tightest' | 'windows' | 'shared' | 'scoped' | 'scopedOut'> {
  const split = splitWindows(windows)
  return { ...split, tightest: tightestOf(windows.filter(isSharedWindow)), windows }
}

export function summarize(state: UsageResource<UsageLimits>): AccountUsageSummary {
  return {
    status: state.status,
    ...(state.status === 'error'
      ? { tightest: null, windows: undefined }
      : accountUsageFieldsOf(state.data?.windows ?? [])),
    error: state.error,
    fetchedAt: state.data?.fetchedAt ?? (state.status === 'error' ? state.fetchedAt : null),
    refreshing: state.refreshing,
    message: state.data?.message
  }
}

function mirrorAccount(accountId: string, state: UsageResource<UsageLimits>): void {
  useClaudeAccountsUsage.setState((current) => ({
    byAccount: { ...current.byAccount, [accountId]: summarize(state) }
  }))
}

function mirrorCodexAccount(accountId: string, state: UsageResource<UsageLimits>): void {
  useCodexAccountsUsage.setState((current) => ({
    byAccount: { ...current.byAccount, [accountId]: summarize(state) }
  }))
}

/** The per-account summaries of a provider, for the pool and the menus. */
export function accountsUsageFor(
  provider: 'claude' | 'codex'
): Record<string, AccountUsageSummary> {
  return provider === 'codex'
    ? useCodexAccountsUsage.getState().byAccount
    : useClaudeAccountsUsage.getState().byAccount
}

/** Take main's read for an account, creating the resource when the account is
 *  new to this window. */
export function publishClaudeAccountUsage(
  accountId: string,
  result: UsageLimits | UsageError
): void {
  const store = claudeUsageStore(accountId)
  if ('error' in result) store.getState().publishError(result.error)
  else store.getState().publish(result)
}

/** Every account's read, once the account list is known: what main already
 *  holds lands at once from its snapshot (a second window opens with the
 *  numbers the first one has), and the rest is read live. */
export async function primeClaudeAccountsUsage(accountIds: string[]): Promise<void> {
  const snapshot = await window.electronAPI.getClaudeUsageSnapshot().catch(() => ({}))
  // A read that succeeded is worth taking as it is; a failed one is not: a
  // window taking main's error would sit on it for the freshness window
  // instead of asking again, so a failed or missing read is read live.
  for (const id of accountIds) {
    const known = snapshot[id]
    if (known && !('error' in known)) publishClaudeAccountUsage(id, known)
    // Forced, or main would answer with the very error it cached.
    else void claudeUsageStore(id).getState().load({ force: true })
  }
}

export function publishCodexAccountUsage(
  accountId: string,
  result: UsageLimits | UsageError
): void {
  const store = codexUsageStore(accountId)
  if ('error' in result) store.getState().publishError(result.error)
  else store.getState().publish(result)
}

/** The Codex accounts' reads at boot: what main already holds, from its
 *  snapshot. Nothing is read live here — a Codex read is a `codex
 *  app-server` process, and main's five-minute clock starts one per account
 *  seconds after boot anyway; a window that needs a number sooner (the foot
 *  on a Codex tab, the Usage page) loads its store on demand. */
export async function primeCodexAccountsUsage(
  accounts: { id: string; hasCredential: boolean }[]
): Promise<void> {
  const snapshot = await window.electronAPI.getCodexUsageSnapshot?.().catch(() => ({}))
  for (const { id } of accounts) {
    const known = snapshot?.[id]
    if (known && !('error' in known)) publishCodexAccountUsage(id, known)
  }
}

// The footer and pane share the selected provider, including when settings is open.
export const useUsageNavigation = create<{
  provider: UsageProvider | null
  select: (provider: UsageProvider) => void
}>((set) => ({
  provider: null,
  select: (provider) => set({ provider })
}))

/** Session views use shared caps plus caps for the explicitly known model.
 * Account-wide views omit the context to keep every reported cap. */
export function claudeModelWindows(windows: UsageWindow[], model?: string): UsageWindow[] {
  return usageWindowsForModel(windows, model)
}

/** The SESSION view of an account's summary: the shared caps plus the cap of
 *  the session's own model family, `tightest` over those; with no model,
 *  the shared caps alone. Claude's families (Fable, Opus) and Codex's model
 *  buckets (Spark) alike: a family is any window with a scope. */
export function usageForModel(
  summary: AccountUsageSummary | undefined,
  model?: string
): AccountUsageSummary | undefined {
  if (!summary || summary.status === 'error') return summary
  const windows = claudeModelWindows(
    summary.windows ?? (summary.tightest ? [summary.tightest] : []),
    model
  )
  return { ...summary, ...splitWindows(windows), windows }
}

/** The name the session view had when only Claude had families. */
export const claudeUsageForModel = usageForModel

/** Read every account of both quota providers again, live, and the Pi and
 *  OpenCode usage already on screen (PRDCT-4551): the Usage page's one
 *  Refresh. Resolves when every read has landed, failed ones included. */
export async function refreshAllUsage(
  claudeAccountIds: string[],
  codexAccountIds: string[],
  antigravity = false,
  vibe = false
): Promise<void> {
  await Promise.all([
    ...(antigravity ? [useAntigravityUsageStore.getState().load({ force: true })] : []),
    ...(vibe ? [useVibeUsageStore.getState().load({ force: true })] : []),
    ...claudeAccountIds.map((id) => claudeUsageStore(id).getState().load({ force: true })),
    ...codexAccountIds.map((id) => codexUsageStore(id).getState().load({ force: true })),
    refreshHarnessUsage()
  ])
}

/** "resets in 3h12m" / "resets in 2d". Null when the service did not say. */
export function formatReset(resetsAt: number | null): string | null {
  if (resetsAt == null) return null
  const secs = Math.max(0, Math.round((resetsAt - Date.now()) / 1000))
  const d = Math.floor(secs / 86400)
  if (d >= 1) return `resets in ${d}d`
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  if (h > 0) return `resets in ${h}h${String(m).padStart(2, '0')}m`
  if (m > 0) return `resets in ${m}m`
  return 'resets shortly'
}

// Poll only providers/ranges that have been viewed. Codex is never started just
// because a Claude-only user opened Clave. Focus/wake refreshes stale data too.
// The Claude accounts are on main's clock: every push lands in its account's
// resource here, whichever window it reaches.
if (typeof window !== 'undefined') {
  const refresh = (): void => {
    for (const store of [
      ...claudeStores.values(),
      ...codexStores.values(),
      useAntigravityUsageStore,
      useVibeUsageStore
    ]) {
      if (store.getState().status !== 'idle') void store.getState().load()
    }
  }
  setInterval(refresh, 5 * 60_000)
  window.addEventListener('focus', refresh)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh()
  })
  window.electronAPI?.onClaudeAccountUsage?.(({ accountId, result }) =>
    publishClaudeAccountUsage(accountId, result)
  )
  window.electronAPI?.onCodexAccountUsage?.(({ accountId, result }) =>
    publishCodexAccountUsage(accountId, result)
  )
}
