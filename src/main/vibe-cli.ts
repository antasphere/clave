/**
 * What Clave reads from the Mistral Vibe CLI outside a conversation: where it
 * keeps its sessions, and whether it wrote one. Read off the disk only; Clave
 * never touches its credential.
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { vibeSessionDir } from '../shared/vibe'

/** The CLI's home: `VIBE_HOME` when set, else `~/.vibe`. */
export function vibeHome(env: { HOME?: string; VIBE_HOME?: string } = {}): string {
  const own = env.VIBE_HOME?.trim()
  if (own) return own
  return join(env.HOME || homedir(), '.vibe')
}

/** Whether Vibe wrote this session: it keeps none for a tab that never ran a
 *  turn, and `vibe --resume <id>` then says "Session not found" and exits. */
export function vibeSessionWritten(
  sessionId: string,
  env: { HOME?: string; VIBE_HOME?: string } = {}
): boolean {
  return existsSync(vibeSessionDir(vibeHome(env), sessionId))
}
