/**
 * The add-ons a server holds (PRDCT-6246): one document per add-on,
 * `addons/<id>.json` under the server's data folder, through the same
 * storage the trust store uses (the app's data folder in-process, the
 * standalone's `--data-dir`, a Map for the tests). Adding the file is the
 * trust act: nothing it carries goes through the review of `.clave` files.
 *
 * A document keeps the file twice: as this server read it the day it was
 * added (`file`), and as it was written (`raw`, PRDCT-6344). Every start
 * reads the written one again, so a field this server learnt since (an
 * add-on added before an upgrade) is there without the add-on being added
 * again; a document from before `raw`, or one whose `raw` is no longer the
 * text its sha256 names, is read from `file` as before.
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

const sha256Of = (text: string): string => createHash('sha256').update(text).digest('hex')

/** A document on disk: the stored add-on, and the file as it was written. */
type AddonDocument = StoredAddon & { raw?: unknown }

/** The file of a document as this server reads it today: the written text when it is still the one added. */
const fileOf = (doc: AddonDocument): StoredAddon['file'] => {
  if (typeof doc.raw === 'string' && sha256Of(doc.raw) === doc.sha256) {
    const written = parseAddon(doc.raw)
    if (written.ok && written.file.id === doc.id) return written.file
  }
  const parsed = parseAddon(JSON.stringify(doc.file))
  if (!parsed.ok) throw new Error(`${parsed.field}: ${parsed.reason}`)
  return parsed.file
}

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
        const { raw, ...stored } = JSON.parse(text) as AddonDocument
        out.push({ ...stored, file: fileOf({ ...stored, raw }) })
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
      sha256: sha256Of(content),
      addedAt: new Date(this.now()).toISOString(),
      source,
      file
    }
    // The file as written goes with it: what a later version of this server reads again.
    const document: AddonDocument = { ...stored, raw: content }
    this.storage.write(nameOf(file.id), JSON.stringify(document, null, 2) + '\n')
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
