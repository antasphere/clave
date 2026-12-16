import { EventEmitter } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ForwardRegistry } from '@clave/server/forward-registry'
import {
  fileWorkspaceFilesStorage,
  memoryWorkspaceFilesStorage,
  PageRegistry,
  WorkspaceFiles,
  type PageDefinition
} from '@clave/server'
import type { PageChanged } from '@clave/contract/addons/model'
import { createPreviewHolds, HOLD_TTL_MS, LINGER_MS } from '../artefacts/preview-holds'
import { createPageService, tailLines, type PageServiceDeps } from './service'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'clave-pages-'))
  vi.useFakeTimers({ now: 1_000_000 })
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

interface FakeChild {
  command: string
  options: SpawnOptions
  child: ChildProcess
  stdout: PassThrough
  close(code: number): void
}

function fakeSpawn(): {
  spawn: (command: string, options: SpawnOptions) => ChildProcess
  children: FakeChild[]
} {
  const children: FakeChild[] = []
  return {
    children,
    spawn: (command, options) => {
      const emitter = new EventEmitter() as unknown as ChildProcess
      const stdout = new PassThrough()
      Object.assign(emitter, {
        stdout,
        stderr: new PassThrough(),
        pid: undefined,
        kill: () => {
          ;(emitter as unknown as EventEmitter).emit('close', null)
          return true
        }
      })
      children.push({
        command,
        options,
        child: emitter,
        stdout,
        close: (code) => (emitter as unknown as EventEmitter).emit('close', code)
      })
      return emitter
    }
  }
}

function fakeWatch(): {
  watch: (path: string, onChange: () => void) => { close(): void }
  fire: (path: string) => void
  watched: () => string[]
} {
  const watchers = new Map<string, Set<() => void>>()
  return {
    watch: (path, onChange) => {
      const set = watchers.get(path) ?? new Set()
      set.add(onChange)
      watchers.set(path, set)
      return { close: () => set.delete(onChange) }
    },
    fire: (path) => {
      for (const f of watchers.get(path) ?? []) f()
    },
    watched: () => [...watchers].filter(([, s]) => s.size > 0).map(([p]) => p)
  }
}

interface Setup {
  registry: PageRegistry
  service: ReturnType<typeof createPageService>
  key: string
  children: FakeChild[]
  watcher: ReturnType<typeof fakeWatch>
  src: string
  forwards: ForwardRegistry
  served: string[]
  released: string[]
  events: PageChanged[]
  holds: ReturnType<typeof createPreviewHolds>
}

function setup(
  definition: Partial<PageDefinition> = {},
  extra: Partial<PageServiceDeps> = {}
): Setup {
  const registry = new PageRegistry(memoryWorkspaceFilesStorage(), join(root, 'pages'))
  const src = join(root, 'src')
  mkdirSync(src, { recursive: true })
  const key = 'tasks/acme/board'
  registry.register({
    key,
    title: 'Board',
    build: 'make-board',
    cwd: root,
    dir: registry.dirOf(key),
    watch: [src],
    ...definition
  })
  const { spawn, children } = fakeSpawn()
  const watcher = fakeWatch()
  const forwards = new ForwardRegistry()
  const served: string[] = []
  const released: string[] = []
  const holds = createPreviewHolds({
    servers: {
      serve: async (target) => {
        served.push(target)
        return { url: 'http://127.0.0.1:45123/', holder: `h-${served.length}` }
      },
      release: (target) => {
        released.push(target)
      }
    },
    forwards,
    now: Date.now,
    awaited: () => false,
    onExited: () => {}
  })
  const service = createPageService({
    registry,
    previews: { holds, ready: () => {} },
    spawn,
    watch: watcher.watch,
    env: {},
    ...extra
  })
  const events: PageChanged[] = []
  service.subscribe((e) => events.push(e))
  service.start()
  return {
    registry,
    service,
    key,
    children,
    watcher,
    src,
    forwards,
    served,
    released,
    events,
    holds
  }
}

/** Write the page the build would have written, then end the build. */
function finishBuild(s: Setup, at: number, code = 0): void {
  const dir = s.registry.dirOf(s.key)
  if (code === 0) writeFileSync(join(dir, 'index.html'), `<p>${at}</p>`)
  s.children[at]!.close(code)
}

describe('a build page', () => {
  it('never runs a build the registry refused, and fails with the reason (verifier round 2, finding 3)', async () => {
    const reason =
      'The value of {{page_dir}} holds a percent sign, which the Windows shell cannot take quoted: the build is not run'
    const s = setup({ build: 'make-board --out {{page_dir}}', refused: reason })
    const first = await s.service.hold(s.key)
    expect(s.children).toHaveLength(0)
    expect(first.state).toMatchObject({ phase: 'failed', error: reason })
  })

  it('builds at its first open, in its folder, with PAGE_DIR, then serves the folder through a lease', async () => {
    const s = setup()
    const first = await s.service.hold(s.key)
    expect(s.children).toHaveLength(1)
    expect(s.children[0]!.command).toBe('make-board')
    expect(s.children[0]!.options.cwd).toBe(root)
    expect(s.children[0]!.options.env?.PAGE_DIR).toBe(s.registry.dirOf(s.key))
    // Nothing rendered yet: no preview, the build under way.
    expect(first.preview).toBeNull()
    expect(first.state.phase).toBe('building')
    s.children[0]!.stdout.write('step one\nstep two\n')
    await vi.advanceTimersByTimeAsync(0)
    finishBuild(s, 0)
    expect(s.events.at(-1)).toMatchObject({
      key: s.key,
      updated: true,
      state: { phase: 'ready', rendered: true }
    })
    expect(readFileSync(s.registry.logOf(s.key), 'utf8')).toBe('step one\nstep two\n')
    const held = await s.service.hold(s.key, first.holdId)
    expect(held.preview?.lease).toBeDefined()
    expect(s.forwards.resolve(held.preview!.lease)).toEqual({ port: 45123, mode: 'preview' })
    expect(s.served).toEqual([s.registry.dirOf(s.key)])
    // A second hold renews, and builds nothing again.
    const again = await s.service.hold(s.key, held.holdId)
    expect(again.holdId).toBe(held.holdId)
    expect(again.preview?.ttlMs).toBe(HOLD_TTL_MS)
    expect(s.children).toHaveLength(1)
  })

  it('the hold given back: the preview stops and the lease goes', async () => {
    const s = setup()
    await s.service.hold(s.key)
    finishBuild(s, 0)
    const held = await s.service.hold(s.key)
    await s.service.release(s.key, held.holdId)
    expect(s.released).toEqual([s.registry.dirOf(s.key)])
    expect(s.forwards.resolve(held.preview!.lease)).toBeUndefined()
  })

  it('a hold not renewed lapses with the sweep, as an artefact’s does', async () => {
    const s = setup()
    await s.service.hold(s.key)
    finishBuild(s, 0)
    const held = await s.service.hold(s.key)
    vi.advanceTimersByTime(HOLD_TTL_MS + LINGER_MS)
    s.holds.sweep()
    expect(s.forwards.resolve(held.preview!.lease)).toBeUndefined()
  })

  it('runs one build at a time: a rebuild during a build runs once after it', async () => {
    const s = setup()
    await s.service.hold(s.key)
    await s.service.rebuild(s.key)
    await s.service.rebuild(s.key)
    expect(s.children).toHaveLength(1)
    finishBuild(s, 0)
    expect(s.children).toHaveLength(2)
    finishBuild(s, 1)
    expect(s.children).toHaveLength(2)
  })

  it('stops a build past its time, keeps the last lines of its log and says why', async () => {
    const s = setup()
    await s.service.hold(s.key)
    const lines = Array.from({ length: 250 }, (_, i) => `line ${i}`).join('\n') + '\n'
    s.children[0]!.stdout.write(lines)
    await vi.advanceTimersByTimeAsync(120_000)
    const state = await s.service.state(s.key)
    expect(state.phase).toBe('failed')
    expect(state.error).toMatch(/ran past 120 s/)
    expect(state.log).toHaveLength(200)
    expect(state.log.at(-1)).toMatch(/was stopped/)
    expect(state.log[0]).toBe('line 51')
  })

  it('a failed build says its exit and keeps the log; the retry builds again', async () => {
    const s = setup()
    await s.service.hold(s.key)
    s.children[0]!.stdout.write('boom\n')
    await vi.advanceTimersByTimeAsync(0)
    finishBuild(s, 0, 2)
    const state = await s.service.state(s.key)
    expect(state).toMatchObject({
      phase: 'failed',
      error: 'The build exited with 2',
      log: ['boom']
    })
    await s.service.rebuild(s.key)
    expect(s.children).toHaveLength(2)
  })

  it('a held page builds again after a watched change once quiet for two seconds', async () => {
    const s = setup()
    await s.service.hold(s.key)
    finishBuild(s, 0)
    vi.advanceTimersByTime(1_500)
    s.watcher.fire(s.src)
    vi.advanceTimersByTime(1_000)
    s.watcher.fire(s.src)
    vi.advanceTimersByTime(1_999)
    expect(s.children).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(s.children).toHaveLength(2)
  })

  it('ignores the changes its own build makes, during it and a second after it: never loops', async () => {
    const out = join(root, 'pages')
    mkdirSync(out)
    const s = setup({ watch: [out] })
    await s.service.hold(s.key)
    // The build writes into what the page watches.
    s.watcher.fire(out)
    vi.advanceTimersByTime(3_000)
    finishBuild(s, 0)
    s.watcher.fire(out)
    vi.advanceTimersByTime(999)
    s.watcher.fire(out)
    vi.advanceTimersByTime(5_000)
    expect(s.children).toHaveLength(1)
    // A real change after the window rebuilds.
    s.watcher.fire(out)
    vi.advanceTimersByTime(2_000)
    expect(s.children).toHaveLength(2)
  })

  it('looks again for a watched path that does not exist yet, and watches it once it does', async () => {
    const s = setup({ watch: [join(root, 'later')] })
    await s.service.hold(s.key)
    finishBuild(s, 0)
    expect(s.watcher.watched()).not.toContain(join(root, 'later'))
    mkdirSync(join(root, 'later'))
    vi.advanceTimersByTime(30_000)
    expect(s.watcher.watched()).toContain(join(root, 'later'))
    vi.advanceTimersByTime(2_000)
    expect(s.children).toHaveLength(2)
  })

  it('a page opened but not held: a change marks it stale with its dot, no build; its next open builds once', async () => {
    const s = setup()
    await s.service.hold(s.key)
    finishBuild(s, 0)
    // Nobody holds it any more: the windows' holds lapsed.
    vi.advanceTimersByTime(HOLD_TTL_MS + 1)
    const before = s.events.length
    s.watcher.fire(s.src)
    vi.advanceTimersByTime(2_000)
    expect(s.children).toHaveLength(1)
    expect(s.events.slice(before)).toEqual([expect.objectContaining({ key: s.key, updated: true })])
    // A second change while stale: still no build.
    s.watcher.fire(s.src)
    vi.advanceTimersByTime(2_000)
    expect(s.children).toHaveLength(1)
    // The next open builds it, once.
    const held = await s.service.hold(s.key)
    expect(s.children).toHaveLength(2)
    await s.service.hold(s.key, held.holdId)
    expect(s.children).toHaveLength(2)
  })

  it('a page released by its window is no longer held: its change builds nothing', async () => {
    const s = setup()
    const first = await s.service.hold(s.key)
    finishBuild(s, 0)
    const held = await s.service.hold(s.key, first.holdId)
    await s.service.release(s.key, held.holdId)
    s.watcher.fire(s.src)
    vi.advanceTimersByTime(2_000)
    expect(s.children).toHaveLength(1)
    expect(s.events.at(-1)).toMatchObject({ key: s.key, updated: true })
  })

  it('a page never opened since the server started: no dot, no build, until its first open builds it', async () => {
    const s = setup()
    s.watcher.fire(s.src)
    vi.advanceTimersByTime(2_000)
    expect(s.children).toHaveLength(0)
    expect(s.events).toEqual([])
    await s.service.hold(s.key)
    expect(s.children).toHaveLength(1)
  })

  it('refuses a key it does not know', async () => {
    const s = setup()
    await expect(s.service.hold('tasks/acme/nope')).rejects.toThrow(/No such page/)
  })
})

describe('a folder page', () => {
  it('is served as it is, and a change of the folder is said as updated', async () => {
    const dir = join(root, 'site')
    mkdirSync(dir)
    writeFileSync(join(dir, 'index.html'), '<p>hi</p>')
    const s = setup({ build: undefined, dir, watch: [] })
    const held = await s.service.hold(s.key)
    expect(s.children).toHaveLength(0)
    expect(held.state).toMatchObject({ phase: 'ready', rendered: true })
    expect(held.preview).not.toBeNull()
    s.watcher.fire(dir)
    vi.advanceTimersByTime(2_000)
    expect(s.events.at(-1)).toMatchObject({ key: s.key, updated: true })
  })
})

describe('tailLines', () => {
  it('keeps the last lines, without the trailing empty one', () => {
    expect(tailLines('a\nb\nc\n', 2)).toEqual(['b', 'c'])
    expect(tailLines('')).toEqual([])
  })
})

// PRDCT-6246, verifier B1: a page's build runs through a real shell, and the
// values substituted into it reach the command as one word each. A Mac's data
// folder is under "Application Support"; a folder name may hold `$(…)`.
describe('a build through the real shell', () => {
  const addonText = JSON.stringify({
    $schema: 'clave-addon/1.0',
    id: 'tasks',
    name: 'Tasks',
    version: '1.0.0',
    match: { file: 'manifest.yaml', key: 'project' },
    pages: [
      {
        id: 'board',
        title: 'Board',
        icon: 'bolt',
        color: 'purple',
        build: "printf '<p>%s</p>' {{slug}} > {{page_dir}}/index.html"
      }
    ],
    routines: [],
    terminals: []
  })

  it.each([
    ['a space', join('Library', 'Application Support', 'clave')],
    ['a command substitution', join('data', 'a$(touch X)b')]
  ])(
    'a data folder holding %s: the page lands in its folder, and nothing else runs',
    async (_, data) => {
      vi.useRealTimers()
      const base = realpathSync(root)
      const dataDir = join(base, data)
      const repo = join(base, 'acme')
      mkdirSync(join(repo, '.clave', 'workspaces'), { recursive: true })
      writeFileSync(join(repo, 'manifest.yaml'), 'project: acme\n')
      const file = join(repo, '.clave', 'workspaces', 'default.clave')
      writeFileSync(
        file,
        JSON.stringify({
          $schema: 'clave/1.0',
          name: 'Acme',
          cwd: '.',
          sessions: [],
          terminals: []
        })
      )
      const files = new WorkspaceFiles(fileWorkspaceFilesStorage(dataDir))
      try {
        files.trustRoot(base)
        files.addAddon(addonText, 'x')
        await files.read(file)
        // The slug and a short hash of the record's folder (PRDCT-6345).
        const key = files.pages.all().find((p) => p.key.endsWith('/board'))!.key
        expect(key).toMatch(/^tasks\/acme-[0-9a-f]{8}\/board$/)
        expect(files.pages.get(key)?.build).toBe(
          `printf '<p>%s</p>' 'acme' > '${files.pages.dirOf(key)}'/index.html`
        )
        const service = createPageService({
          registry: files.pages,
          previews: {
            holds: createPreviewHolds({
              servers: {
                serve: async () => ({ url: 'http://127.0.0.1:9/', holder: 'h' }),
                release: () => {}
              },
              forwards: new ForwardRegistry(),
              now: Date.now,
              awaited: () => false,
              onExited: () => {}
            }),
            ready: () => {}
          },
          watch: () => ({ close: () => {} })
        })
        service.start()
        await service.hold(key)
        const page = join(files.pages.dirOf(key), 'index.html')
        const until = Date.now() + 10_000
        // The shell creates the file before printf fills it: wait for its text, not for the file.
        const written = (): boolean => existsSync(page) && readFileSync(page, 'utf-8') !== ''
        while (!written() && Date.now() < until) await new Promise((r) => setTimeout(r, 50))
        expect(readFileSync(page, 'utf-8')).toBe('<p>acme</p>')
        // Nothing written beside it, and no command the folder's name held ran.
        expect(existsSync(join(repo, 'X'))).toBe(false)
        expect(existsSync(join(base, 'X'))).toBe(false)
        expect(existsSync(join(base, 'Library', 'Application'))).toBe(false)
        service.stop()
      } finally {
        files.close()
      }
    }
  )
})

describe('a build that runs past its time (verifier minor)', () => {
  it('is stopped with every process it started: a sleep left in the background is gone', async () => {
    vi.useRealTimers()
    const base = realpathSync(root)
    const repo = join(base, 'acme')
    mkdirSync(join(repo, '.clave', 'workspaces'), { recursive: true })
    writeFileSync(join(repo, 'manifest.yaml'), 'project: acme\n')
    const file = join(repo, '.clave', 'workspaces', 'default.clave')
    writeFileSync(
      file,
      JSON.stringify({ $schema: 'clave/1.0', name: 'Acme', cwd: '.', sessions: [], terminals: [] })
    )
    const files = new WorkspaceFiles(fileWorkspaceFilesStorage(join(base, 'data')))
    const pidFile = join(repo, 'sleep.pid')
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    let pid = 0
    try {
      files.trustRoot(base)
      files.addAddon(
        JSON.stringify({
          $schema: 'clave-addon/1.0',
          id: 'tasks',
          name: 'Tasks',
          version: '1.0.0',
          match: { file: 'manifest.yaml', key: 'project' },
          // The shell starts a child of its own and waits on it.
          pages: [
            {
              id: 'board',
              title: 'Board',
              icon: 'bolt',
              color: 'purple',
              build: 'sleep 30 & echo $! > sleep.pid; wait'
            }
          ],
          routines: [],
          terminals: []
        }),
        'x'
      )
      await files.read(file)
      const service = createPageService({
        registry: files.pages,
        previews: {
          holds: createPreviewHolds({
            servers: {
              serve: async () => ({ url: 'http://127.0.0.1:9/', holder: 'h' }),
              release: () => {}
            },
            forwards: new ForwardRegistry(),
            now: Date.now,
            awaited: () => false,
            onExited: () => {}
          }),
          ready: () => {}
        },
        watch: () => ({ close: () => {} }),
        timeoutMs: 400
      })
      service.start()
      await service.hold(files.pages.all().find((p) => p.key.endsWith('/board'))!.key)
      const until = Date.now() + 5_000
      while (!pid && Date.now() < until) {
        if (existsSync(pidFile)) pid = Number(readFileSync(pidFile, 'utf-8').trim()) || 0
        if (!pid) await new Promise((r) => setTimeout(r, 25))
      }
      expect(pid).toBeGreaterThan(0)
      // Past the timeout, the whole group is stopped: the sleep with its shell.
      while (alive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 50))
      expect(alive(pid)).toBe(false)
      service.stop()
    } finally {
      // Only the one pid this test started, should the stop have missed it.
      if (pid && alive(pid)) process.kill(pid, 'SIGKILL')
      files.close()
    }
  }, 15_000)
})

describe('a page’s variants (PRDCT-6489)', () => {
  const LIST = 'list-cycles'
  /** A page with variants, registered with the function that makes one. */
  function withVariants(
    definition: Partial<PageDefinition> = {},
    extra: Partial<PageServiceDeps> = {}
  ): Setup {
    const s = setup({ variants: LIST, ...definition }, extra)
    const page = s.registry.get(s.key)!
    s.registry.register(page, (id) => {
      const { variants: _v, variantsRefused: _r, ...base } = page
      void _v
      void _r
      const key = `${s.key}~${id}`
      return { ...base, key, dir: s.registry.dirOf(key), build: `make-board ${id}`, variant: id }
    })
    return s
  }
  const print = async (s: Setup, at: number, text: string, code = 0): Promise<void> => {
    s.children[at]!.stdout.write(text)
    await vi.advanceTimersByTimeAsync(0)
    s.children[at]!.close(code)
  }
  const LISTED = JSON.stringify({
    variants: [
      { id: '02', label: 'Cycle 02 · at the gate' },
      { id: '01', label: 'Cycle 01 · closed' }
    ],
    current: '02'
  })

  it('builds the page with PAGE_VARIANT empty, and a variant with its id into its own folder', async () => {
    const s = withVariants()
    await s.service.hold(s.key)
    expect(s.children[0]!.options.env?.PAGE_VARIANT).toBe('')
    const variant = `${s.key}~02`
    const t = withVariants()
    await t.service.hold(variant)
    expect(t.children).toHaveLength(1)
    expect(t.children[0]!.command).toBe('make-board 02')
    expect(t.children[0]!.options.env).toMatchObject({
      PAGE_DIR: t.registry.dirOf(variant),
      PAGE_VARIANT: '02'
    })
    expect(t.registry.dirOf(variant)).not.toBe(t.registry.dirOf(t.key))
    // The page itself is left unbuilt.
    expect((await t.service.state(t.key)).phase).toBe('idle')
    expect(t.events.every((e) => e.key === variant)).toBe(true)
  })

  it('runs the list in the page’s folder with neither PAGE_DIR nor PAGE_VARIANT, and answers each variant with its key', async () => {
    const s = withVariants({}, { env: { HOME: '/home/a', PAGE_DIR: '/x', PAGE_VARIANT: 'y' } })
    const asked = s.service.variants(s.key)
    await vi.advanceTimersByTimeAsync(0)
    expect(s.children).toHaveLength(1)
    expect(s.children[0]!.command).toBe(LIST)
    expect(s.children[0]!.options.cwd).toBe(root)
    expect(s.children[0]!.options.env).toEqual({ HOME: '/home/a' })
    await print(s, 0, LISTED)
    await expect(asked).resolves.toEqual({
      variants: [
        { id: '02', label: 'Cycle 02 · at the gate', key: `${s.key}~02` },
        { id: '01', label: 'Cycle 01 · closed', key: `${s.key}~01` }
      ],
      current: '02'
    })
  })

  it('refuses a list that exits non-zero, with its last error line or its exit', async () => {
    const s = withVariants()
    const first = s.service.variants(s.key)
    await vi.advanceTimersByTimeAsync(0)
    s.children[0]!.child.stderr!.emit('data', Buffer.from('warming up\nno record here\n\n'))
    s.children[0]!.close(2)
    await expect(first).rejects.toThrow('The list of « Board » could not be read: no record here')
    const second = s.service.variants(s.key)
    await vi.advanceTimersByTimeAsync(0)
    s.children[1]!.close(3)
    await expect(second).rejects.toThrow(
      'The list of « Board » could not be read: it exited with 3'
    )
    await expect(second).rejects.toMatchObject({ name: 'PageRefusal' })
  })

  it('stops a list past fifteen seconds and says so', async () => {
    const s = withVariants()
    const asked = s.service.variants(s.key)
    const caught = asked.catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(((await caught) as Error).message).toBe(
      'The list of « Board » could not be read: it ran past 15 s'
    )
  })

  it('refuses an output that is not the shape, and one past 512 KB', async () => {
    const s = withVariants()
    const bad = s.service.variants(s.key)
    await vi.advanceTimersByTimeAsync(0)
    await print(s, 0, 'Cycle 02\n')
    await expect(bad).rejects.toThrow(
      'The list is not JSON of the shape { "variants": [{ "id", "label" }] }.'
    )
    const long = s.service.variants(s.key)
    const caught = long.catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(0)
    s.children[1]!.stdout.write('x'.repeat(512 * 1024 + 1))
    await vi.advanceTimersByTimeAsync(0)
    expect(((await caught) as Error).message).toBe('The list is too long.')
  })

  it('runs one list for two asks at once, and none is kept once it settled', async () => {
    const s = withVariants()
    const one = s.service.variants(s.key)
    const two = s.service.variants(s.key)
    await vi.advanceTimersByTimeAsync(0)
    expect(s.children).toHaveLength(1)
    await print(s, 0, LISTED)
    expect(await one).toEqual(await two)
    const three = s.service.variants(s.key)
    await vi.advanceTimersByTimeAsync(0)
    expect(s.children).toHaveLength(2)
    await print(s, 1, LISTED)
    await three
  })

  it('builds nothing and moves no state while it lists', async () => {
    const s = withVariants()
    const asked = s.service.variants(s.key)
    await vi.advanceTimersByTimeAsync(0)
    await print(s, 0, LISTED)
    await asked
    expect(s.children.map((c) => c.command)).toEqual([LIST])
    expect(s.events).toEqual([])
    expect(await s.service.state(s.key)).toMatchObject({ phase: 'idle', rendered: false })
    // The first open still builds: listing never counted as one.
    await s.service.hold(s.key)
    expect(s.children.map((c) => c.command)).toEqual([LIST, 'make-board'])
  })

  it('refuses a variant’s own key, and answers an empty list for a page with no variants, spawning nothing', async () => {
    const s = withVariants()
    await expect(s.service.variants(`${s.key}~02`)).rejects.toThrow(
      'A variant has no list of its own.'
    )
    const plain = setup()
    await expect(plain.service.variants(plain.key)).resolves.toEqual({
      variants: [],
      current: null
    })
    expect(plain.children).toHaveLength(0)
    expect(s.children).toHaveLength(0)
  })

  it('refuses a list the registry refused, without running it', async () => {
    const s = withVariants({ variantsRefused: 'The value of {{slug}} holds a caret' })
    await expect(s.service.variants(s.key)).rejects.toThrow('The value of {{slug}} holds a caret')
    expect(s.children).toHaveLength(0)
  })

  it('kills a list still running when the service stops', async () => {
    const s = withVariants()
    const caught = s.service.variants(s.key).catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(0)
    s.service.stop()
    expect(((await caught) as Error).message).toMatch(/could not be read: it exited with a signal/)
  })
})
