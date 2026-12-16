/**
 * The add-ons domain (PRDCT-6246, `docs/addons.md`): an add-on is one JSON
 * file a person adds to a Clave server with `clave addon add`. It says which
 * projects it applies to (`match`: a top-level key of a file at the root of
 * the repository a `.clave` file belongs to), and what it brings to each of
 * them: words around the root session's prompt, pages shown over the whole
 * pane from a button on the group, and routines. Adding the file IS the
 * trust act: what it carries is never put through the review of `.clave`
 * files.
 *
 * - `AddAddon`: the file's text and where it was read from; one add-on per
 *   id, a second add with the same id replaces the first and says so.
 * - `ListAddons`, `RemoveAddon`.
 * - The pages (of add-ons and of `.clave` files alike) by their key:
 *   `HoldPage` builds the page on its first open and holds its preview,
 *   `ReleasePage` lets go, `RebuildPage` builds it again now, `GetPageState`
 *   reads where its build stands. `page.changed` tells the windows a page's
 *   build moved and whether its folder changed.
 * - `ListPageVariants`: the variants an add-on's page offers (PRDCT-6489),
 *   its `variants` command run at the ask; each variant is a page of its own
 *   whose key is the page's, `~` and the variant's id.
 *
 * The file's own rules (the ids, the tokens, the placements) are
 * `./rules.ts`, pure and shared by the server and the tests. This file is
 * the model and carries no HTTP; the API group is `./api.ts`.
 */
import { Command, Query } from '@structure-ai/cqrs'
import { Schema } from 'effect'
import { CapabilityUnavailable } from '../errors'
import { isForwardLease } from '../forward'
import { ClaveRoutine } from '../workspace-files/model'

export { PAGE_COLORS, PAGE_ICONS } from './rules'

/** A page as an add-on (or a `.clave` group) declares it. */
export const AddonPage = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  icon: Schema.String,
  color: Schema.String,
  build: Schema.optional(Schema.String),
  folder: Schema.optional(Schema.String),
  watch: Schema.optional(Schema.Array(Schema.String)),
  /** Where an add-on's page shows (PRDCT-6340): `toolbar`, on the toolbar of
   *  the workspace the file's `workspace` names; `group` (the default), on
   *  the project's group row. Not a field of a `.clave` group's own page. */
  placement: Schema.optional(Schema.Literal('toolbar', 'group')),
  /** A command that prints the page's variants as JSON (PRDCT-6489): each
   *  one a page of its own, built by the page's `build` with `PAGE_VARIANT`
   *  set to its id, only once chosen. A page with `build` only; not a field
   *  of a `.clave` group's own page. */
  variants: Schema.optional(Schema.String)
})
export type AddonPage = typeof AddonPage.Type

/** A routine of an add-on: a `.clave` routine, plus whom it is for (once
 *  per matched project, or once per server) and whether it starts paused. */
export const AddonRoutine = Schema.Struct({
  ...ClaveRoutine.fields,
  for: Schema.Literal('project', 'machine'),
  paused: Schema.Boolean
})
export type AddonRoutine = typeof AddonRoutine.Type

export const AddonMatch = Schema.Struct({
  /** Relative to the repository root, no `..`. */
  file: Schema.String,
  /** A top-level key of that file whose scalar value is the project's slug. */
  key: Schema.String
})
export type AddonMatch = typeof AddonMatch.Type

/** The add-on file, as validated (`rules.ts`, `parseAddon`). */
export const AddonFile = Schema.Struct({
  $schema: Schema.Literal('clave-addon/1.0'),
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
  match: AddonMatch,
  /** The key of the workspace that IS the matched project, as a template
   *  whose one token is `{{slug}}` (`tasks.{{slug}}`, PRDCT-6340). */
  workspace: Schema.optional(Schema.String),
  prompt: Schema.optional(
    Schema.Struct({
      before: Schema.optional(Schema.String),
      after: Schema.optional(Schema.String)
    })
  ),
  pages: Schema.Array(AddonPage),
  routines: Schema.Array(AddonRoutine),
  /** Reserved for a later version: kept as written, applied nowhere yet. */
  terminals: Schema.Array(Schema.Unknown)
})
export type AddonFile = typeof AddonFile.Type

/** An add-on as the server keeps it (`<data dir>/addons/<id>.json`). */
export const StoredAddon = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
  /** Of the raw text added. */
  sha256: Schema.String,
  /** ISO time. */
  addedAt: Schema.String,
  /** The path it was added from, as the command gave it. */
  source: Schema.String,
  file: AddonFile
})
export type StoredAddon = typeof StoredAddon.Type

/** One add-on as a listing shows it. */
export const AddonSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
  sha256: Schema.String,
  addedAt: Schema.String,
  source: Schema.String,
  pages: Schema.Number,
  routines: Schema.Number
})
export type AddonSummary = typeof AddonSummary.Type

export const AddonAdded = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
  sha256: Schema.String,
  replaced: Schema.Boolean,
  previousSha256: Schema.optional(Schema.String),
  previousVersion: Schema.optional(Schema.String)
})
export type AddonAdded = typeof AddonAdded.Type

/** A file the server would not take: the field, and why. */
export class AddonRefused extends Schema.TaggedError<AddonRefused>()('AddonRefused', {
  message: Schema.String,
  field: Schema.String
}) {}

// ---------------------------------------------------------------------------
// The pages: where a build stands, and a window's hold on the preview.
// ---------------------------------------------------------------------------

/** idle: never built (a `build` page not opened yet); building: a build
 *  runs; ready: the folder holds a page; failed: the last build failed
 *  (the folder may still hold the render before it). */
export const PagePhase = Schema.Literal('idle', 'building', 'ready', 'failed')
export type PagePhase = typeof PagePhase.Type

export const PageState = Schema.Struct({
  key: Schema.String,
  phase: PagePhase,
  /** Whether the folder holds an `index.html`: what a window can show. */
  rendered: Schema.Boolean,
  /** The last lines of `build.log`, oldest first; empty for a `folder` page. */
  log: Schema.Array(Schema.String),
  /** When the folder last changed, epoch ms; null before any render. */
  changedAt: Schema.NullOr(Schema.Number),
  /** Why the last build failed, in one line. */
  error: Schema.NullOr(Schema.String)
})
export type PageState = typeof PageState.Type

/** A window's hold of a page: its state, and the preview once the folder
 *  holds a page (the forward lease to reach it, its address on the
 *  server's loopback, how long the hold lives unless renewed). */
export const PageHold = Schema.Struct({
  holdId: Schema.String,
  state: PageState,
  preview: Schema.NullOr(
    Schema.Struct({
      lease: Schema.String.pipe(
        Schema.filter(isForwardLease, { message: () => 'Not a forward lease' })
      ),
      url: Schema.String,
      ttlMs: Schema.Number
    })
  )
})
export type PageHold = typeof PageHold.Type

/** One variant of a page: its id, its label, and its own page key. */
export const PageVariant = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  key: Schema.String
})
export type PageVariant = typeof PageVariant.Type

/** A page's variants, in the order its command gave them, and the one the
 *  page itself shows when none is chosen (null when it does not say). */
export const PageVariants = Schema.Struct({
  variants: Schema.Array(PageVariant),
  current: Schema.NullOr(Schema.String)
})
export type PageVariants = typeof PageVariants.Type

/** A page the server will not serve: an unknown key, a preview that cannot start. */
export class PageRefused extends Schema.TaggedError<PageRefused>()('PageRefused', {
  message: Schema.String
}) {}

// ---------------------------------------------------------------------------
// Commands and queries.
// ---------------------------------------------------------------------------

/** `clave addon add`: the file's text, and the path it was read from. */
export const AddAddon = Command.define('AddAddon', {
  payload: Schema.Struct({ content: Schema.String, source: Schema.String }),
  success: AddonAdded,
  failure: AddonRefused
})

export const ListAddons = Query.define('ListAddons', {
  payload: Schema.Struct({}),
  success: Schema.Struct({ addons: Schema.Array(AddonSummary) })
})

export const RemoveAddon = Command.define('RemoveAddon', {
  payload: Schema.Struct({ id: Schema.String }),
  success: Schema.Struct({ removed: Schema.Boolean })
})

/** Hold (or renew a hold of) a page: built on its first open, its preview
 *  started once its folder holds a page. */
export const HoldPage = Command.define('HoldPage', {
  payload: Schema.Struct({ key: Schema.String, holdId: Schema.optional(Schema.String) }),
  success: PageHold,
  failure: Schema.Union(PageRefused, CapabilityUnavailable)
})

export const ReleasePage = Command.define('ReleasePage', {
  payload: Schema.Struct({ key: Schema.String, holdId: Schema.String }),
  success: Schema.Void,
  failure: CapabilityUnavailable
})

/** Build the page again now (the view's reload button). */
export const RebuildPage = Command.define('RebuildPage', {
  payload: Schema.Struct({ key: Schema.String }),
  success: PageState,
  failure: Schema.Union(PageRefused, CapabilityUnavailable)
})

export const GetPageState = Query.define('GetPageState', {
  payload: Schema.Struct({ key: Schema.String }),
  success: PageState,
  failure: Schema.Union(PageRefused, CapabilityUnavailable)
})

/** The variants of a page, its `variants` command run now: nothing is kept
 *  between two asks, and nothing is built. */
export const ListPageVariants = Query.define('ListPageVariants', {
  payload: Schema.Struct({ key: Schema.String }),
  success: PageVariants,
  failure: Schema.Union(PageRefused, CapabilityUnavailable)
})

// ---------------------------------------------------------------------------
// Events: members of the server's one event union (`../events.ts`).
// ---------------------------------------------------------------------------

/** A page's build moved, or its folder changed (`updated`): a window that
 *  does not show the page puts a dot on its button. */
export const PageChanged = Schema.TaggedStruct('page.changed', {
  key: Schema.String,
  state: PageState,
  updated: Schema.Boolean
})
export type PageChanged = typeof PageChanged.Type

export type AddonsEvent = PageChanged
