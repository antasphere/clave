/**
 * The add of a workspace on a server (PRDCT-5822), for the two callers that
 * reach one: the window's own registry when a server holds it
 * (`workspaceAdd` in `index.ts`) and a connected server's registry
 * (`fleetAddWorkspace` in `fleet-desktop.ts`). The server adds it itself
 * (`settings.workspaces.add`); a server released before the command answers
 * the route with its router's 404 (`WorkspaceAddMissing` in
 * `@clave/client`), and is asked the way the clients asked before: the
 * checks made here against its disk and its registry, then the whole list
 * written against the stamp it was read at. Nothing of the contract or the
 * client is imported at runtime: the preload loads neither at window start.
 */
import type { Backing } from '@clave/client/router'
import { ADD_WORKSPACE_REFUSALS, type Workspace } from '../shared/workspace-types'

export type AddWorkspaceInput = {
  rootDir: string
  key?: string
  /** The Claude account's label (PRDCT-6183); such a server's registry may
   *  not keep it, and checks it against no account. */
  claudeAccount?: string
  name?: string
  /** Absolute, or relative to the root. */
  profileFile?: string | null
}
export type AddWorkspaceResult = typeof import('@clave/contract/settings').AddWorkspace.success.Type

type Api = Backing['api']

/** The sentence a server workspace list write ends on when it never lands. */
export const REGISTRY_REFUSED = 'The server refused the workspace list.'

/** A server without the add command: the client's tagged error. */
export const isWorkspaceAddMissing = (error: unknown): boolean =>
  !!error &&
  typeof error === 'object' &&
  (error as { _tag?: unknown })._tag === 'WorkspaceAddMissing'

/** One folder, one spelling: `.` and `..` resolved, `//` collapsed, no
 *  trailing slash, so two spellings of a folder overlap as they should. */
export const normalFolder = (path: string): string => {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return `/${parts.join('/')}`
}

export const insideRoot = (root: string, p: string): boolean =>
  p === root || p.startsWith(root === '/' ? root : `${root}/`)

const STALE_RETRIES = 5

/** The add as a server released before the command is asked for it: the
 *  folder checked on its disk, the overlap checked against its registry,
 *  the root trusted there, the list written against the stamp it read
 *  (read and applied again when another writer got in between). The key
 *  travels, though such a server's registry may not keep it. */
export async function addWorkspaceOnOlderServer(
  api: Api,
  input: AddWorkspaceInput,
  origin?: string
): Promise<AddWorkspaceResult> {
  const typed = input.rootDir.trim()
  if (!typed.startsWith('/'))
    return { ok: false, reason: 'not-absolute', message: ADD_WORKSPACE_REFUSALS.notAbsolute }
  const rootDir = normalFolder(typed)
  if (rootDir === '/')
    return { ok: false, reason: 'too-broad', message: ADD_WORKSPACE_REFUSALS.tooBroad }
  const info = await api.files.stat({ root: '/', path: rootDir }).catch(() => null)
  if (info?.type !== 'directory')
    return { ok: false, reason: 'not-a-folder', message: ADD_WORKSPACE_REFUSALS.notAFolder }
  const profile = input.profileFile?.trim()
  const profileFile = profile
    ? normalFolder(profile.startsWith('/') ? profile : `${rootDir}/${profile}`)
    : null
  for (let attempt = 0; ; attempt++) {
    const state = await api.settings.workspaces.load()
    const current = state.workspaces as readonly Workspace[]
    const same = current.find((ws) => normalFolder(ws.rootDir) === rootDir)
    if (same)
      return {
        ok: true,
        created: false,
        workspace: same,
        workspaces: state.workspaces,
        pins: state.pins,
        revision: state.revision,
        instance: state.instance
      }
    if (
      current.some((ws) => {
        const root = normalFolder(ws.rootDir)
        return insideRoot(root, rootDir) || insideRoot(rootDir, root)
      })
    )
      return { ok: false, reason: 'overlap', message: ADD_WORKSPACE_REFUSALS.overlap }
    const base = rootDir.split('/').pop()?.replace(/^\.+/, '') ?? ''
    const workspace: Workspace = {
      id: crypto.randomUUID(),
      name: input.name?.trim() || (base ? base.charAt(0).toUpperCase() + base.slice(1) : rootDir),
      rootDir,
      profileFile,
      createdAt: Date.now(),
      ...(input.key !== undefined && { key: input.key }),
      ...(input.claudeAccount !== undefined && { claudeAccount: input.claudeAccount })
    }
    const written = await api.settings.workspaces.updateRegistry([...current, workspace], origin, {
      revision: state.revision,
      instance: state.instance
    })
    if (written.ok) {
      await api.workspaceFiles.trustRoot(rootDir)
      return { ...written, created: true, workspace }
    }
    if (written.reason !== 'stale' || attempt >= STALE_RETRIES) throw new Error(REGISTRY_REFUSED)
  }
}
