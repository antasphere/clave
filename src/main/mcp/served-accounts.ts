/**
 * The pool's rule for a launch, as the served `clave_open_session` applies
 * it and as a routine run applies it too (ADR 0004: "reuse that resolution,
 * don't fork"): a named account is honoured by id or by label; `any` or
 * nothing follows the launch setting (the recommendation, or the selected
 * account while it has headroom, else the next one along); an unknown name
 * errors with the names that exist. Nothing named in a workspace that names
 * a Claude account (PRDCT-6183) starts on that account in the selection's
 * place. Over the facts a process can state
 * (`AccountFacts`): the shell's MCP facts object in Electron main, the
 * standalone entry's settings source otherwise.
 */
import type { AccountOverride } from '@clave/contract/sessions'
import type { PoolAccount } from '../../shared/account-pool'
import { suggestedConnection } from '../../shared/launch-options'
import { usageSummaryForModel } from '../../shared/usage-summary'
import { matchWorkspaceAccount } from '../../shared/workspace-types'
import type { AccountProvider, ServedPoolAccount } from './served-core'

export interface AccountFacts {
  /** The accounts of a provider's pool, in the Accounts page's order. */
  accounts(provider: AccountProvider): ServedPoolAccount[]
  /** The account selected in settings for that provider, undefined when none is. */
  selectedAccountId(provider: AccountProvider): string | undefined
  /** Opt in to the menu recommendation for implicit new-session accounts. */
  useRecommendedAccount?(): boolean
  /** The label of the Claude account a workspace names for its sessions
   *  (PRDCT-6183, the workspace manager's `claudeAccountOf`), undefined when
   *  it names none; absent in a process with no workspace registry. */
  workspaceClaudeAccount?(workspaceId: string): string | undefined
}

/** The id of the account a workspace names, in a launch naming none
 *  (PRDCT-6183): Claude only, by the exact label, one account. A label
 *  that no longer resolves (renamed, removed, now on two accounts) is never
 *  a failed launch: it goes on as before, and the process says why. */
export function workspaceAccountId(
  facts: AccountFacts,
  provider: AccountProvider,
  workspaceId: string | null | undefined
): string | undefined {
  if (provider !== 'claude' || !workspaceId) return undefined
  const label = facts.workspaceClaudeAccount?.(workspaceId)
  if (label === undefined) return undefined
  const match = matchWorkspaceAccount(facts.accounts('claude'), label)
  if (match.ok) return match.account.id
  console.warn(
    `[accounts] The workspace ${workspaceId} names the Claude account "${label}", ${match.why === 'none' ? 'which is no account here' : `which ${match.count} accounts carry`}: the launch takes the usual pick.`
  )
  return undefined
}

export const poolOf = (accounts: ServedPoolAccount[]): PoolAccount[] =>
  accounts.map((a) => ({ id: a.id, usable: a.usable, ...(a.fallback ? { fallback: true } : {}) }))

/** Every account's usage as the pool reads it for a context: with a model,
 *  the session view (the shared caps plus that model's family cap, Claude's
 *  families and Codex's model buckets alike); without one, the account view
 *  (the shared caps alone). */
export const usageOf = (
  accounts: ServedPoolAccount[],
  context?: { model?: string }
): Record<string, ServedPoolAccount['usage']> =>
  Object.fromEntries(
    accounts.map((a) => [a.id, context ? usageSummaryForModel(a.usage, context.model) : a.usage])
  )

/** The renderer's `accountForLaunch`: a named account is honoured; with none
 *  named, follow the launch setting: the recommendation, or the selected
 *  one while it has headroom, else the next along. `model` is the model
 *  the launch will run: a Claude account is judged for that model's caps.
 *  With a `workspaceId` naming a Claude account (PRDCT-6183), that account
 *  takes the selected one's place, under the same rotation. */
export function accountForLaunch(
  facts: AccountFacts,
  provider: AccountProvider,
  model?: string,
  workspaceId?: string | null
): ServedPoolAccount {
  const accounts = facts.accounts(provider)
  // The rule lives once, in the shared module clave_launch_options answers
  // from too (PRDCT-4485): the connection it marks suggested is judged on its
  // defaultModel, the remembered model of the profile an open naming no
  // profile and no chat flag resolves (its `openProfileId`: the chat default
  // under a chat interaction mode), so it is the one such an open naming
  // neither a model nor a connection lands on. An open naming another model
  // or profile is judged on what it names here, and may land elsewhere.
  const id = suggestedConnection(
    accounts,
    workspaceAccountId(facts, provider, workspaceId) ?? facts.selectedAccountId(provider),
    facts.useRecommendedAccount?.() ?? false,
    model
  )
  return accounts.find((a) => a.id === id) ?? accounts[0] ?? { id, label: id, usable: true }
}

/** The renderer's `resolveAccountRef`: an id, a label, or "any" for the
 *  pool's pick; an unknown name errors with the names that exist. Nothing
 *  named in a workspace naming a Claude account starts on that one
 *  (PRDCT-6183); `any` asks for the pool's pick, and gets it. */
export function resolveAccountRef(
  facts: AccountFacts,
  provider: AccountProvider,
  ref: string | undefined,
  model?: string,
  workspaceId?: string | null
): ServedPoolAccount {
  if (!ref) return accountForLaunch(facts, provider, model, workspaceId)
  if (ref === 'any') return accountForLaunch(facts, provider, model)
  const accounts = facts.accounts(provider)
  const byId = accounts.find((a) => a.id === ref)
  if (byId) return byId
  const exact = accounts.filter((a) => a.label === ref)
  if (exact.length === 1) return exact[0]
  const loose = accounts.filter((a) => a.label.toLowerCase() === ref.toLowerCase())
  if (loose.length === 1) return loose[0]
  const names = accounts.map((a) => `"${a.label}" (${a.id})`).join(', ')
  throw new Error(
    `Unknown ${provider === 'codex' ? 'Codex' : 'Claude'} account "${ref}". Available: ${names}`
  )
}

export const spawnFieldsOf = (
  provider: AccountProvider,
  account: { id: string; label: string }
): AccountOverride =>
  provider === 'codex'
    ? { codexAccountId: account.id, codexAccountLabel: account.label }
    : { claudeProfileId: account.id, claudeProfileLabel: account.label }
