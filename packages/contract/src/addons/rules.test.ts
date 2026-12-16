import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Schema } from 'effect'
import {
  PAGE_COLORS,
  PAGE_ICONS,
  pageProblem,
  parseAddon,
  parsePageVariants,
  readTopLevelScalar,
  runsOnProblem,
  shellQuote,
  substituteShellTokens,
  unquotableCharacter,
  substituteTokens,
  splitVariantKey,
  tokensIn,
  variantKey
} from './rules'
import { AddonFile, PageChanged } from './model'
import { workspacePlacementKey } from '../server-name'

/** The brief's own example, with an invented tool. */
export const EXAMPLE = {
  $schema: 'clave-addon/1.0',
  id: 'tasks',
  name: 'Tasks',
  version: '1.0.0',
  match: { file: 'manifest.yaml', key: 'project' },
  prompt: {
    before: 'This session belongs to the project {{slug}}.',
    after: 'Wait for my request.'
  },
  pages: [
    {
      id: 'board',
      title: 'Board',
      icon: 'bolt',
      color: 'purple',
      build: 'tasks page build board {{slug}} --out {{page_dir}}',
      watch: ['{{record_path}}/knowledge/board']
    }
  ],
  routines: [
    {
      name: 'Tasks brain',
      for: 'project',
      runsOn: 'workspace:tasks.{{slug}}',
      paused: true,
      schedule: '0 6 * * *',
      prompt: '/tasks:brain {{slug}}',
      cwd: '{{record_path}}'
    },
    {
      name: 'Tasks capture',
      for: 'machine',
      runsOn: 'every',
      paused: true,
      schedule: '0 5 * * *',
      prompt: '/tasks:capture'
    }
  ],
  terminals: []
}

const parse = (value: unknown): ReturnType<typeof parseAddon> => parseAddon(JSON.stringify(value))
const refusedAt = (value: unknown): string => {
  const parsed = parse(value)
  if (parsed.ok) throw new Error('expected a refusal')
  return parsed.field
}
const withPage = (patch: Record<string, unknown>): unknown => ({
  ...EXAMPLE,
  pages: [{ ...EXAMPLE.pages[0], ...patch }]
})
const withRoutine = (patch: Record<string, unknown>): unknown => ({
  ...EXAMPLE,
  routines: [{ ...EXAMPLE.routines[0], ...patch }]
})

describe('the add-on file', () => {
  it('takes the example whole, with the defaults filled', () => {
    const parsed = parse(EXAMPLE)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.file.id).toBe('tasks')
    expect(parsed.file.routines.map((r) => [r.for, r.paused])).toEqual([
      ['project', true],
      ['machine', true]
    ])
    // What the server stores goes through the wire shape unchanged.
    expect(Schema.decodeUnknownSync(AddonFile)(parsed.file)).toEqual(parsed.file)
  })

  it('defaults `for` to project and `paused` to false, and keeps terminals as written', () => {
    const parsed = parse({
      ...EXAMPLE,
      routines: [{ name: 'R', runsOn: 'every', schedule: '* * * * *', prompt: 'go' }],
      terminals: [{ command: 'reserved' }]
    })
    expect(parsed.ok && parsed.file.routines[0]).toMatchObject({ for: 'project', paused: false })
    expect(parsed.ok && parsed.file.terminals).toEqual([{ command: 'reserved' }])
  })

  it('refuses each broken field by its name', () => {
    expect(parseAddon('{').ok).toBe(false)
    expect(refusedAt({ ...EXAMPLE, $schema: 'clave/1.0' })).toBe('$schema')
    expect(refusedAt({ ...EXAMPLE, id: 'Tasks' })).toBe('id')
    expect(refusedAt({ ...EXAMPLE, id: '1tasks' })).toBe('id')
    expect(refusedAt({ ...EXAMPLE, name: '' })).toBe('name')
    expect(refusedAt({ ...EXAMPLE, version: 3 })).toBe('version')
    expect(refusedAt({ ...EXAMPLE, match: { file: '../up.yaml', key: 'project' } })).toBe(
      'match.file'
    )
    expect(refusedAt({ ...EXAMPLE, match: { file: '/etc/x', key: 'project' } })).toBe('match.file')
    expect(refusedAt({ ...EXAMPLE, match: { file: 'm.yaml', key: 'a.b' } })).toBe('match.key')
    expect(refusedAt({ ...EXAMPLE, prompt: { during: 'x' } })).toBe('prompt.during')
    expect(refusedAt(withPage({ id: 'Board' }))).toBe('pages[0].id')
    expect(refusedAt(withPage({ icon: 'unicorn' }))).toBe('pages[0].icon')
    expect(refusedAt(withPage({ color: 'mauve' }))).toBe('pages[0].color')
    expect(refusedAt(withPage({ folder: 'out' }))).toBe('pages[0]')
    expect(refusedAt(withPage({ build: undefined }))).toBe('pages[0]')
    expect(refusedAt(withPage({ watch: 'one' }))).toBe('pages[0].watch')
    expect(refusedAt(withRoutine({ runsOn: undefined }))).toBe('routines[0].runsOn')
    expect(refusedAt(withRoutine({ runsOn: 'workspace:-bad' }))).toBe('routines[0].runsOn')
    expect(refusedAt(withRoutine({ for: 'team' }))).toBe('routines[0].for')
    expect(refusedAt(withRoutine({ paused: 'yes' }))).toBe('routines[0].paused')
    expect(refusedAt(withRoutine({ dangerousMode: 'yes' }))).toBe('routines[0].dangerousMode')
    expect(refusedAt(withRoutine({ schedul: '* * * * *' }))).toBe('routines[0].schedul')
  })

  it('refuses a page id or a routine name used twice', () => {
    expect(refusedAt({ ...EXAMPLE, pages: [EXAMPLE.pages[0], EXAMPLE.pages[0]] })).toBe(
      'pages[1].id'
    )
    expect(
      refusedAt({
        ...EXAMPLE,
        routines: [EXAMPLE.routines[0], { ...EXAMPLE.routines[1], name: 'tasks BRAIN' }]
      })
    ).toBe('routines[1].name')
  })

  it('refuses an unknown token, page_dir outside a build, and a project token in a machine routine', () => {
    expect(refusedAt({ ...EXAMPLE, prompt: { before: '{{project}}' } })).toBe('prompt.before')
    expect(refusedAt(withPage({ watch: ['{{page_dir}}/x'] }))).toBe('pages[0].watch[0]')
    expect(refusedAt(withPage({ build: 'make {{nope}}' }))).toBe('pages[0].build')
    expect(
      refusedAt({
        ...EXAMPLE,
        routines: [{ ...EXAMPLE.routines[1], prompt: '/tasks:capture {{slug}}' }]
      })
    ).toBe('routines[0].prompt')
    expect(
      refusedAt({
        ...EXAMPLE,
        routines: [{ ...EXAMPLE.routines[1], runsOn: 'workspace:{{slug}}' }]
      })
    ).toBe('routines[0].runsOn')
    // A routine's own params stay its tokens, for both kinds.
    expect(
      parse({
        ...EXAMPLE,
        routines: [{ ...EXAMPLE.routines[1], prompt: 'say {{word}}', params: { word: 'hi' } }]
      }).ok
    ).toBe(true)
  })
})

describe('the tokens', () => {
  it('lists and substitutes the named ones, leaving the others as written', () => {
    expect(tokensIn('a {{slug}} b {{ record_path }}')).toEqual(['slug', 'record_path'])
    expect(substituteTokens('{{slug}}/{{x}}', { slug: 'acme' })).toBe('acme/{{x}}')
  })

  it('puts each value into a shell command as one single-quoted word, a quote inside it closed and escaped', () => {
    expect(shellQuote('acme')).toBe("'acme'")
    expect(shellQuote("it's $(x) `y`", 'darwin')).toBe("'it'\\''s $(x) `y`'")
    expect(
      substituteShellTokens(
        'make {{slug}} --out {{page_dir}} {{x}}',
        { slug: 'a b', page_dir: "/d/o'k" },
        'darwin'
      )
    ).toEqual({ ok: true, command: "make 'a b' --out '/d/o'\\''k' {{x}}" })
  })
})

describe('the quoting of a build on each platform (verifier round 2, finding 3)', () => {
  const winPath = 'C:\\Users\\A B\\AppData\\Roaming\\clave\\pages\\tasks\\acme\\board'

  it('POSIX keeps the single-quote form, and never refuses a character', () => {
    expect(shellQuote("a b'%!^", 'darwin')).toBe("'a b'\\''%!^'")
    expect(shellQuote('x', 'linux')).toBe("'x'")
    expect(unquotableCharacter('"%!^\n\r', 'darwin')).toBeNull()
    expect(substituteShellTokens('make {{page_dir}}', { page_dir: '/a b/%x' }, 'darwin')).toEqual({
      ok: true,
      command: "make '/a b/%x'"
    })
  })

  it('win32 wraps a value in double quotes: a Windows path with a space is one word', () => {
    expect(shellQuote(winPath, 'win32')).toBe(`"${winPath}"`)
    expect(
      substituteShellTokens(
        'tasks page build {{slug}} --out {{page_dir}}',
        { slug: 'acme', page_dir: winPath },
        'win32'
      )
    ).toEqual({ ok: true, command: `tasks page build "acme" --out "${winPath}"` })
  })

  it('win32 refuses a value ending in a backslash, a record at a drive root (post-verdict nit)', () => {
    expect(unquotableCharacter('C:\\', 'win32')).toBe('a trailing backslash')
    expect(unquotableCharacter('C:\\', 'darwin')).toBeNull()
    expect(() => shellQuote('C:\\', 'win32')).toThrow('a trailing backslash')
    const result = substituteShellTokens(
      'tasks page build {{slug}} --record {{record_path}}',
      { slug: 'acme', record_path: 'C:\\' },
      'win32'
    )
    expect(result.ok).toBe(false)
    expect(!result.ok && result.reason).toContain('{{record_path}} holds a trailing backslash')
    // A backslash anywhere else is a path's own: still one double-quoted word.
    expect(shellQuote('C:\\Users\\A B', 'win32')).toBe('"C:\\Users\\A B"')
  })

  it.each([
    ['"', 'a double quote'],
    ['%', 'a percent sign'],
    ['!', 'an exclamation mark'],
    ['^', 'a caret'],
    ['\n', 'a line break'],
    ['\r', 'a carriage return']
  ])('win32 refuses a value holding %j, naming the token and the character', (character, named) => {
    const value = `C:\\Users\\a${character}b`
    expect(unquotableCharacter(value, 'win32')).toBe(named)
    expect(() => shellQuote(value, 'win32')).toThrow(named)
    const result = substituteShellTokens(
      'make {{slug}} --out {{page_dir}}',
      { slug: 'acme', page_dir: value },
      'win32'
    )
    expect(result.ok).toBe(false)
    expect(!result.ok && result.reason).toContain('{{page_dir}}')
    expect(!result.ok && result.reason).toContain(named)
  })
})

describe('a token the build quotes itself (verifier round 2, nit)', () => {
  const withBuild = (build: string): ReturnType<typeof parseAddon> =>
    parseAddon(
      JSON.stringify({
        $schema: 'clave-addon/1.0',
        id: 'tasks',
        name: 'Tasks',
        version: '1.0.0',
        match: { file: 'manifest.yaml', key: 'project' },
        pages: [{ id: 'board', title: 'Board', icon: 'bolt', color: 'purple', build }]
      })
    )

  it.each([
    ['tasks page build x --out "{{page_dir}}"', 'page_dir'],
    ["tasks page build '{{slug}}' --out {{page_dir}}", 'slug'],
    ['printf x > "{{page_dir}}/index.html"', 'page_dir'],
    ['tasks --out="{{ page_dir }}"', 'page_dir']
  ])('refuses %s, naming {{%s}}', (build, token) => {
    const result = withBuild(build)
    expect(result.ok).toBe(false)
    expect(!result.ok && result.field).toBe('pages[0].build')
    expect(!result.ok && result.reason).toContain(`{{${token}}} is inside quotes`)
  })

  it('takes a bare token, and quotes around other words', () => {
    expect(withBuild('tasks page build {{slug}} --out {{page_dir}}').ok).toBe(true)
    expect(withBuild(`printf '<p>%s</p>' {{slug}} > {{page_dir}}/index.html`).ok).toBe(true)
    expect(withBuild('echo "it\'s" \\"x {{slug}}').ok).toBe(true)
  })
})

describe('the quotes a build scan reads as POSIX does (post-verdict nits)', () => {
  const withBuild = (build: string): ReturnType<typeof parseAddon> =>
    parseAddon(
      JSON.stringify({
        $schema: 'clave-addon/1.0',
        id: 'tasks',
        name: 'Tasks',
        version: '1.0.0',
        match: { file: 'manifest.yaml', key: 'project' },
        pages: [{ id: 'board', title: 'Board', icon: 'bolt', color: 'purple', build }]
      })
    )

  it('inside double quotes a backslash escapes the next character: the token after them is bare', () => {
    expect(withBuild('echo "a\\"b" {{page_dir}}').ok).toBe(true)
  })

  it('inside single quotes nothing escapes: the quote after a backslash closes them', () => {
    expect(withBuild("echo 'a\\' {{page_dir}}").ok).toBe(true)
  })

  it.each([
    ['x \\"{{page_dir}}\\"', 'page_dir'],
    ["x \\'{{slug}}\\'", 'slug'],
    ['x \\"{{page_dir}}/index.html', 'page_dir'],
    ['x {{slug}}\\"', 'slug']
  ])('refuses %s, a token beside an escaped quote, naming {{%s}}', (build, token) => {
    const result = withBuild(build)
    expect(result.ok).toBe(false)
    expect(!result.ok && result.reason).toContain(
      `{{${token}}} is inside quotes, or beside an escaped quote`
    )
  })
})

describe('a placement', () => {
  it('takes every, a server name and workspace:<key>, and refuses a malformed key', () => {
    expect(runsOnProblem('every')).toBeNull()
    expect(runsOnProblem('mac-studio')).toBeNull()
    expect(runsOnProblem('workspace:tasks.{{slug}}')).toBeNull()
    expect(runsOnProblem('workspace:')).not.toBeNull()
    expect(runsOnProblem('workspace:a b')).not.toBeNull()
    expect(workspacePlacementKey('workspace:tasks.acme')).toBe('tasks.acme')
    expect(workspacePlacementKey('mac-studio')).toBeNull()
    expect(workspacePlacementKey('workspace:.bad')).toBe(false)
  })
})

describe('the match', () => {
  // The manifest lines both readers are tested on, a byte-for-byte copy of the
  // Exos CLI's table (verifier round 2, finding 4). A row's `project` is the
  // exact value the reader returns; the slug check comes after.
  const table = JSON.parse(
    readFileSync(path.resolve(__dirname, 'manifest-project-lines.json'), 'utf-8')
  ) as Array<{ text: string; project: string | null }>

  it.each(table)('reads $text as $project', ({ text, project }) => {
    expect(readTopLevelScalar(text, 'project')).toBe(project)
  })

  it('reads the other lines a manifest may hold as Exos does', () => {
    expect(readTopLevelScalar('name: x\nproject: acme\n', 'project')).toBe('acme')
    expect(readTopLevelScalar('project: "acme" # the slug\n', 'project')).toBe('acme')
    expect(readTopLevelScalar('project: acme # note\n', 'project')).toBe('acme')
    expect(readTopLevelScalar('\uFEFF{"project": "acme"}', 'project')).toBeNull()
    expect(readTopLevelScalar('project: ""\nproject: acme\n', 'project')).toBeNull()
    expect(readTopLevelScalar('project: #acme\n', 'project')).toBeNull()
    expect(readTopLevelScalar('project: "acme\n', 'project')).toBeNull()
    expect(readTopLevelScalar('name: x\n', 'project')).toBeNull()
    expect(readTopLevelScalar('meta:\n  project: acme\n', 'project')).toBeNull()
    expect(readTopLevelScalar('projects: acme\n', 'project')).toBeNull()
  })

  it('reads null, unlike Exos, for an unquoted value opening a block, a list or a map', () => {
    expect(readTopLevelScalar('project:\n  - a\n', 'project')).toBeNull()
    expect(readTopLevelScalar('project: |\n  acme\n', 'project')).toBeNull()
    expect(readTopLevelScalar('project: [a]\n', 'project')).toBeNull()
    expect(readTopLevelScalar('project: {a: 1}\n', 'project')).toBeNull()
  })
})

describe('the page lists', () => {
  it('are the renderer’s own icon and colour lists', async () => {
    const renderer = await import('../../../../src/renderer/src/store/session-types')
    expect([...PAGE_ICONS]).toEqual(renderer.GROUP_TERMINAL_ICONS)
    expect([...PAGE_COLORS]).toEqual(renderer.GROUP_TERMINAL_COLORS)
  })

  it('carry a page change through the event union', async () => {
    const { ServerEvent } = await import('../events')
    const event = {
      _tag: 'page.changed',
      key: 'tasks/acme/board',
      updated: true,
      state: {
        key: 'tasks/acme/board',
        phase: 'ready',
        rendered: true,
        log: ['done'],
        changedAt: 1,
        error: null
      }
    }
    expect(Schema.decodeUnknownSync(ServerEvent)(event)).toEqual(event)
    expect(Schema.decodeUnknownSync(PageChanged)(event)).toEqual(event)
  })
})

describe("where an add-on's pages go (PRDCT-6340)", () => {
  const toolbarFile = (patch: Record<string, unknown> = {}): unknown => ({
    ...EXAMPLE,
    workspace: 'tasks.{{slug}}',
    pages: [{ ...EXAMPLE.pages[0], placement: 'toolbar' }],
    ...patch
  })
  const reasonOf = (value: unknown): string => {
    const parsed = parse(value)
    if (parsed.ok) throw new Error('expected a refusal')
    return `${parsed.field}: ${parsed.reason}`
  }

  it('takes a workspace key with {{slug}} in it, and a toolbar or group page', () => {
    const parsed = parse(toolbarFile())
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.file.workspace).toBe('tasks.{{slug}}')
    expect(parsed.file.pages[0]!.placement).toBe('toolbar')
    expect(Schema.decodeUnknownSync(AddonFile)(parsed.file)).toEqual(parsed.file)
    // `group` is the row, said aloud.
    const group = parse({ ...EXAMPLE, pages: [{ ...EXAMPLE.pages[0], placement: 'group' }] })
    expect(group.ok && group.file.pages[0]!.placement).toBe('group')
  })

  it('refuses a workspace that is no key, or names a token other than slug', () => {
    expect(reasonOf(toolbarFile({ workspace: 'tasks {{slug}}' }))).toBe(
      'workspace: must be a workspace key, such as "tasks.{{slug}}"'
    )
    expect(refusedAt(toolbarFile({ workspace: '-{{slug}}' }))).toBe('workspace')
    // A constant would name one workspace for every project: fifty pairs on one toolbar.
    expect(reasonOf(toolbarFile({ workspace: 'tasks' }))).toBe(
      'workspace: must hold {{slug}}, such as "tasks.{{slug}}": one workspace per project'
    )
    expect(refusedAt(toolbarFile({ workspace: 'workspace:tasks.{{slug}}' }))).toBe('workspace')
    expect(refusedAt(toolbarFile({ workspace: '' }))).toBe('workspace')
    expect(refusedAt(toolbarFile({ workspace: 3 }))).toBe('workspace')
    expect(reasonOf(toolbarFile({ workspace: 'tasks.{{record_path}}' }))).toBe(
      'workspace: {{record_path}} is not a token here ({{slug}})'
    )
  })

  it('refuses another placement, and a toolbar page in a file that names no workspace', () => {
    expect(reasonOf({ ...EXAMPLE, pages: [{ ...EXAMPLE.pages[0], placement: 'sidebar' }] })).toBe(
      'pages[0].placement: must be "toolbar" or "group"'
    )
    expect(reasonOf({ ...EXAMPLE, pages: [{ ...EXAMPLE.pages[0], placement: 'toolbar' }] })).toBe(
      'pages[0].placement: needs the file\'s "workspace": the key of the workspace whose toolbar shows the page'
    )
  })

  it('parses a 1.0 file with neither exactly as before', () => {
    const parsed = parse(EXAMPLE)
    expect(parsed).toEqual({
      ok: true,
      file: {
        $schema: 'clave-addon/1.0',
        id: 'tasks',
        name: 'Tasks',
        version: '1.0.0',
        match: { file: 'manifest.yaml', key: 'project' },
        prompt: {
          before: 'This session belongs to the project {{slug}}.',
          after: 'Wait for my request.'
        },
        pages: [
          {
            id: 'board',
            title: 'Board',
            icon: 'bolt',
            color: 'purple',
            build: 'tasks page build board {{slug}} --out {{page_dir}}',
            watch: ['{{record_path}}/knowledge/board']
          }
        ],
        routines: [
          {
            name: 'Tasks brain',
            schedule: '0 6 * * *',
            prompt: '/tasks:brain {{slug}}',
            runsOn: 'workspace:tasks.{{slug}}',
            for: 'project',
            paused: true,
            cwd: '{{record_path}}'
          },
          {
            name: 'Tasks capture',
            schedule: '0 5 * * *',
            prompt: '/tasks:capture',
            runsOn: 'every',
            for: 'machine',
            paused: true
          }
        ],
        terminals: []
      }
    })
    expect(parsed.ok && 'workspace' in parsed.file).toBe(false)
    expect(parsed.ok && parsed.file.pages.some((p) => 'placement' in p)).toBe(false)
  })

  it("a .clave group's own page has no placement: one written there is neither refused nor read", () => {
    const own = { ...EXAMPLE.pages[0], placement: 'toolbar' }
    expect(pageProblem(own)).toBeNull()
    expect(pageProblem({ ...EXAMPLE.pages[0], placement: 'anywhere' })).toBeNull()
  })
})

describe("a page's variants (PRDCT-6489)", () => {
  const LIST = 'tasks cycles {{slug}} --record {{record_path}}'
  const reasonOf = (value: unknown): string => {
    const parsed = parse(value)
    if (parsed.ok) throw new Error('expected a refusal')
    return `${parsed.field}: ${parsed.reason}`
  }

  it('takes variants on an add-on page with build, and keeps it on the page', () => {
    const parsed = parse(withPage({ variants: LIST }))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.file.pages[0]!.variants).toBe(LIST)
    expect(Schema.decodeUnknownSync(AddonFile)(parsed.file)).toEqual(parsed.file)
  })

  it('refuses variants on a folder page', () => {
    expect(reasonOf(withPage({ build: undefined, folder: 'out', variants: LIST }))).toBe(
      "pages[0].variants: needs build: a variant is built by the page's own command"
    )
  })

  it('refuses a token the list quotes itself, with the sentence build gets', () => {
    expect(reasonOf(withPage({ variants: 'tasks cycles "{{slug}}"' }))).toBe(
      'pages[0].variants: {{slug}} is inside quotes, or beside an escaped quote: Clave puts every value in as one quoted word itself, so write the token bare'
    )
  })

  it('refuses {{page_dir}} and an unknown token in the list', () => {
    expect(reasonOf(withPage({ variants: 'tasks cycles --out {{page_dir}}' }))).toBe(
      'pages[0].variants: {{page_dir}}: a list is printed, it has no folder'
    )
    expect(refusedAt(withPage({ variants: 'tasks cycles {{nope}}' }))).toBe('pages[0].variants')
    expect(refusedAt(withPage({ variants: '  ' }))).toBe('pages[0].variants')
  })

  it("is neither read nor refused on a .clave group's own page", () => {
    expect(pageProblem({ ...EXAMPLE.pages[0], variants: LIST })).toBeNull()
    expect(pageProblem({ ...EXAMPLE.pages[0], variants: 'x {{page_dir}}' })).toBeNull()
    expect(
      pageProblem({ id: 'p', title: 'P', icon: 'eye', color: 'blue', folder: 'out', variants: 3 })
    ).toBeNull()
  })

  it('reads the list a command printed', () => {
    const ok = (stdout: string): Extract<ReturnType<typeof parsePageVariants>, { ok: true }> => {
      const parsed = parsePageVariants(stdout)
      if (!parsed.ok) throw new Error(parsed.reason)
      return parsed
    }
    expect(
      ok(
        '\n{ "variants": [{ "id": "02", "label": " Cycle 02 · at the gate " }, { "id": "01", "label": "Cycle 01 · closed" }], "current": "02" }\n'
      )
    ).toEqual({
      ok: true,
      variants: [
        { id: '02', label: 'Cycle 02 · at the gate' },
        { id: '01', label: 'Cycle 01 · closed' }
      ],
      current: '02'
    })
    const shape = 'The list is not JSON of the shape { "variants": [{ "id", "label" }] }.'
    expect(parsePageVariants('cycle 02')).toEqual({ ok: false, reason: shape })
    expect(parsePageVariants('[]')).toEqual({ ok: false, reason: shape })
    expect(parsePageVariants('{ "variants": {} }')).toEqual({ ok: false, reason: shape })
    const list = (variants: unknown[], current?: unknown): string =>
      JSON.stringify({ variants, ...(current !== undefined && { current }) })
    expect(
      ok(list([{ id: 'A', label: 'a' }, { id: 'b c', label: 'b' }, 'x', { id: 'ok', label: 'k' }]))
        .variants
    ).toEqual([{ id: 'ok', label: 'k' }])
    expect(
      ok(
        list([
          { id: 'a', label: '  ' },
          { id: 'b', label: 3 }
        ])
      ).variants
    ).toEqual([])
    expect(
      ok(
        list([
          { id: 'a', label: 'first' },
          { id: 'a', label: 'second' }
        ])
      ).variants
    ).toEqual([{ id: 'a', label: 'first' }])
    const many = Array.from({ length: 250 }, (_, i) => ({ id: `v${i}`, label: `V ${i}` }))
    const kept = ok(list(many)).variants
    expect(kept).toHaveLength(200)
    expect(kept[199]!.id).toBe('v199')
    expect(ok(list([{ id: 'a', label: 'x'.repeat(300) }])).variants[0]!.label).toHaveLength(120)
    expect(ok(list([{ id: 'a', label: 'A' }], 'a')).current).toBe('a')
    expect(ok(list([{ id: 'a', label: 'A' }], 'z')).current).toBeNull()
    expect(ok(list([{ id: 'a', label: 'A' }], 1)).current).toBeNull()
    expect(ok(list([{ id: 'a', label: 'A' }])).current).toBeNull()
  })

  it("makes a variant's key and splits it back", () => {
    const key = variantKey('acme/tasks-os/sync', '02')
    expect(key).toBe('acme/tasks-os/sync~02')
    expect(splitVariantKey(key)).toEqual({ page: 'acme/tasks-os/sync', variant: '02' })
    expect(splitVariantKey('acme/tasks-os/sync')).toEqual({
      page: 'acme/tasks-os/sync',
      variant: null
    })
    expect(splitVariantKey('a/b/c~x~y')).toEqual({ page: 'a/b/c', variant: 'x~y' })
  })
})
