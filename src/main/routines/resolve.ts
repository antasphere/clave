/**
 * The routines a server schedules, read off its own workspace files (ADR
 * 0004): for each workspace of the registry, the profile file (else the
 * discovered `default`, else the sole file, the renderer's rule), and with
 * `autoDiscover` on, the project files the recursive walk finds, preferring
 * a same-named profile inside each project. Every file is read with no
 * reviewer: an elevated file nobody trusted answers null and contributes
 * nothing, which is the trust boundary applied to a scheduler that cannot
 * ask. Each group's routines become declarations: the identity key, the
 * paths made absolute, the prompt substituted, the report spec defaulted
 * and checked, and `invalid` set for what can never run as declared.
 */
import * as os from 'node:os'
import * as path from 'node:path'
import type { ClaveGroup, ClaveRoutine } from '@clave/contract/workspace-files'
import type { AddonRoutine, StoredAddon } from '@clave/contract/addons/model'
import { substituteTokens as substituteAddonTokens } from '@clave/contract/addons/rules'
import type { RoutineDeclaration } from '@clave/contract/routines'
import type { WorkspaceFiles } from '@clave/server/workspace-files'
import { substituteTokens } from '../../shared/prompt-tokens'
import { parseCron } from './cron'
import { checkTemplate } from './deck'
import {
  MACHINE_ROUTINE_WORKSPACE,
  RUNS_EVERYWHERE as EVERY,
  workspacePlacementKey
} from '@clave/contract/server-name'

export const DEFAULT_TIMEOUT_MINUTES = 30
/** A week: above it a JavaScript timer overflows and fires at once (round 1, F5). */
export const MAX_TIMEOUT_MINUTES = 7 * 24 * 60
export const DEFAULT_PANEL = { width: 560, height: 640 }

export interface RegistryWorkspace {
  readonly id: string
  readonly name: string
  readonly rootDir: string
  readonly profileFile: string | null
  /** The registry's key (PRDCT-5822): what a `workspace:<key>` placement names. */
  readonly key?: string
}

export interface ResolvedRoutines {
  readonly declarations: RoutineDeclaration[]
  /** Every file read, for the watch; the profile files whether they exist or not. */
  readonly files: string[]
}

/** `{{name}}` from the params; an unknown `{{x}}` stays as written. */
export function substituteParams(
  prompt: string,
  params: Record<string, string> | undefined
): string {
  if (!params) return prompt
  return prompt.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? params[name] : whole
  )
}

export function routineKey(file: string, name: string): string {
  return `${file}::${name}`
}

/** A server as a routine's `runsOn` field may name it (PRDCT-4149): its
 *  stable id and its own name (the machine's hostname unless given one). */
export interface ServerIdentity {
  readonly id: string
  readonly name: string
}

export { RUNS_EVERYWHERE } from '@clave/contract/server-name'

/** Where a declaration says it runs (PRDCT-4241): on every machine, on one
 *  machine by its own name or id, nowhere because it says nothing, or
 *  nowhere because it still says `server`, the field `runsOn` replaced. */
export type Placement =
  | { kind: 'every' }
  | { kind: 'machine'; name: string }
  /** PRDCT-6246: the server whose registry holds a workspace with that key. */
  | { kind: 'workspace'; key: string }
  | { kind: 'malformed'; runsOn: string }
  | { kind: 'missing' }
  | { kind: 'legacy'; server: string }

export function placementOf(routine: Pick<ClaveRoutine, 'runsOn' | 'server'>): Placement {
  const wanted = routine.runsOn?.trim() ?? ''
  if (wanted.toLowerCase() === EVERY) return { kind: 'every' }
  const key = workspacePlacementKey(wanted)
  if (key === false) return { kind: 'malformed', runsOn: wanted }
  if (key !== null) return { kind: 'workspace', key }
  if (wanted) return { kind: 'machine', name: wanted }
  const legacy = routine.server?.trim() ?? ''
  if (legacy) return { kind: 'legacy', server: legacy }
  return { kind: 'missing' }
}

/** Why a placement can never run, in the words the badge shows; null when it can. */
export function placementProblem(placement: Placement): string | null {
  switch (placement.kind) {
    case 'missing':
      return 'say where it runs: runsOn, a machine\u2019s own name or id, or "every"'
    case 'legacy':
      return `"server" is no longer read: write runsOn: "${placement.server}"`
    case 'malformed':
      return `"${placement.runsOn}" names no workspace key: workspace:<key>, the key a workspace was registered with`
    default:
      return null
  }
}

/** Whether a server runs a routine: every routine placed on `every`, one
 *  placed on a machine whose name (case-insensitive, trimmed) or id is this
 *  server's, and one placed on a workspace whose key (case-sensitive) one of
 *  this server's workspaces carries (PRDCT-6246). A routine that says
 *  nothing runs nowhere. Pure, so the rule has tests of its own. */
export function runsOn(
  placement: Placement,
  identity: ServerIdentity,
  workspaceKeys: ReadonlyArray<string> = []
): boolean {
  if (placement.kind === 'every') return true
  if (placement.kind === 'workspace') return workspaceKeys.includes(placement.key)
  if (placement.kind !== 'machine') return false
  const wanted = placement.name
  return wanted === identity.id || wanted.toLowerCase() === identity.name.trim().toLowerCase()
}

export { defaultServerName } from '../server/server-name'

/** One routine of one group, as the scheduler sees it. Pure. */
export function declare(
  routine: ClaveRoutine,
  context: {
    file: string
    rootDir: string
    group: ClaveGroup
    workspace: RegistryWorkspace
    /** Whether the template folder is usable; checked on disk by the caller. */
    template: (template: string, root: string) => { ok: true } | { ok: false; reason: string }
    /** The server reading the file: decides `runsHere` for a routine placed
     *  on a machine. Absent (a reader with no identity), only `every` runs. */
    identity?: ServerIdentity
    /** The keys of this server's workspaces, for `workspace:<key>` (PRDCT-6246). */
    workspaceKeys?: ReadonlyArray<string>
    /** An add-on's routine (PRDCT-6246): its own key, the add-on it comes
     *  from, whether it is declared paused, and the built-in report page it
     *  gets when it names no template (a created routine's). */
    addon?: {
      readonly key: string
      readonly source: string
      readonly paused: boolean
      readonly defaultTemplate: string
    }
  }
): RoutineDeclaration {
  const { file, rootDir, group, workspace } = context
  const cwd = routine.cwd ?? group.cwd
  const prompt = substituteTokens(
    substituteParams(routine.prompt, routine.params),
    workspace.rootDir,
    cwd
  )
  const reasons: string[] = []
  try {
    parseCron(routine.schedule)
  } catch (error) {
    reasons.push(`the schedule does not parse: ${(error as Error).message}`)
  }
  const placement = placementOf(routine)
  const placementTrouble = placementProblem(placement)
  if (placementTrouble) reasons.push(placementTrouble)
  const scope = routine.scope ?? 'machine'
  if (scope === 'team') reasons.push('team scope is not built yet')
  else if (scope !== 'machine') reasons.push(`scope "${scope}" is not machine or team`)
  const template = routine.report?.template ?? (context.addon?.defaultTemplate || undefined)
  const report = template
    ? {
        template,
        schema: routine.report?.schema ?? path.join(template, 'schema.json'),
        width: routine.report?.width ?? DEFAULT_PANEL.width,
        height: routine.report?.height ?? DEFAULT_PANEL.height,
        publish: routine.report?.publish ?? false
      }
    : {
        template: '',
        schema: '',
        width: DEFAULT_PANEL.width,
        height: DEFAULT_PANEL.height,
        publish: false
      }
  if (!template) reasons.push('no report template is declared (report.template)')
  else {
    // The built-in report page an add-on's routine gets is the app's own,
    // outside any project folder, like a created routine's.
    const builtIn = context.addon !== undefined && routine.report?.template === undefined
    const checked = context.template(template, builtIn ? template : rootDir)
    if (!checked.ok) reasons.push(checked.reason)
    // The schema is read by the server: it stays inside the file's folder too.
    const rel = path.relative(path.resolve(rootDir), path.resolve(report.schema))
    if (!builtIn && (rel.startsWith('..') || path.isAbsolute(rel)))
      reasons.push(`the report schema ${report.schema} is outside the .clave file's folder`)
  }
  const launch = {
    ...(routine.agent !== undefined ? { agent: routine.agent as 'claude' } : {}),
    ...(routine.form !== undefined ? { form: routine.form as 'chat' } : {}),
    ...(routine.model !== undefined ? { model: routine.model } : {}),
    ...(routine.effort !== undefined ? { effort: routine.effort } : {}),
    ...(routine.thinking !== undefined ? { thinking: routine.thinking } : {}),
    ...(routine.provider !== undefined ? { provider: routine.provider } : {}),
    ...(routine.profile !== undefined ? { profile: routine.profile } : {}),
    ...(routine.account !== undefined ? { account: routine.account } : {}),
    ...(routine.dangerousMode !== undefined ? { dangerousMode: routine.dangerousMode } : {}),
    ...(routine.permissionMode !== undefined
      ? { permissionMode: routine.permissionMode as 'default' }
      : {})
  }
  return {
    key: context.addon?.key ?? routineKey(file, routine.name),
    name: routine.name,
    file,
    rootDir,
    group: group.name,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    schedule: routine.schedule,
    prompt,
    skill: routine.skill ?? null,
    cwd,
    launch,
    icon: routine.icon ?? null,
    color: routine.color ?? null,
    catchUp: routine.catchUp ?? true,
    timeoutMinutes: Math.min(
      routine.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES,
      MAX_TIMEOUT_MINUTES
    ),
    scope: scope === 'team' ? 'team' : 'machine',
    runsOn:
      placement.kind === 'every'
        ? EVERY
        : placement.kind === 'machine'
          ? placement.name
          : placement.kind === 'workspace'
            ? `workspace:${placement.key}`
            : null,
    runsHere: context.identity
      ? runsOn(placement, context.identity, context.workspaceKeys)
      : placement.kind === 'every',
    origin: 'file',
    ...(context.addon && { source: context.addon.source, paused: context.addon.paused }),
    report,
    invalid: reasons.length ? reasons.join('; ') : null
  }
}

/** The files a workspace resolves to: the profile file with its root, and
 *  the auto-discovered project files. The renderer's rule, read-only. */
export async function workspaceFilesOf(
  files: WorkspaceFiles,
  workspace: RegistryWorkspace
): Promise<Array<{ path: string; rootDir: string }>> {
  let profile = workspace.profileFile
  if (!profile) {
    const discovered = files.discover(workspace.rootDir)
    profile =
      discovered.find((f) => f.name === 'default')?.path ??
      (discovered.length === 1 ? discovered[0].path : null)
  }
  if (!profile || !files.exists(profile)) return []
  const out = [{ path: profile, rootDir: workspace.rootDir }]
  const auto = files.readAutoDiscover(profile)
  if (auto?.enabled) {
    const profileName = path.basename(profile, '.clave')
    const found = await files.discoverRecursive(workspace.rootDir, {
      ...(auto.patterns !== undefined && { patterns: auto.patterns }),
      ...(auto.exclude !== undefined && { exclude: auto.exclude }),
      ...(auto.maxDepth !== undefined && { maxDepth: auto.maxDepth }),
      ...(profileName !== 'default' ? { workspaceId: profileName } : {})
    })
    for (const f of found) if (f.path !== profile) out.push({ path: f.path, rootDir: f.rootDir })
  }
  return out
}

/** An add-on routine's key (PRDCT-6246), stable across machines: once per
 *  matched project (`addon:<id>/<slug>::<name>`), or once per server
 *  (`addon:<id>::<name>`). */
export function addonRoutineKey(addonId: string, slug: string | null, name: string): string {
  return slug === null ? `addon:${addonId}::${name}` : `addon:${addonId}/${slug}::${name}`
}

export const isAddonRoutineKey = (key: string): boolean => key.startsWith('addon:')

/** An add-on's routine as a file's routine: its tokens substituted (the
 *  routine's own `{{param}}` kept for `declare`), its folder and its report
 *  resolved against `base` (the record for a project, the home folder for a
 *  machine), `base` its folder when it names none. */
export function addonRoutineAsFileRoutine(
  routine: AddonRoutine,
  tokens: Readonly<Record<string, string>>,
  base: string
): ClaveRoutine {
  const sub = (value: string): string => substituteAddonTokens(value, tokens)
  const { for: _for, paused: _paused, report, cwd, params, ...rest } = routine
  void _for
  void _paused
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(rest)) out[k] = typeof v === 'string' ? sub(v) : v
  return {
    ...(out as Omit<ClaveRoutine, 'cwd' | 'report' | 'params'>),
    cwd: cwd ? path.resolve(base, sub(cwd)) : base,
    ...(params && {
      params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, sub(v)]))
    }),
    ...(report && {
      report: {
        ...report,
        template: path.resolve(base, sub(report.template)),
        ...(report.schema !== undefined && { schema: path.resolve(base, sub(report.schema)) })
      }
    })
  }
}

/** What reading the routines needs besides the files (PRDCT-6246): the
 *  built-in report page an add-on's routine gets when it names none, and
 *  the home folder a machine routine runs in. */
export interface ResolveOptions {
  readonly defaultTemplate?: string
  readonly home?: string
}

/** Every routine of every workspace, trusted-or-nothing, then the routines
 *  of the add-ons this server holds (PRDCT-6246): a project's once per
 *  matched project, a machine's once. */
export async function resolveRoutines(
  files: WorkspaceFiles,
  workspaces: ReadonlyArray<RegistryWorkspace>,
  template: (template: string, root: string) => { ok: true } | { ok: false; reason: string } = (
    t,
    r
  ) => checkTemplate(t, r),
  identity?: ServerIdentity,
  options: ResolveOptions = {}
): Promise<ResolvedRoutines> {
  const declarations: RoutineDeclaration[] = []
  const read = new Set<string>()
  const workspaceKeys = workspaces.flatMap((w) => (typeof w.key === 'string' ? [w.key] : []))
  const addons = files.addons.all()
  const addonKeys = new Set<string>()
  const declareAddon = (
    stored: StoredAddon,
    routine: AddonRoutine,
    slug: string | null,
    context: { file: string; rootDir: string; group: ClaveGroup; workspace: RegistryWorkspace },
    tokens: Readonly<Record<string, string>>,
    base: string
  ): void => {
    // The routine as this project reads it: its name too (`Capture · {{slug}}`),
    // so its key names the routine the person sees.
    const resolved = addonRoutineAsFileRoutine(routine, tokens, base)
    const key = addonRoutineKey(stored.id, slug, resolved.name)
    if (addonKeys.has(key)) return
    // A routine placed on a workspace takes that workspace's context (its
    // account, the workspace its tab opens in), never that of whichever
    // workspace read the record first; when no workspace here holds the key
    // it does not run here.
    const placement = placementOf(resolved)
    const holder =
      placement.kind === 'workspace' ? workspaces.find((w) => w.key === placement.key) : undefined
    const declaration = declare(resolved, {
      ...context,
      ...(holder ? { workspace: holder } : {}),
      template,
      ...(identity ? { identity } : {}),
      workspaceKeys,
      addon: {
        key,
        source: `addon:${stored.id}`,
        paused: routine.paused,
        defaultTemplate: options.defaultTemplate ?? ''
      }
    })
    // An add-on's routine is listed only by the server that runs it
    // (PRDCT-6340): a server holding the add-on reads every project it has,
    // and listed each one's routine « placed elsewhere » beside the server
    // that runs it. A window connected to that server sees it in that
    // server's section. Its key stays free, so a later reading that runs it
    // here still declares it. A `.clave` file's routine placed
    // elsewhere is untouched: a person wrote it in that file. Without an
    // identity nothing is decided here, as before.
    if (identity && declaration.runsHere === false) return
    addonKeys.add(key)
    declarations.push(declaration)
  }
  for (const workspace of workspaces) {
    let entries: Array<{ path: string; rootDir: string }>
    try {
      entries = await workspaceFilesOf(files, workspace)
    } catch (error) {
      console.error('[routines] could not list the workspace files of', workspace.rootDir, error)
      continue
    }
    for (const entry of entries) {
      read.add(entry.path)
      // No reviewer: an elevated file nobody trusted answers null.
      const result = await files.read(entry.path, { rootDir: entry.rootDir })
      if (!result) continue
      const groups = result.type === 'multi' ? result.groups : [result]
      const seen = new Map<string, number>()
      for (const group of groups) {
        for (const routine of group.routines ?? []) {
          const declaration = declare(routine, {
            file: entry.path,
            rootDir: entry.rootDir,
            group,
            workspace,
            template,
            ...(identity ? { identity } : {}),
            workspaceKeys
          })
          // Two routines of one file with one name are one identity: the
          // second is recorded as invalid rather than overwriting the first.
          const times = seen.get(declaration.key) ?? 0
          seen.set(declaration.key, times + 1)
          if (times > 0) {
            declarations.push({
              ...declaration,
              key: `${declaration.key}#${times + 1}`,
              invalid: `another routine of this file is also named "${routine.name}"`
            })
            continue
          }
          declarations.push(declaration)
        }
        // The add-ons that apply to the group: their project routines, once per project.
        for (const applied of group.addons ?? []) {
          const stored = addons.find((a) => a.id === applied.id)
          if (!stored) continue
          const tokens = {
            slug: applied.slug,
            record_path: applied.recordPath,
            project_path: group.cwd
          }
          for (const routine of stored.file.routines) {
            if (routine.for !== 'project') continue
            declareAddon(
              stored,
              routine,
              applied.slug,
              { file: entry.path, rootDir: applied.recordPath, group, workspace },
              tokens,
              applied.recordPath
            )
          }
        }
      }
    }
  }
  // The machine routines of every add-on: once per server, in the home folder.
  const home = options.home ?? os.homedir()
  for (const stored of addons) {
    const machine = stored.file.routines.filter((r) => r.for === 'machine')
    if (machine.length === 0) continue
    const workspace: RegistryWorkspace = {
      // No workspace: the reserved id, never empty (an older app fails on an empty one).
      id: MACHINE_ROUTINE_WORKSPACE,
      name: stored.name,
      rootDir: home,
      profileFile: null
    }
    const group: ClaveGroup = {
      name: stored.name,
      cwd: home,
      color: null,
      sessions: [],
      terminals: []
    }
    for (const routine of machine)
      declareAddon(
        stored,
        routine,
        null,
        { file: stored.source, rootDir: home, group, workspace },
        {},
        home
      )
  }
  return { declarations, files: [...read] }
}
