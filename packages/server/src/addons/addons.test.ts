/**
 * The add-ons on a real folder (PRDCT-6246): the store (add, replace with
 * the previous hash, remove, list), the match, the merge of the pages, the
 * wrapped prompt, the pages' registry, the round trip of a group's own
 * pages, and what the read carries once trust has spoken.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ClaveFileReadResult, ClaveGroup } from '@clave/contract/workspace-files'
import {
  WorkspaceFiles,
  fileWorkspaceFilesStorage,
  memoryWorkspaceFilesStorage,
  type WorkspaceFilesEvent
} from '../workspace-files/files'
import { describeElevated, sanitizeElevated } from '../workspace-files/trust'
import { AddonFileRefused, AddonStore } from './store'
import { isPageKey } from './pages'
import {
  applyAddons,
  filePageHash,
  matchSlug,
  realPathOf,
  recordPagePart,
  repositoryRootOf,
  wrapPrompt
} from './apply'

const addon = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    $schema: 'clave-addon/1.0',
    id: 'tasks',
    name: 'Tasks',
    version: '1.0.0',
    match: { file: 'manifest.yaml', key: 'project' },
    prompt: { before: 'This session belongs to {{slug}}.', after: 'Wait for my request.' },
    pages: [
      {
        id: 'board',
        title: 'Board',
        icon: 'bolt',
        color: 'purple',
        build: 'tasks page build {{slug}} --out {{page_dir}}',
        watch: ['{{record_path}}/knowledge/board']
      },
      { id: 'notes', title: 'Notes', icon: 'eye', color: 'teal', folder: 'notes' }
    ],
    routines: [],
    terminals: [],
    ...overrides
  })

let root: string
let dataDir: string
let files: WorkspaceFiles

/** A repository with a `.clave/workspaces/default.clave` and a manifest. */
function repo(name: string, manifest: string | null, group: Record<string, unknown> = {}): string {
  const dir = join(root, name)
  mkdirSync(join(dir, '.clave', 'workspaces'), { recursive: true })
  if (manifest !== null) writeFileSync(join(dir, 'manifest.yaml'), manifest)
  const file = join(dir, '.clave', 'workspaces', 'default.clave')
  writeFileSync(
    file,
    JSON.stringify({
      $schema: 'clave/1.0',
      name,
      cwd: '.',
      color: null,
      sessions: [
        { cwd: '.', name: 'one', claudeMode: true, prompt: 'Read the brief.' },
        { cwd: '.', name: 'root', claudeMode: true, rootSession: true }
      ],
      terminals: [],
      ...group
    })
  )
  return file
}

const single = (result: ClaveFileReadResult | null): ClaveGroup => {
  if (!result || result.type !== 'single') throw new Error('expected a single group')
  const { type: _t, ...group } = result
  void _t
  return group
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'clave-addons-')))
  dataDir = join(root, 'data')
  files = new WorkspaceFiles(fileWorkspaceFilesStorage(dataDir), { debounceMs: 20, echoMs: 50 })
  // The projects are trusted: what is under test is the add-ons, not the review.
  files.trustRoot(root)
})

afterEach(() => {
  files.close()
  rmSync(root, { recursive: true, force: true })
})

describe('the store', () => {
  it('adds, lists, replaces with the previous hash and version, and removes', () => {
    const store = new AddonStore(memoryWorkspaceFilesStorage(), () => Date.UTC(2026, 11, 12))
    const first = store.add(addon(), '/home/acme/tasks.json')
    expect(first).toMatchObject({ id: 'tasks', version: '1.0.0', replaced: false })
    expect(first.previousSha256).toBeUndefined()
    expect(store.summaries()).toEqual([
      {
        id: 'tasks',
        name: 'Tasks',
        version: '1.0.0',
        sha256: first.sha256,
        addedAt: '2026-12-12T00:00:00.000Z',
        source: '/home/acme/tasks.json',
        pages: 2,
        routines: 0
      }
    ])
    const second = store.add(addon({ version: '1.1.0' }), '/home/acme/tasks.json')
    expect(second).toMatchObject({
      replaced: true,
      previousSha256: first.sha256,
      previousVersion: '1.0.0',
      version: '1.1.0'
    })
    expect(second.sha256).not.toBe(first.sha256)
    expect(store.all()).toHaveLength(1)
    expect(store.remove('tasks')).toBe(true)
    expect(store.remove('tasks')).toBe(false)
    expect(store.all()).toEqual([])
  })

  it('refuses a file by its field, keeping nothing', () => {
    const store = new AddonStore(memoryWorkspaceFilesStorage())
    expect(() => store.add(addon({ id: 'Bad' }), 'x')).toThrow(AddonFileRefused)
    try {
      store.add(addon({ id: 'Bad' }), 'x')
    } catch (error) {
      expect((error as AddonFileRefused).field).toBe('id')
    }
    expect(store.all()).toEqual([])
  })

  it('keeps the file as written, and reads again what an older server dropped (PRDCT-6344)', () => {
    const written = addon({
      workspace: 'tasks.{{slug}}',
      pages: [
        {
          id: 'board',
          title: 'Board',
          icon: 'bolt',
          color: 'purple',
          folder: 'board',
          placement: 'toolbar'
        }
      ]
    })
    files.addAddon(written, '/a/tasks.json')
    const path = join(dataDir, 'addons', 'tasks.json')
    const document = JSON.parse(readFileSync(path, 'utf-8'))
    expect(document.raw).toBe(written)
    // The document as a server from before those two fields kept it: read without them, the same sha.
    const { workspace: _w, ...older } = document.file
    void _w
    const dropped = {
      ...document,
      file: {
        ...older,
        pages: older.pages.map((page: Record<string, unknown>) =>
          Object.fromEntries(Object.entries(page).filter(([field]) => field !== 'placement'))
        )
      }
    }
    writeFileSync(path, JSON.stringify(dropped, null, 2))
    const upgraded = new AddonStore(fileWorkspaceFilesStorage(dataDir))
    expect(upgraded.get('tasks')?.file.workspace).toBe('tasks.{{slug}}')
    expect(upgraded.get('tasks')?.file.pages[0]?.placement).toBe('toolbar')
    expect(upgraded.get('tasks')).not.toHaveProperty('raw')
    expect(upgraded.summaries()[0]).toMatchObject({
      sha256: document.sha256,
      source: '/a/tasks.json'
    })

    // A document from before the written file was kept stays as it was read: nothing to read again.
    const { raw: _r, ...before } = dropped
    void _r
    writeFileSync(path, JSON.stringify(before, null, 2))
    const still = new AddonStore(fileWorkspaceFilesStorage(dataDir)).get('tasks')
    expect(still?.file.workspace).toBeUndefined()
    expect(still?.file.pages[0]).not.toHaveProperty('placement')

    // A written text that is no longer the one added (another sha) is not trusted over the stored copy.
    writeFileSync(
      path,
      JSON.stringify({ ...dropped, raw: addon({ workspace: 'other.{{slug}}' }) }, null, 2)
    )
    expect(
      new AddonStore(fileWorkspaceFilesStorage(dataDir)).get('tasks')?.file.workspace
    ).toBeUndefined()

    // A written text this server refuses today (a rule added since) never loses the add-on: the read copy stands.
    const refusedNow = addon({ workspace: 'tasks' })
    const sha256Of = (text: string): string => createHash('sha256').update(text).digest('hex')
    writeFileSync(
      path,
      JSON.stringify({ ...dropped, sha256: sha256Of(refusedNow), raw: refusedNow }, null, 2)
    )
    const kept = new AddonStore(fileWorkspaceFilesStorage(dataDir))
    expect(kept.all().map((a) => a.id)).toEqual(['tasks'])
    expect(kept.get('tasks')?.file.workspace).toBeUndefined()

    // A written text that names another add-on is not this document's: the read copy stands.
    const another = addon({ id: 'other', workspace: 'other.{{slug}}' })
    writeFileSync(
      path,
      JSON.stringify({ ...dropped, sha256: sha256Of(another), raw: another }, null, 2)
    )
    const own = new AddonStore(fileWorkspaceFilesStorage(dataDir)).get('tasks')
    expect(own?.file.id).toBe('tasks')
    expect(own?.file.workspace).toBeUndefined()
  })

  it('keeps the add-ons on disk, under addons/<id>.json, across instances', () => {
    files.addAddon(addon(), '/a/tasks.json')
    const stored = JSON.parse(readFileSync(join(dataDir, 'addons', 'tasks.json'), 'utf-8'))
    expect(stored).toMatchObject({ id: 'tasks', source: '/a/tasks.json', file: { id: 'tasks' } })
    const again = new WorkspaceFiles(fileWorkspaceFilesStorage(dataDir))
    expect(again.listAddons().map((a) => a.id)).toEqual(['tasks'])
    expect(again.removeAddon('tasks')).toBe(true)
    expect(new WorkspaceFiles(fileWorkspaceFilesStorage(dataDir)).listAddons()).toEqual([])
  })
})

describe('the repository and the match', () => {
  it('finds the repository of each file shape', () => {
    expect(repositoryRootOf('/r/.clave/workspaces/default.clave')).toBe('/r')
    expect(repositoryRootOf('/r/.clave/workspace.clave')).toBe('/r')
    expect(repositoryRootOf('/r/workspace.clave')).toBe('/r')
  })

  it('matches a slug, and nothing for a missing file, a missing key or a non-slug', async () => {
    files.addAddon(addon(), 'x')
    const [stored] = files.addons.all()
    const acme = repo('acme', 'project: acme\n')
    expect(matchSlug(stored!, join(root, 'acme'))).toBe('acme')
    repo('none', null)
    expect(matchSlug(stored!, join(root, 'none'))).toBeNull()
    repo('nokey', 'name: x\n')
    expect(matchSlug(stored!, join(root, 'nokey'))).toBeNull()
    repo('upper', 'project: Acme Corp\n')
    expect(matchSlug(stored!, join(root, 'upper'))).toBeNull()
    expect(single(await files.read(acme)).addons).toEqual([
      { id: 'tasks', slug: 'acme', recordPath: join(root, 'acme') }
    ])
    const none = single(await files.read(join(root, 'none', '.clave/workspaces/default.clave')))
    expect(none.addons).toBeUndefined()
  })
})

describe('the match against the manifest table (verifier round 2, finding 4)', () => {
  it('matches neither a slug with spaces inside its quotes nor a manifest written as JSON', async () => {
    files.addAddon(addon(), 'x')
    const [stored] = files.addons.all()
    const spaced = repo('spaced', 'project: " acme "\n')
    const json = repo('json', '{"project":"acme"}\n')
    expect(matchSlug(stored!, join(root, 'spaced'))).toBeNull()
    expect(matchSlug(stored!, join(root, 'json'))).toBeNull()
    expect(single(await files.read(spaced)).addons).toBeUndefined()
    expect(single(await files.read(json)).addons).toBeUndefined()
    // The same record written plainly matches.
    repo('plain', 'project: acme\n')
    expect(matchSlug(stored!, join(root, 'plain'))).toBe('acme')
  })
})

describe('a read with the add-ons applied', () => {
  it('carries the pages, keyed and with their tokens substituted, and registers them', async () => {
    files.addAddon(addon(), 'x')
    const file = repo('acme', 'project: acme\n')
    const group = single(await files.read(file))
    // The slug and a short hash of the record's folder (PRDCT-6345).
    const part = recordPagePart('acme', join(root, 'acme'))
    expect(part).toMatch(/^acme-[0-9a-f]{8}$/)
    const pageDir = join(dataDir, 'pages', 'tasks', part, 'board')
    expect(group.pages).toEqual([
      {
        id: 'board',
        title: 'Board',
        icon: 'bolt',
        color: 'purple',
        build: `tasks page build 'acme' --out '${pageDir}'`,
        watch: [join(root, 'acme', 'knowledge', 'board')],
        key: `tasks/${part}/board`,
        source: 'addon:tasks'
      },
      {
        id: 'notes',
        title: 'Notes',
        icon: 'eye',
        color: 'teal',
        folder: join(root, 'acme', 'notes'),
        key: `tasks/${part}/notes`,
        source: 'addon:tasks'
      }
    ])
    expect(files.pages.get(`tasks/${part}/board`)).toEqual({
      key: `tasks/${part}/board`,
      title: 'Board',
      build: `tasks page build 'acme' --out '${pageDir}'`,
      cwd: join(root, 'acme'),
      dir: pageDir,
      watch: [join(root, 'acme', 'knowledge', 'board')]
    })
    // Kept beside the folder: a server that restarts still knows it.
    const fresh = new WorkspaceFiles(fileWorkspaceFilesStorage(dataDir))
    expect(fresh.pages.get(`tasks/${part}/board`)?.dir).toBe(pageDir)
    expect(fresh.pages.get('../etc/x')).toBeUndefined()
  })

  it('carries the workspace the add-on names, the slug put in, and a toolbar page’s placement (PRDCT-6340)', async () => {
    files.addAddon(
      addon({
        workspace: 'tasks.{{slug}}',
        pages: [
          {
            id: 'board',
            title: 'Board',
            icon: 'bolt',
            color: 'purple',
            folder: 'board',
            placement: 'toolbar'
          },
          {
            id: 'notes',
            title: 'Notes',
            icon: 'eye',
            color: 'teal',
            folder: 'notes',
            placement: 'group'
          }
        ]
      }),
      'x'
    )
    const group = single(await files.read(repo('acme', 'project: acme\n')))
    expect(group.addons).toEqual([
      { id: 'tasks', slug: 'acme', recordPath: join(root, 'acme'), workspace: 'tasks.acme' }
    ])
    expect(group.pages?.map((p) => [p.id, p.placement])).toEqual([
      ['board', 'toolbar'],
      // `group` is the row: the read says nothing for it.
      ['notes', undefined]
    ])
    expect(group.pages?.[1]).not.toHaveProperty('placement')
  })

  it('keeps two checkouts of one record apart: a page each, and reading one never moves the other (PRDCT-6345)', async () => {
    files.addAddon(addon(), 'x')
    const first = repo('acme', 'project: acme\n')
    const second = repo('acme-again', 'project: acme\n')
    const moved: string[] = []
    files.pages.onChange((definition) => moved.push(definition.key))
    const keyOf = async (file: string): Promise<string> =>
      single(await files.read(file)).pages!.find((p) => p.id === 'board')!.key!
    const one = await keyOf(first)
    const two = await keyOf(second)
    expect(one).toBe(`tasks/${recordPagePart('acme', join(root, 'acme'))}/board`)
    expect(two).toBe(`tasks/${recordPagePart('acme', join(root, 'acme-again'))}/board`)
    expect(two).not.toBe(one)
    expect(files.pages.get(one)?.cwd).toBe(join(root, 'acme'))
    expect(files.pages.get(two)?.cwd).toBe(join(root, 'acme-again'))
    expect(files.pages.get(one)?.dir).not.toBe(files.pages.get(two)?.dir)
    // Each workspace reads its file again when it is shown: no definition changes, so nothing is built again.
    moved.length = 0
    expect(await keyOf(first)).toBe(one)
    expect(await keyOf(second)).toBe(two)
    expect(await keyOf(first)).toBe(one)
    expect(moved).toEqual([])
    expect(files.pages.get(one)?.cwd).toBe(join(root, 'acme'))
    // The same checkout read through two files of its own is one page.
    expect(recordPagePart('acme', join(root, 'acme', '.'))).toBe(
      recordPagePart('acme', join(root, 'acme'))
    )
    // The longest slug still makes a key.
    const long = 'a'.repeat(63)
    expect(recordPagePart(long, root)).toHaveLength(63)
    expect(isPageKey(`tasks/${recordPagePart(long, root)}/board`)).toBe(true)
  })

  it('carries neither for a file that says neither', async () => {
    files.addAddon(addon(), 'x')
    const group = single(await files.read(repo('acme', 'project: acme\n')))
    expect(group.addons).toEqual([{ id: 'tasks', slug: 'acme', recordPath: join(root, 'acme') }])
    expect(group.addons?.[0]).not.toHaveProperty('workspace')
    expect(group.pages?.some((p) => 'placement' in p)).toBe(false)
  })

  it('wraps the root session’s prompt in launchPrompt, never in prompt', async () => {
    files.addAddon(addon(), 'x')
    const group = single(await files.read(repo('acme', 'project: acme\n')))
    expect(group.sessions[0]).not.toHaveProperty('launchPrompt')
    expect(group.sessions[1]).toMatchObject({
      rootSession: true,
      launchPrompt: 'This session belongs to acme.\n\nWait for my request.'
    })
    expect(group.sessions[1]).not.toHaveProperty('prompt')
    // With no rootSession, the first session, its own prompt in the middle.
    const other = repo('beta', 'project: beta\n', {
      sessions: [{ cwd: '.', name: 'one', claudeMode: true, prompt: 'Read the brief.' }]
    })
    expect(single(await files.read(other)).sessions[0]?.launchPrompt).toBe(
      'This session belongs to beta.\n\nRead the brief.\n\nWait for my request.'
    )
    expect(wrapPrompt([], undefined, ['after'])).toBe('after')
    expect(wrapPrompt(['b'], '  ', [])).toBe('b')
  })

  it('applies nothing to a file whose repository does not match', async () => {
    files.addAddon(addon(), 'x')
    const group = single(await files.read(repo('none', null)))
    expect(group.pages).toBeUndefined()
    expect(group.addons).toBeUndefined()
    expect(group.sessions.some((s) => s.launchPrompt !== undefined)).toBe(false)
  })

  it('merges by page id: the group’s own wins, then the first add-on by id', async () => {
    files.addAddon(addon({ id: 'zeta', prompt: undefined }), 'z')
    files.addAddon(
      addon({
        id: 'alpha',
        prompt: undefined,
        pages: [
          { id: 'board', title: 'Alpha board', icon: 'cube', color: 'blue', folder: 'alpha' },
          { id: 'extra', title: 'Extra', icon: 'star', color: 'red', folder: 'extra' }
        ]
      }),
      'a'
    )
    const file = repo('acme', 'project: acme\n', {
      pages: [{ id: 'notes', title: 'Own notes', icon: 'globe', color: 'green', folder: 'own' }]
    })
    const group = single(await files.read(file))
    expect(group.pages?.map((p) => [p.id, p.title, p.source ?? 'file'])).toEqual([
      ['notes', 'Own notes', 'file'],
      ['board', 'Alpha board', 'addon:alpha'],
      ['extra', 'Extra', 'addon:alpha']
    ])
    expect(group.pages?.[0]?.key).toBe(`file/${filePageHash(file, 0)}/notes`)
    expect(group.addons?.map((a) => a.id)).toEqual(['alpha', 'zeta'])
  })

  it('re-applies live: adding or removing an add-on tells every watched file as changed', async () => {
    const file = repo('acme', 'project: acme\n')
    const told: WorkspaceFilesEvent[] = []
    files.onEvent((e) => told.push(e))
    files.watch(file, 'window')
    files.addAddon(addon(), 'x')
    expect(told.map((e) => e.path)).toEqual([file])
    expect(told[0]?.revision).toMatch(/^[0-9a-f]{64}$/)
    expect(single(await files.read(file)).pages).toHaveLength(2)
    files.removeAddon('tasks')
    expect(told).toHaveLength(2)
    expect(single(await files.read(file)).pages).toBeUndefined()
  })

  it('applies an add-on to a file the review opened safely, after the sanitising', async () => {
    files.untrustRoot(root)
    files.addAddon(addon(), 'x')
    const file = repo('acme', 'project: acme\n', {
      pages: [{ id: 'own', title: 'Own', icon: 'bolt', color: 'red', build: 'make page' }]
    })
    const asked: string[][] = []
    const group = single(
      await files.read(file, {
        reviewer: async (request) => {
          asked.push([...request.autoCommands])
          return { response: 0, checkboxChecked: false }
        }
      })
    )
    // The file's own build was disclosed and stripped; the add-on's applies.
    expect(asked).toEqual([['page own: make page']])
    expect(group.pages?.map((p) => p.id)).toEqual(['board', 'notes'])
    expect(group.sessions[0]?.prompt).toBeUndefined()
  })
})

describe('a group’s own pages in the file', () => {
  it('reads them resolved, drops a broken one, and writes them back relative, never an add-on’s', async () => {
    const storage = memoryWorkspaceFilesStorage()
    const plain = new WorkspaceFiles(storage, { pagesDir: join(root, 'pages') })
    plain.trustRoot(root)
    const dir = join(root, 'own')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'workspace.clave')
    writeFileSync(
      file,
      JSON.stringify({
        name: 'Own',
        cwd: '.',
        sessions: [],
        terminals: [],
        pages: [
          {
            id: 'site',
            title: 'Site',
            icon: 'globe',
            color: 'blue',
            folder: 'site',
            watch: ['src']
          },
          { id: 'bad', title: 'Bad', icon: 'nope', color: 'blue', folder: 'x' },
          { id: 'gen', title: 'Gen', icon: 'bolt', color: '#112233', build: 'make {{page_dir}}' }
        ]
      })
    )
    const group = single(await plain.read(file))
    expect(group.pages?.map((p) => p.id)).toEqual(['site', 'gen'])
    expect(group.pages?.[0]).toMatchObject({
      folder: join(dir, 'site'),
      watch: [join(dir, 'src')]
    })
    // The build is kept as written for the file; the registry substitutes it.
    expect(group.pages?.[1]?.build).toBe('make {{page_dir}}')
    const key = group.pages?.[1]?.key as string
    expect(plain.pages.get(key)?.build).toBe(`make '${join(root, 'pages', ...key.split('/'))}'`)
    plain.write(file, {
      ...group,
      pages: [
        ...(group.pages ?? []),
        {
          id: 'board',
          title: 'Board',
          icon: 'bolt',
          color: 'purple',
          folder: '/x',
          source: 'addon:tasks'
        }
      ]
    })
    const written = JSON.parse(readFileSync(file, 'utf-8'))
    expect(written.pages).toEqual([
      { id: 'site', title: 'Site', icon: 'globe', color: 'blue', folder: 'site', watch: ['src'] },
      { id: 'gen', title: 'Gen', icon: 'bolt', color: '#112233', build: 'make {{page_dir}}' }
    ])
    plain.close()
  })
})

describe('the trust boundary for pages', () => {
  it('discloses a page’s build as an auto command and drops the pages on Open safely', () => {
    const result: ClaveFileReadResult = {
      type: 'single',
      name: 'G',
      cwd: '/w',
      color: null,
      sessions: [],
      terminals: [],
      pages: [
        { id: 'gen', title: 'Gen', icon: 'bolt', color: 'red', build: 'make page' },
        { id: 'site', title: 'Site', icon: 'globe', color: 'red', folder: '/w/site' }
      ]
    }
    expect(describeElevated(result).autoCommands).toEqual(['page gen: make page'])
    expect(describeElevated(result).pages).toEqual([
      'Gen (gen): what its build makes',
      'Site (site): the folder /w/site'
    ])
    const safe = sanitizeElevated(result)
    expect(safe.type === 'single' && safe.pages).toBeUndefined()
  })
})

describe('a page’s folder and the review (verifier M1)', () => {
  const far = '../../../../../../../../../../Users'
  const site = (folder: string): Record<string, unknown> => ({
    pages: [{ id: 'site', title: 'Site', icon: 'globe', color: 'blue', folder }]
  })
  const fileKeys = (): string[] =>
    files.pages
      .all()
      .map((p) => p.key)
      .filter((key) => key.startsWith('file/'))

  it('sends an untrusted file with a folder-only page through the review, and Open safely drops it', async () => {
    files.untrustRoot(root)
    // Nothing else in the file asks for a review: no prompt, no command.
    const file = repo('acme', null, {
      ...site(far),
      sessions: [{ cwd: '.', name: 'one', claudeMode: true }]
    })
    const asked: string[][] = []
    const group = single(
      await files.read(file, {
        reviewer: async (request) => {
          asked.push([...request.pages])
          return { response: 0, checkboxChecked: false }
        }
      })
    )
    expect(asked).toHaveLength(1)
    expect(asked[0]).toEqual([expect.stringMatching(/^Site \(site\): the folder \/.*Users$/)])
    expect(group.pages).toBeUndefined()
    expect(fileKeys()).toEqual([])
  })

  it('never serves a file’s folder page outside its repository, even trusted', async () => {
    const group = single(await files.read(repo('acme', null, site(far))))
    expect(group.pages).toBeUndefined()
    expect(fileKeys()).toEqual([])
  })

  it('never serves a folder whose link leaves the repository, the file’s or an add-on’s', async () => {
    const outside = join(root, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'index.html'), '<p>not yours</p>')
    const file = repo('acme', 'project: acme\n', {
      pages: [
        { id: 'site', title: 'Site', icon: 'globe', color: 'blue', folder: 'link' },
        { id: 'kept', title: 'Kept', icon: 'globe', color: 'blue', folder: 'inside' }
      ]
    })
    const repoDir = join(root, 'acme')
    // The file's folders resolve against the file's own folder.
    symlinkSync(outside, join(repoDir, '.clave', 'workspaces', 'link'))
    // The add-on's `notes` folder resolves against the record.
    symlinkSync(outside, join(repoDir, 'notes'))
    files.addAddon(addon(), 'x')
    const group = single(await files.read(file))
    expect(group.pages?.map((p) => p.id)).toEqual(['kept', 'board'])
    const served = files.pages.all().map((p) => realPathOf(p.dir))
    expect(served.filter((dir) => dir.startsWith(outside))).toEqual([])
  })
})

describe('a page build on Windows (verifier round 2, finding 3)', () => {
  it('double-quotes each value, and refuses a build whose value cmd.exe cannot take', async () => {
    files.addAddon(addon(), 'x')
    const file = repo('acme', 'project: acme\n')
    // The read as the parser gives it, before any add-on.
    const plain: ClaveFileReadResult = {
      type: 'single',
      name: 'acme',
      cwd: join(root, 'acme'),
      color: null,
      sessions: [],
      terminals: []
    }
    const win = { filePath: file, addons: files.addons.all(), platform: 'win32' }
    const key = `tasks/${recordPagePart('acme', repositoryRootOf(file))}/board`
    applyAddons(plain, { ...win, registry: files.pages })
    expect(files.pages.get(key)).toMatchObject({
      build: `tasks page build "acme" --out "${files.pages.dirOf(key)}"`
    })
    expect(files.pages.get(key)?.refused).toBeUndefined()
    // A data folder cmd.exe cannot quote: the build is kept as written, refused.
    const odd = new WorkspaceFiles(fileWorkspaceFilesStorage(join(root, 'data%x')))
    try {
      odd.trustRoot(root)
      odd.addAddon(addon(), 'x')
      applyAddons(plain, { ...win, addons: odd.addons.all(), registry: odd.pages })
      expect(odd.pages.get(key)).toMatchObject({
        build: 'tasks page build {{slug}} --out {{page_dir}}',
        refused: expect.stringMatching(/\{\{page_dir\}\} holds a percent sign/)
      })
    } finally {
      odd.close()
    }
  })
})

describe('a page’s variants (PRDCT-6489)', () => {
  const LIST = 'tasks cycles {{slug}} --record {{record_path}}'
  const withVariants = (build = 'tasks page build {{slug}} --out {{page_dir}}'): string =>
    addon({
      pages: [{ id: 'sync', title: 'Sync', icon: 'bolt', color: 'purple', build, variants: LIST }]
    })
  const keyOfSync = (): string => `tasks/${recordPagePart('acme', join(root, 'acme'))}/sync`

  it('reads back variants: true, and the definition holds the list with each value one quoted word', async () => {
    files.addAddon(withVariants(), 'x')
    const group = single(await files.read(repo('acme', 'project: acme\n')))
    expect(group.pages?.[0]).toMatchObject({ id: 'sync', variants: true })
    expect(group.pages?.[0]?.variants).toBe(true)
    expect(files.pages.get(keyOfSync())).toMatchObject({
      variants: `tasks cycles 'acme' --record '${join(root, 'acme')}'`
    })
    expect(files.pages.get(keyOfSync())?.variantsRefused).toBeUndefined()
  })

  it('never sends the list command to a window: the page read holds the fields it held before, and variants: true', async () => {
    files.addAddon(withVariants(), 'x')
    const group = single(await files.read(repo('acme', 'project: acme\n')))
    const page = group.pages?.[0]
    // Exactly what a build page of an add-on carried before (PRDCT-6340), plus `variants`.
    expect(page).toStrictEqual({
      id: 'sync',
      title: 'Sync',
      icon: 'bolt',
      color: 'purple',
      build: `tasks page build 'acme' --out '${files.pages.dirOf(keyOfSync())}'`,
      key: keyOfSync(),
      source: 'addon:tasks',
      variants: true
    })
    const sent = JSON.stringify(page)
    expect(sent).not.toContain('tasks cycles')
    expect(sent).not.toContain(files.pages.get(keyOfSync())!.variants!)
  })

  it('carries none on a .clave group’s own page that writes one', async () => {
    const group = single(
      await files.read(
        repo('own', null, {
          pages: [
            {
              id: 'gen',
              title: 'Gen',
              icon: 'bolt',
              color: 'red',
              build: 'make {{page_dir}}',
              variants: 'ls'
            }
          ]
        })
      )
    )
    expect(group.pages?.map((p) => p.id)).toEqual(['gen'])
    expect(group.pages?.[0]).not.toHaveProperty('variants')
    expect(files.pages.get(group.pages![0]!.key!)).not.toHaveProperty('variants')
  })

  it('makes a variant: its own key and folder, the same build into that folder, no variants', async () => {
    files.addAddon(withVariants(), 'x')
    await files.read(repo('acme', 'project: acme\n'))
    const page = keyOfSync()
    const variant = files.pages.get(`${page}~02`)
    const ownDir = files.pages.dirOf(`${page}~02`)
    expect(ownDir).toBe(join(dataDir, 'pages', ...page.split('/').slice(0, -1), 'sync~02'))
    expect(variant).toEqual({
      key: `${page}~02`,
      title: 'Sync',
      build: `tasks page build 'acme' --out '${ownDir}'`,
      cwd: join(root, 'acme'),
      dir: ownDir,
      watch: [],
      variant: '02'
    })
    // Into its own folder, never the page's.
    expect(variant?.build).not.toContain(`'${files.pages.dirOf(page)}'`)
    expect(variant).not.toHaveProperty('variants')
    expect(variant).not.toHaveProperty('variantsRefused')
  })

  it('makes a known variant again when its page changes, and forgets it when the page stops offering any', async () => {
    files.addAddon(withVariants(), 'x')
    const file = repo('acme', 'project: acme\n')
    await files.read(file)
    const page = keyOfSync()
    expect(files.pages.get(`${page}~02`)?.build).toContain('tasks page build')
    const moved: string[] = []
    files.pages.onChange((definition) => moved.push(definition.key))
    files.addAddon(withVariants('tasks page render {{slug}} --out {{page_dir}}'), 'x')
    await files.read(file)
    expect(moved).toEqual([page, `${page}~02`])
    expect(files.pages.get(`${page}~02`)?.build).toBe(
      `tasks page render 'acme' --out '${files.pages.dirOf(`${page}~02`)}'`
    )
    // The page loses its variants: the variant is forgotten, never read back from its file.
    files.addAddon(
      addon({
        pages: [
          {
            id: 'sync',
            title: 'Sync',
            icon: 'bolt',
            color: 'purple',
            build: 'tasks page render {{slug}} --out {{page_dir}}'
          }
        ]
      }),
      'x'
    )
    await files.read(file)
    expect(files.pages.get(page)).toBeDefined()
    expect(files.pages.get(`${page}~02`)).toBeUndefined()
  })

  it('has no variant of an unknown page, of a page with no variants, or with a bad id', async () => {
    files.addAddon(addon(), 'x')
    await files.read(repo('acme', 'project: acme\n'))
    const board = `tasks/${recordPagePart('acme', join(root, 'acme'))}/board`
    expect(files.pages.get(board)).toBeDefined()
    expect(files.pages.get(`${board}~02`)).toBeUndefined()
    expect(files.pages.get('tasks/nowhere-00000000/sync~02')).toBeUndefined()
    files.addAddon(withVariants(), 'x')
    await files.read(repo('acme', 'project: acme\n'))
    expect(files.pages.get(`${keyOfSync()}~Bad`)).toBeUndefined()
    expect(files.pages.get(`${keyOfSync()}~`)).toBeUndefined()
  })

  it('takes a variant in a key, and refuses an empty, an upper-case or a second one', () => {
    expect(isPageKey('a/b/c~02')).toBe(true)
    expect(isPageKey('a/b/c~cycle-01.2')).toBe(true)
    expect(isPageKey('a/b/c~')).toBe(false)
    expect(isPageKey('a/b/c~A')).toBe(false)
    expect(isPageKey('a/b/c~x~y')).toBe(false)
  })
})
