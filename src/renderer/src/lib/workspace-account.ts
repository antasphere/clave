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
