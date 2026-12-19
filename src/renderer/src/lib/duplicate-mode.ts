import {
  runtimeChoices,
  type RuntimeChoices,
  type RuntimeRecord
} from '../../../shared/runtime-choices'
import { launchesWithoutClaudeMode, type HarnessFlags } from './harness-flags'

/**
 * The approval mode a duplicate of a Vibe tab starts on: its source's. A
 * window's session holds the dangerous flag and no mode, so the mode is read
 * off the source's record, where a Vibe tab keeps the one that was said
 * (`pty-backend.ts`). With no flag Vibe runs on the default of its own
 * config, which may be auto-approve: a duplicate that dropped the mode could
 * run looser than the tab it copies. A source whose record cannot be read
 * asks, whatever the window says of it.
 */
export function vibeDuplicateMode(
  record: RuntimeRecord | null | undefined
): Pick<RuntimeChoices, 'dangerousMode' | 'permissionMode' | 'effort'> {
  // The spawn options type Claude's words alone; the argv builder takes
  // each harness's own.
  if (!record)
    return { dangerousMode: false, permissionMode: 'ask' as RuntimeChoices['permissionMode'] }
  const runtime = runtimeChoices(record)
  return {
    dangerousMode: runtime.dangerousMode,
    ...(runtime.permissionMode ? { permissionMode: runtime.permissionMode } : {}),
    ...(runtime.effort ? { effort: runtime.effort } : {})
  }
}

/** The harness flags and the approval mode a duplicate's spawn carries. */
export interface DuplicateLaunch {
  claudeMode: boolean | undefined
  antigravityMode: boolean | undefined
  codexMode: boolean | undefined
  piMode: boolean | undefined
  opencodeMode: boolean | undefined
  vibeMode: boolean | undefined
  claudeAgentsMode: boolean | undefined
  dangerousMode: boolean
  permissionMode?: RuntimeChoices['permissionMode']
  effort?: string
}

/**
 * What a local duplicate of a tab is launched with: its source's harness, and
 * its source's approval mode. Every harness but Vibe keeps the window's
 * dangerous flag, as before. A Vibe tab's mode is read off its record through
 * `readRecords` (this machine's records): a record that is not found, as for
 * a tab a Clave server hosts, or a read that fails, asks.
 */
export async function duplicateLaunch(
  session: HarnessFlags & { id: string; dangerousMode: boolean },
  readRecords: (ids: string[]) => Promise<readonly (RuntimeRecord & { id: string })[]>
): Promise<DuplicateLaunch> {
  const flags = {
    claudeMode: launchesWithoutClaudeMode(session) ? false : session.claudeMode,
    antigravityMode: session.antigravityMode,
    codexMode: session.codexMode,
    piMode: session.piMode,
    opencodeMode: session.opencodeMode,
    vibeMode: session.vibeMode,
    claudeAgentsMode: session.claudeAgentsMode
  }
  if (!session.vibeMode) return { ...flags, dangerousMode: session.dangerousMode }
  const records = await readRecords([session.id]).catch(() => [])
  return { ...flags, ...vibeDuplicateMode(records.find((record) => record.id === session.id)) }
}
