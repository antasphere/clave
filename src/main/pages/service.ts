/**
 * A group's pages (PRDCT-6246): built, watched and served by the server the
 * group's `.clave` file is read on, with no window anywhere.
 *
 * A page is named by its key alone (`PageRegistry`, filled by every read of
 * a `.clave` file): a window never hands the server a command. A `build`
 * page runs its command at its first open in this run, then again after
 * every change of what it watches, once the changes have been quiet for
 * `QUIET_MS`; one build of a page at a time (a change during a build runs one
 * more after it). The changes heard from the moment a build starts until
 * `SETTLE_MS` after it ends are the build's own writes and are ignored, so a
 * build writing into a folder it watches never loops. The command runs in a shell, in the record's folder for an
 * add-on's page and in the group's otherwise, with `PAGE_DIR` set to the
 * output folder; it is stopped after `BUILD_TIMEOUT_MS`, and its output is
 * kept in `<key>.log` beside the folder, its last `LOG_LINES` lines. A
 * `folder` page is served as it is, and watched itself.
 *
 * A watched path that does not exist yet is looked for again every
 * `RECHECK_MS` and watched from the moment it appears (its appearance is a
 * change): a parent's watch would hear every sibling's change, and a page
 * waits a few seconds more for a folder that has not been made yet.
 *
 * Every page the registry knows is watched from the moment a read resolved
 * it, shown or not, so a change the person did not see puts a dot on its
 * button (`page.changed` with `updated`).
 *
 * The folder is served by the artefacts' preview machinery
 * (`../artefacts/preview-holds.ts`): its holds, its times, its forwarder
 * leases, each hold keyed by its page. Imports no Electron.
 */
import { spawn as spawnChild, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  watch as watchFs,
  writeFileSync,
  type FSWatcher
} from 'node:fs'
import { dirname, join } from 'node:path'
import type { PageChanged, PageHold, PageState } from '@clave/contract/addons/model'
import type { PageDefinition, PageRegistry, PagesService } from '@clave/server'
import { PageRefusal } from '@clave/server'
import type { PreviewHolds } from '../artefacts/preview-holds'

/** How long the changes of what a page watches stay quiet before it is built again. */
export const QUIET_MS = 2_000
/** How long a build may run. */
export const BUILD_TIMEOUT_MS = 120_000
/** How many lines of a build's output are kept. */
export const LOG_LINES = 200
/** How long after a build ends the changes of what the page watches are
 *  still taken for the build's own writes, and ignored. */
export const SETTLE_MS = 1_000
/** How often a watched path that does not exist is looked for again. */
export const RECHECK_MS = 30_000

export const NO_SUCH_PAGE = 'No such page on this server: open the group again.'

export interface PageServiceDeps {
  readonly registry: Pick<PageRegistry, 'get' | 'all' | 'onChange' | 'dirOf' | 'logOf'>
  /** The previews' holds and the check that their command line is ready. */
  readonly previews: {
    readonly holds: Pick<PreviewHolds, 'hold' | 'release' | 'dropOwner' | 'noteIfUnheld'>
    readonly ready: () => void
  }
  readonly env?: NodeJS.ProcessEnv
  readonly spawn?: (command: string, options: SpawnOptions) => ChildProcess
  readonly watch?: (path: string, onChange: () => void) => { close(): void }
  readonly exists?: (path: string) => boolean
  readonly now?: () => number
  readonly log?: (message: string) => void
  readonly quietMs?: number
  readonly timeoutMs?: number
  readonly recheckMs?: number
  readonly settleMs?: number
}

export interface PageServiceHandle extends PagesService {
  start(): void
  stop(): void
  /** The preview of a folder died under its holders: its page is said, and they hold again. */
  previewExited(dir: string): void
}

/** The pages of a server over its artefacts' previews: the same servers,
 *  forwarder, holds and times; a page nobody holds is kept a minute, as an
 *  artefact a running tab shows is, for the person who comes back to it. */
export function servePages(
  registry: PageServiceDeps['registry'],
  artefacts: {
    previewHolds: (options: {
      awaited: (target: string) => boolean
      onExited: (target: string, owners: ReadonlySet<string>) => void
    }) => PreviewHolds
    requireSlideless: () => void
  },
  options: Omit<PageServiceDeps, 'registry' | 'previews'> = {}
): PageServiceHandle {
  let service: PageServiceHandle | null = null
  const holds = artefacts.previewHolds({
    awaited: () => true,
    onExited: (target) => service?.previewExited(target)
  })
  service = createPageService({
    ...options,
    registry,
    previews: { holds, ready: () => artefacts.requireSlideless() }
  })
  return service
}

interface Page {
  definition: PageDefinition
  phase: PageState['phase']
  log: string[]
  changedAt: number | null
  error: string | null
  child: ChildProcess | null
  /** A change came during the build: one more after it. */
  again: boolean
  /** Built once in this run (a `build` page's first open builds it). */
  built: boolean
  watchers: Array<{ close(): void }>
  missing: Set<string>
  quiet: ReturnType<typeof setTimeout> | null
  signature: string
  /** Until when the watch events are the build's own (epoch ms). */
  settlesAt: number
}

const owner = (key: string): string => `page:${key}`

/** Whether a folder holds a page the preview can show. */
export function holdsPage(dir: string): boolean {
  try {
    if (existsSync(join(dir, 'index.html')) || existsSync(join(dir, 'index.htm'))) return true
    return readdirSync(dir).filter((name) => /\.html?$/i.test(name)).length === 1
  } catch {
    return false
  }
}

/** What a folder holds, cheaply: the names, sizes and times of its top files. */
function signatureOf(dir: string): string {
  try {
    return readdirSync(dir)
      .sort()
      .map((name) => {
        const info = statSync(join(dir, name))
        return `${name}:${info.size}:${info.mtimeMs}`
      })
      .join('|')
  } catch {
    return ''
  }
}

/** The last `LOG_LINES` lines of a text. */
export function tailLines(text: string, lines = LOG_LINES): string[] {
  const all = text.replace(/\r\n/g, '\n').split('\n')
  if (all.at(-1) === '') all.pop()
  return all.slice(-lines)
}

const defaultWatch = (path: string, onChange: () => void): FSWatcher => {
  const directory = (() => {
    try {
      return statSync(path).isDirectory()
    } catch {
      return false
    }
  })()
  const watcher = watchFs(path, { recursive: directory, persistent: false }, () => onChange())
  watcher.on('error', () => onChange())
  return watcher
}

export function createPageService(deps: PageServiceDeps): PageServiceHandle {
  const spawn =
    deps.spawn ??
    ((command: string, options: SpawnOptions): ChildProcess =>
      spawnChild(command, { ...options, shell: true }))
  const watch = deps.watch ?? defaultWatch
  const exists = deps.exists ?? existsSync
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((message: string): void => console.warn(message))
  const quietMs = deps.quietMs ?? QUIET_MS
  const timeoutMs = deps.timeoutMs ?? BUILD_TIMEOUT_MS
  const recheckMs = deps.recheckMs ?? RECHECK_MS
  const settleMs = deps.settleMs ?? SETTLE_MS
  const pages = new Map<string, Page>()
  const listeners = new Set<(event: PageChanged) => void>()
  let recheck: ReturnType<typeof setInterval> | null = null
  let stopRegistry: (() => void) | null = null
  let stopped = false

  const stateOf = (page: Page): PageState => ({
    key: page.definition.key,
    phase: page.phase,
    rendered: holdsPage(page.definition.dir),
    log: [...page.log],
    changedAt: page.changedAt,
    error: page.error
  })

  const tell = (page: Page, updated: boolean): void => {
    const event: PageChanged = {
      _tag: 'page.changed',
      key: page.definition.key,
      state: stateOf(page),
      updated
    }
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch (error) {
        log(`[pages] a listener failed: ${String(error)}`)
      }
    }
  }

  /** The folder changed under its holders: they are told, and the dot is lit where it is not shown. */
  const folderChanged = (page: Page): void => {
    const signature = signatureOf(page.definition.dir)
    page.changedAt = now()
    page.signature = signature
    tell(page, true)
  }

  const readLog = (key: string): string[] => {
    try {
      return tailLines(readFileSync(deps.registry.logOf(key), 'utf8'))
    } catch {
      return []
    }
  }

  const build = (page: Page): void => {
    const { definition } = page
    if (!definition.build || stopped) return
    if (page.child) {
      page.again = true
      return
    }
    page.built = true
    page.again = false
    page.phase = 'building'
    page.error = null
    try {
      mkdirSync(definition.dir, { recursive: true })
    } catch (error) {
      page.phase = 'failed'
      page.error = `The output folder could not be made: ${String(error)}`
      tell(page, false)
      return
    }
    const before = page.signature || signatureOf(definition.dir)
    let output = ''
    const keep = (chunk: Buffer): void => {
      output = tailLines(output + chunk.toString('utf8'), LOG_LINES + 1).join('\n') + '\n'
    }
    let child: ChildProcess
    try {
      child = spawn(definition.build, {
        cwd: definition.cwd,
        env: { ...(deps.env ?? process.env), PAGE_DIR: definition.dir },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        windowsHide: true
      })
    } catch (error) {
      page.phase = 'failed'
      page.error = error instanceof Error ? error.message : String(error)
      tell(page, false)
      return
    }
    page.child = child
    page.log = []
    tell(page, false)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      kill(child)
    }, timeoutMs)
    timer.unref?.()
    child.stdout?.on('data', keep)
    child.stderr?.on('data', keep)
    let finished = false
    const finish = (code: number | null, error?: Error): void => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      page.child = null
      page.settlesAt = now() + settleMs
      if (timedOut)
        output += `The build ran past ${Math.round(timeoutMs / 1000)} s and was stopped.\n`
      if (error) output += `${error.message}\n`
      page.log = tailLines(output)
      try {
        mkdirSync(dirname(deps.registry.logOf(definition.key)), { recursive: true })
        writeFileSync(deps.registry.logOf(definition.key), page.log.join('\n') + '\n')
      } catch (writeError) {
        log(`[pages] the build log of ${definition.key} was not written: ${String(writeError)}`)
      }
      const ok = !timedOut && !error && code === 0
      page.phase = ok ? 'ready' : 'failed'
      page.error = ok
        ? null
        : timedOut
          ? `The build ran past ${Math.round(timeoutMs / 1000)} s`
          : error
            ? error.message
            : `The build exited with ${code ?? 'a signal'}`
      const after = signatureOf(definition.dir)
      if (ok && after !== before) {
        page.signature = after
        page.changedAt = now()
        tell(page, true)
      } else tell(page, false)
      if (page.again && !stopped) build(page)
    }
    child.once('error', (error) => finish(null, error))
    child.once('close', (code) => finish(code))
  }

  const kill = (child: ChildProcess): void => {
    try {
      // The build's own process group: the shell and whatever it started.
      if (child.pid !== undefined && process.platform !== 'win32')
        process.kill(-child.pid, 'SIGKILL')
      else child.kill('SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }

  /** A change of what the page watches: built again, or the folder said, once quiet. */
  const changed = (page: Page): void => {
    // The build's own writes, during it and just after: never a rebuild.
    if (page.definition.build && (page.child !== null || now() < page.settlesAt)) return
    if (page.quiet) clearTimeout(page.quiet)
    page.quiet = setTimeout(() => {
      page.quiet = null
      if (page.definition.build) build(page)
      else folderChanged(page)
    }, quietMs)
    page.quiet.unref?.()
  }

  const watchPath = (page: Page, path: string): void => {
    if (!exists(path)) {
      page.missing.add(path)
      return
    }
    try {
      page.watchers.push(watch(path, () => changed(page)))
    } catch (error) {
      log(`[pages] ${path} cannot be watched: ${String(error)}`)
    }
  }

  const unwatch = (page: Page): void => {
    for (const watcher of page.watchers) watcher.close()
    page.watchers = []
    page.missing.clear()
    if (page.quiet) clearTimeout(page.quiet)
    page.quiet = null
  }

  const arm = (page: Page): void => {
    unwatch(page)
    const { definition } = page
    const paths = definition.build ? [...definition.watch] : [definition.dir, ...definition.watch]
    for (const path of new Set(paths)) watchPath(page, path)
  }

  /** The page a key names, known from now on and watched. */
  const pageOf = (key: string): Page => {
    const known = pages.get(key)
    if (known) return known
    const definition = deps.registry.get(key)
    if (!definition) throw new PageRefusal(NO_SUCH_PAGE)
    return adopt(definition)
  }

  const adopt = (definition: PageDefinition): Page => {
    const known = pages.get(definition.key)
    if (known) {
      const moved = JSON.stringify(known.definition) !== JSON.stringify(definition)
      known.definition = definition
      if (moved && !stopped) {
        arm(known)
        // A changed command or folder: a page shown or built once is built again.
        if (definition.build && known.built) build(known)
        else if (!definition.build) folderChanged(known)
      }
      return known
    }
    const page: Page = {
      definition,
      phase: 'idle',
      log: readLog(definition.key),
      changedAt: null,
      error: null,
      child: null,
      again: false,
      built: false,
      watchers: [],
      missing: new Set(),
      quiet: null,
      signature: signatureOf(definition.dir),
      settlesAt: 0
    }
    if (holdsPage(definition.dir)) {
      page.phase = definition.build ? 'idle' : 'ready'
      try {
        page.changedAt = statSync(definition.dir).mtimeMs
      } catch {
        // No folder: no change yet.
      }
    }
    pages.set(definition.key, page)
    if (!stopped) arm(page)
    return page
  }

  const recheckMissing = (): void => {
    for (const page of pages.values())
      for (const path of [...page.missing]) {
        if (!exists(path)) continue
        page.missing.delete(path)
        watchPath(page, path)
        changed(page)
      }
  }

  return {
    hold: async (key, holdId): Promise<PageHold> => {
      const page = pageOf(key)
      // The first open of a build page in this run builds it.
      if (page.definition.build && !page.built) build(page)
      if (!holdsPage(page.definition.dir))
        return { holdId: holdId ?? randomUUID(), state: stateOf(page), preview: null }
      try {
        deps.previews.ready()
        const lease = await deps.previews.holds.hold(owner(key), holdId, page.definition.dir)
        return {
          holdId: lease.holdId,
          state: stateOf(page),
          preview: { lease: lease.lease, url: lease.url, ttlMs: lease.ttlMs }
        }
      } catch (error) {
        throw new PageRefusal(error instanceof Error ? error.message : String(error))
      }
    },
    release: async (key, holdId) => {
      deps.previews.holds.release(owner(key), holdId)
    },
    rebuild: async (key) => {
      const page = pageOf(key)
      if (page.definition.build) build(page)
      else folderChanged(page)
      return stateOf(page)
    },
    state: async (key) => stateOf(pageOf(key)),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    previewExited: (dir) => {
      for (const page of pages.values()) if (page.definition.dir === dir) tell(page, false)
    },
    start: () => {
      stopped = false
      for (const definition of deps.registry.all()) adopt(definition)
      stopRegistry ??= deps.registry.onChange((definition) => adopt(definition))
      if (!recheck) {
        recheck = setInterval(recheckMissing, recheckMs)
        recheck.unref?.()
      }
    },
    stop: () => {
      stopped = true
      stopRegistry?.()
      stopRegistry = null
      if (recheck) clearInterval(recheck)
      recheck = null
      for (const page of pages.values()) {
        unwatch(page)
        if (page.child) kill(page.child)
        deps.previews.holds.dropOwner(owner(page.definition.key))
      }
    }
  }
}
