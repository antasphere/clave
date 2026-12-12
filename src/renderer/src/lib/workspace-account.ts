import { getWorkspaceById, workspaceServer } from '../store/workspace-store'
import { useClaudeProfileStore } from '../store/claude-profile-store'
import {
  isClaudeAccountLabel,
  matchWorkspaceAccount,
  workspaceAccountRefusal
} from '../../../shared/workspace-types'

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

/** The account a server's workspace names (PRDCT-6183), matched in that
 *  server's own accounts by the exact label, one account; undefined when the
 *  workspace is not a server's or names none. A label that no longer
 *  resolves there throws the workspace's refusal sentence. */
export function serverWorkspaceAccount<A extends { id: string; label: string }>(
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

/** Whether a workspace of a server (of `owner`, when given) names a Claude
 *  account (PRDCT-6183): its label is set, whether or not it resolves in that
 *  server's list, so no list of the server is needed to say so. */
export function serverWorkspaceNamesClaudeAccount(
  workspaceId: string | null | undefined,
  owner?: string
): boolean {
  if (!workspaceId) return false
  const server = workspaceServer(workspaceId)
  if (server === null || (owner !== undefined && server !== owner)) return false
  return isClaudeAccountLabel(getWorkspaceById(workspaceId)?.claudeAccount)
}

/** Whether a workspace names a Claude account, this Mac's or a server's: what
 *  the launch memory reads (`getLastAgentSetup`), so a remembered account is
 *  never replayed over it. `workspaceNamesClaudeAccount` stays this Mac's
 *  alone for its other readers (the policy hold, the pinned groups, triage). */
export function workspaceNamesClaudeAccountAnywhere(
  workspaceId: string | null | undefined
): boolean {
  return workspaceNamesClaudeAccount(workspaceId) || serverWorkspaceNamesClaudeAccount(workspaceId)
}

/** The label a workspace names for its Claude account (PRDCT-6183), this
 *  Mac's or a server's, as it is written; undefined when it names none. */
export function workspaceClaudeAccountLabel(
  workspaceId: string | null | undefined
): string | undefined {
  const label = workspaceId ? getWorkspaceById(workspaceId)?.claudeAccount : undefined
  return isClaudeAccountLabel(label) ? label : undefined
}
