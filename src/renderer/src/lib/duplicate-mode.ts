import {
  runtimeChoices,
  type RuntimeChoices,
  type RuntimeRecord
} from '../../../shared/runtime-choices'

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
