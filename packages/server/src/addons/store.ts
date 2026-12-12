/**
 * The add-ons a server holds (PRDCT-6246): one document per add-on,
 * `addons/<id>.json` under the server's data folder, through the same
 * storage the trust store uses (the app's data folder in-process, the
 * standalone's `--data-dir`, a Map for the tests). Adding the file is the
 * trust act: nothing it carries goes through the review of `.clave` files.
 * Imports nothing of Effect (the light entry carries it).
 */
import { createHash } from 'node:crypto'
import { parseAddon } from '@clave/contract/addons/rules'
import type { AddonAdded, AddonSummary, StoredAddon } from '@clave/contract/addons/model'

export interface AddonStorage {
  read(name: string): string | null
  write(name: string, text: string): void
  /** The names under a prefix (`addons/`), whole; absent: nothing is listed. */
  list?(prefix: string): string[]
  remove?(name: string): void
}

export const ADDONS_DIR = 'addons'

/** A file the store would not take: the field and why, as the API answers it. */
export class AddonFileRefused extends Error {
  constructor(
    readonly field: string,
    readonly reason: string
  ) {
    super(`${field}: ${reason}`)
    this.name = 'AddonFileRefused'
  }
}

const nameOf = (id: string): string => `${ADDONS_DIR}/${id}.json`

export class AddonStore {
  private cache: StoredAddon[] | null = null

  constructor(
    private readonly storage: AddonStorage,
    private readonly now: () => number = Date.now
  ) {}

  /** Every add-on, by id. A document that no longer parses is skipped with a line. */
  all(): StoredAddon[] {
    if (this.cache) return this.cache
    const names = this.storage.list?.(`${ADDONS_DIR}/`) ?? []
    const out: StoredAddon[] = []
    for (const name of names.filter((n) => n.endsWith('.json')).sort()) {
      const text = this.storage.read(name)
      if (!text) continue
      try {
        const stored = JSON.parse(text) as StoredAddon
        const parsed = parseAddon(JSON.stringify(stored.file))
        if (!parsed.ok) throw new Error(`${parsed.field}: ${parsed.reason}`)
        out.push({ ...stored, file: parsed.file })
      } catch (error) {
        console.warn('[clave] an add-on document is not readable, skipped:', name, error)
      }
    }
    out.sort((a, b) => a.id.localeCompare(b.id))
    this.cache = out
    return out
  }

  get(id: string): StoredAddon | undefined {
    return this.all().find((a) => a.id === id)
  }

  /** Validate and keep the file; one add-on per id, a second replaces the first. */
  add(content: string, source: string): AddonAdded {
    const parsed = parseAddon(content)
    if (!parsed.ok) throw new AddonFileRefused(parsed.field, parsed.reason)
    const file = parsed.file
    const previous = this.get(file.id)
    const stored: StoredAddon = {
      id: file.id,
      name: file.name,
      version: file.version,
      sha256: createHash('sha256').update(content).digest('hex'),
      addedAt: new Date(this.now()).toISOString(),
      source,
      file
    }
    this.storage.write(nameOf(file.id), JSON.stringify(stored, null, 2) + '\n')
    this.cache = null
    return {
      id: stored.id,
      name: stored.name,
      version: stored.version,
      sha256: stored.sha256,
      replaced: previous !== undefined,
      ...(previous && { previousSha256: previous.sha256, previousVersion: previous.version })
    }
  }

  remove(id: string): boolean {
    if (!this.get(id)) return false
    this.storage.remove?.(nameOf(id))
    this.cache = null
    return true
  }

  summaries(): AddonSummary[] {
    return this.all().map((a) => ({
      id: a.id,
      name: a.name,
      version: a.version,
      sha256: a.sha256,
      addedAt: a.addedAt,
      source: a.source,
      pages: a.file.pages.length,
      routines: a.file.routines.length
    }))
  }
}
