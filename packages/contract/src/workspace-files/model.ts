/**
 * The workspace files domain: the `.clave` files Clave reads, writes, watches
 * and trusts (wave 3, lane A, PRDCT-3291). A `.clave` file describes a group
 * of sessions and terminals; it can act the moment it is opened (run a
 * command, auto-submit a prompt, start an agent with its permissions off),
 * so a file nobody trusted is REVIEWED before its elevated fields reach a
 * window: the server publishes `workspace_files.review_needed` and holds the
 * read until `AnswerWorkspaceFileReview` arrives, or the review times out
 * and reads as Cancel. The dialog itself is the client's (the Electron
 * shell's); the server only knows what it would disclose.
 *
 * Mirrors the preload's `.clave` methods as of this change
 * (`src/preload/index.ts`), and is place 3 of the six-place mirror rule in
 * the app's CLAUDE.md: the shape here, the parser and the writer in
 * `@clave/server/workspace-files`, the trust boundary beside them.
 */
import { Command, Query } from '@structure-ai/cqrs'
import { Schema } from 'effect'

// ---------------------------------------------------------------------------
// The file shape, resolved: every path absolute, the logo a data URL.
// ---------------------------------------------------------------------------

export const ClaveSession = Schema.Struct({
  cwd: Schema.String,
  name: Schema.String,
  claudeMode: Schema.Boolean,
  antigravityMode: Schema.Boolean,
  codexMode: Schema.Boolean,
  piMode: Schema.optional(Schema.Boolean),
  opencodeMode: Schema.optional(Schema.Boolean),
  vibeMode: Schema.optional(Schema.Boolean),
  claudeAgentsMode: Schema.optional(Schema.Boolean),
  dangerousMode: Schema.Boolean,
  /** Auto-submitted to the agent on launch: elevated. */
  prompt: Schema.optional(Schema.String),
  rootSession: Schema.optional(Schema.Boolean),
  /** The account by label, or `any` (ADR 0002): routes the session, drives nothing. */
  account: Schema.optional(Schema.String),
  /** The prompt the session is launched with when an add-on wraps it
   *  (PRDCT-6246): the add-on's `before`, the session's own `prompt`, its
   *  `after`. Set by the server's read on the root session alone, never
   *  written back to a file: the file keeps its own `prompt`. */
  launchPrompt: Schema.optional(Schema.String)
})
export type ClaveSession = typeof ClaveSession.Type

export const ClaveTerminal = Schema.Struct({
  command: Schema.String,
  /** `auto` runs the command on launch without a keypress: elevated. */
  commandMode: Schema.Literal('prefill', 'auto'),
  color: Schema.String,
  icon: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
  autoLaunchLocalhost: Schema.optional(Schema.Boolean),
  persistent: Schema.optional(Schema.Boolean),
  serverUrl: Schema.optional(Schema.String),
  /** Bind this terminal's `serverUrl` as the group's web view at launch: elevated. */
  groupView: Schema.optional(Schema.Boolean)
})
export type ClaveTerminal = typeof ClaveTerminal.Type

/** A terminal as a window hands it to the writer: its `cwd` may be null
 *  (a terminal with no folder of its own), which the writer drops. */
export const ClaveTerminalWrite = Schema.Struct({
  ...ClaveTerminal.fields,
  cwd: Schema.optional(Schema.NullOr(Schema.String))
})
export type ClaveTerminalWrite = typeof ClaveTerminalWrite.Type

/** A routine's launch parameters as the file writes them (ADR 0004): every
 *  one optional, a missing one the workspace's launch default, an invalid
 *  one a failed run. Mirrors `RoutineLaunch` of `../routines.ts` in the
 *  file's own vocabulary. */
export const ClaveRoutineLaunch = Schema.Struct({
  agent: Schema.optional(Schema.String),
  form: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  thinking: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  profile: Schema.optional(Schema.String),
  account: Schema.optional(Schema.String),
  dangerousMode: Schema.optional(Schema.Boolean),
  permissionMode: Schema.optional(Schema.String)
})

/** The deck a routine's report is written into: the template folder and
 *  the data's schema, resolved against the file's root like `cwd`, and the
 *  panel's size. */
export const ClaveRoutineReport = Schema.Struct({
  template: Schema.String,
  schema: Schema.optional(Schema.String),
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
  /** Every run's deck pushed to the workspace's Slideless as a new version of
   *  one deck per routine, by the server that runs it (PRDCT-4149). */
  publish: Schema.optional(Schema.Boolean)
})

/** A page of a group (PRDCT-6246, `docs/addons.md`): a folder holding an
 *  `index.html`, served by the server like an artefact and shown over the
 *  whole pane from a button on the group. Either `build` (a shell command
 *  that writes the folder, run on the first open and on every change of
 *  what it `watch`es) or `folder` (a folder served as it is). Declared by a
 *  `.clave` group itself (`source` absent) or brought by an add-on (`source`
 *  `addon:<id>`, never written to a file). `key` names the page on its
 *  server, set by the read: what a window holds and rebuilds. Elevated: a
 *  build runs a command, and a page renders inside Clave. */
export const ClavePage = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  icon: Schema.optional(Schema.String),
  color: Schema.optional(Schema.String),
  /** A shell command, as written: `{{page_dir}}` is the page's output folder. */
  build: Schema.optional(Schema.String),
  /** Absolute once read. */
  folder: Schema.optional(Schema.String),
  /** Absolute once read: files or folders whose change rebuilds the page. */
  watch: Schema.optional(Schema.Array(Schema.String)),
  key: Schema.optional(Schema.String),
  source: Schema.optional(Schema.String),
  /** Set by the read for an add-on's page declared `placement: "toolbar"`
   *  (PRDCT-6340): it shows on the toolbar of the workspace the add-on names
   *  (`AppliedAddon.workspace`). Never written to a file: a `.clave` group's
   *  own page has none (the group's `toolbar` flag is its placement). */
  placement: Schema.optional(Schema.Literal('toolbar')),
  /** Set by the read for an add-on's page that offers variants (PRDCT-6489):
   *  the window draws an arrow beside its button. The command itself stays
   *  on the server: it is never sent to a window, never written to a file. */
  variants: Schema.optional(Schema.Boolean)
})
export type ClavePage = typeof ClavePage.Type

/** An add-on that applies to a group (PRDCT-6246): its id, the slug its
 *  `match` read, and the folder holding the matched file. Read only. */
export const AppliedAddon = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  recordPath: Schema.String,
  /** The key of the workspace that IS the matched project (PRDCT-6340): the
   *  add-on file's `workspace` with the slug put in (`tasks.acme`). The
   *  toolbar of that workspace shows the add-on's toolbar pages. */
  workspace: Schema.optional(Schema.String)
})
export type AppliedAddon = typeof AppliedAddon.Type

/** A routine (ADR 0004): a prompt the server runs on a cron schedule in a
 *  hidden session. Elevated as a whole: it acts with nobody at the keyboard,
 *  so `trust.ts` discloses it and drops it from an untrusted file. */
export const ClaveRoutine = Schema.Struct({
  name: Schema.String,
  schedule: Schema.String,
  /** The job, the raw template: `{{param}}` and the `@`-tokens substituted at run time. */
  prompt: Schema.String,
  params: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.String })),
  skill: Schema.optional(Schema.String),
  /** Absolute once read; absent means the group's. */
  cwd: Schema.optional(Schema.String),
  ...ClaveRoutineLaunch.fields,
  icon: Schema.optional(Schema.String),
  color: Schema.optional(Schema.String),
  catchUp: Schema.optional(Schema.Boolean),
  timeoutMinutes: Schema.optional(Schema.Number),
  scope: Schema.optional(Schema.String),
  /** Where the routine runs (PRDCT-4241): a Clave server by its own name or
   *  its id (every other server lists it and never runs it), or `every`,
   *  once on every machine that reads the file. Required: a routine that
   *  says neither is listed as unable to run and never runs anywhere. */
  runsOn: Schema.optional(Schema.String),
  /** The field `runsOn` replaced (PRDCT-4149 wrote `server`). Read so the
   *  scheduler can refuse it by name; never written. */
  server: Schema.optional(Schema.String),
  report: Schema.optional(ClaveRoutineReport)
})
export type ClaveRoutine = typeof ClaveRoutine.Type

/** A routine as a window hands it to the writer: the same shape, its `cwd` nullable. */
export const ClaveRoutineWrite = Schema.Struct({
  ...ClaveRoutine.fields,
  cwd: Schema.optional(Schema.NullOr(Schema.String))
})
export type ClaveRoutineWrite = typeof ClaveRoutineWrite.Type

const groupFields = {
  name: Schema.String,
  cwd: Schema.String,
  color: Schema.NullOr(Schema.String),
  toolbar: Schema.optional(Schema.Boolean),
  category: Schema.optional(Schema.String),
  logo: Schema.optional(Schema.String),
  /** The group's default prompt, auto-submitted by its `+`: elevated. */
  prompt: Schema.optional(Schema.String),
  /** The group's web view when no terminal serves it: elevated. */
  view: Schema.optional(Schema.String),
  sessions: Schema.Array(ClaveSession),
  terminals: Schema.Array(ClaveTerminal),
  /** The group's routines (ADR 0004): elevated as a whole. */
  routines: Schema.optional(Schema.Array(ClaveRoutine)),
  /** The group's pages (PRDCT-6246): its own, then those of the add-ons
   *  that apply to it, merged by id. Elevated. */
  pages: Schema.optional(Schema.Array(ClavePage)),
  /** The add-ons that apply to the group (PRDCT-6246). Read only. */
  addons: Schema.optional(Schema.Array(AppliedAddon))
}

export const ClaveGroup = Schema.Struct(groupFields)
export type ClaveGroup = typeof ClaveGroup.Type

/** What a read answers: one group (`single`) or a list of them (`multi`). */
export const ClaveFileReadResult = Schema.Union(
  Schema.Struct({ type: Schema.Literal('single'), ...groupFields }),
  Schema.Struct({ type: Schema.Literal('multi'), groups: Schema.Array(ClaveGroup) })
)
export type ClaveFileReadResult = typeof ClaveFileReadResult.Type

// ---------------------------------------------------------------------------
// The write shape: what a window hands the writer, paths absolute, which the
// writer makes relative to the file's root.
// ---------------------------------------------------------------------------

const writeGroupFields = {
  name: Schema.String,
  cwd: Schema.NullOr(Schema.String),
  color: Schema.NullOr(Schema.String),
  toolbar: Schema.optional(Schema.Boolean),
  category: Schema.optional(Schema.String),
  logo: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  view: Schema.optional(Schema.String),
  sessions: Schema.Array(ClaveSession),
  terminals: Schema.Array(ClaveTerminalWrite),
  routines: Schema.optional(Schema.Array(ClaveRoutineWrite)),
  /** The group's own pages; one carrying a `source` (an add-on's) is never written. */
  pages: Schema.optional(Schema.Array(ClavePage))
}
export const ClaveFileWriteGroup = Schema.Struct(writeGroupFields)
export type ClaveFileWriteGroup = typeof ClaveFileWriteGroup.Type

export const ClaveFileWriteData = Schema.Struct({
  name: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.NullOr(Schema.String)),
  color: Schema.optional(Schema.NullOr(Schema.String)),
  toolbar: Schema.optional(Schema.Boolean),
  category: Schema.optional(Schema.String),
  logo: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  view: Schema.optional(Schema.String),
  sessions: Schema.optional(Schema.Array(ClaveSession)),
  terminals: Schema.optional(Schema.Array(ClaveTerminalWrite)),
  routines: Schema.optional(Schema.Array(ClaveRoutineWrite)),
  pages: Schema.optional(Schema.Array(ClavePage)),
  /** Present for a multi-group file; the single-group fields are ignored then. */
  groups: Schema.optional(Schema.Array(ClaveFileWriteGroup))
})
export type ClaveFileWriteData = typeof ClaveFileWriteData.Type

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

/** A `.clave` found in a folder: `workspace.clave` resolves against its own
 *  directory (`rootDir` null), one under `.clave/workspaces/` against the folder. */
export const DiscoveredFile = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  rootDir: Schema.NullOr(Schema.String)
})
export type DiscoveredFile = typeof DiscoveredFile.Type

/** A `.clave` found by the recursive walk: `rootDir` is the project folder. */
export const DiscoveredProjectFile = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  rootDir: Schema.String
})
export type DiscoveredProjectFile = typeof DiscoveredProjectFile.Type

export const AutoDiscoverConfig = Schema.Struct({
  enabled: Schema.Boolean,
  patterns: Schema.optional(Schema.Array(Schema.String)),
  exclude: Schema.optional(Schema.Array(Schema.String)),
  maxDepth: Schema.optional(Schema.Number)
})
export type AutoDiscoverConfig = typeof AutoDiscoverConfig.Type

// ---------------------------------------------------------------------------
// The review
// ---------------------------------------------------------------------------

/** The dialog's three buttons, in the order the shell shows them. */
export const ReviewResponse = Schema.Literal(0, 1, 2)
export type ReviewResponse = typeof ReviewResponse.Type
export const REVIEW_OPEN_SAFELY = 0
export const REVIEW_TRUST_AND_RUN = 1
export const REVIEW_CANCEL = 2

/** What the person answered: a button, and whether the folder checkbox was ticked. */
export const ReviewAnswer = Schema.Struct({
  response: ReviewResponse,
  checkboxChecked: Schema.Boolean
})
export type ReviewAnswer = typeof ReviewAnswer.Type

/** No review carries that id: answered already, timed out, or never asked. */
export class ReviewNotFound extends Schema.TaggedError<ReviewNotFound>()('ReviewNotFound', {
  reviewId: Schema.String
}) {}

// ---------------------------------------------------------------------------
// Commands and queries
// ---------------------------------------------------------------------------

/** `clave:read-file`. A command, not a query: a read may trust content and
 *  ask for a review. `requestId` is the caller's own mark, carried on the
 *  review event so the client that asked knows the review is its own. The
 *  answer is null when the file cannot be read or the review was cancelled. */
export const ReadWorkspaceFile = Command.define('ReadWorkspaceFile', {
  payload: Schema.Struct({
    path: Schema.String,
    rootDir: Schema.optional(Schema.String),
    requestId: Schema.optional(Schema.String)
  }),
  success: Schema.NullOr(ClaveFileReadResult)
})

/** `clave:write-file`: the file written with relative paths, its content trusted as authored. */
export const WriteWorkspaceFile = Command.define('WriteWorkspaceFile', {
  payload: Schema.Struct({
    path: Schema.String,
    data: ClaveFileWriteData,
    rootDir: Schema.optional(Schema.String)
  }),
  success: Schema.Void
})

/** Who holds a watch: a window names itself, so two windows on one file are
 *  two holders and one window's release does not close the other's watcher.
 *  A window reaching the SAME server instance over two roads (IPC and the
 *  in-process server) names each road apart, so a watch handed from one road
 *  to the other is never released on the road that took it over. */
const Holder = Schema.optional(Schema.String)

/** `clave:watch-file`: changes on disk reach every client as `workspace_files.changed`. */
export const WatchWorkspaceFile = Command.define('WatchWorkspaceFile', {
  payload: Schema.Struct({ path: Schema.String, holder: Holder }),
  success: Schema.Void
})

/** `clave:unwatch-file`: the holder's watch released; the watcher closes with its last holder. */
export const UnwatchWorkspaceFile = Command.define('UnwatchWorkspaceFile', {
  payload: Schema.Struct({ path: Schema.String, holder: Holder }),
  success: Schema.Void
})

/** A watched file's revision as its server sees it now (PRDCT-5399): the
 *  hash of its bytes, `missing` when the file is gone, null when the server
 *  cannot tell (a path nobody watches, a file it cannot read whole). A
 *  window back from a dropped connection compares it with the last it
 *  heard and reads again only a file that changed meanwhile. */
export const WorkspaceFileRevision = Query.define('WorkspaceFileRevision', {
  payload: Schema.Struct({ path: Schema.String }),
  success: Schema.NullOr(Schema.String)
})

/** `clave:file-exists` */
export const WorkspaceFileExists = Query.define('WorkspaceFileExists', {
  payload: Schema.Struct({ path: Schema.String }),
  success: Schema.Boolean
})

/** `clave:discover-files`: `workspace.clave` and `.clave/workspaces/*.clave` in one folder. */
export const DiscoverWorkspaceFiles = Query.define('DiscoverWorkspaceFiles', {
  payload: Schema.Struct({ folder: Schema.String }),
  success: Schema.Array(DiscoveredFile)
})

/** A list on a GET, carried as one JSON-encoded parameter: repeated keys
 *  would lose an empty list (no key at all) and read one value as a string,
 *  and an empty `exclude` means "exclude nothing", not the defaults. */
const StringList = Schema.parseJson(Schema.Array(Schema.String))

/** `clave:discover-files-recursive`: every project workspace file under a
 *  root, the root's own file included when it has one (the renderer skips
 *  the profile file it already holds). */
export const DiscoverWorkspaceFilesRecursive = Query.define('DiscoverWorkspaceFilesRecursive', {
  payload: Schema.Struct({
    rootDir: Schema.String,
    patterns: Schema.optional(StringList),
    exclude: Schema.optional(StringList),
    maxDepth: Schema.optional(Schema.NumberFromString),
    workspaceId: Schema.optional(Schema.String)
  }),
  success: Schema.Array(DiscoveredProjectFile)
})

/** `clave:read-auto-discover`: the `autoDiscover` key of a file, or null. */
export const ReadAutoDiscoverConfig = Query.define('ReadAutoDiscoverConfig', {
  payload: Schema.Struct({ path: Schema.String }),
  success: Schema.NullOr(AutoDiscoverConfig)
})

/** `clave:read-image`: an image on the server's disk as a data URL, or null. */
export const ReadWorkspaceImage = Query.define('ReadWorkspaceImage', {
  payload: Schema.Struct({ path: Schema.String }),
  success: Schema.NullOr(Schema.String)
})

/** `clave:trust-root`: every `.clave` under the folder skips the review. */
export const TrustWorkspaceRoot = Command.define('TrustWorkspaceRoot', {
  payload: Schema.Struct({ root: Schema.String }),
  success: Schema.Void
})

/** `clave:untrust-root` */
export const UntrustWorkspaceRoot = Command.define('UntrustWorkspaceRoot', {
  payload: Schema.Struct({ root: Schema.String }),
  success: Schema.Void
})

/** `clave:list-trusted-roots` */
export const ListTrustedRoots = Query.define('ListTrustedRoots', {
  payload: Schema.Struct({}),
  success: Schema.Array(Schema.String)
})

/** The client's word on a review the server asked for. */
export const AnswerWorkspaceFileReview = Command.define('AnswerWorkspaceFileReview', {
  payload: Schema.Struct({ reviewId: Schema.String, ...ReviewAnswer.fields }),
  success: Schema.Void,
  failure: ReviewNotFound
})

// ---------------------------------------------------------------------------
// Events: members of the server's one event union (`../events.ts`).
// ---------------------------------------------------------------------------

/** `clave:file-changed`: a watched file changed on disk (not by the server's own write).
 *  `revision` is the file's as the watcher settled on it (PRDCT-5399), absent
 *  when it could not tell, and from a server older than the field. */
export const WorkspaceFileChanged = Schema.TaggedStruct('workspace_files.changed', {
  path: Schema.String,
  revision: Schema.optional(Schema.String)
})

/** A read met an elevated file nobody trusted: what the dialog must disclose,
 *  and the id the answer names. `requestId` is the reader's own mark, null
 *  when the reader gave none. */
export const WorkspaceFileReviewNeeded = Schema.TaggedStruct('workspace_files.review_needed', {
  reviewId: Schema.String,
  requestId: Schema.NullOr(Schema.String),
  path: Schema.String,
  /** The folder the checkbox would trust: the root dir given, else the file's own. */
  folder: Schema.String,
  autoCommands: Schema.Array(Schema.String),
  prompts: Schema.Array(Schema.String),
  dangerous: Schema.Boolean,
  /** The routines the file would schedule (ADR 0004), by name; absent on an older server. */
  routines: Schema.optional(Schema.Array(Schema.String)),
  /** The pages the file would show inside Clave (PRDCT-6246); absent on an older server. */
  pages: Schema.optional(Schema.Array(Schema.String))
})

export const WorkspaceFilesEvent = Schema.Union(WorkspaceFileChanged, WorkspaceFileReviewNeeded)
export type WorkspaceFilesEvent = typeof WorkspaceFilesEvent.Type
