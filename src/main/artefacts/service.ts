/**
 * A session's artefact, owned by the server the session runs on (PRDCT-4472).
 *
 * The server keeps the link between a session and its HTML artefact (a
 * folder holding a page, or one `.html` file) in its data folder, runs the
 * Slideless preview beside the files with its own copy of the command line,
 * and saves a version at each finished turn of the session, with no window
 * anywhere. A window that shows the page HOLDS the preview: the first hold
 * starts it and registers its port with the forwarder, so the window reaches
 * it over the server's one port (`ForwardRegistry`); a hold lives ninety
 * seconds unless renewed, and a preview nobody has held for a minute is
 * stopped and its lease given back. A preview that dies under its holders is said to
 * them (`artefact.preview_exited`): they hold again and a new one starts.
 *
 * A session keeps several artefacts (PRDCT-5022), the one opened last in
 * front: each has its own preview, holds and versions, and a call that names
 * no `target` acts on the front one.
 *
 * A link is never dropped because the server does not know its session.
 * "Not known" is not "closed": a terminal tab that runs in tmux is found by
 * its id only once a window has taken it back, long after this service
 * starts, so a link dropped then would be lost at every restart. A window
 * shows an artefact only for a session it lists, so a link whose tab is
 * gone is shown nowhere; what bounds the document is `MAX_LINKS` in
 * `links.ts`. Over that bound the links of sessions this server does not
 * know go first, oldest first, and a known session's link goes only when
 * every link left is a known session's, so tabs closed for good never push
 * out the page of a tab that still runs.
 *
 * The same copy of Slideless lists the machine's Slideless accounts and
 * signs them in (PRDCT-4266, `slideless-accounts.ts`, `slideless-sign-in.ts`)
 * and makes the links of an artefact (`artefact-share.ts`), each call one
 * run of it (`slideless-run.ts`); the machine's « New links go to » and the
 * decks of its artefacts are two more documents of the data folder
 * (`slideless-settings.json`, `artefact-decks.json`).
 *
 * Built by both entries, in-process by main and standalone by
 * `server-entry.ts`, over the entry's data folder. Imports no Electron,
 * directly or through anything it imports (`service-graph.test.ts`).
 */
import { spawn as spawnChild, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { ForwardRegistry } from '@clave/server/forward-registry'
import type {
  Artefact,
  ArtefactEvent,
  ArtefactPreview,
  ArtefactVersion,
  ArtefactVersions,
  SlidelessState
} from '@clave/contract/artefacts'
import type { AgentState } from '@clave/contract/sessions'
import type { ArtefactsService } from '@clave/server'
import { finishesTurn } from '../../shared/turn-state'
import { ArtefactDecks, DECKS_FILE, fileDecksStorage } from './artefact-decks'
import { createArtefactShare } from './artefact-share'
import { fileLinksStorage, type ArtefactLinks } from './links'
import { nameOfPage, ownTitleOf, type PageName } from './page-name'
import {
  createPreviewHolds,
  HOLD_TTL_MS,
  LINGER_MS,
  SWEEP_MS,
  type PreviewHolds,
  type PreviewHoldsDeps
} from './preview-holds'
import { PreviewServers } from './preview-servers'
import { previewHostPath, writePreviewHost } from './preview-host'
import { ArtefactRefusal } from './refusal'
import { createSlidelessAccounts } from './slideless-accounts'
import {
  DEFAULT_REGISTRY,
  describeState,
  installSlideless,
  resolveCli,
  supportsAccounts,
  type ResolvedCli
} from './slideless-cli'
import { runSlideless, startSlideless, type SlidelessRunDeps } from './slideless-run'
import { SETTINGS_FILE, SlidelessSettings } from './slideless-settings'
import { createSlidelessSignIns } from './slideless-sign-in'

/** The holds' times (`preview-holds.ts`), as this module has always exported them. */
export { HOLD_TTL_MS, LINGER_MS, SWEEP_MS }
/** How long a one-shot `slideless snapshot` may run. */
export const SNAPSHOT_COMMAND_TIMEOUT_MS = 60_000
/** A registry to install from instead of npm's (the end-to-end specs' fixture). */
export const REGISTRY_ENV = 'CLAVE_TEST_SLIDELESS_REGISTRY'

export const NO_SUCH_SESSION = 'No such session on this server.'
export const NOT_AN_ARTEFACT = 'An artefact is a folder holding an HTML page, or one .html file.'
export const NOT_ABSOLUTE = 'An artefact is an absolute path.'
export const NO_ARTEFACT_OPEN = 'This session has no artefact open.'
export const NO_PAGE = 'The folder holds no HTML page: write its index.html first'
export const SEVERAL_PAGES =
  'The folder holds several HTML pages and no index.html: name one index.html'

/** The implementation's "no" (`refusal.ts`), as this module has always exported it. */
export { ArtefactRefusal }

export interface ArtefactDeps {
  /** `slideless/cli`, `slideless/versions` and `slideless/preview-host.mjs` live under it. */
  readonly dataDir: string
  /** The Node that runs the command line (the app's binary as Node, or the one named). */
  readonly execPath: string
  /** Read for `CLAVE_SLIDELESS_CLI` and `CLAVE_TEST_SLIDELESS_REGISTRY`. */
  readonly env: NodeJS.ProcessEnv
  readonly links: ArtefactLinks
  readonly forwards: ForwardRegistry
  readonly sessions: {
    /** A live session or a saved record of this server. */
    readonly knows: (sessionId: string) => boolean
    readonly onState: (listener: (sessionId: string, state: AgentState) => void) => () => void
  }
  /** Names a page that carries no `<title>` from the text a reader sees on it (PRDCT-6516: the
   *  « Page names » helper), or answers null. Absent: such a page keeps its folder's name. */
  readonly nameWith?: (text: string, sessionId: string) => Promise<string | null>
  /** Install Slideless in the background when it is missing, and once a run when Clave's own copy
   *  is older than the accounts' floor (off under test mode with no fixture registry). */
  readonly autoInstall: boolean
  readonly spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess
  readonly fetch?: typeof globalThis.fetch
  readonly now?: () => number
  readonly log?: (message: string) => void
  /** The machine's « New links go to » (PRDCT-4266): `slideless-settings.json` in the data folder when absent. */
  readonly slidelessSettings?: SlidelessSettings
  /** The decks of the artefacts and their links (PRDCT-4266): `artefact-decks.json` in the data folder when absent. */
  readonly decks?: ArtefactDecks
}

export interface ArtefactServiceHandle extends ArtefactsService {
  start(): void
  stop(): Promise<void>
  /** Drop the holds past their time; run every `SWEEP_MS` once started. */
  sweep(): void
  /** Another set of holds over the same previews (PRDCT-6246: a group's
   *  pages): the same servers, forwarder, times and sweep, its own owners. */
  previewHolds(options: Pick<PreviewHoldsDeps, 'awaited' | 'onExited'>): PreviewHolds
  /** Throws the refusal with the sentence why while Slideless is not ready. */
  requireSlideless(): void
}

/** The folder or file a path names, with its entry page, or the sentence why not. */
function resolveArtefact(path: string): { target: string; page: string; name: PageName } {
  if (!isAbsolute(path)) throw new ArtefactRefusal(NOT_ABSOLUTE)
  const target = resolve(path)
  if (!existsSync(target)) throw new ArtefactRefusal(`No such file or folder: ${target}`)
  const info = statSync(target)
  if (info.isFile()) {
    if (!/\.html?$/i.test(target)) throw new ArtefactRefusal(NOT_AN_ARTEFACT)
    return { target, page: target, name: nameOfPage(target, target) }
  }
  if (!info.isDirectory()) throw new ArtefactRefusal(NOT_AN_ARTEFACT)
  const page = entryOf(target)
  return { target, page, name: nameOfPage(target, page) }
}

/** A folder's entry page: index.html, else index.htm, else its one .html file. */
function entryOf(root: string): string {
  for (const name of ['index.html', 'index.htm'])
    if (existsSync(join(root, name)) && statSync(join(root, name)).isFile()) return join(root, name)
  const pages = readdirSync(root).filter(
    (name) => /\.html?$/i.test(name) && statSync(join(root, name)).isFile()
  )
  if (pages.length === 1) return join(root, pages[0]!)
  throw new ArtefactRefusal(pages.length === 0 ? NO_PAGE : SEVERAL_PAGES)
}

/** The sentence a hold or a version is refused with while Slideless is not ready. */
function notReady(state: SlidelessState): string | null {
  switch (state.phase) {
    case 'ready':
      return null
    case 'installing':
      return 'Slideless is being installed on this server.'
    case 'missing':
      return 'Slideless is not installed on this server.'
    case 'error':
      return `Slideless could not be installed on this server: ${state.error ?? 'unknown error'}`
  }
}

export function createArtefactService(deps: ArtefactDeps): ArtefactServiceHandle {
  const spawn = deps.spawn ?? spawnChild
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((message: string): void => console.warn(message))
  const cliDir = join(deps.dataDir, 'slideless', 'cli')
  const store = join(deps.dataDir, 'slideless', 'versions')
  const hostPath = previewHostPath(deps.dataDir)

  const listeners = new Set<(event: ArtefactEvent) => void>()
  const tell = (event: ArtefactEvent): void => {
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch (error) {
        log(`[artefacts] a listener failed: ${String(error)}`)
      }
    }
  }

  // ── Slideless, this server's own copy ──
  let installing: Promise<SlidelessState> | null = null
  let lastError: string | null = null
  /** This run already installed the registry's latest, by itself or asked:
   *  the update below the accounts' floor is not tried again, so a registry
   *  still behind never loops. */
  let latestTried = false
  const state = (): SlidelessState =>
    describeState(resolveCli(cliDir, deps.env), installing !== null, lastError)

  const install = (): Promise<SlidelessState> => {
    if (installing) return installing
    latestTried = true
    lastError = null
    installing = installSlideless(cliDir, {
      fetch: fetchImpl,
      registry: deps.env[REGISTRY_ENV]?.trim() || DEFAULT_REGISTRY
    })
      .then(() => {
        lastError = null
      })
      .catch((error: unknown) => {
        lastError = error instanceof Error ? error.message : String(error)
        log(`[artefacts] Slideless could not be installed: ${lastError}`)
      })
      .then(() => {
        installing = null
        const next = state()
        tell({ _tag: 'slideless.state_changed', state: next })
        return next
      })
    tell({ _tag: 'slideless.state_changed', state: state() })
    return installing
  }
  /** Installs Slideless in the background when it is missing; and, once a
   *  run, when Clave's own copy (never the override) is older than the
   *  release the accounts and the links need (PRDCT-4266): the registry's
   *  latest, installed as « Install latest » does, its integrity checked,
   *  unless this run installed the latest already. The previews running on
   *  the old copy keep running meanwhile. */
  const installWhenNeeded = (): void => {
    if (!deps.autoInstall) return
    const now = state()
    if (now.phase === 'missing') {
      void install()
      return
    }
    if (
      now.phase !== 'ready' ||
      now.override === true ||
      now.version === null ||
      supportsAccounts(now.version) ||
      latestTried
    )
      return
    void install()
  }

  // ── The previews and their holds ──
  let hostWritten = false
  const servers = new PreviewServers({
    spawn,
    fetch: fetchImpl,
    execPath: deps.execPath,
    hostPath,
    store,
    env: deps.env,
    resolveCli: () => resolveCli(cliDir, deps.env),
    log,
    // A preview that died under its holders: they are told, and hold again.
    onExit: (target) => {
      for (const set of holdSets) set.exited(target)
    }
  })
  /** Each session's last state, for the turn that ends and the tab that ended. */
  const previousState = new Map<string, AgentState>()
  const beforeServe = (): void => {
    if (!hostWritten) {
      writePreviewHost(deps.dataDir)
      hostWritten = true
    }
  }

  /** Whether a session that still runs shows this target: a preview is kept
   *  waiting only for a person who may come back to such a tab. A tab that
   *  ended, a tab closed for good or a link that moved on keeps none. */
  const awaited = (target: string): boolean =>
    Object.entries(deps.links.all()).some(
      ([sessionId, links]) =>
        links.some((link) => link.target === target) &&
        previousState.get(sessionId) !== 'ended' &&
        deps.sessions.knows(sessionId)
    )

  /** The artefacts' holds, by session: a target that lost its last hold is
   *  kept a minute when a running session shows it (the sweep stops it
   *  then), stopped at once otherwise; a preview that died under its holders
   *  is said to their sessions, which hold again. */
  const holds = createPreviewHolds({
    servers,
    forwards: deps.forwards,
    now,
    beforeServe,
    awaited,
    onExited: (_target, sessions) => {
      for (const sessionId of sessions) tell({ _tag: 'artefact.preview_exited', sessionId })
    }
  })
  /** Every set of holds over these previews: the artefacts' first. */
  const holdSets: PreviewHolds[] = [holds]
  const noteIfUnheld = (target: string): void => holds.noteIfUnheld(target)
  const dropSessionHolds = (sessionId: string): void => holds.dropOwner(sessionId)
  /** The holds a session has on one of its artefacts. */
  const dropTargetHolds = (sessionId: string, target: string): void =>
    holds.dropOwner(sessionId, target)

  const sweep = (): void => {
    for (const set of holdSets) set.sweep()
  }

  // ── The versions ──
  const chains = new Map<string, Promise<unknown>>()
  /** One version of a target at a time: a turn's save never races the next. */
  const serially = <A>(target: string, run: () => Promise<A>): Promise<A> => {
    const previous = chains.get(target) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(run)
    const settled = next.catch(() => undefined)
    chains.set(target, settled)
    void settled.then(() => {
      if (chains.get(target) === settled) chains.delete(target)
    })
    return next
  }

  /** `slideless snapshot <target> --store <store> --json`, once, for a target no preview runs. */
  const snapshotCommand = (cliPath: string, target: string): Promise<ArtefactVersion> =>
    new Promise((resolveVersion, reject) => {
      const child = spawn(
        deps.execPath,
        [cliPath, 'snapshot', target, '--store', store, '--json'],
        {
          env: { ...deps.env, ELECTRON_RUN_AS_NODE: '1' },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        }
      )
      let out = ''
      let errors = ''
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        reject(new Error('Slideless did not save the version in time'))
      }, SNAPSHOT_COMMAND_TIMEOUT_MS)
      child.stdout?.on('data', (chunk: Buffer) => {
        out = (out + chunk.toString('utf8')).slice(-64_000)
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        errors = (errors + chunk.toString('utf8')).slice(-4000)
      })
      child.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.once('close', (code) => {
        clearTimeout(timer)
        const line = out
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l.startsWith('{'))
          .pop()
        try {
          const answer = JSON.parse(line ?? '') as { version?: unknown; created?: unknown }
          if (code === 0 && typeof answer.version === 'number' && Number.isFinite(answer.version)) {
            resolveVersion({ version: answer.version, created: answer.created === true })
            return
          }
        } catch {
          // Not an answer: said below with what the command printed.
        }
        reject(
          new Error(
            errors.trim().split('\n').pop() ||
              `Slideless snapshot exited (${code ?? 'signal'}) without a version`
          )
        )
      })
    })

  /** One of the session's artefacts: `target`'s, else its front one. */
  const linkOf = (sessionId: string, target?: string): Artefact | undefined => {
    const link =
      target === undefined ? deps.links.get(sessionId) : deps.links.find(sessionId, target)
    return link && { sessionId, ...link }
  }

  /** The session's artefacts as the windows are told them: oldest first, the front last. */
  const artefactsOf = (sessionId: string): Artefact[] =>
    deps.links.list(sessionId).map((link) => ({ sessionId, ...link }))

  /** This server's own copy when it is ready, else the refusal with the sentence why not. */
  const readyResolved = (): ResolvedCli => {
    const resolved = resolveCli(cliDir, deps.env)
    const why = notReady(describeState(resolved, installing !== null, lastError))
    if (why !== null || !resolved.cli) throw new ArtefactRefusal(why ?? NOT_AN_ARTEFACT)
    return resolved.cli
  }
  const readyCli = (): string => readyResolved().cliPath

  // ── PRDCT-4266: the Slideless accounts of the machine, and the links of an artefact ──
  // Each call is one run of the same copy, under the same Node and environment.
  const command: SlidelessRunDeps = {
    execPath: deps.execPath,
    env: deps.env,
    spawn,
    cli: readyResolved
  }
  const run = (
    args: readonly string[],
    options: Parameters<typeof runSlideless>[2]
  ): ReturnType<typeof runSlideless> => runSlideless(command, args, options)
  const accounts = createSlidelessAccounts({
    cli: readyResolved,
    run,
    settings:
      deps.slidelessSettings ??
      new SlidelessSettings(fileLinksStorage(join(deps.dataDir, SETTINGS_FILE)), log)
  })
  const signIns = createSlidelessSignIns({
    listed: accounts.listed,
    start: (args) => startSlideless(command, args)
  })
  const sharing = createArtefactShare({
    dataDir: deps.dataDir,
    decks: deps.decks ?? new ArtefactDecks(fileDecksStorage(join(deps.dataDir, DECKS_FILE))),
    artefact: (sessionId, target) => {
      const link = linkOf(sessionId, target)
      if (!link) throw new ArtefactRefusal(NO_ARTEFACT_OPEN)
      return link
    },
    cli: readyResolved,
    run,
    listed: accounts.listed,
    now
  })

  const saveVersion = async (sessionId: string, target?: string): Promise<ArtefactVersion> => {
    const link = linkOf(sessionId, target)
    if (!link) throw new ArtefactRefusal(NO_ARTEFACT_OPEN)
    const cliPath = readyCli()
    return serially(link.target, async () =>
      // A running preview saves it itself, so the page in front of a person
      // hears of the new version; with none, the command line runs once.
      servers.targets().includes(link.target)
        ? servers.snapshot(link.target)
        : snapshotCommand(cliPath, link.target)
    )
  }

  // The versions the preview keeps, for the bar's version chip (PRDCT-4494):
  // read from the running preview, the one a window that asks is holding.
  const versions = async (sessionId: string, target?: string): Promise<ArtefactVersions> => {
    const link = linkOf(sessionId, target)
    if (!link) throw new ArtefactRefusal(NO_ARTEFACT_OPEN)
    if (!servers.targets().includes(link.target))
      return { versions: [], error: 'The preview of this artefact is not running.' }
    return servers.versions(link.target)
  }

  // ── A page's name (PRDCT-6516) ──
  /** Another name for one of the session's pages, told to the windows. */
  const rename = (sessionId: string, target: string, title: string): void => {
    if (!deps.links.retitle(sessionId, target, title)) return
    tell({
      _tag: 'artefact.changed',
      sessionId,
      artefact: linkOf(sessionId) ?? null,
      artefacts: artefactsOf(sessionId)
    })
  }
  /** A page with no title of its own: the helper names it from its text, once
   *  per open. The answer is dropped when the page was closed meanwhile, or
   *  named since (its own title read at a turn's end, or opened again). */
  const askName = (sessionId: string, target: string, placed: string, text: string): void => {
    if (!deps.nameWith || text.length === 0) return
    deps
      .nameWith(text, sessionId)
      .then((name) => {
        if (name === null || deps.links.find(sessionId, target)?.title !== placed) return
        rename(sessionId, target, name)
      })
      .catch((error: unknown) =>
        log(`[artefacts] no name for a page of ${sessionId}: ${String(error)}`)
      )
  }

  // ── A version at each finished turn ──
  const onState = (sessionId: string, next: AgentState): void => {
    const previous = previousState.get(sessionId)
    previousState.set(sessionId, next)
    // The tab ended: its previews are not kept waiting for it.
    const own = deps.links.list(sessionId)
    if (next === 'ended') for (const link of own) noteIfUnheld(link.target)
    if (!finishesTurn(previous, next)) return
    // A page the turn rewrote may have changed its title, or gained one.
    for (const link of own) {
      const title = ownTitleOf(link.page)
      if (title !== null) rename(sessionId, link.target, title)
    }
    if (own.length === 0 || state().phase !== 'ready') return
    // A version of each artefact of the session: one the turn left unchanged saves none.
    for (const link of own)
      saveVersion(sessionId, link.target).catch((error: unknown) =>
        log(
          `[artefacts] no version saved at the end of a turn of ${sessionId} (${link.title}): ${error instanceof Error ? error.message : String(error)}`
        )
      )
  }

  let sweeper: ReturnType<typeof setInterval> | null = null
  let stopStates: (() => void) | null = null

  return {
    open: async (sessionId, path, present) => {
      if (!deps.sessions.knows(sessionId)) throw new ArtefactRefusal(NO_SUCH_SESSION)
      const { target, page, name } = resolveArtefact(path)
      // Opened again, a page the helper named keeps that name: the folder's
      // name does not come back for a moment, and the helper is not asked twice.
      const before = deps.links.find(sessionId, target)?.title
      const title = name.own ? name.title : (before ?? name.title)
      // The link replaces the session's previous one, and its holds with it:
      // written first, so the preview of a folder the session no longer
      // shows is stopped at once rather than kept waiting.
      const link = { target, page, title, openedAt: new Date(now()).toISOString() }
      // In front of the session's others, or brought there; over the bounds,
      // the session's oldest, then the links of tabs this server no longer
      // knows, go before the links of a tab that still runs.
      const dropped = deps.links.set(sessionId, link, (id) => deps.sessions.knows(id))
      // A new open starts afresh: this artefact's holds go, the others keep theirs.
      dropTargetHolds(sessionId, target)
      for (const gone of dropped) {
        dropTargetHolds(gone.sessionId, gone.link.target)
        noteIfUnheld(gone.link.target)
      }
      const artefact: Artefact = { sessionId, ...link }
      tell({ _tag: 'artefact.changed', sessionId, artefact, artefacts: artefactsOf(sessionId) })
      // After the change, so the window that presents it already lists it.
      if (present === true) tell({ _tag: 'artefact.present_requested', sessionId })
      installWhenNeeded()
      if (!name.own && title === name.title) askName(sessionId, target, title, name.text)
      return artefact
    },
    close: async (sessionId, target) => {
      // The links go first, so the previews stop with the holds instead of
      // waiting a minute for a tab that shows them no more.
      const removed = deps.links.remove(sessionId, target)
      if (target === undefined) dropSessionHolds(sessionId)
      else dropTargetHolds(sessionId, target)
      if (removed.length === 0) return
      for (const link of removed) noteIfUnheld(link.target)
      tell({
        _tag: 'artefact.changed',
        sessionId,
        artefact: linkOf(sessionId) ?? null,
        artefacts: artefactsOf(sessionId)
      })
    },
    hold: async (sessionId, holdId, target): Promise<ArtefactPreview> => {
      const link = linkOf(sessionId, target)
      if (!link) throw new ArtefactRefusal(NO_ARTEFACT_OPEN)
      readyCli()
      return holds.hold(sessionId, holdId, link.target)
    },
    release: async (sessionId, holdId) => {
      holds.release(sessionId, holdId)
    },
    saveVersion,
    versions,
    // Every link of the document, whether its session is known yet or not:
    // each session's oldest first, its front last.
    list: async () =>
      Object.entries(deps.links.all()).flatMap(([sessionId, links]) =>
        links.map((link) => ({ sessionId, ...link }))
      ),
    slidelessState: async () => state(),
    installSlideless: () => install(),
    slidelessAccounts: () => accounts.list({ check: false }),
    checkSlidelessAccounts: () => accounts.list({ check: true }),
    addSlidelessSite: (url) => accounts.addSite(url),
    setNewLinksSite: (origin) => accounts.setNewLinksSite(origin),
    runSlidelessFix: (origin, kind) => accounts.runFix(origin, kind),
    startSlidelessSignIn: (origin, options) => signIns.start(origin, options),
    answerSlidelessSignIn: (id, code) => signIns.answer(id, code),
    cancelSlidelessSignIn: async (id) => signIns.cancel(id),
    pasteSlidelessKey: (origin, key) => accounts.pasteKey(origin, key),
    artefactDeck: (sessionId, target) => sharing.deck(sessionId, target),
    shareArtefact: (sessionId, target, request) => sharing.share({ ...request, sessionId, target }),
    revokeArtefactLink: (sessionId, target, tokenId) => sharing.revoke(sessionId, target, tokenId),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    sweep,
    previewHolds: (options) => {
      const set = createPreviewHolds({
        servers,
        forwards: deps.forwards,
        now,
        beforeServe,
        ...options
      })
      holdSets.push(set)
      return set
    },
    requireSlideless: () => {
      readyCli()
    },
    start: () => {
      writePreviewHost(deps.dataDir)
      hostWritten = true
      stopStates ??= deps.sessions.onState(onState)
      if (!sweeper) {
        sweeper = setInterval(sweep, SWEEP_MS)
        sweeper.unref?.()
      }
      installWhenNeeded()
    },
    stop: async () => {
      stopStates?.()
      stopStates = null
      if (sweeper) clearInterval(sweeper)
      sweeper = null
      for (const set of holdSets) set.clear()
      servers.stopAll()
      // A sign-in waiting on its code ends with the server.
      signIns.stop()
    }
  }
}
