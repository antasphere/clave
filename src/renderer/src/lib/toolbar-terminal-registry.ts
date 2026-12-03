import type { SessionRecord } from '../../../preload/index.d'
import { LOCAL_SERVER_ID, parseResourceKey } from '@clave/contract/fleet'

/** Live persistent toolbar-terminal sessions, keyed by `${pinId}:${terminalIndex}`.
 *
 *  These PTYs (dev servers behind toolbar server buttons) are spawned outside
 *  the session store, so the only handle on them used to be component state in
 *  ToolbarTerminalPopover — and workspace switching UNMOUNTS those buttons,
 *  which would orphan a running server and spawn a duplicate on the next
 *  click. This module owns the handle for the session's whole lifetime; the
 *  popover just reads it on mount.
 */
const registry = new Map<string, string>()

/** Toolbar sessions that SURVIVED the last quit, keyed the same way: their
 *  record, parked at boot for the button to reattach to when it is next
 *  opened (PRDCT-1756). A toolbar terminal is not a sidebar citizen — before
 *  this it came back as a mystery tab, and the button, knowing nothing about
 *  it, started a second server on the same port. Nothing is reattached at
 *  boot: the process is running in tmux and costs nothing until looked at. */
const pending = new Map<string, SessionRecord>()

export function adoptPersistentToolbarSession(key: string, sessionId: string): void {
  if (registry.get(key) === sessionId) return
  registry.set(key, sessionId)
  pending.delete(key)
  // The exit listener lives at module level, NOT in the component: a session
  // dying while its workspace is hidden must still clear the entry, or
  // switching back would "reattach" to a corpse. The dead terminal is ended
  // too (PRDCT-5370): nothing attaches to it again, and on a server its
  // entry would otherwise stay until the server stops.
  const cleanup = window.electronAPI.onSessionExit(sessionId, () => {
    if (registry.get(key) === sessionId) registry.delete(key)
    cleanup()
    endToolbarSession(sessionId)
  })
}

export function getPersistentToolbarSession(key: string): string | null {
  return registry.get(key) ?? null
}

/** Park a survivor for its button (boot restore). */
export function parkToolbarSurvivor(key: string, record: SessionRecord): void {
  if (!registry.has(key)) pending.set(key, record)
}

/** Take the parked survivor for this button, if any — one shot, so a failed
 *  reattach falls through to a fresh spawn rather than looping. */
export function takeToolbarSurvivor(key: string): SessionRecord | null {
  const record = pending.get(key) ?? null
  if (record) pending.delete(key)
  return record
}

/** The key of a button of a server's workspace (PRDCT-5370). A pin of this
 *  Mac keeps its id from boot to boot, so `${pinId}:${index}` finds its
 *  terminal again; a server workspace's pins are read again at every boot
 *  under new ids, so its button is named by its place in the server's file:
 *  the file's path on the server, never this Mac's name for the server (every
 *  Mac names one button alike, so a persistent one is one terminal there, and
 *  a connection added again finds it), hashed (FNV-1a, as `pageTitleKey`)
 *  to stay within the 200 characters a session link may hold; then the group
 *  and the button. */
export function serverToolbarKey(file: string, groupIndex: number, index: number): string {
  const path = file.startsWith('clave-owner:') ? parseResourceKey('file', file).id : file
  let hash = 0x811c9dc5
  for (let i = 0; i < path.length; i++) {
    hash ^= path.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `file-${path.length.toString(36)}-${(hash >>> 0).toString(36)}#${groupIndex}:${index}`
}

/** Sessions this window ended: a server lists one as running until its stop
 *  lands, and a click in between must not attach to it. */
const ended = new Set<string>()

/** End a toolbar terminal this window holds, on whichever machine it runs.
 *  Once: the popover and its terminal both end it as they unmount, and a
 *  server answers a second stop of the same session with an error. */
export function endToolbarSession(sessionId: string): void {
  if (ended.has(sessionId)) return
  ended.add(sessionId)
  Promise.resolve(window.electronAPI.killSession(sessionId)).catch((err) =>
    console.warn('[toolbar-terminal] could not end', sessionId, err)
  )
}

/** The terminal a button of a server's workspace already runs there
 *  (PRDCT-5370), read from the server itself: the boot parks only this Mac's
 *  survivors, a reload of this window forgets the registry while the
 *  server's process runs on, and a restart of the server ends that process
 *  with no exit this window hears. Only a shell that still runs counts. Null
 *  when it runs none. */
export async function liveServerToolbarSession(
  serverId: string,
  key: string
): Promise<string | null> {
  const { records } = await window.electronAPI.fleetSnapshot(serverId)
  const live = records.find(
    (r) =>
      r.link?.kind === 'toolbar' &&
      r.link.key === key &&
      r.running === true &&
      r.live === true &&
      !ended.has(r.id)
  )
  return live?.id ?? null
}

/** Open a toolbar button's terminal and answer its session id. On this Mac,
 *  a survivor of the last run reattaches instead of spawning a second server
 *  on the same port (PRDCT-1756): the boot restore parks its record here
 *  rather than adopting it as a sidebar tab, and reattaching keeps the id, so
 *  the record stays one record. On a server (PRDCT-5370), a persistent button
 *  takes in the terminal that server already runs for it, whichever window or
 *  Mac started it, so a dev server is started once; a plain button gets a
 *  terminal of its own at every click, as on this Mac. */
export async function openToolbarTerminal(button: {
  serverId: string
  key: string
  cwd: string
  command: string
  persistent: boolean
}): Promise<string> {
  const link = { kind: 'toolbar', key: button.key } as const
  if (button.serverId === LOCAL_SERVER_ID) {
    const survivor = takeToolbarSurvivor(button.key)
    const info = await window.electronAPI.spawnSession(survivor?.cwd ?? button.cwd, {
      claudeMode: false,
      // Reattaching runs nothing: the command is already running in there.
      initialCommand: survivor ? undefined : button.command || undefined,
      autoExecute: !survivor,
      ...(survivor
        ? {
            tmuxMode: true,
            adoptTmuxName: survivor.tmuxName,
            adoptSessionId: survivor.id,
            workspaceId: survivor.workspaceId
          }
        : {}),
      link
    })
    return info.id
  }
  if (button.persistent) {
    const live = await liveServerToolbarSession(button.serverId, button.key)
    if (live) return live
  }
  const info = await window.electronAPI.fleetStart(button.serverId, button.cwd, {
    claudeMode: false,
    initialCommand: button.command || undefined,
    autoExecute: true,
    link
  })
  return info.id
}

/** A terminal whose popover closed before it answered: a persistent one
 *  outlives its popover, as it would have once shown, and is kept for the
 *  next click; any other ends with it. */
export function settleUnshownToolbarTerminal(
  key: string,
  sessionId: string,
  persistent: boolean
): void {
  if (persistent) adoptPersistentToolbarSession(key, sessionId)
  else endToolbarSession(sessionId)
}
