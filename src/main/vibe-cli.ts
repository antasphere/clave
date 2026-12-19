/**
 * What Clave reads from the Mistral Vibe CLI outside a conversation: where it
 * keeps its sessions, and whether it wrote one. Read off the disk only; Clave
 * never touches its credential.
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { vibeSessionDir } from '../shared/vibe'

type VibeEnv = Readonly<Record<string, string | undefined>>

/** The CLI's home: `VIBE_HOME` when set, else `~/.vibe`. */
export function vibeHome(env: VibeEnv = {}): string {
  const own = env.VIBE_HOME?.trim()
  if (own) return own
  return join(env.HOME || homedir(), '.vibe')
}

/** A `save_dir` with a value, on a line that is not a comment: the key of
 *  `[session_logging]` in a `config.toml`, in its table or inline. */
const SAVE_DIR = /^[^#\n]*\bsave_dir\s*=\s*(?:"[^"\n]+"|'[^'\n]+')/m

/**
 * Whether Vibe was told to keep its sessions somewhere else
 * (`session_logging.save_dir`, vibe 3.2.7): in its home's `config.toml`, in
 * the folder's own `.vibe/config.toml`, or by an environment variable of its
 * own that names a save dir. Clave does not follow the folder there: it only
 * needs to know that the default one says nothing about a session.
 */
export function vibeSessionFolderMoved(
  env: VibeEnv = {},
  cwd?: string,
  read: (file: string) => string = (file) => readFileSync(file, 'utf8')
): boolean {
  for (const [key, value] of Object.entries(env))
    if (/^VIBE_.*SAVE_DIR$/i.test(key) && value?.trim()) return true
  const files = [join(vibeHome(env), 'config.toml')]
  if (cwd) files.push(join(cwd, '.vibe', 'config.toml'))
  return files.some((file) => {
    try {
      return SAVE_DIR.test(read(file))
    } catch {
      return false
    }
  })
}

/**
 * Whether Vibe wrote this session. It keeps none for a tab that never ran a
 * turn, and `vibe --resume <id>` then says "Session not found" and exits, so
 * such a tab starts fresh under the same id. The other mistake is the worse
 * one: `--session-id` is refused for an id a saved session has, and the tab
 * could never come back on its conversation. So where Vibe keeps its sessions
 * in a folder of the person's own, a session not found in the default one
 * counts as written, and is resumed.
 */
export function vibeSessionWritten(sessionId: string, env: VibeEnv = {}, cwd?: string): boolean {
  if (existsSync(vibeSessionDir(vibeHome(env), sessionId))) return true
  return vibeSessionFolderMoved(env, cwd)
}
