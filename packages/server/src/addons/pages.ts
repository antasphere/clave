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
 *
 * A page with `variants` (PRDCT-6489) is registered with the function that
 * makes a variant's definition: a variant is a page of its own whose key is
 * the page's, `~` and the variant's id (`<key>~<id>`, its own folder), made
 * the first time it is asked for and made again whenever its page changes.
 * Imports nothing of Effect.
 */
import * as path from 'node:path'
import { VARIANT_ID_PATTERN, splitVariantKey } from '@clave/contract/addons/rules'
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
  /** The command that prints the page's variants (PRDCT-6489), its tokens
   *  put in as shell words; never on a variant's own definition. */
  readonly variants?: string
  /** Why the list is never run, as `refused` is for `build`. */
  readonly variantsRefused?: string
  /** On a variant's own definition: its id (`PAGE_VARIANT` of its build). */
  readonly variant?: string
}

/** What makes the definition of a page's variant from its id. */
export type VariantMaker = (id: string) => PageDefinition

const KEY =
  /^[a-z0-9-]{1,63}\/[a-z0-9-]{1,63}\/[a-z][a-z0-9-]{0,62}(~[a-z0-9][a-z0-9.-]{0,62})?$/

export const isPageKey = (value: string): boolean => KEY.test(value)

export class PageRegistry {
  private readonly known = new Map<string, PageDefinition>()
  /** By page key: what makes a variant of a page that offers some, this run. */
  private readonly makers = new Map<string, VariantMaker>()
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

  /** Remember a page a read resolved; written beside its folder when it
   *  changed. A page that offers variants comes with `variantOf`; when it
   *  changed, each of its variants known this run is made again from it, and
   *  forgotten when the page no longer offers any. */
  register(definition: PageDefinition, variantOf?: VariantMaker): void {
    if (!isPageKey(definition.key)) return
    const isPage = splitVariantKey(definition.key).variant === null
    if (isPage) {
      if (variantOf) this.makers.set(definition.key, variantOf)
      else this.makers.delete(definition.key)
    }
    const before = this.known.get(definition.key)
    this.known.set(definition.key, definition)
    if (before && JSON.stringify(before) === JSON.stringify(definition)) return
    this.recordChange(definition)
    if (isPage) this.remakeVariants(definition.key)
  }

  /** The variants of a page known this run, made again from its function,
   *  or forgotten when it has none. */
  private remakeVariants(pageKey: string): void {
    const maker = this.makers.get(pageKey)
    for (const key of [...this.known.keys()]) {
      const { page, variant } = splitVariantKey(key)
      if (page !== pageKey || variant === null) continue
      if (maker) this.register(maker(variant))
      else this.known.delete(key)
    }
  }

  /** Tell the listeners, and write the definition beside its folder. */
  private recordChange(definition: PageDefinition): void {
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

  /** The page a key names, from this run's reads or the last one's. A
   *  variant's key whose page this run knows with its function is the
   *  variant made from it; a page this run knows without one has none. */
  get(key: string): PageDefinition | undefined {
    if (!isPageKey(key)) return undefined
    const { page, variant } = splitVariantKey(key)
    if (variant !== null && !VARIANT_ID_PATTERN.test(variant)) return undefined
    const known = this.known.get(key)
    if (known) return known
    if (variant !== null) {
      const maker = this.makers.get(page)
      if (maker) {
        const made = maker(variant)
        if (made.key !== key) return undefined
        this.register(made)
        return this.known.get(key)
      }
      // The page this run read offers no variants any more.
      if (this.known.has(page)) return undefined
    }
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
