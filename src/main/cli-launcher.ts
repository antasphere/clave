/**
 * The `clave` command on the PATH (PRDCT-5824, docs/clave-command.md).
 *
 * The packaged app ships the command as `<resources>/cli/clave.mjs` and runs
 * it on its own runtime (`ELECTRON_RUN_AS_NODE=1`), so a Mac needs no Node of
 * its own. At each start the app writes `~/.local/bin/clave`, a two-line
 * shell launcher pointing at the app's current binary and script, so the
 * launcher follows the app when it moves or updates.
 *
 * The launcher carries a marker line. A file at that path without it is
 * someone else's (the server install's launcher has its own marker and the
 * same rule, a person's own script has none): it is never written over. A
 * launcher already holding the right text is left alone, and a new one goes
 * through a temporary file and a rename, so a shell running `clave` at that
 * moment reads the old file or the new one, never half of one.
 *
 * Nothing here imports Electron: the paths come in as arguments, and the
 * module is unit-tested against a temporary folder.
 */
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'fs'
import path from 'path'

export const LAUNCHER_MARKER =
  '# clave-launcher: written by the Clave app; it rewrites this file at each start.'

/** What the start did with the launcher. */
export type LauncherOutcome =
  /** No file was there: the launcher is written. */
  | 'written'
  /** Ours, with an older text (the app moved, or a release changed it). */
  | 'rewritten'
  /** Ours, already right. */
  | 'unchanged'
  /** Something without the marker sits there: left alone. */
  | 'foreign'

/** A word the shell reads as itself, whatever it holds. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** The launcher's text for this app's binary and its bundled script. */
export function launcherText(opts: { execPath: string; scriptPath: string }): string {
  return [
    '#!/bin/sh',
    LAUNCHER_MARKER,
    `ELECTRON_RUN_AS_NODE=1 exec ${shellQuote(opts.execPath)} ${shellQuote(opts.scriptPath)} "$@"`,
    ''
  ].join('\n')
}

/** Whether the file at `target` is a launcher Clave wrote (its marker as a line). */
function carriesMarker(text: string): boolean {
  return text.split('\n').some((line) => line.trim() === LAUNCHER_MARKER)
}

/**
 * Writes `text` at `target` (mode 0755) unless a file without the marker is
 * there, and only when what is there differs.
 */
export function writeLauncher(target: string, text: string): LauncherOutcome {
  let exists = false
  try {
    lstatSync(target)
    exists = true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  if (exists) {
    let current: string
    try {
      // Through a link, to what it points at: a dangling link, a folder or
      // an unreadable file is not ours to replace.
      current = readFileSync(target, 'utf8')
    } catch {
      return 'foreign'
    }
    if (!carriesMarker(current)) return 'foreign'
    if (current === text) return 'unchanged'
  }
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 })
  const tmp = `${target}.tmp-${process.pid}`
  try {
    writeFileSync(tmp, text, { mode: 0o755 })
    // The mode a umask took off.
    chmodSync(tmp, 0o755)
    renameSync(tmp, target)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
  return exists ? 'rewritten' : 'written'
}

/** Where a launcher can point at a binary that stays put: a Mac, and a
 *  Linux install that is not an AppImage (mounted afresh at each run) or a
 *  snap (confined). Windows has no POSIX shell to run it. */
export function launcherSupported(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): boolean {
  if (platform === 'darwin') return true
  if (platform === 'linux') return !env.APPIMAGE && !env.SNAP
  return false
}

/** `~/.local/bin/clave` for this app: the start's one call. */
export function installCliLauncher(opts: {
  home: string
  execPath: string
  resourcesPath: string
}): { target: string; outcome: LauncherOutcome } {
  const target = path.join(opts.home, '.local', 'bin', 'clave')
  const scriptPath = path.join(opts.resourcesPath, 'cli', 'clave.mjs')
  return {
    target,
    outcome: writeLauncher(target, launcherText({ execPath: opts.execPath, scriptPath }))
  }
}
