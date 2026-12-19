/**
 * What a tab's harness flags say about it, one question each. A tab carries
 * one boolean per harness (`claudeMode`, `codexMode`, …); a list that forgets
 * one of them reads that harness's tabs as Claude's or as plain terminals, in
 * silence, so each list is written once, here.
 */
export interface HarnessFlags {
  claudeMode?: boolean
  claudeAgentsMode?: boolean
  antigravityMode?: boolean
  codexMode?: boolean
  piMode?: boolean
  opencodeMode?: boolean
  vibeMode?: boolean
}

/** Whether the tab runs an agent of any harness: never a plain terminal. */
export function runsAgent(flags: HarnessFlags): boolean {
  return !!(
    flags.claudeMode ||
    flags.claudeAgentsMode ||
    flags.antigravityMode ||
    flags.codexMode ||
    flags.piMode ||
    flags.opencodeMode ||
    flags.vibeMode
  )
}

/** Whether the tab runs another vendor's harness than Claude Code: `claude
 *  agents` is Claude Code, and takes a Claude account as `claude` does. */
export function runsNonClaudeHarness(flags: HarnessFlags): boolean {
  return !!(
    flags.antigravityMode ||
    flags.codexMode ||
    flags.piMode ||
    flags.opencodeMode ||
    flags.vibeMode
  )
}

/** Whether a launch with these flags goes out with `claudeMode` off: another
 *  vendor's harness, or the `claude agents` view, which is not a Claude tab. */
export function launchesWithoutClaudeMode(flags: HarnessFlags): boolean {
  return runsNonClaudeHarness(flags) || !!flags.claudeAgentsMode
}
