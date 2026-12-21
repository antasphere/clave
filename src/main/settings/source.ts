/**
 * The settings source the server reads and writes through
 * (`SettingsSourceService`, `@clave/server`), built over the managers the
 * settings domains already are: the Claude and Codex account lists, the
 * login jobs, the three usage readers, the launch profiles, the preferences
 * and the workspace state. One factory, two callers:
 *
 *  - the shell (`shell-source.ts`), over the module singletons, with the
 *    login jobs (they run a provider's own login command in a PTY main owns)
 *    and the Dock (the app icon), and the Antasphere account manager while
 *    the server runs in-process;
 *  - the standalone entry (`standalone-source.ts`), over the same managers
 *    on the standalone ports, with the Antasphere account manager of its
 *    own and neither of the other two: a login or an icon asked of it
 *    answers the contract's `CapabilityUnavailable`, never a 500 and never
 *    a silent no-op.
 *
 * The Antasphere account (PRDCT-3259) is owned here, whichever entry: the
 * source answers the status and the commands from the manager and emits its
 * changes as one event. The entry restores the stored session, once its
 * ports can be used (the shell after `app` is ready, since `safeStorage`
 * cannot be asked before; the standalone once its ports are installed): a
 * restore at this factory's call would run at the shell's module load and
 * find no OS encryption. A source built without a manager (the shell
 * attached to a server elsewhere) refuses every account call, the status
 * read included, so nothing local ever stands in for the login the server
 * holds.
 *
 * It is the ONE origin of the settings events: every change of a manager,
 * whoever caused it (a command through the server, the IPC route, the
 * five-minute poller, a login job landing its token), is emitted once here,
 * and the server (`SettingsEventsLive`) and the IPC handlers each fan it out
 * to their own windows. A window listens on one route, so nothing arrives
 * twice.
 *
 * No `electron` import here: the file builds for the standalone server. The
 * one validation a renderer's write needs (a registry entry that is a
 * workspace, a pins scope that is a key) lives here rather than in the IPC
 * handler, so both routes refuse the same thing.
 */
import type { SettingsSourceService, Unsubscribe } from '@clave/server'
import type { SettingsEvent } from '@clave/contract/settings'
import type { ClaudeAccountsManager } from '../claude-accounts'
import type { CodexAccountsManager } from '../codex-accounts'
import type { AccountUsageManager } from '../usage-manager'
import type { PiUsageManager } from '../pi-usage'
import type { LaunchProfileManager } from '../launch-profile-manager'
import type { PreferencesManager, AppIcon } from '../preferences-manager'
import type { WorkspaceManager } from '../workspace-manager'
import type { LoginJob } from '../account-login'
import type {
  AntasphereAccountStatus,
  AntasphereHandoff,
  AntasphereSignInResult
} from '../../shared/antasphere-account-types'
import {
  hasDuplicateKey,
  isClaudeAccountLabel,
  isWorkspaceKey,
  type Workspace
} from '../../shared/workspace-types'
import type { LaunchProfile } from '../../shared/agent-launch'
import type {
  HelperAccount,
  HelperPreferencePatch,
  HelperPreferenceView
} from '../helpers/preferences'
import type { ElevenLabsModelId, ElevenLabsStatus, ElevenLabsVoice } from '../../shared/elevenlabs'
import type { JevStatus } from '../../shared/jev'
import type { DecisionPreference, DecisionPreferencePatch } from '../../shared/decision-preferences'
import type { WritingStylesView } from '../../shared/writing-styles'
// ── Lane B (harness wave): provider connections ──
import type {
  ProviderCompanyId,
  ProviderConnectionView,
  ProviderWireFormat
} from '@clave/contract/settings'
// Lane C of the harness wave (PRDCT-4496): the models catalogue
import type { ModelsCatalogView } from '@clave/contract/settings/models-catalog-view'
// Lane C of the harness wave (PRDCT-4496): a connection's usage line
import type { ProviderUsageLineView } from '@clave/contract/settings/provider-usage-view'
// PRDCT-4551: what Pi and OpenCode tabs used, per connection
import type {
  HarnessUsageRange,
  HarnessUsageView
} from '@clave/contract/settings/harness-usage-view'

/** The login jobs as the source needs them (`account-login.ts`'s manager). */
export interface LoginJobsLike {
  startClaudeLogin(accountId: string): LoginJob
  startCodexLogin(accountId: string): LoginJob
  startCodexApiKeyLogin(accountId: string, apiKey: string): Promise<LoginJob>
  sendInput(jobId: string, text: string): void
  cancel(jobId: string): void
  list(): LoginJob[]
  onProgress(listener: (job: LoginJob) => void): () => void
}

/** The Antasphere account manager as the source needs it
 *  (`antasphere-account.ts`'s `AntasphereAccountManager`). */
export interface AntasphereAccountLike {
  status(): AntasphereAccountStatus
  start(): Promise<AntasphereSignInResult>
  confirmHandoff(handoff: AntasphereHandoff): boolean
  cancel(): AntasphereAccountStatus
  signOut(): Promise<AntasphereAccountStatus>
  dismissFailure(): AntasphereAccountStatus
  onChange(listener: (status: AntasphereAccountStatus) => void): () => void
}

/** The integrations of a host as the source needs them
 *  (`../integrations/elevenlabs.ts`'s `ElevenLabsIntegration`). */
export interface IntegrationsLike {
  status(): ElevenLabsStatus
  setKey(apiKey: string): Promise<ElevenLabsStatus>
  check(): Promise<ElevenLabsStatus>
  removeKey(): Promise<ElevenLabsStatus>
  setVoice(
    voiceId: string,
    voiceName: string,
    modelId?: ElevenLabsModelId
  ): Promise<ElevenLabsStatus>
  voices(): Promise<{ voices: ElevenLabsVoice[] }>
}

/** The Jev key of a host as the source needs it (PRDCT-5179,
 *  `../integrations/jev.ts`'s `JevIntegration`). */
export interface JevLike {
  status(): JevStatus
  setKey(apiKey: string): Promise<JevStatus>
  check(): Promise<JevStatus>
  removeKey(): Promise<JevStatus>
}

// Lane C of the harness wave (PRDCT-4496): the models catalogue
/** The models catalogue of a host as the source needs it
 *  (`../models-catalog.ts`'s `ModelsCatalog`). */
export interface ModelsCatalogLike {
  view(input: { providerIds?: readonly string[]; force?: boolean }): Promise<ModelsCatalogView>
}

// Lane C of the harness wave (PRDCT-4496): a connection's usage line
/** A host's usage lines as the source needs them
 *  (`../provider-usage.ts`'s `providerUsageView`). */
export interface ProviderUsageLike {
  view(input: { connectionId: string; force?: boolean }): Promise<ProviderUsageLineView>
}

export interface SettingsManagers {
  claudeAccounts: ClaudeAccountsManager
  codexAccounts: CodexAccountsManager
  claudeUsage: AccountUsageManager
  codexUsage: AccountUsageManager
  /** The Antigravity CLI's own sign-in (`../antigravity-cli.ts`); absent, refused. */
  antigravityUsage?: Pick<AccountUsageManager, 'getLimits'>
  /** The Vibe CLI's own sign-in (`../vibe-facts.ts`); absent, refused. */
  vibeUsage?: Pick<AccountUsageManager, 'getLimits'>
  piUsage: PiUsageManager
  launchProfiles: LaunchProfileManager
  preferences: PreferencesManager
  workspaces: WorkspaceManager
  /** Trust a workspace root for its `.clave` files (the workspace files'
   *  `trustRoot` of this process): a workspace the server adds is trusted
   *  as one the person picked (PRDCT-5822). Absent, an add trusts nothing. */
  trustRoot?: (root: string) => void | Promise<void>
  /** The helpers' preference on this host (PRDCT-4330); absent, refused. */
  helpers?: {
    list(): HelperPreferenceView[] | Promise<HelperPreferenceView[]>
    set(
      id: string,
      patch: HelperPreferencePatch
    ): HelperPreferenceView[] | Promise<HelperPreferenceView[]>
  }
  /** The decisions' switches on this host (PRDCT-5179,
   *  `../decisions/preferences.ts`); absent, refused. */
  decisions?: {
    list(): DecisionPreference[] | Promise<DecisionPreference[]>
    set(
      id: string,
      patch: DecisionPreferencePatch
    ): DecisionPreference[] | Promise<DecisionPreference[]>
  }
  /** The writing styles of this host (PRDCT-5166,
   *  `../writing-styles/store.ts`); absent, refused. */
  writingStyles?: WritingStylesLike
  /** The integrations of this host (PRDCT-4410): the ElevenLabs key sealed
   *  on its own secret port; absent, refused. */
  integrations?: IntegrationsLike
  /** The Jev key of this host (PRDCT-5179), sealed beside the ElevenLabs
   *  one; absent, its writes are refused and the answers carry no Jev card. */
  jev?: JevLike
  /** Where the process has a PTY for a login (the shell); absent, a login is
   *  refused. Loaded on the first call, not at construction: the login
   *  manager pulls the PTY backend in, which the shell must not load from
   *  the server's start path (`server/clave-server.ts`). */
  logins?: () => Promise<LoginJobsLike>
  /** Where the process has a Dock (the shell); absent, the icon is refused. */
  applyAppIcon?: (icon: AppIcon) => void
  /** Where this process owns the Antasphere login (the server's own process,
   *  in-process or standalone); absent, every account call is refused. */
  antasphere?: AntasphereAccountLike
  // ── Lane B (harness wave): provider connections ──
  /** The provider connections of this host (PRDCT-4426): the keys sealed on
   *  its own secret port; absent, refused. Loaded on the first call, as the
   *  login jobs are: the manager reads its catalogue from
   *  `@clave/contract/settings` at runtime, which reaches Effect, and this
   *  seam loads nothing of Effect at boot (`boot-graph.test.ts`). */
  providerConnections?: () => Promise<ProviderConnectionsLike>
  // Lane C of the harness wave (PRDCT-4496): the models catalogue
  /** The models catalogue of this host; absent, refused. */
  modelsCatalog?: ModelsCatalogLike
  // Lane C of the harness wave (PRDCT-4496): a connection's usage line
  /** The usage lines of this host's stored connections; absent, refused. */
  providerUsage?: ProviderUsageLike
  // PRDCT-4551: what Pi and OpenCode tabs used, per connection
  /** The Pi and OpenCode usage of the tabs this host runs; absent, refused.
   *  Loaded on first use: its graph reaches the terminal backend. */
  harnessUsage?: () => Promise<HarnessUsageLike>
}

/** The writing styles of a host as the source needs them
 *  (`../writing-styles/store.ts`'s `WritingStylesStore`). Each write throws
 *  a plain `Error` with the person's sentence when it refuses. */
export interface WritingStylesLike {
  view(): WritingStylesView
  save(draft: unknown): WritingStylesView
  remove(id: string): WritingStylesView
  setDefault(id: string | null): WritingStylesView
  importClaudeOutputStyle(): WritingStylesView
}

// PRDCT-4551: what Pi and OpenCode tabs used, per connection
/** A host's harness usage as the source needs it (`../harness-usage.ts`). */
export interface HarnessUsageLike {
  read(range: HarnessUsageRange): Promise<HarnessUsageView>
}

// ── Lane B (harness wave): provider connections ──
/** The provider connections of a host as the source needs them
 *  (`../provider-connections.ts`'s `ProviderConnectionsManager`). */
export interface ProviderConnectionsLike {
  list(): ProviderConnectionView[]
  add(input: {
    company: ProviderCompanyId
    label?: string
    baseUrl?: string
    wireFormat?: ProviderWireFormat
  }): ProviderConnectionView
  rename(id: string, label: string): ProviderConnectionView | undefined
  remove(id: string): Promise<boolean>
  setKey(id: string, apiKey: string): Promise<ProviderConnectionView>
  onChange(listener: (connections: ProviderConnectionView[]) => void): () => void
}

/** The machine's own login, when a usage read names no account. */
export const DEFAULT_ACCOUNT_ID = 'default'

/** A layout key as `sidebar-layout-manager.ts` validates one, repeated here
 *  because that module imports Electron and this one must not. */
export const isLayoutKey = (key: unknown): key is string =>
  typeof key === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(key)

/** A renderer can send anything; a registry entry that is not a workspace
 *  would take down every path that reads `rootDir` (session restore among
 *  them). The whole write is refused rather than one bad entry stored. */
export function isWorkspace(x: unknown): x is Workspace {
  if (typeof x !== 'object' || x === null) return false
  const w = x as Record<string, unknown>
  return (
    isLayoutKey(w.id) &&
    typeof w.name === 'string' &&
    typeof w.rootDir === 'string' &&
    w.rootDir.length > 0 &&
    (w.profileFile === null || typeof w.profileFile === 'string') &&
    typeof w.createdAt === 'number' &&
    (w.key === undefined || isWorkspaceKey(w.key)) &&
    (w.claudeAccount === undefined || isClaudeAccountLabel(w.claudeAccount))
  )
}

/**
 * What this process cannot carry, said as the contract's declared failure.
 * A plain error carrying the failure's tag and fields, not the contract's
 * Schema class: this file is loaded by main at boot and must reach no Effect
 * module (`server/lazy-load.test.ts`); the server's handlers recognise the
 * tag and answer the declared failure (`packages/server/src/settings/handlers.ts`).
 */
export class SettingsUnavailable extends Error {
  readonly _tag = 'CapabilityUnavailable' as const
  constructor(
    readonly capability: string,
    message: string
  ) {
    super(message)
    this.name = 'CapabilityUnavailable'
  }
}

const refuse = (capability: string, message: string): never => {
  throw new SettingsUnavailable(capability, message)
}

export function settingsSourceFromManagers(m: SettingsManagers): SettingsSourceService {
  const listeners = new Set<(event: SettingsEvent) => void>()
  const emit = (event: SettingsEvent): void => {
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch (error) {
        console.error('[settings] event listener failed', error)
      }
    }
  }
  // The managers' own changes, from whichever side: one subscription each,
  // for the life of the process.
  m.claudeAccounts.onChange((accounts) => emit({ _tag: 'accounts.claude_changed', accounts }))
  m.codexAccounts.onChange((accounts) => emit({ _tag: 'accounts.codex_changed', accounts }))
  // The login jobs, loaded once on first use, their progress emitted from then on.
  let logins: Promise<LoginJobsLike> | null = null
  const loadLogins = (capability: string, why: string): Promise<LoginJobsLike> => {
    if (!m.logins) return Promise.reject(new SettingsUnavailable(capability, why))
    if (!logins) {
      logins = m.logins().then((jobs) => {
        jobs.onProgress((job) => emit({ _tag: 'accounts.login_progressed', job }))
        return jobs
      })
    }
    return logins
  }
  m.claudeUsage.onUpdate((accountId, result) =>
    emit({ _tag: 'usage.claude_read', accountId, result })
  )
  m.codexUsage.onUpdate((accountId, result) =>
    emit({ _tag: 'usage.codex_read', accountId, result })
  )
  // A removed account's read must not outlive it in the cache (the usage
  // handlers used to do this per provider).
  m.claudeAccounts.onChange(() => forgetGone(m.claudeUsage, m.claudeAccounts.list()))
  m.codexAccounts.onChange(() => forgetGone(m.codexUsage, m.codexAccounts.list()))
  // The Antasphere account: its changes are one event. The entry restores
  // the stored session when its ports can be used (the header says why not
  // here).
  const antasphere = (): AntasphereAccountLike =>
    m.antasphere ?? refuse('antasphereAccount', 'This server holds no Antasphere account.')
  m.antasphere?.onChange((status) => emit({ _tag: 'accounts.antasphere_changed', status }))
  // The integrations (PRDCT-4410): no event of their own; the page reads the
  // status each write answers.
  const integrations = (): IntegrationsLike =>
    m.integrations ?? refuse('integrations', 'This server has no integrations.')
  // The Jev key (PRDCT-5179): EVERY integrations answer carries both
  // statuses, the ElevenLabs writes included, so a page never loses one card
  // by acting on the other.
  const jev = (): JevLike => m.jev ?? refuse('integrations', 'This server holds no Jev key.')
  const withJev = (
    elevenLabs: ElevenLabsStatus,
    jevStatus: JevStatus | undefined = m.jev?.status()
  ): { elevenLabs: ElevenLabsStatus; jev?: JevStatus } => ({
    elevenLabs,
    ...(jevStatus && { jev: jevStatus })
  })
  const styles = (): WritingStylesLike =>
    m.writingStyles ?? refuse('writingStyles', 'This server keeps no writing styles.')
  // Lane C of the harness wave (PRDCT-4496): the models catalogue
  const modelsCatalog = (): ModelsCatalogLike =>
    m.modelsCatalog ?? refuse('modelsCatalog', 'This server has no models catalogue.')
  // Lane C of the harness wave (PRDCT-4496): a connection's usage line
  const providerUsage = (): ProviderUsageLike =>
    m.providerUsage ?? refuse('providerUsage', 'This server has no provider usage.')

  // The change event and the write's answer carry the state after the write
  // with its stamp (PRDCT-3405): a window compares the stamp with the last
  // one it loaded, wrote or took in, and the writer folds the answer so it
  // knows the whole state at that revision, not only the partition it wrote.
  const workspaceChanged = (
    origin: string | undefined
  ): { workspaces: Workspace[]; pins: unknown[]; revision: number; instance: string } => {
    const { workspaces, pins, revision, instance } = m.workspaces.load()
    emit({
      _tag: 'workspaces.state_changed',
      workspaces,
      pins,
      origin: origin ?? null,
      revision,
      instance
    })
    return { workspaces, pins, revision, instance }
  }

  // ── Lane B (harness wave): provider connections ──
  // PRDCT-4426: the manager, loaded once on first use (every change goes
  // through a call, which loads it), each change of its list one event from
  // then on, never a key.
  let connections: Promise<ProviderConnectionsLike> | null = null
  const providerConnections = (): Promise<ProviderConnectionsLike> => {
    const load = m.providerConnections
    if (!load) {
      return Promise.reject(
        new SettingsUnavailable(
          'providerConnections',
          'This server stores no provider connections.'
        )
      )
    }
    if (!connections) {
      const loading = load().then((manager) => {
        manager.onChange((list) => emit({ _tag: 'accounts.providers_changed', connections: list }))
        return manager
      })
      connections = loading
      // A load that failed is tried again at the next call.
      loading.catch(() => {
        if (connections === loading) connections = null
      })
    }
    return connections
  }

  return {
    claudeAccounts: {
      list: () => m.claudeAccounts.list(),
      migrated: () => m.claudeAccounts.migratedAccountIds(),
      add: (label) => m.claudeAccounts.add({ label }),
      rename: (id, label) =>
        m.claudeAccounts.update(id, { ...(typeof label === 'string' ? { label } : {}) }),
      reorder: (ids) => m.claudeAccounts.reorder([...ids]),
      remove: (id) => m.claudeAccounts.remove(id),
      // Storing the token and reading the account's limits with it are one
      // call: the read is what tells the user the paste worked.
      setToken: async (id, token) => {
        await m.claudeAccounts.setToken(id, token)
        return m.claudeUsage.getLimits(id, { force: true })
      },
      clearToken: async (id) => {
        await m.claudeAccounts.clearToken(id)
        m.claudeUsage.forget(id)
      }
    },
    codexAccounts: {
      list: () => m.codexAccounts.list(),
      add: (label, kind) => m.codexAccounts.add({ label, kind }),
      rename: (id, label) =>
        m.codexAccounts.update(id, { ...(typeof label === 'string' ? { label } : {}) }),
      reorder: (ids) => m.codexAccounts.reorder([...ids]),
      remove: (id) => {
        const removed = m.codexAccounts.remove(id)
        if (removed) m.codexUsage.forget(id)
        return removed
      },
      clearCredential: (id) => {
        m.codexAccounts.clearCredential(id)
        m.codexUsage.forget(id)
      }
    },
    logins: {
      start: async (provider, accountId) => {
        const jobs = await loadLogins('login', 'This server has no terminal to run a login in.')
        return provider === 'claude'
          ? jobs.startClaudeLogin(accountId)
          : jobs.startCodexLogin(accountId)
      },
      startApiKey: async (accountId, apiKey) => {
        const jobs = await loadLogins('login', 'This server cannot store a Codex login.')
        return jobs.startCodexApiKeyLogin(accountId, apiKey)
      },
      // Without a login manager there is no job to feed or cancel: refused,
      // never a silent no-op; the list is empty.
      input: async (jobId, text) =>
        (await loadLogins('login', 'This server runs no login to type into.')).sendInput(
          jobId,
          text
        ),
      cancel: async (jobId) =>
        (await loadLogins('login', 'This server runs no login to cancel.')).cancel(jobId),
      list: async () =>
        m.logins ? (await loadLogins('login', 'This server runs no login.')).list() : []
    },
    usage: {
      readClaude: (accountId, force) =>
        m.claudeUsage.getLimits(accountId || DEFAULT_ACCOUNT_ID, { force }),
      claudeSnapshot: () => m.claudeUsage.snapshot(),
      readCodex: (accountId, force) =>
        m.codexUsage.getLimits(accountId || DEFAULT_ACCOUNT_ID, { force }),
      codexSnapshot: () => m.codexUsage.snapshot(),
      readAntigravity: (force) =>
        m.antigravityUsage
          ? m.antigravityUsage.getLimits(undefined, { force })
          : refuse('usage', 'This server reads no Antigravity usage.'),
      readVibe: (force) =>
        m.vibeUsage
          ? m.vibeUsage.getLimits(undefined, { force })
          : refuse('usage', 'This server reads no Vibe usage.'),
      readPi: (range) => m.piUsage.get(range)
    },
    launchProfiles: {
      list: () => m.launchProfiles.getPreferences(),
      upsert: (profile) => m.launchProfiles.upsert(mutable<LaunchProfile>(profile)),
      delete: (profileId) => m.launchProfiles.delete(profileId),
      setGlobal: (family, profileId) => m.launchProfiles.setGlobalDefault(family, profileId),
      setWorkspace: (workspaceId, family, profileId) =>
        m.launchProfiles.setWorkspaceDefault(workspaceId, family, profileId)
    },
    helpers: {
      list: () =>
        m.helpers ? m.helpers.list() : refuse('helpers', 'This server runs no helpers.'),
      set: (helperId, patch) =>
        m.helpers
          ? m.helpers.set(helperId, {
              ...patch,
              ...(patch.account && { account: mutable<HelperAccount>(patch.account) })
            })
          : refuse('helpers', 'This server runs no helpers.')
    },
    decisions: {
      list: () =>
        m.decisions ? m.decisions.list() : refuse('decisions', 'This server runs no decisions.'),
      set: (id, patch) =>
        m.decisions
          ? m.decisions.set(id, { ...patch })
          : refuse('decisions', 'This server runs no decisions.')
    },
    writingStyles: {
      list: () => styles().view(),
      save: (draft) => styles().save({ ...draft }),
      remove: (id) => styles().remove(id),
      setDefault: (id) => styles().setDefault(id),
      importClaude: () => styles().importClaudeOutputStyle()
    },
    integrations: {
      read: () => withJev(integrations().status()),
      setElevenLabsKey: async (apiKey) => withJev(await integrations().setKey(apiKey)),
      checkElevenLabs: async () => withJev(await integrations().check()),
      removeElevenLabsKey: async () => withJev(await integrations().removeKey()),
      setElevenLabsVoice: async (voiceId, voiceName, modelId) =>
        withJev(await integrations().setVoice(voiceId, voiceName, modelId)),
      listElevenLabsVoices: () => integrations().voices(),
      setJevKey: async (apiKey) => {
        const status = await jev().setKey(apiKey)
        return withJev(integrations().status(), status)
      },
      checkJev: async () => {
        const status = await jev().check()
        return withJev(integrations().status(), status)
      },
      removeJevKey: async () => {
        const status = await jev().removeKey()
        return withJev(integrations().status(), status)
      }
    },
    preferences: {
      setAppIcon: (icon) => {
        if (!m.applyAppIcon) return refuse('appIcon', 'This server has no Dock to paint.')
        m.preferences.set('appIcon', icon)
        m.applyAppIcon(icon)
      }
    },
    antasphere: {
      status: () => antasphere().status(),
      signIn: () => antasphere().start(),
      confirmHandoff: (handoff) => antasphere().confirmHandoff(handoff),
      cancel: () => antasphere().cancel(),
      signOut: () => antasphere().signOut(),
      dismiss: () => antasphere().dismissFailure()
    },
    workspaces: {
      load: () => m.workspaces.load(),
      updateRegistry: (workspaces, origin, base) => {
        if (!Array.isArray(workspaces) || !workspaces.every(isWorkspace)) {
          console.error('[workspace] refused: update-registry payload is not a list of workspaces')
          return { ok: false as const, reason: 'invalid' as const }
        }
        // A key names one workspace of a registry (PRDCT-5822).
        if (hasDuplicateKey(workspaces)) {
          console.error('[workspace] refused: two workspaces of the registry carry one key')
          return { ok: false as const, reason: 'invalid' as const }
        }
        if (base) {
          const now = m.workspaces.stamp()
          if (now.instance !== base.instance || now.revision !== base.revision)
            return { ok: false as const, reason: 'stale' as const }
        }
        m.workspaces.updateRegistry(mutable<Workspace[]>(workspaces))
        return { ok: true as const, ...workspaceChanged(origin) }
      },
      // The server adds a workspace itself (PRDCT-5822): the manager holds
      // the rule, the root it adds is trusted as a picked one, and every
      // window hears the change (an add from a script names no window).
      add: async (input, origin) => {
        // The IPC route hands whatever a renderer sent: a key that is there
        // and not a string is refused as a key, never dropped.
        const raw = (input ?? {}) as Partial<Record<keyof typeof input, unknown>>
        const key = raw.key ?? undefined
        // The same for the Claude account (PRDCT-6183), matched against this
        // server's own accounts.
        const claudeAccount = raw.claudeAccount ?? undefined
        const outcome = m.workspaces.add(
          {
            rootDir: typeof raw.rootDir === 'string' ? raw.rootDir : '',
            ...(key !== undefined && { key: typeof key === 'string' ? key : '' }),
            ...(claudeAccount !== undefined && {
              claudeAccount: typeof claudeAccount === 'string' ? claudeAccount : ''
            }),
            ...(typeof raw.name === 'string' && { name: raw.name }),
            ...(typeof raw.profileFile === 'string' && { profileFile: raw.profileFile })
          },
          claudeAccount !== undefined ? m.claudeAccounts.list() : []
        )
        if (!outcome.ok) return outcome
        // The registry is written: a trust store that fails is said, and the
        // add still answers and is told (the person can trust the root by hand).
        if (outcome.created && m.trustRoot)
          await Promise.resolve()
            .then(() => m.trustRoot?.(outcome.workspace.rootDir))
            .catch((error: unknown) =>
              console.error('[workspace] the added root could not be trusted:', error)
            )
        const state = outcome.changed
          ? workspaceChanged(typeof origin === 'string' ? origin : undefined)
          : (({ workspaces, pins, revision, instance }) => ({
              workspaces,
              pins,
              revision,
              instance
            }))(m.workspaces.load())
        return {
          ok: true as const,
          created: outcome.created,
          accountChanged: outcome.accountChanged,
          workspace: outcome.workspace,
          ...state
        }
      },
      // Pins are per workspace and global to the app: any window writes the
      // partition it changed, and every other window folds the change in.
      // 'all' is the one-time localStorage import. The scope is a partition
      // key and is validated as one.
      updatePins: (scope, pins, origin) => {
        const key: string | null | 'all' | undefined =
          scope === 'all' || scope === null ? scope : isLayoutKey(scope) ? scope : undefined
        if (key === undefined || !Array.isArray(pins)) {
          console.error(`[workspace] refused: invalid pins scope ${JSON.stringify(scope)}`)
          return { ok: false as const, reason: 'invalid-key' as const }
        }
        m.workspaces.updatePins(key, [...pins])
        return { ok: true as const, ...workspaceChanged(origin) }
      },
      setLastActive: (workspaceId) =>
        m.workspaces.setLastActive(isLayoutKey(workspaceId) ? workspaceId : null)
    },
    subscribe: (listener): Unsubscribe => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    // ── Lane B (harness wave): provider connections ──
    providerConnections: {
      list: async () => (await providerConnections()).list(),
      add: async (input) => (await providerConnections()).add({ ...input }),
      rename: async (id, label) => {
        const connection = (await providerConnections()).rename(id, label)
        if (!connection) throw new Error('No such connection.')
        return connection
      },
      remove: async (id) => (await providerConnections()).remove(id),
      setKey: async (id, apiKey) => (await providerConnections()).setKey(id, apiKey)
    },
    // Lane C of the harness wave (PRDCT-4496): the models catalogue
    modelsCatalog: {
      read: (input) => modelsCatalog().view(input)
    },
    // Lane C of the harness wave (PRDCT-4496): a connection's usage line
    providerUsage: {
      read: (input) => providerUsage().view(input)
    },
    // PRDCT-4551: what Pi and OpenCode tabs used, per connection. The
    // records are read again where they changed at every call: `force` has
    // nothing more to drop.
    harnessUsage: {
      read: async (input) => {
        if (!m.harnessUsage)
          throw new SettingsUnavailable('harnessUsage', 'This server runs no Pi or OpenCode tabs.')
        return (await m.harnessUsage()).read(input.range)
      }
    }
  }
}

/** The contract's values are readonly through and through, the managers'
 *  are not; the shapes are the same (the contract module was written from
 *  the managers' types), so the cast is a cast of mutability only. */
const mutable = <T>(value: unknown): T => value as T

function forgetGone(usage: AccountUsageManager, live: ReadonlyArray<{ id: string }>): void {
  const ids = new Set(live.map((a) => a.id))
  for (const id of Object.keys(usage.snapshot())) if (!ids.has(id)) usage.forget(id)
}
