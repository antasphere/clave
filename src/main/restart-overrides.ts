/**
 * The account a restarted session runs on. A restart names the account it
 * moves to (the account switch) or names none (the restart onto a newly
 * upgraded agent, PRDCT-2927); a key it leaves out, or passes as undefined,
 * keeps the account the process already had. Spreading the raw overrides put
 * `claudeProfileId: undefined` over the stored one and sent the tab to the
 * machine login without a word.
 */
export function accountOverrides<T extends Record<string, string | undefined>>(
  overrides: T
): Partial<T> {
  return Object.fromEntries(
    Object.entries(overrides).filter(([, value]) => value !== undefined)
  ) as Partial<T>
}

/** The account fields a restart may name, and the ones a running tab has. */
interface AccountFields {
  readonly claudeProfileId?: string
  readonly codexAccountId?: string
}

/**
 * Whether a restart moves the tab off what its limit report was about
 * (PRDCT-5399): another account (a key the restart names that is not the
 * one the tab runs on), or another adapter (another provider, or the same
 * harness's other view). Such a restart closes the report on the tab's
 * record at once, as the window closes its own at the move
 * (`applySessionRestart`); a restart on the same account and adapter (a
 * Resume, an agent update) carries it until a turn is served. `account` is
 * what `accountOverrides` kept: a key absent from it moves nothing.
 */
export function restartMovesTab(
  running: AccountFields & { readonly adapterId?: string },
  account: AccountFields,
  adapterId: string | undefined
): boolean {
  if (adapterId !== undefined && adapterId !== running.adapterId) return true
  if (account.claudeProfileId !== undefined && account.claudeProfileId !== running.claudeProfileId)
    return true
  return account.codexAccountId !== undefined && account.codexAccountId !== running.codexAccountId
}
