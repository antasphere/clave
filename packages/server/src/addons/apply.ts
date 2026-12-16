/**
 * Applying the add-ons to a `.clave` read (PRDCT-6246, `docs/addons.md`).
 *
 * The repository of a `.clave` file is the folder that holds its `.clave/`
 * directory (`<root>/.clave/workspaces/x.clave`, `<root>/.clave/workspace.clave`),
 * else the file's own folder (`<root>/workspace.clave`). An add-on applies
 * to every group of a file whose repository holds its `match.file` with a
 * top-level `match.key` whose value is a slug; a missing file, a missing key
 * or a value that is not a slug means no match, silently.
 *
 * What applies is carried by the read itself, so a window needs no second
 * call: per group, the add-ons that apply (`addons`), the merged `pages`
 * (the group's own first, then each add-on's in add-on id order and
 * declaration order; the group's own page wins over an add-on's with the
 * same id, and of two add-ons the first by id wins, the other dropped with a
 * line), and the root session's `launchPrompt` (the add-ons' `before`, the
 * session's prompt, their `after`, joined by blank lines). Every page is
 * registered with its key. Nothing is ever written into a project folder.
 *
 * An add-on's page with `variants` (PRDCT-6489) is registered with the
 * function that makes a variant: the page's definition under the variant's
 * key and folder, built by the page's same command into that folder. The read
 * carries `variants: true` on the page, never the command.
 */
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type {
  AppliedAddon,
  ClaveFileReadResult,
  ClaveGroup,
  ClavePage
} from '@clave/contract/workspace-files'
import type { StoredAddon } from '@clave/contract/addons/model'
import {
  PAGE_DIR_TOKEN,
  SLUG_PATTERN,
  readTopLevelScalar,
  substituteShellTokens,
  substituteTokens,
  variantKey
} from '@clave/contract/addons/rules'
import type { PageDefinition, PageRegistry } from './pages'

/** The repository a `.clave` file belongs to. */
export function repositoryRootOf(filePath: string): string {
  const dir = path.dirname(path.resolve(filePath))
  if (path.basename(dir) === 'workspaces' && path.basename(path.dirname(dir)) === '.clave')
    return path.dirname(path.dirname(dir))
  if (path.basename(dir) === '.clave') return path.dirname(dir)
  return dir
}

/** The slug an add-on's match reads in a repository, or null. */
export function matchSlug(addon: StoredAddon, repoRoot: string): string | null {
  const file = path.join(repoRoot, addon.file.match.file)
  // The match never leaves the repository, whatever the file says.
  const rel = path.relative(repoRoot, file)
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null
  let content: string
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > 1024 * 1024) return null
    content = fs.readFileSync(file, 'utf-8')
  } catch {
    return null
  }
  const value = readTopLevelScalar(content, addon.file.match.key)
  return value !== null && SLUG_PATTERN.test(value) ? value : null
}

/** The short hash a page of a `.clave` file's own is keyed by. */
export const filePageHash = (filePath: string, groupIndex: number): string =>
  createHash('sha256')
    .update(`${path.resolve(filePath)}#${groupIndex}`)
    .digest('hex')
    .slice(0, 12)

/**
 * The middle of an add-on page's key: the slug, then a short hash of the
 * record's folder (PRDCT-6345). One server can hold two checkouts of one
 * record (a second clone, a worktree): keyed by the slug alone they were one
 * page, registered in turn with each folder and built again at every turn.
 * Two workspaces reading the SAME checkout still share the page. The slug is
 * cut so the whole stays a key's part (63 characters).
 */
export const recordPagePart = (slug: string, repoRoot: string): string =>
  `${slug.slice(0, 54)}-${createHash('sha256').update(path.resolve(repoRoot)).digest('hex').slice(0, 8)}`

/** A path an add-on gave, absolute against the record when it is relative. */
const absolute = (value: string, base: string): string => path.resolve(base, value)

/** A page's `build` as the registry keeps it: the command with each value
 *  one quoted word of the platform's shell, or, when a value cannot be quoted
 *  there, the command as written and why it is never run. */
function buildOf(
  build: string,
  values: Readonly<Record<string, string>>,
  platform: string | undefined
): { build: string; refused?: string } {
  const substituted = substituteShellTokens(build, values, platform)
  return substituted.ok ? { build: substituted.command } : { build, refused: substituted.reason }
}

/** The real path of `target`: its longest existing part resolved through
 *  its links, the part not made yet kept as written. */
export function realPathOf(target: string): string {
  const missing: string[] = []
  let head = path.resolve(target)
  for (;;) {
    try {
      return path.join(fs.realpathSync(head), ...missing)
    } catch {
      const parent = path.dirname(head)
      if (parent === head) return path.resolve(target)
      missing.unshift(path.basename(head))
      head = parent
    }
  }
}

const isInside = (child: string, parent: string): boolean => {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))
}

/** Whether a page's `folder` may be served: its real path, links followed,
 *  inside the file's repository or the group's folder. A folder anywhere
 *  else on the disk is never served, whoever declared it. */
export function pageFolderAllowed(
  folder: string,
  repoRoot: string,
  groupCwd: string | null | undefined
): boolean {
  const real = realPathOf(folder)
  return [repoRoot, ...(groupCwd ? [groupCwd] : [])].some((root) =>
    isInside(real, realPathOf(root))
  )
}

export interface ApplyContext {
  readonly filePath: string
  readonly addons: ReadonlyArray<StoredAddon>
  readonly registry: PageRegistry
  readonly log?: (message: string) => void
  /** The platform whose shell runs the builds (tests); `process.platform` by default. */
  readonly platform?: string
}

/** One group, the add-ons that matched its file applied. */
function applyToGroup(
  group: ClaveGroup,
  groupIndex: number,
  matched: ReadonlyArray<{ addon: StoredAddon; slug: string }>,
  repoRoot: string,
  context: ApplyContext
): ClaveGroup {
  const { registry } = context
  const log = context.log ?? ((m: string): void => console.warn(m))
  const pages: ClavePage[] = []
  const taken = new Map<string, string>()

  // The group's own pages first: keyed by a hash of the file and the group.
  const hash = filePageHash(context.filePath, groupIndex)
  for (const page of group.pages ?? []) {
    if (taken.has(page.id)) continue
    if (page.folder !== undefined && !pageFolderAllowed(page.folder, repoRoot, group.cwd)) {
      log(
        `[clave] page "${page.id}" dropped: its folder ${page.folder} is outside the repository and the group's folder`
      )
      continue
    }
    const key = `file/${hash}/${page.id}`
    const dir = page.folder ?? registry.dirOf(key)
    const definition: PageDefinition = {
      key,
      title: page.title,
      // A shell command: each value one quoted word.
      ...(page.build !== undefined &&
        buildOf(
          page.build,
          { [PAGE_DIR_TOKEN]: registry.dirOf(key), project_path: group.cwd },
          context.platform
        )),
      cwd: group.cwd,
      dir,
      watch: page.watch ?? []
    }
    registry.register(definition)
    pages.push({ ...page, key })
    taken.set(page.id, 'the group')
  }

  // Then each add-on's, in add-on id order.
  for (const { addon, slug } of matched) {
    const tokens = { slug, record_path: repoRoot, project_path: group.cwd }
    for (const page of addon.file.pages) {
      const owner = taken.get(page.id)
      if (owner !== undefined) {
        if (owner !== 'the group')
          log(
            `[clave] add-on ${addon.id}: page "${page.id}" of ${slug} dropped, ${owner} has one with that id`
          )
        continue
      }
      const key = `${addon.id}/${recordPagePart(slug, repoRoot)}/${page.id}`
      const pageDir = registry.dirOf(key)
      const own = { ...tokens, [PAGE_DIR_TOKEN]: pageDir }
      const folder =
        page.folder !== undefined
          ? absolute(substituteTokens(page.folder, tokens), repoRoot)
          : undefined
      if (folder !== undefined && !pageFolderAllowed(folder, repoRoot, group.cwd)) {
        log(
          `[clave] add-on ${addon.id}: page "${page.id}" of ${slug} dropped, its folder ${folder} is outside the record and the group's folder`
        )
        continue
      }
      const watch = (page.watch ?? []).map((w) => absolute(substituteTokens(w, tokens), repoRoot))
      // A shell command: each value one quoted word (a data folder under
      // "Application Support" stays one argument); the other fields keep raw values.
      const built =
        page.build !== undefined ? buildOf(page.build, own, context.platform) : undefined
      const build = built?.build
      // The list command takes the project's tokens, no `{{page_dir}}`: a
      // list is printed, it has no folder.
      const list =
        page.variants !== undefined
          ? substituteShellTokens(page.variants, tokens, context.platform)
          : undefined
      const definition: PageDefinition = {
        key,
        title: substituteTokens(page.title, tokens),
        ...built,
        cwd: repoRoot,
        dir: folder ?? pageDir,
        watch,
        ...(list !== undefined &&
          (list.ok
            ? { variants: list.command }
            : { variants: page.variants, variantsRefused: list.reason }))
      }
      // A variant: the page under its own key and folder, built by the same
      // command into that folder; a variant has no variants.
      const variantOf =
        list !== undefined && page.build !== undefined
          ? (id: string): PageDefinition => {
              const {
                variants: _variants,
                variantsRefused: _variantsRefused,
                refused: _refused,
                ...base
              } = definition
              void _variants
              void _variantsRefused
              void _refused
              const ownKey = variantKey(key, id)
              const ownDir = registry.dirOf(ownKey)
              return {
                ...base,
                key: ownKey,
                dir: ownDir,
                ...buildOf(page.build!, { ...tokens, [PAGE_DIR_TOKEN]: ownDir }, context.platform),
                variant: id
              }
            }
          : undefined
      registry.register(definition, variantOf)
      pages.push({
        id: page.id,
        title: substituteTokens(page.title, tokens),
        icon: page.icon,
        color: page.color,
        ...(build !== undefined && { build }),
        ...(folder !== undefined && { folder }),
        ...(watch.length > 0 && { watch }),
        key,
        source: `addon:${addon.id}`,
        // Carried as declared: the window decides where it shows (PRDCT-6340).
        ...(page.placement === 'toolbar' && { placement: 'toolbar' as const }),
        // The window draws the arrow; the command stays here (PRDCT-6489).
        ...(page.variants !== undefined && { variants: true })
      })
      taken.set(page.id, `add-on ${addon.id}`)
    }
  }

  const applied: AppliedAddon[] = matched.map(({ addon, slug }) => ({
    id: addon.id,
    slug,
    recordPath: repoRoot,
    // The key of the workspace that is this project (PRDCT-6340).
    ...(addon.file.workspace !== undefined && {
      workspace: substituteTokens(addon.file.workspace, { slug })
    })
  }))

  // The root session's prompt, wrapped: only the session with `rootSession`,
  // else the first. The session's own `prompt` stays as the file wrote it.
  const before: string[] = []
  const after: string[] = []
  for (const { addon, slug } of matched) {
    const tokens = { slug, record_path: repoRoot, project_path: group.cwd }
    if (addon.file.prompt?.before) before.push(substituteTokens(addon.file.prompt.before, tokens))
    if (addon.file.prompt?.after) after.push(substituteTokens(addon.file.prompt.after, tokens))
  }
  let sessions = group.sessions
  if ((before.length > 0 || after.length > 0) && sessions.length > 0) {
    const rootIndex = Math.max(
      0,
      sessions.findIndex((s) => s.rootSession === true)
    )
    sessions = sessions.map((s, i) =>
      i === rootIndex ? { ...s, launchPrompt: wrapPrompt(before, s.prompt, after) } : s
    )
  }

  const { pages: _own, ...rest } = group
  void _own
  return {
    ...rest,
    sessions,
    ...(pages.length > 0 && { pages }),
    ...(applied.length > 0 && { addons: applied })
  }
}

/** `before + "\n\n" + prompt + "\n\n" + after`, the absent parts skipped. */
export function wrapPrompt(
  before: ReadonlyArray<string>,
  prompt: string | undefined,
  after: ReadonlyArray<string>
): string {
  return [...before, ...(prompt && prompt.trim() ? [prompt] : []), ...after].join('\n\n')
}

/** A read with the add-ons that match its file applied, and every page registered. */
export function applyAddons(
  result: ClaveFileReadResult,
  context: ApplyContext
): ClaveFileReadResult {
  const repoRoot = repositoryRootOf(context.filePath)
  const matched = [...context.addons]
    .sort((a, b) => a.id.localeCompare(b.id))
    .flatMap((addon) => {
      const slug = matchSlug(addon, repoRoot)
      return slug ? [{ addon, slug }] : []
    })
  if (result.type === 'multi')
    return {
      type: 'multi',
      groups: result.groups.map((g, i) => applyToGroup(g, i, matched, repoRoot, context))
    }
  const { type: _type, ...group } = result
  void _type
  return { type: 'single', ...applyToGroup(group, 0, matched, repoRoot, context) }
}
