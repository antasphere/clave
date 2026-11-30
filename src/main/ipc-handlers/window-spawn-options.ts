import type { PtySpawnOptions } from '../sessions/adapters/pty-backend'

/**
 * What a window's spawn may carry over IPC (`pty:spawn`). Never what only
 * main decides: the message a restart resends (`initialInput`, a restart's
 * own), a carried definition (`launchProfile`: a Mac-local start resolves
 * its own ids), a work assignment (PRDCT-4123: changed only through the
 * server's ChangeSessionWork), a limit report (PRDCT-5399: only the tab's
 * CLI makes one, a restart carries it). Pure, so the rule has a test.
 */
export function windowSpawnOptions(
  options: PtySpawnOptions | undefined
): PtySpawnOptions | undefined {
  return (
    options && {
      ...options,
      initialInput: undefined,
      launchProfile: undefined,
      work: undefined,
      limitReported: undefined
    }
  )
}
