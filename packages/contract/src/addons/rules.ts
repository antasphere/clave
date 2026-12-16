/**
 * The add-on file's rules (PRDCT-6246, `docs/addons.md`), pure and free of
 * Effect so the server's light entry and the tests read them alike:
 *
 * - `parseAddon`: the text of an add-on file, validated whole, or the first
 *   field it breaks and why. What it answers is what the server stores.
 * - `readTopLevelScalar`: the one value an add-on's `match` reads, a
 *   top-level `key: value` of a YAML file (no YAML library: a server install
 *   carries none, and nothing deeper is ever read).
 * - `substituteTokens`, `tokensIn`: the `{{name}}` tokens of an add-on.
 * - `pageProblem`: a page's own checks, shared by the add-on file and by a
 *   `.clave` group's `pages`.
 * - `variantKey`, `splitVariantKey`, `parsePageVariants`: a page's variants
 *   (PRDCT-6489), each a page of its own whose key is the page's, a `~` and
 *   the variant's id; the list a page's `variants` command prints, read.
 */
import type { AddonFile, AddonPage } from './model'
import { RUNS_EVERYWHERE, WORKSPACE_PLACEMENT_PREFIX, workspacePlacementKey } from '../server-name'

/** The icons a page (and a group terminal) may carry: the renderer's
 *  `GROUP_TERMINAL_ICONS`, which `rules.test.ts` holds equal. */
export const PAGE_ICONS = [
  'terminal',
  'fire',
  'bolt',
  'rocket',
  'eye',
  'globe',
  'cube',
  'heart',
  'star',
  'user',
  'shield',
  'wrench',
  'beaker',
  'cpu',
  'signal',
  'bug',
  'sparkles',
  'cloud'
] as const

/** The named colours a page (and a group terminal) may carry: the
 *  renderer's `GROUP_TERMINAL_COLORS`. A `#rrggbb` value is taken too. */
export const PAGE_COLORS = [
  'black',
  'green',
  'teal',
  'blue',
  'purple',
  'yellow',
  'pink',
  'red'
] as const

/** An add-on's id, and a page's. */
export const ADDON_ID_PATTERN = /^[a-z][a-z0-9-]{0,62}$/
export const PAGE_ID_PATTERN = ADDON_ID_PATTERN
/** What a `match` must read for a project to match: a slug. */
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/
export const ADDON_SCHEMA = 'clave-addon/1.0'

/** A variant's id, as a page's `variants` command prints it (PRDCT-6489). */
export const VARIANT_ID_PATTERN = /^[a-z0-9][a-z0-9.-]{0,62}$/
/** What stands between a page's key and its variant's id in a variant's key. */
export const VARIANT_SEPARATOR = '~'

/** The key of a page's variant: the page's key, `~`, the variant's id. */
export function variantKey(pageKey: string, id: string): string {
  return `${pageKey}${VARIANT_SEPARATOR}${id}`
}

/** A key read as a page's and a variant's, split at the first `~`; a key
 *  with none is the page itself (`variant: null`). */
export function splitVariantKey(key: string): { page: string; variant: string | null } {
  const at = key.indexOf(VARIANT_SEPARATOR)
  return at < 0
    ? { page: key, variant: null }
    : { page: key.slice(0, at), variant: key.slice(at + VARIANT_SEPARATOR.length) }
}

/** How many variants a list keeps, and how long a label stays. */
const VARIANTS_KEPT = 200
const VARIANT_LABEL_LENGTH = 120

export type PageVariantsParse =
  | {
      readonly ok: true
      readonly variants: { id: string; label: string }[]
      readonly current: string | null
    }
  | { readonly ok: false; readonly reason: string }

/** What a page's `variants` command printed, read: `{ "variants": [{ "id",
 *  "label" }], "current"? }`. An entry with a bad id or a blank label is
 *  dropped, and so is an id seen before; the label is trimmed and cut at
 *  120 characters, the list at 200 entries, in the order given. `current`
 *  is kept when it names a kept entry, else null. */
export function parsePageVariants(stdout: string): PageVariantsParse {
  const refused = {
    ok: false as const,
    reason: 'The list is not JSON of the shape { "variants": [{ "id", "label" }] }.'
  }
  let raw: unknown
  try {
    raw = JSON.parse(stdout.trim())
  } catch {
    return refused
  }
  if (!isObject(raw) || !Array.isArray(raw.variants)) return refused
  const variants: { id: string; label: string }[] = []
  const seen = new Set<string>()
  for (const entry of raw.variants) {
    if (variants.length >= VARIANTS_KEPT) break
    if (!isObject(entry)) continue
    const { id, label } = entry
    if (typeof id !== 'string' || !VARIANT_ID_PATTERN.test(id) || seen.has(id)) continue
    if (typeof label !== 'string' || !label.trim()) continue
    seen.add(id)
    variants.push({ id, label: label.trim().slice(0, VARIANT_LABEL_LENGTH) })
  }
  const current = typeof raw.current === 'string' && seen.has(raw.current) ? raw.current : null
  return { ok: true, variants, current }
}

/** The tokens an add-on applied to a project substitutes. `page_dir` is a
 *  page's `build` only; a `for: "machine"` routine takes none. */
export const PROJECT_TOKENS = ['slug', 'record_path', 'project_path'] as const
export const PAGE_DIR_TOKEN = 'page_dir'

const TOKEN = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g

/** The names of the `{{name}}` tokens of a string, in order. */
export function tokensIn(value: string): string[] {
  return [...value.matchAll(TOKEN)].map((m) => m[1]!)
}

/** Every `{{name}}` whose name `values` holds, replaced; the others kept as written. */
export function substituteTokens(value: string, values: Readonly<Record<string, string>>): string {
  return value.replace(TOKEN, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name) ? values[name]! : whole
  )
}

/** The platform a build's shell is chosen by: Node's `shell: true` is
 *  `/bin/sh` everywhere but on win32, where it is cmd.exe. */
const currentPlatform = (): string =>
  typeof process !== 'undefined' && typeof process.platform === 'string'
    ? process.platform
    : 'linux'

/** What cmd.exe still reads inside double quotes (`"` ends them, `%` and `!`
 *  expand, `^` escapes), and the line breaks that end a command: a value
 *  holding one cannot be put in as one word there; nor can a value ending in
 *  a backslash (see `unquotableCharacter`). */
const CMD_REFUSED: ReadonlyArray<readonly [string, string]> = [
  ['"', 'a double quote'],
  ['%', 'a percent sign'],
  ['!', 'an exclamation mark'],
  ['^', 'a caret'],
  ['\n', 'a line break'],
  ['\r', 'a carriage return']
]

/** The character of `value` the platform's shell cannot take quoted, named
 *  for a person, or null when there is none (always null for POSIX). */
export function unquotableCharacter(
  value: string,
  platform: string = currentPlatform()
): string | null {
  if (platform !== 'win32') return null
  const refused = CMD_REFUSED.find(([character]) => value.includes(character))?.[1]
  if (refused) return refused
  // A backslash before the closing quote escapes it in a Windows command
  // line's arguments: `"C:\"` is not the folder `C:\`.
  return value.endsWith('\\') ? 'a trailing backslash' : null
}

/** A value as ONE word of the shell a build runs in. POSIX: single-quoted, an
 *  embedded `'` written `'\''`, nothing inside expands. win32 (cmd.exe):
 *  double-quoted; a value `unquotableCharacter` names throws, since no quoting
 *  makes it safe there. */
export function shellQuote(value: string, platform: string = currentPlatform()): string {
  if (platform !== 'win32') return `'${value.replace(/'/g, "'\\''")}'`
  const refused = unquotableCharacter(value, platform)
  if (refused) throw new Error(`the value holds ${refused}, which cmd.exe cannot take quoted`)
  return `"${value}"`
}

const TOKEN_AT = /^\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/

/** The first token a command puts inside quotes of its own (`"{{page_dir}}"`,
 *  `'{{slug}}'`, `"{{page_dir}}/index.html"`) or next to an escaped quote
 *  outside any quoting (`\"{{page_dir}}\"`), or null. Clave quotes every
 *  value itself, so such a quote would reach the command as a character. The
 *  scan reads quotes as POSIX does: outside quotes and inside double quotes a
 *  backslash escapes the next character; inside single quotes nothing does. */
export function quotedToken(command: string): string | null {
  const isQuote = (c: string | undefined): boolean => c === '"' || c === "'"
  let quote: '"' | "'" | null = null
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (quote === null) {
      if (c === '\\') {
        // An escaped quote right before a token: a literal quote character.
        if (isQuote(command[i + 1])) {
          const m = TOKEN_AT.exec(command.slice(i + 2))
          if (m) return m[1]!
        }
        i++
        continue
      }
      if (c === '"' || c === "'") {
        quote = c
        continue
      }
      if (c === '{') {
        const m = TOKEN_AT.exec(command.slice(i))
        if (!m) continue
        const after = i + m[0].length
        // ... or right after it.
        if (command[after] === '\\' && isQuote(command[after + 1])) return m[1]!
        i = after - 1
      }
      continue
    }
    if (quote === '"' && c === '\\') {
      i++
      continue
    }
    if (c === quote) {
      quote = null
      continue
    }
    if (c === '{') {
      const m = TOKEN_AT.exec(command.slice(i))
      if (m) return m[1]!
    }
  }
  return null
}

export type ShellSubstitution =
  | { readonly ok: true; readonly command: string }
  /** The build is never run: `reason` names the token and the character. */
  | { readonly ok: false; readonly reason: string }

/** `substituteTokens` for a string Clave runs through a shell (a page's
 *  `build`, PRDCT-6246): each value goes in as one quoted word of the
 *  platform's shell, so a path with a space or a `$` stays the one argument
 *  the file wrote. An add-on writes `--out {{page_dir}}`, never quotes of its
 *  own. On win32 a value cmd.exe cannot take quoted refuses the whole command. */
export function substituteShellTokens(
  value: string,
  values: Readonly<Record<string, string>>,
  platform: string = currentPlatform()
): ShellSubstitution {
  let reason: string | null = null
  const command = value.replace(TOKEN, (whole, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, name)) return whole
    const refused = unquotableCharacter(values[name]!, platform)
    if (refused) {
      reason ??= `The value of {{${name}}} holds ${refused}, which the Windows shell cannot take quoted: the build is not run`
      return whole
    }
    return shellQuote(values[name]!, platform)
  })
  return reason === null ? { ok: true, command } : { ok: false, reason }
}

export type AddonParse =
  | { readonly ok: true; readonly file: AddonFile }
  | { readonly ok: false; readonly field: string; readonly reason: string }

class Refusal extends Error {
  constructor(
    readonly field: string,
    readonly reason: string
  ) {
    super(`${field}: ${reason}`)
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function text(v: unknown, field: string, options: { optional?: boolean } = {}): string | undefined {
  if (v === undefined && options.optional) return undefined
  if (typeof v !== 'string' || !v.trim()) throw new Refusal(field, 'must be a non-empty string')
  return v
}

/** A path relative to a repository root that never leaves it. */
export function isContainedRelativePath(value: string): boolean {
  if (!value || value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:/.test(value))
    return false
  return !value.split(/[\\/]+/).some((part) => part === '..')
}

/** A page's colour: a named one, or `#rrggbb`. */
export const isPageColor = (value: string): boolean =>
  (PAGE_COLORS as readonly string[]).includes(value) || /^#[0-9a-fA-F]{6}$/.test(value)
export const isPageIcon = (value: string): boolean =>
  (PAGE_ICONS as readonly string[]).includes(value)

/** Why a page as written cannot be one, or null (shared with a `.clave`
 *  group's `pages`, whose reader drops a page this refuses). */
export function pageProblem(raw: unknown): { field: string; reason: string } | null {
  try {
    // A `.clave` group's own page has no `placement` (the group's `toolbar`
    // flag is its placement) and no `variants`: one written there is not
    // read, never refused.
    checkPage(raw, '', { placement: false, variants: false })
    return null
  } catch (error) {
    if (error instanceof Refusal) return { field: error.field, reason: error.reason }
    throw error
  }
}

function checkPage(
  raw: unknown,
  at: string,
  options: { placement: boolean; variants: boolean; workspace?: boolean }
): AddonPage {
  if (!isObject(raw)) throw new Refusal(at || 'page', 'must be an object')
  const field = (name: string): string => (at ? `${at}.${name}` : name)
  const id = text(raw.id, field('id'))!
  if (!PAGE_ID_PATTERN.test(id))
    throw new Refusal(field('id'), `"${id}" is not a page id (${PAGE_ID_PATTERN.source})`)
  const title = text(raw.title, field('title'))!
  const icon = text(raw.icon, field('icon'))!
  if (!isPageIcon(icon))
    throw new Refusal(field('icon'), `"${icon}" is not one of ${PAGE_ICONS.join(', ')}`)
  const color = text(raw.color, field('color'))!
  if (!isPageColor(color))
    throw new Refusal(
      field('color'),
      `"${color}" is not one of ${PAGE_COLORS.join(', ')} or #rrggbb`
    )
  const build = text(raw.build, field('build'), { optional: true })
  const folder = text(raw.folder, field('folder'), { optional: true })
  const quotedRefusal = (name: string, token: string): Refusal =>
    new Refusal(
      field(name),
      `{{${token}}} is inside quotes, or beside an escaped quote: Clave puts every value in as one quoted word itself, so write the token bare`
    )
  const quoted = build !== undefined ? quotedToken(build) : null
  if (quoted !== null) throw quotedRefusal('build', quoted)
  if ((build === undefined) === (folder === undefined))
    throw new Refusal(
      at || 'page',
      'must say either build (a command) or folder (a path), not both'
    )
  let watch: string[] | undefined
  if (raw.watch !== undefined) {
    if (!Array.isArray(raw.watch)) throw new Refusal(field('watch'), 'must be a list of paths')
    watch = raw.watch.map((w, i) => text(w, `${field('watch')}[${i}]`)!)
  }
  let placement: AddonPage['placement']
  if (options.placement && raw.placement !== undefined) {
    if (raw.placement !== 'toolbar' && raw.placement !== 'group')
      throw new Refusal(field('placement'), 'must be "toolbar" or "group"')
    if (raw.placement === 'toolbar' && !options.workspace)
      throw new Refusal(
        field('placement'),
        'needs the file\'s "workspace": the key of the workspace whose toolbar shows the page'
      )
    placement = raw.placement
  }
  // A page's variants (PRDCT-6489): a command that prints the list, built
  // each by the page's own `build`. An add-on's page alone; on a `.clave`
  // group's own page it is not read, never refused.
  let variants: string | undefined
  if (options.variants && raw.variants !== undefined) {
    variants = text(raw.variants, field('variants'))!
    if (build === undefined)
      throw new Refusal(
        field('variants'),
        "needs build: a variant is built by the page's own command"
      )
    const quotedInList = quotedToken(variants)
    if (quotedInList !== null) throw quotedRefusal('variants', quotedInList)
  }
  return {
    id,
    title,
    icon,
    color,
    ...(build !== undefined && { build }),
    ...(folder !== undefined && { folder }),
    ...(watch !== undefined && { watch }),
    ...(placement !== undefined && { placement }),
    ...(variants !== undefined && { variants })
  }
}

/** Why an add-on's `workspace` cannot name the matched project's workspace,
 *  or null: `{{slug}}` its one token, which it must hold (a constant would
 *  name one workspace for every project the add-on matches, and put every
 *  project's pages on that one toolbar), and, with the slug put in, a
 *  workspace key (the rule a `workspace:<key>` placement reads). */
export function addonWorkspaceProblem(value: string): string | null {
  const tokens = tokensIn(value)
  for (const name of tokens)
    if (name !== 'slug') return `{{${name}}} is not a token here ({{slug}})`
  if (tokens.length === 0)
    return 'must hold {{slug}}, such as "tasks.{{slug}}": one workspace per project'
  const sample = substituteTokens(value, { slug: 'a' })
  if (workspacePlacementKey(`${WORKSPACE_PLACEMENT_PREFIX}${sample}`) !== sample)
    return 'must be a workspace key, such as "tasks.{{slug}}"'
  return null
}

/** The string fields of a routine, the boolean ones and the number ones,
 *  as `ClaveRoutine` names them. */
const ROUTINE_STRINGS = [
  'skill',
  'cwd',
  'agent',
  'form',
  'model',
  'effort',
  'thinking',
  'provider',
  'profile',
  'account',
  'permissionMode',
  'icon',
  'color',
  'scope'
] as const
const ROUTINE_BOOLEANS = ['dangerousMode', 'catchUp'] as const
const ROUTINE_KNOWN = new Set<string>([
  'name',
  'schedule',
  'prompt',
  'params',
  'runsOn',
  'for',
  'paused',
  'report',
  'timeoutMinutes',
  ...ROUTINE_STRINGS,
  ...ROUTINE_BOOLEANS
])

/** Whether a `runsOn` is a placement a routine can have: `every`, a
 *  server's name, or `workspace:<key>` (the key checked with every token
 *  standing for a one-letter value). */
export function runsOnProblem(runsOn: string): string | null {
  const value = runsOn.trim()
  if (!value) return 'must say where it runs'
  if (value.toLowerCase() === RUNS_EVERYWHERE) return null
  const key = workspacePlacementKey(value.replace(TOKEN, 'a'))
  if (key === false)
    return `"${value}" names no workspace key (letters, digits, dots, dashes, underscores)`
  if (key !== null) return null
  if (/\s|:/.test(value)) return `"${value}" is not every, a server's name, nor workspace:<key>`
  return null
}

function checkRoutine(raw: unknown, at: string): AddonFile['routines'][number] {
  if (!isObject(raw)) throw new Refusal(at, 'must be an object')
  const field = (name: string): string => `${at}.${name}`
  for (const name of Object.keys(raw))
    if (!ROUTINE_KNOWN.has(name)) throw new Refusal(field(name), 'is not a routine field')
  const name = text(raw.name, field('name'))!
  const schedule = text(raw.schedule, field('schedule'))!
  if (typeof raw.prompt !== 'string') throw new Refusal(field('prompt'), 'must be a string')
  const runsOn = text(raw.runsOn, field('runsOn'))!
  const placement = runsOnProblem(runsOn)
  if (placement) throw new Refusal(field('runsOn'), placement)
  const forWhom = raw.for === undefined ? 'project' : raw.for
  if (forWhom !== 'project' && forWhom !== 'machine')
    throw new Refusal(field('for'), 'must be "project" or "machine"')
  if (raw.paused !== undefined && typeof raw.paused !== 'boolean')
    throw new Refusal(field('paused'), 'must be true or false')
  let params: Record<string, string> | undefined
  if (raw.params !== undefined) {
    if (!isObject(raw.params)) throw new Refusal(field('params'), 'must be an object of strings')
    params = {}
    for (const [k, v] of Object.entries(raw.params)) {
      if (typeof v !== 'string') throw new Refusal(`${field('params')}.${k}`, 'must be a string')
      params[k] = v
    }
  }
  const out: Record<string, unknown> = {
    name: name.trim(),
    schedule: schedule.trim(),
    prompt: raw.prompt,
    runsOn: runsOn.trim(),
    for: forWhom,
    paused: raw.paused === true,
    ...(params && { params })
  }
  for (const key of ROUTINE_STRINGS) {
    const value = text(raw[key], field(key), { optional: true })
    if (value !== undefined) out[key] = value
  }
  for (const key of ROUTINE_BOOLEANS) {
    if (raw[key] === undefined) continue
    if (typeof raw[key] !== 'boolean') throw new Refusal(field(key), 'must be true or false')
    out[key] = raw[key]
  }
  if (raw.timeoutMinutes !== undefined) {
    if (typeof raw.timeoutMinutes !== 'number' || !(raw.timeoutMinutes > 0))
      throw new Refusal(field('timeoutMinutes'), 'must be a positive number')
    out.timeoutMinutes = raw.timeoutMinutes
  }
  if (raw.report !== undefined) {
    if (!isObject(raw.report)) throw new Refusal(field('report'), 'must be an object')
    const r = raw.report
    const report: Record<string, unknown> = {
      template: text(r.template, `${field('report')}.template`)
    }
    const schema = text(r.schema, `${field('report')}.schema`, { optional: true })
    if (schema !== undefined) report.schema = schema
    for (const dim of ['width', 'height'] as const) {
      if (r[dim] === undefined) continue
      if (typeof r[dim] !== 'number' || !((r[dim] as number) > 0))
        throw new Refusal(`${field('report')}.${dim}`, 'must be a positive number')
      report[dim] = r[dim]
    }
    if (r.publish !== undefined) {
      if (typeof r.publish !== 'boolean')
        throw new Refusal(`${field('report')}.publish`, 'must be true or false')
      report.publish = r.publish
    }
    out.report = report
  }
  return out as AddonFile['routines'][number]
}

/** Every token of `value` is one of `allowed`, or the field is refused. */
function checkTokens(value: string, allowed: ReadonlySet<string>, field: string): void {
  for (const name of tokensIn(value))
    if (!allowed.has(name))
      throw new Refusal(
        field,
        allowed.size === 0
          ? `{{${name}}}: a machine routine takes no token`
          : `{{${name}}} is not a token here (${[...allowed].map((t) => `{{${t}}}`).join(', ')})`
      )
}

/** Every string under `value` (an object, an array, a string). */
function eachString(value: unknown, at: string, visit: (s: string, at: string) => void): void {
  if (typeof value === 'string') visit(value, at)
  else if (Array.isArray(value)) value.forEach((v, i) => eachString(v, `${at}[${i}]`, visit))
  else if (isObject(value))
    for (const [k, v] of Object.entries(value)) eachString(v, `${at}.${k}`, visit)
}

/** The text of an add-on file, validated: the shape, the ids, the unique
 *  page ids and routine names, every placement, every token. */
export function parseAddon(content: string): AddonParse {
  try {
    let raw: unknown
    try {
      raw = JSON.parse(content)
    } catch (error) {
      throw new Refusal('(file)', `is not JSON: ${(error as Error).message}`)
    }
    if (!isObject(raw)) throw new Refusal('(file)', 'must be a JSON object')
    if (raw.$schema !== ADDON_SCHEMA) throw new Refusal('$schema', `must be "${ADDON_SCHEMA}"`)
    const id = text(raw.id, 'id')!
    if (!ADDON_ID_PATTERN.test(id))
      throw new Refusal('id', `"${id}" is not an add-on id (${ADDON_ID_PATTERN.source})`)
    const name = text(raw.name, 'name')!
    const version = text(raw.version, 'version')!
    if (!isObject(raw.match)) throw new Refusal('match', 'must be an object with file and key')
    const matchFile = text(raw.match.file, 'match.file')!
    if (!isContainedRelativePath(matchFile))
      throw new Refusal('match.file', 'must be a path relative to the repository, without ..')
    const matchKey = text(raw.match.key, 'match.key')!
    if (!/^[A-Za-z0-9_-]+$/.test(matchKey))
      throw new Refusal('match.key', 'must be one top-level key (letters, digits, _ and -)')
    let workspace: string | undefined
    if (raw.workspace !== undefined) {
      workspace = text(raw.workspace, 'workspace')!
      const problem = addonWorkspaceProblem(workspace)
      if (problem) throw new Refusal('workspace', problem)
    }
    let prompt: AddonFile['prompt']
    if (raw.prompt !== undefined) {
      if (!isObject(raw.prompt)) throw new Refusal('prompt', 'must be an object')
      for (const k of Object.keys(raw.prompt))
        if (k !== 'before' && k !== 'after')
          throw new Refusal(`prompt.${k}`, 'is not before or after')
      const before = text(raw.prompt.before, 'prompt.before', { optional: true })
      const after = text(raw.prompt.after, 'prompt.after', { optional: true })
      prompt = { ...(before !== undefined && { before }), ...(after !== undefined && { after }) }
    }
    const list = (key: string): unknown[] => {
      const value = raw[key as keyof typeof raw]
      if (value === undefined) return []
      if (!Array.isArray(value)) throw new Refusal(key, 'must be a list')
      return value
    }
    const pages = list('pages').map((p, i) =>
      checkPage(p, `pages[${i}]`, {
        placement: true,
        variants: true,
        workspace: workspace !== undefined
      })
    )
    const pageIds = new Set<string>()
    pages.forEach((p, i) => {
      if (pageIds.has(p.id)) throw new Refusal(`pages[${i}].id`, `"${p.id}" is used twice`)
      pageIds.add(p.id)
    })
    const routines = list('routines').map((r, i) => checkRoutine(r, `routines[${i}]`))
    const routineNames = new Set<string>()
    routines.forEach((r, i) => {
      const k = r.name.toLowerCase()
      if (routineNames.has(k)) throw new Refusal(`routines[${i}].name`, `"${r.name}" is used twice`)
      routineNames.add(k)
    })
    const terminals = list('terminals')

    // The tokens: the project's in the prompt, the pages and the project
    // routines, `page_dir` in a build alone, none in a machine routine (a
    // routine's own params stay its `{{param}}`). A page's `variants` takes
    // the project's and never `page_dir`: a list is printed, not built.
    const project = new Set<string>(PROJECT_TOKENS)
    if (prompt) eachString(prompt, 'prompt', (s, at) => checkTokens(s, project, at))
    pages.forEach((p, i) => {
      const { build, variants, ...rest } = p
      eachString(rest, `pages[${i}]`, (s, at) => checkTokens(s, project, at))
      if (build !== undefined)
        checkTokens(build, new Set([...project, PAGE_DIR_TOKEN]), `pages[${i}].build`)
      if (variants !== undefined) {
        if (tokensIn(variants).includes(PAGE_DIR_TOKEN))
          throw new Refusal(
            `pages[${i}].variants`,
            `{{${PAGE_DIR_TOKEN}}}: a list is printed, it has no folder`
          )
        checkTokens(variants, project, `pages[${i}].variants`)
      }
    })
    routines.forEach((r, i) => {
      const own = Object.keys(r.params ?? {})
      const allowed = new Set<string>([...(r.for === 'project' ? project : []), ...own])
      const { params: _params, ...rest } = r
      void _params
      eachString(rest, `routines[${i}]`, (s, at) => {
        for (const t of tokensIn(s))
          if (!allowed.has(t))
            throw new Refusal(
              at,
              r.for === 'machine'
                ? `{{${t}}}: a machine routine takes no project token`
                : `{{${t}}} is not a token here (${[...allowed].map((n) => `{{${n}}}`).join(', ')})`
            )
      })
    })

    const file: AddonFile = {
      $schema: ADDON_SCHEMA,
      id,
      name: name.trim(),
      version: version.trim(),
      match: { file: matchFile, key: matchKey },
      ...(workspace !== undefined && { workspace }),
      ...(prompt && { prompt }),
      pages,
      routines,
      terminals
    }
    return { ok: true, file }
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, field: error.field, reason: error.reason }
    throw error
  }
}

/**
 * The scalar value of a top-level `key: value` line of a YAML document, or
 * null. The reading is the Exos CLI's own (`readTopLevelScalar` in its
 * `utils/slug.ts`), so a record Clave matches is one Exos confirms; the table
 * `manifest-project-lines.json` beside this file is the one both are tested on:
 *
 *   - a UTF-8 byte-order mark at the start is ignored; lines end in LF or CRLF;
 *   - the FIRST line at column 0 whose key is `key` (bare, `"key"` or `'key'`,
 *     spaces allowed before the colon); a line starting with `#` or white
 *     space is never a key line;
 *   - a quoted value (`"…"` or `'…'`) is the text up to the next same quote,
 *     as it is (no trim, no escapes; no closing quote: null); an unquoted one
 *     loses its comment (a `#` opening it, or white space then `#`) and is
 *     trimmed;
 *   - an empty value is null, and so is a missing key;
 *   - a manifest written as JSON (`{"project":"acme"}`) is not read: null.
 *
 * Clave adds one thing: an unquoted value opening a block, a list or a map
 * reads as null (Exos reads it as text, which no slug can be).
 */
export function readTopLevelScalar(content: string, key: string): string | null {
  const text = content.startsWith('\uFEFF') ? content.slice(1) : content
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const line = new RegExp(`^(?:"${escaped}"|'${escaped}'|${escaped})\\s*:(.*)$`)
  for (const raw of text.split(/\r?\n/)) {
    if (raw.startsWith('#') || /^\s/.test(raw)) continue
    const m = line.exec(raw)
    if (!m) continue
    const value = m[1]!.trim()
    const quote = value[0]
    if (quote === '"' || quote === "'") {
      const end = value.indexOf(quote, 1)
      if (end < 0) return null
      const inner = value.slice(1, end)
      return inner === '' ? null : inner
    }
    const bare = value.startsWith('#') ? '' : value.replace(/\s+#.*$/, '').trim()
    if (!bare || /^[[{|>&*!]/.test(bare)) return null
    return bare
  }
  return null
}
