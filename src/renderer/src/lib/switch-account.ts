import { LOCAL_SERVER_ID } from '@clave/contract/fleet'
import { ownerOf } from './fleet-identity'
import { serverSettingsReady } from '../store/server-settings-state'
import { getWorkspaceById, workspaceServer } from '../store/workspace-store'
import {
  isClaudeAccountLabel,
  matchWorkspaceAccount,
  workspaceAccountRefusal
} from '../../../shared/workspace-types'
import { useAccountPolicyStore } from '../store/account-policy-store'
import { useSessionStore, type Session } from '../store/session-store'
import {
  useClaudeProfileStore,
  getClaudeProfile,
  resolveClaudeProfile,
  type ClaudeProfile
} from '../store/claude-profile-store'
import {
  useCodexAccountStore,
  getCodexAccount,
  resolveCodexAccount
} from '../store/codex-account-store'
import { capStatusLine, claudeUsageForModel, type AccountUsageSummary } from '../store/usage-store'
import {
  explicitAccountId,
  isExhausted,
  pickAccount,
  switchTargets,
  type PoolAccount
} from './account-pool'
import {
  describeAccountAuth,
  ownerAccountView,
  poolOf,
  resolveOwnedAccount,
  sessionAccountIdOf,
  sessionAccountView,
  type AccountOwnerView,
  type AccountProvider
} from './session-accounts'
import type { CodexAccount, RestartOverridesInput } from '../../../preload/index.d'
import { abandonOwnRestart, beginOwnRestart, ownAnswerApplies } from './restart-ownership'

/**
 * The pool at work (ADR 0002): which account a launch lands on, which one a
 * session moves to, and the move itself — the same tab restarted on the
 * other account with its conversation resumed.
 */
export type { AccountProvider } from './session-accounts'

/** The provider whose pool a session belongs to, or null (a terminal, Pi,
 *  Antigravity, a remote). */
export function accountProviderOf(session: Session): AccountProvider | null {
  if (session.sessionType !== 'local') return null
  if (session.claudeMode || session.claudeAgentsMode) return 'claude'
  if (session.codexMode) return 'codex'
  return null
}

/** The account a session is on, by provider. */
export function sessionAccountId(session: Session, provider: AccountProvider): string {
  return sessionAccountIdOf(session, provider)
}

/** This Mac's pool, for a launch on this Mac. */
function poolAccounts(provider: AccountProvider): PoolAccount[] {
  return poolOf(ownerAccountView(LOCAL_SERVER_ID, provider))
}

/** The id of the Claude account a workspace of this Mac names for its
 *  sessions (PRDCT-6183), by the exact label, one account; undefined when it
 *  names none (or is a server's: that server's spawn applies its own).
 *  Strict: a label that no longer resolves throws the refusal sentence, so
 *  the launch fails as any failed launch does, never on another account. */
export function workspaceClaudeAccountId(
  workspaceId: string | null | undefined
): string | undefined {
  if (!workspaceId || workspaceServer(workspaceId) !== null) return undefined
  const workspace = getWorkspaceById(workspaceId)
  const label = workspace?.claudeAccount
  if (!isClaudeAccountLabel(label)) return undefined
  const match = matchWorkspaceAccount(useClaudeProfileStore.getState().profiles, label)
  if (match.ok) return match.account.id
  throw new Error(workspaceAccountRefusal(workspace?.name ?? workspaceId, label, match))
}

/** Whether a workspace of this Mac names a Claude account (PRDCT-6183),
 *  whether or not its label still resolves: what holds its sessions on that
 *  account against everything but a person's pick (the policy at a limit,
 *  `any`, a saved label that is gone). */
export function workspaceNamesClaudeAccount(workspaceId: string | null | undefined): boolean {
  try {
    return workspaceClaudeAccountId(workspaceId) !== undefined
  } catch {
    return true
  }
}

/** A Claude session the policy never moves at a limit (PRDCT-6183): one of a
 *  workspace of this Mac that names a Claude account. A person's pick from
 *  the account menu still moves it (`switchSessionAccount`, never the
 *  policy). */
export function heldByWorkspaceAccount(session: Session): boolean {
  return accountProviderOf(session) === 'claude' && workspaceNamesClaudeAccount(session.workspaceId)
}

/** The pool's pick for a new session. A named account is honored; when no
 *  account is named, the account the launch's workspace names (PRDCT-6183)
 *  and no other (no rotation at its limit, no recommendation over it; a
 *  label that no longer resolves throws), else the selected account, is
 *  used while it has headroom, else
 *  the next one along. The launch setting can opt into the menu recommendation.
 *  `model` is the model the launch will run (the `.clave` file's, the agent
 *  call's): a Claude account is judged for THAT model's caps, so a Fable
 *  week spent never costs a launch on Opus its account. With no model, the
 *  shared caps alone decide. */
export function accountForLaunch(
  provider: 'claude',
  preferredId?: string,
  model?: string,
  workspaceId?: string | null
): ClaudeProfile
export function accountForLaunch(
  provider: 'codex',
  preferredId?: string,
  model?: string,
  workspaceId?: string | null
): CodexAccount
export function accountForLaunch(
  provider: AccountProvider,
  preferredId?: string,
  model?: string,
  workspaceId?: string | null
): ClaudeProfile | CodexAccount {
  const selected =
    provider === 'codex'
      ? useCodexAccountStore.getState().selectedAccountId
      : useClaudeProfileStore.getState().selectedProfileId
  // A named account is an instruction, not a preference. The launcher menu
  // passes the account the user clicked, so usage from another account must not
  // silently replace it. The automatic policy uses `nextAccountFor` below and
  // still rotates when the CLI reports a limit.
  if (preferredId !== undefined) {
    if (explicitAccountId(poolAccounts(provider), preferredId)) {
      return provider === 'codex' ? getCodexAccount(preferredId) : getClaudeProfile(preferredId)
    }
  }
  // In a workspace naming a Claude account (PRDCT-6183), Claude only: an
  // account picked that is on this Mac is kept as it is (a person's pick,
  // never rotated); nothing picked, or a pick that is no account any more (a
  // remembered id of a removed account), is that workspace's account as it
  // is, before the pool's pick, so one project's work never runs on another
  // project's sign-in.
  if (provider === 'claude') {
    const picked =
      preferredId !== undefined &&
      useClaudeProfileStore.getState().profiles.some((p) => p.id === preferredId)
    const named = picked ? undefined : workspaceClaudeAccountId(workspaceId)
    if (named !== undefined) return getClaudeProfile(named)
    if (picked && workspaceNamesClaudeAccount(workspaceId)) return getClaudeProfile(preferredId)
  }
  const id = pickAccount({
    accounts: poolAccounts(provider),
    usage: poolUsageForModel(provider, model),
    preferredId: preferredId ?? selected,
    preferRecommended:
      preferredId === undefined && useAccountPolicyStore.getState().useRecommendedAccount
  })
  return provider === 'codex' ? getCodexAccount(id) : getClaudeProfile(id)
}

/** Where a tab lands when it moves to another provider (PRDCT-4300): the
 *  pool's pick for the target's model in the tab's OWNER's pool, and that
 *  account's usage seen for the model. A tab on a server lands on an account
 *  of that server, never on one of this Mac's (PRDCT-4328); null while the
 *  server's list is not read yet. No session: this Mac's pool. */
export function landingForSession(
  session: { id: string } | undefined,
  provider: AccountProvider,
  model?: string
): { account: { id: string; label: string }; summary: AccountUsageSummary | undefined } | null {
  const view = session ? sessionAccountView(session, provider) : null
  if (!view || !view.remote) {
    const account =
      provider === 'codex'
        ? accountForLaunch('codex', undefined, model)
        : accountForLaunch('claude', undefined, model)
    const usage = ownerAccountView(LOCAL_SERVER_ID, provider).usage[account.id]
    return { account, summary: claudeUsageForModel(usage, model) }
  }
  if (!view.known) return null
  const id = pickAccount({
    accounts: poolOf(view),
    usage: viewUsageForModel(view, model),
    preferredId: 'default'
  })
  const account = view.accounts.find((a) => a.id === id)
  if (!account) return null
  return { account, summary: claudeUsageForModel(view.usage[id], model) }
}

/** An account named by an agent or a `.clave` file: an id, a label, or
 *  "any" for the pool's pick. Throws with the names that exist. */
export function resolveAccountRef(
  provider: AccountProvider,
  ref: string | undefined,
  model?: string,
  workspaceId?: string | null
): ClaudeProfile | CodexAccount {
  if (!ref || ref === 'any') {
    // Nothing named, or `any`, in a workspace naming a Claude account: that
    // one (PRDCT-6183); `any` is not a pick. Elsewhere, the pool's pick.
    return provider === 'codex'
      ? accountForLaunch('codex', undefined, model)
      : accountForLaunch('claude', undefined, model, workspaceId)
  }
  if (provider === 'codex') {
    const { accounts } = useCodexAccountStore.getState()
    const account = resolveCodexAccount(accounts, ref)
    if (account) return account
    const names = accounts.map((a) => `"${a.label}" (${a.id})`).join(', ')
    throw new Error(`Unknown Codex account "${ref}". Available: ${names}`)
  }
  const { profiles } = useClaudeProfileStore.getState()
  const account = resolveClaudeProfile(profiles, ref)
  if (account) return account
  const names = profiles.map((p) => `"${p.label}" (${p.id})`).join(', ')
  throw new Error(`Unknown Claude account "${ref}". Available: ${names}`)
}

/** The account a server's workspace names (PRDCT-6183), matched in that
 *  server's own accounts by the exact label, one account; undefined when the
 *  workspace is not a server's or names none. A label that no longer
 *  resolves there throws the workspace's refusal sentence. */
function serverWorkspaceAccount<A extends { id: string; label: string }>(
  workspaceId: string | null | undefined,
  accounts: readonly A[]
): A | undefined {
  if (!workspaceId || workspaceServer(workspaceId) === null) return undefined
  const workspace = getWorkspaceById(workspaceId)
  const label = workspace?.claudeAccount
  if (!isClaudeAccountLabel(label)) return undefined
  const match = matchWorkspaceAccount(accounts, label)
  if (match.ok) return match.account
  throw new Error(workspaceAccountRefusal(workspace?.name ?? workspaceId, label, match))
}

/** An account an agent names for a session's move: an id, a label, or "any"
 *  for the pool's next account, all in the tab's OWNER's list (a server tab
 *  moves among that server's accounts). Throws with the names that exist. */
export function resolveSessionAccountRef(
  session: Session,
  provider: AccountProvider,
  ref: string
): { id: string; label: string } {
  const view = sessionAccountView(session, provider)
  if (!view.known) throw new Error("The server's accounts are not read yet; try again in a moment")
  // `any` on a Claude tab of a workspace naming a Claude account (PRDCT-6183)
  // is that account, not the pool's next: `any` is not a pick. A label that
  // no longer resolves throws the workspace's refusal.
  if (ref === 'any' && provider === 'claude') {
    const named = workspaceClaudeAccountId(session.workspaceId)
    const account = named !== undefined ? view.accounts.find((a) => a.id === named) : undefined
    if (account) return account
    // A server's workspace: its label is matched in that server's own list,
    // the one its spawn reads (`workspaceClaudeAccountId` leaves a server's
    // workspace to it), by the same rule.
    const onServer = serverWorkspaceAccount(session.workspaceId, view.accounts)
    if (onServer) return onServer
  }
  if (ref === 'any') {
    const next = nextAccountFor(session)
    if (!next) throw new Error('No other account of this provider has headroom')
    const account = view.accounts.find((a) => a.id === next)
    if (account) return account
  }
  const account = resolveOwnedAccount(view, ref)
  if (account) return account
  const names = view.accounts.map((a) => `"${a.label}" (${a.id})`).join(', ')
  const kind = provider === 'codex' ? 'Codex' : 'Claude'
  throw new Error(`Unknown ${kind} account "${ref}". Available: ${names}`)
}

/** Whether the account a session runs on is about to stop it. */
export function sessionAccountExhausted(session: Session): boolean {
  const provider = accountProviderOf(session)
  if (!provider) return false
  return isExhausted(sessionAccountUsage(session))
}

/** The summary of the account a session runs on, for a badge. */
export function sessionAccountUsage(session: Session): AccountUsageSummary | undefined {
  const provider = accountProviderOf(session)
  if (!provider) return undefined
  // The owner's usage: a server tab's id is an id of that server's list.
  const summary = sessionAccountView(session, provider).usage[sessionAccountId(session, provider)]
  return claudeUsageForModel(summary, session.model)
}

/** Every account's usage as seen for one model: the shared caps plus that
 *  model's family cap on each (Claude's families, Codex's model buckets). */
function viewUsageForModel(
  view: AccountOwnerView,
  model: string | undefined
): Record<string, AccountUsageSummary | undefined> {
  return Object.fromEntries(
    Object.entries(view.usage).map(([id, summary]) => [id, claudeUsageForModel(summary, model)])
  )
}

function poolUsageForModel(
  provider: AccountProvider,
  model: string | undefined
): Record<string, AccountUsageSummary | undefined> {
  return viewUsageForModel(ownerAccountView(LOCAL_SERVER_ID, provider), model)
}

/** One connection the launcher offers for a model (PRDCT-4423). */
export interface ModelConnection {
  id: string
  label: string
  /** The account's caps as seen for the model, one line ("60% left ·
   *  Overall"), or null before a read. */
  headroom: string | null
  summary: AccountUsageSummary | undefined
  /** It can sign in and the model's caps are not spent (an API key is
   *  always open: it pays per use). */
  usable: boolean
  /** The account a launch naming none would land on for this model. */
  suggested: boolean
}

/** The connections a launch of `model` could run on, in the pool's order,
 *  each judged for that model the way `accountForLaunch` judges it: on this
 *  Mac the suggested one IS the account a launch naming no account lands
 *  on; on a server (`owner`) the open account the pool would spend first,
 *  since the server's own pool makes the pick. No usable entry means no
 *  connection of the provider can run the model now. */
export function connectionsForModel(
  provider: AccountProvider,
  model: string | undefined,
  owner: string = LOCAL_SERVER_ID
): ModelConnection[] {
  const view = ownerAccountView(owner, provider)
  const pool = poolOf(view)
  const usage = viewUsageForModel(view, model)
  const open = (a: PoolAccount): boolean =>
    a.usable && (a.fallback === true || !isExhausted(usage[a.id]))
  let suggestedId: string | undefined
  if (owner === LOCAL_SERVER_ID) {
    const pick =
      provider === 'codex'
        ? accountForLaunch('codex', undefined, model)
        : accountForLaunch('claude', undefined, model)
    suggestedId = pool.some((a) => a.id === pick.id && open(a)) ? pick.id : undefined
  } else {
    suggestedId = switchTargets(pool, usage).find((t) => t.suggested)?.id
  }
  return pool.map((a) => ({
    id: a.id,
    label: view.accounts.find((account) => account.id === a.id)?.label ?? a.id,
    headroom: capStatusLine(usage[a.id]),
    summary: usage[a.id],
    usable: open(a),
    suggested: a.id === suggestedId
  }))
}

/** One account a session could move to, as the Switch account menu draws it. */
export interface SwitchTarget {
  id: string
  provider: AccountProvider
  /** Whose account it is: `LOCAL_SERVER_ID`, or the server the tab runs on. */
  owner: string
  model?: string
  label: string
  /** How the account signs in ("Max 20x", "API key"), for the preview. */
  auth: string
  exhausted: boolean
  /** The open account the pool would spend first: its week renews soonest. */
  suggested: boolean
  /** The soonest weekly reset among its caps, or null when none says. */
  weeklyResetAt: number | null
  summary: AccountUsageSummary | undefined
}

/** The accounts a session could move to, in the menu's order: those with
 *  headroom first, each side by its soonest weekly reset. */
export function sessionSwitchTargets(session: Session): SwitchTarget[] {
  const provider = accountProviderOf(session)
  if (!provider) return []
  // The tab's OWNER's accounts: a server tab moves among that server's.
  const view = sessionAccountView(session, provider)
  if (!view.known) return []
  const current = sessionAccountId(session, provider)
  const usage = viewUsageForModel(view, session.model)
  return switchTargets(poolOf(view), usage, current).flatMap((t) => {
    const account = view.accounts.find((a) => a.id === t.id)
    if (!account) return []
    return [
      {
        ...t,
        provider,
        owner: view.owner,
        model: session.model,
        label: account.label,
        auth: describeAccountAuth(provider, account),
        summary: usage[t.id]
      }
    ]
  })
}

/** What a tab's Switch account submenu holds now: the targets, or `loading`
 *  while the tab's server has not answered its account list (the item is
 *  shown with a loading row and fills in, PRDCT-4328). */
export function sessionSwitchMenu(
  session: Session
): { state: 'loading' } | { state: 'ready'; targets: SwitchTarget[] } {
  const provider = accountProviderOf(session)
  if (!provider) return { state: 'ready', targets: [] }
  if (!sessionAccountView(session, provider).known) return { state: 'loading' }
  return { state: 'ready', targets: sessionSwitchTargets(session) }
}

/** Resolves once the tab's owner has answered its account list (or the read
 *  failed): at once for a tab on this Mac. */
export async function whenSessionAccountsRead(session: Session): Promise<void> {
  const owner = ownerOf(session.id)
  if (owner === LOCAL_SERVER_ID) return
  await serverSettingsReady(owner)
}

/** The pool's next account for a session leaving the one it is on. Null
 *  when nowhere else has headroom. */
export function nextAccountFor(session: Session): string | null {
  const provider = accountProviderOf(session)
  if (!provider) return null
  const current = sessionAccountId(session, provider)
  const view = sessionAccountView(session, provider)
  if (!view.known) return null
  const next = pickAccount({
    accounts: poolOf(view),
    usage: viewUsageForModel(view, session.model),
    preferredId: current,
    leavingId: current,
    preferWeeklyHeadroom: true
  })
  return next === current ? null : next
}

/** The words of a tab's switch-mode item. On this Mac the mode governs the
 *  policy at a limit and an agent's ask; on a server tab only an agent's
 *  ask, since this Mac's policy does not act there (PRDCT-4328). */
export function switchModeLabel(automatic: boolean, remote: boolean): string {
  if (remote)
    return automatic ? 'Ask me before an agent switches' : 'Let agents switch without asking'
  return automatic ? 'Propose switches, do not make them' : 'Switch automatically at limit'
}

export interface SwitchResult {
  ok: boolean
  /** The conversation came along; false means the tab started fresh. */
  resumed: boolean
  error?: string
}

/** The part of a restart's patch the served `session.restarted` push does
 *  not carry: the provider switch's fields (PRDCT-4300). Null when the patch
 *  holds none. */
function providerPatchOf(
  patch: Record<string, unknown> | undefined
): Partial<
  Pick<
    Session,
    'claudeMode' | 'codexMode' | 'claudeAgentsMode' | 'launchProfileId' | 'model' | 'continuedFrom'
  >
> | null {
  if (!patch) return null
  const keys = [
    'claudeMode',
    'codexMode',
    'claudeAgentsMode',
    'launchProfileId',
    'model',
    'continuedFrom'
  ] as const
  const rest: Record<string, unknown> = {}
  for (const key of keys) if (key in patch) rest[key] = patch[key]
  return Object.keys(rest).length ? (rest as ReturnType<typeof providerPatchOf>) : null
}

/**
 * Move a session to another account: main stops its process, spawns the
 * same thing again under the same id on the new account with the
 * conversation resumed, and the store remounts the pane on the answer.
 * `resendRejected` sends the message the old account's limit rejected again
 * on the new one — the move the limit itself caused, never a move by hand.
 */
export async function switchSessionAccount(
  sessionId: string,
  accountId: string,
  options: { resendRejected?: boolean } = {}
): Promise<SwitchResult> {
  const store = useSessionStore.getState()
  const session = store.sessions.find((s) => s.id === sessionId)
  if (!session) return { ok: false, resumed: false, error: 'No such session' }
  const provider = accountProviderOf(session)
  if (!provider) return { ok: false, resumed: false, error: 'This tab has no account to switch' }
  if (sessionAccountId(session, provider) === accountId) return { ok: true, resumed: true }
  // Named in the tab's OWNER's list: a server tab restarts on the server, on
  // an account of that server, never on one of this Mac's.
  const account = sessionAccountView(session, provider).accounts.find((a) => a.id === accountId)
  if (!account) return { ok: false, resumed: false, error: `Unknown account "${accountId}"` }
  const overrides =
    provider === 'codex'
      ? { codexAccountId: account.id, codexAccountLabel: account.label }
      : { claudeProfileId: account.id, claudeProfileLabel: account.label }
  return restartSessionProcess(sessionId, {
    overrides,
    resendRejected: options.resendRejected === true,
    patch: provider === 'codex' ? overrides : { ...overrides, claudeConfigDir: undefined }
  })
}

/**
 * Stop a session's process and spawn the same thing again under the same id,
 * the conversation resumed where the agent can resume it (Claude, Codex): the
 * account switch, and the restart onto a newly upgraded agent CLI. `patch`
 * is what the store learns besides the answer's own fields.
 */
export async function restartSessionProcess(
  sessionId: string,
  options: {
    overrides?: RestartOverridesInput
    resendRejected?: boolean
    /** A Resume, not a move: the host refuses it while the session runs. */
    onlyIfStopped?: boolean
    patch?: Partial<
      Pick<
        Session,
        | 'claudeProfileId'
        | 'claudeProfileLabel'
        | 'claudeConfigDir'
        | 'codexAccountId'
        | 'codexAccountLabel'
        // A move to another provider (PRDCT-4300, `switch-provider.ts`).
        | 'claudeMode'
        | 'codexMode'
        | 'claudeAgentsMode'
        | 'launchProfileId'
        | 'model'
        | 'continuedFrom'
      >
    >
  } = {}
): Promise<SwitchResult> {
  const store = useSessionStore.getState()
  const session = store.sessions.find((s) => s.id === sessionId)
  if (!session) return { ok: false, resumed: false, error: 'No such session' }
  store.setSessionRestarting(sessionId, true)
  // Marked before the call: the server's `session.restarted` push for this
  // very move can reach the window before the answer does, and only one of
  // the two may remount the pane (`restart-ownership.ts`).
  const requestId = crypto.randomUUID()
  beginOwnRestart(sessionId, requestId)
  const result = await window.electronAPI
    .restartSession(
      sessionId,
      {
        ...options.overrides,
        resendRejected: options.resendRejected === true,
        ...(options.onlyIfStopped ? { onlyIfStopped: true } : {})
      },
      requestId
    )
    .catch((err) => ({
      error: err instanceof Error ? err.message : String(err)
    }))
  if ('error' in result) {
    abandonOwnRestart(requestId)
    useSessionStore.getState().setSessionRestarting(sessionId, false)
    return { ok: false, resumed: false, error: result.error }
  }
  // The push applied it already: the answer only reports. The push knows
  // the account alone; what a provider switch changes besides (the family,
  // the model, the card's note) is written here without remounting again.
  if (!ownAnswerApplies(sessionId, requestId, result.requestId)) {
    if (providerPatchOf(options.patch)) {
      // The whole of what the answer-first road writes, the conversation id
      // the answer names included (the push left the old provider's), the
      // epoch untouched since the pane remounted on the push already.
      const rest = {
        claudeSessionId: result.claudeSessionId,
        launchProfileId: result.launchProfileId,
        model: result.model,
        ...options.patch
      }
      useSessionStore.setState((state) => ({
        sessions: state.sessions.map((s) => (s.id === sessionId ? { ...s, ...rest } : s))
      }))
    }
    return { ok: true, resumed: result.resumed }
  }
  const current = useSessionStore.getState()
  current.applySessionRestart(sessionId, {
    claudeSessionId: result.claudeSessionId,
    launchProfileId: result.launchProfileId,
    model: result.model,
    ...options.patch
  })
  // The new process starts when its pane measures itself, which a pane that
  // is not on screen never does (a background tab moved by the policy would
  // sit pending until viewed). Kick it at a plain size, the way a restored
  // hidden session is kicked; a pane on screen refits it at once.
  const onScreen =
    current.activeView === 'terminals' && current.selectedSessionIds.includes(sessionId)
  if (!onScreen && session.sessionType === 'local') {
    window.electronAPI.startSession(sessionId, 120, 30)
  }
  return { ok: true, resumed: result.resumed }
}
