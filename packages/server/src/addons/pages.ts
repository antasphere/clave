/**
 * The pages a server knows (PRDCT-6246): every page a `.clave` read resolved,
 * by its key, with what serving it takes (the command that builds it and
 * where it runs, or the folder served as it is, and what to watch). A window
 * names a page by its key alone; the command is never taken from a window.
 *
 * A key is the page's output folder relative to `<data dir>/pages/`:
 * `<add-on id or "file">/<slug and a short hash of the record's folder, or
 * a short hash of the .clave path and the group>/<page id>`. Each definition is also written beside its folder
 * (`<key>.json`), so a server that restarts serves a page a window still
 * holds before any file is read again; the build's log is `<key>.log`.
 * Imports nothing of Effect.
 */
import * as path from 'node:path'
import type { AddonStorage } from './store'

export const PAGES_DIR = 'pages'

/** What serving one page takes. Every path absolute. */
export interface PageDefinition {
  readonly key: string
  readonly title: string
  /** The command, its tokens substituted (`{{page_dir}}` included). */
  readonly build?: string
  /** Why the build is never run (a value the platform's shell cannot take
   *  quoted): the page fails with this, and nothing is spawned. */
  readonly refused?: string
  /** The build's folder: the record's for an add-on page, else the group's. */
  readonly cwd: string
  /** The folder served: the page's output folder for a build, else `folder`. */
  readonly dir: string
  /** Files or folders whose change rebuilds the page (a `folder` page watches `dir` too). */
  readonly watch: ReadonlyArray<string>
}

const KEY = /^[a-z0-9-]{1,63}\/[a-z0-9-]{1,63}\/[a-z][a-z0-9-]{0,62}$/

export const isPageKey = (value: string): boolean => KEY.test(value)

export class PageRegistry {
  private readonly known = new Map<string, PageDefinition>()
  private readonly listeners = new Set<(definition: PageDefinition) => void>()

  constructor(
    private readonly storage: AddonStorage,
    /** `<data dir>/pages`, absolute. */
    readonly root: string
  ) {}

  /** The output folder of a key. */
  dirOf(key: string): string {
    return path.join(this.root, ...key.split('/'))
  }

  /** The build log of a key, beside its folder. */
  logOf(key: string): string {
    return `${this.dirOf(key)}.log`
  }

  /** Remember a page a read resolved; written beside its folder when it changed. */
  register(definition: PageDefinition): void {
    if (!isPageKey(definition.key)) return
    const before = this.known.get(definition.key)
    this.known.set(definition.key, definition)
    if (before && JSON.stringify(before) === JSON.stringify(definition)) return
    for (const listener of [...this.listeners]) {
      try {
        listener(definition)
      } catch (error) {
        console.warn('[clave] a page listener failed:', error)
      }
    }
    try {
      this.storage.write(`${PAGES_DIR}/${definition.key}.json`, JSON.stringify(definition))
    } catch (error) {
      console.warn('[clave] a page definition was not written:', definition.key, error)
    }
  }

  /** Told each page a read resolved for the first time this run, or changed. */
  onChange(listener: (definition: PageDefinition) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** The pages this run's reads resolved. */
  all(): PageDefinition[] {
    return [...this.known.values()]
  }

  /** The page a key names, from this run's reads or the last one's. */
  get(key: string): PageDefinition | undefined {
    if (!isPageKey(key)) return undefined
    const known = this.known.get(key)
    if (known) return known
    const text = this.storage.read(`${PAGES_DIR}/${key}.json`)
    if (!text) return undefined
    try {
      const parsed = JSON.parse(text) as PageDefinition
      if (parsed.key !== key || typeof parsed.dir !== 'string' || typeof parsed.cwd !== 'string')
        return undefined
      this.known.set(key, parsed)
      return parsed
    } catch {
      return undefined
    }
  }
}
