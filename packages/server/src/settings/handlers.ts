/**
 * The settings domains on the server: every command and query of
 * `@clave/contract/settings`, answered from the settings source. Each
 * handler is one call on the port; the bus has validated the payload, and
 * the source's own `CapabilityUnavailable` is the one failure that reaches
 * the wire as declared (422). Anything else the source throws is a defect.
 *
 * The five secrets (`SetClaudeAccountToken`, `StartCodexApiKeyLogin`,
 * `SetElevenLabsKey`, `SetJevKey`, `SetProviderConnectionKey`) arrive
 * redacted; they are opened here, handed to the source, and appear in no
 * answer: the success schemas carry none, and the contract's own test keeps
 * it so.
 */
import { Effect, Redacted } from 'effect'
import { CommandHandler, QueryHandler } from '@structure-ai/cqrs'
import {
  AddClaudeAccount,
  AddCodexAccount,
  CancelAccountLogin,
  CancelAntasphereSignIn,
  ConfirmAntasphereHandoff,
  DismissAntasphereFailure,
  ReadAntasphereAccount,
  SignInWithAntasphere,
  SignOutOfAntasphere,
  CapabilityUnavailable,
  CheckElevenLabs,
  CheckJev,
  ClearClaudeAccountToken,
  ClearCodexAccountCredential,
  DeleteLaunchProfile,
  ListAccountLogins,
  ListElevenLabsVoices,
  ListHelperPreferences,
  ListDecisions,
  ListClaudeAccounts,
  ListCodexAccounts,
  ListLaunchProfiles,
  ListMigratedClaudeAccounts,
  LoadWorkspaceState,
  ReadClaudeUsage,
  ReadIntegrations,
  ReadClaudeUsageSnapshot,
  ReadAntigravityUsage,
  ReadCodexUsage,
  ReadCodexUsageSnapshot,
  ReadPiUsage,
  ReadVibeUsage,
  RemoveClaudeAccount,
  RemoveCodexAccount,
  RemoveElevenLabsKey,
  RemoveJevKey,
  RenameClaudeAccount,
  RenameCodexAccount,
  ReorderClaudeAccounts,
  ReorderCodexAccounts,
  SendAccountLoginInput,
  SetAppIcon,
  SetClaudeAccountToken,
  SetElevenLabsKey,
  SetElevenLabsVoice,
  SetJevKey,
  SetGlobalLaunchProfile,
  SetHelperPreference,
  SetDecisionPreference,
  SetLastActiveWorkspace,
  SetWorkspaceLaunchProfile,
  SettingsRefused,
  StartAccountLogin,
  StartCodexApiKeyLogin,
  UpdateWorkspacePins,
  UpdateWorkspaceRegistry,
  AddWorkspace,
  UpsertLaunchProfile,
  // ── Lane B (harness wave): provider connections ──
  AddProviderConnection,
  ListProviderConnections,
  RemoveProviderConnection,
  RenameProviderConnection,
  SetProviderConnectionKey
} from '@clave/contract/settings'
// PRDCT-5166: the writing styles of a machine
import {
  DeleteWritingStyle,
  ImportClaudeOutputStyle,
  ListWritingStyles,
  SaveWritingStyle,
  SetDefaultWritingStyle
} from '@clave/contract/settings'
// Lane C of the harness wave (PRDCT-4496): the models catalogue
import { ReadModelsCatalog } from '@clave/contract/settings'
// Lane C of the harness wave (PRDCT-4496): a connection's usage line
import { ReadProviderUsage } from '@clave/contract/settings'
// PRDCT-4551: what Pi and OpenCode tabs used, per connection
import { ReadHarnessUsage } from '@clave/contract/settings'
import { SettingsSource, type SettingsSourceService } from './port'

/** A refusal the source threw: the contract's class, or any error carrying
 *  its tag and fields (a source loaded by a process that must not load Effect
 *  at boot throws a plain error shaped like it, `src/main/settings/source.ts`). */
const asUnavailable = (error: unknown): CapabilityUnavailable | null => {
  if (error instanceof CapabilityUnavailable) return error
  if (
    typeof error === 'object' &&
    error !== null &&
    (error as { _tag?: unknown })._tag === 'CapabilityUnavailable' &&
    typeof (error as { capability?: unknown }).capability === 'string' &&
    typeof (error as { message?: unknown }).message === 'string'
  ) {
    const { capability, message } = error as { capability: string; message: string }
    return new CapabilityUnavailable({ capability, message })
  }
  return null
}

/** A manager's refusal: the managers say no with a plain `Error` carrying
 *  the sentence for the person (`src/main/claude-accounts.ts`,
 *  `launch-profile-manager.ts`, `account-login.ts`). A subclass (a TypeError,
 *  a system error) is a defect, not a refusal. */
const asRefused = (error: unknown): SettingsRefused | null =>
  error instanceof Error && error.constructor === Error
    ? new SettingsRefused({ message: error.message })
    : null

/** One call on the source for a command: a `CapabilityUnavailable` it throws
 *  or rejects with, or a manager's refusal, is the declared failure; anything
 *  else is a defect. */
const call = <A>(
  run: (source: SettingsSourceService) => A | Promise<A>
): Effect.Effect<A, CapabilityUnavailable | SettingsRefused, SettingsSource> =>
  Effect.flatMap(SettingsSource, (source) =>
    Effect.tryPromise({
      try: async () => await run(source),
      catch: (error) => error
    }).pipe(
      Effect.catchAll((error) => {
        const failure = asUnavailable(error) ?? asRefused(error)
        return failure ? Effect.fail(failure) : Effect.die(error)
      })
    )
  )

/** The same for a command that declares the refusal alone: a capability
 *  refusal there is a defect, since the wire has no shape for it. */
const must = <A>(
  run: (source: SettingsSourceService) => A | Promise<A>
): Effect.Effect<A, SettingsRefused, SettingsSource> =>
  call(run).pipe(Effect.catchTag('CapabilityUnavailable', (error) => Effect.die(error)))

/** A query: nothing a manager refuses, so any error is a defect. */
const ask = <A>(
  run: (source: SettingsSourceService) => A | Promise<A>
): Effect.Effect<A, never, SettingsSource> => call(run).pipe(Effect.orDie)

export const settingsHandlers = [
  // Claude accounts
  QueryHandler.make(ListClaudeAccounts, () => ask((s) => s.claudeAccounts.list())),
  QueryHandler.make(ListMigratedClaudeAccounts, () => ask((s) => s.claudeAccounts.migrated())),
  CommandHandler.make(AddClaudeAccount, (p) => must((s) => s.claudeAccounts.add(p.label))),
  CommandHandler.make(RenameClaudeAccount, (p) =>
    must((s) => s.claudeAccounts.rename(p.id, p.updates.label))
  ),
  CommandHandler.make(ReorderClaudeAccounts, (p) => must((s) => s.claudeAccounts.reorder(p.ids))),
  CommandHandler.make(RemoveClaudeAccount, (p) => must((s) => s.claudeAccounts.remove(p.id))),
  CommandHandler.make(SetClaudeAccountToken, (p) =>
    must((s) => s.claudeAccounts.setToken(p.id, Redacted.value(p.token)))
  ),
  CommandHandler.make(ClearClaudeAccountToken, (p) =>
    must((s) => s.claudeAccounts.clearToken(p.id))
  ),
  // Codex accounts
  QueryHandler.make(ListCodexAccounts, () => ask((s) => s.codexAccounts.list())),
  CommandHandler.make(AddCodexAccount, (p) =>
    must((s) => s.codexAccounts.add(p.label, p.kind ?? 'chatgpt'))
  ),
  CommandHandler.make(RenameCodexAccount, (p) =>
    must((s) => s.codexAccounts.rename(p.id, p.updates.label))
  ),
  CommandHandler.make(ReorderCodexAccounts, (p) => must((s) => s.codexAccounts.reorder(p.ids))),
  CommandHandler.make(RemoveCodexAccount, (p) => must((s) => s.codexAccounts.remove(p.id))),
  CommandHandler.make(ClearCodexAccountCredential, (p) =>
    must((s) => s.codexAccounts.clearCredential(p.id))
  ),
  // Login jobs: the two that run a login may be refused by this server.
  CommandHandler.make(StartAccountLogin, (p) =>
    call((s) => s.logins.start(p.provider, p.accountId))
  ),
  CommandHandler.make(StartCodexApiKeyLogin, (p) =>
    call((s) => s.logins.startApiKey(p.accountId, Redacted.value(p.apiKey)))
  ),
  CommandHandler.make(SendAccountLoginInput, (p) => call((s) => s.logins.input(p.jobId, p.text))),
  CommandHandler.make(CancelAccountLogin, (p) => call((s) => s.logins.cancel(p.jobId))),
  QueryHandler.make(ListAccountLogins, () => ask((s) => s.logins.list())),
  // Usage
  QueryHandler.make(ReadClaudeUsage, (p) =>
    ask((s) => s.usage.readClaude(p.accountId, p.force === true))
  ),
  QueryHandler.make(ReadClaudeUsageSnapshot, () => ask((s) => s.usage.claudeSnapshot())),
  QueryHandler.make(ReadCodexUsage, (p) =>
    ask((s) => s.usage.readCodex(p.accountId, p.force === true))
  ),
  QueryHandler.make(ReadCodexUsageSnapshot, () => ask((s) => s.usage.codexSnapshot())),
  QueryHandler.make(ReadAntigravityUsage, (p) =>
    ask((s) => s.usage.readAntigravity(p.force === true))
  ),
  QueryHandler.make(ReadVibeUsage, (p) => ask((s) => s.usage.readVibe(p.force === true))),
  QueryHandler.make(ReadPiUsage, (p) => ask((s) => s.usage.readPi(p.range))),
  // Launch profiles
  QueryHandler.make(ListLaunchProfiles, () => ask((s) => s.launchProfiles.list())),
  CommandHandler.make(UpsertLaunchProfile, (p) => must((s) => s.launchProfiles.upsert(p.profile))),
  CommandHandler.make(DeleteLaunchProfile, (p) =>
    must((s) => s.launchProfiles.delete(p.profileId))
  ),
  CommandHandler.make(SetGlobalLaunchProfile, (p) =>
    must((s) => s.launchProfiles.setGlobal(p.family, p.profileId))
  ),
  CommandHandler.make(SetWorkspaceLaunchProfile, (p) =>
    must((s) => s.launchProfiles.setWorkspace(p.workspaceId, p.family, p.profileId))
  ),
  // The helpers (PRDCT-4330): the host's preference, whole list each way.
  QueryHandler.make(ListHelperPreferences, () =>
    ask(async (s) => ({ helpers: await s.helpers.list() }))
  ),
  CommandHandler.make(SetHelperPreference, (p) =>
    must(async (s) => ({
      helpers: await s.helpers.set(p.helperId, {
        ...(p.enabled !== undefined && { enabled: p.enabled }),
        ...(p.model !== undefined && { model: p.model }),
        ...(p.account !== undefined && { account: p.account })
      })
    }))
  ),
  // The decisions (PRDCT-5179): the host's switches, whole list each way.
  QueryHandler.make(ListDecisions, () =>
    ask(async (s) => ({ decisions: await s.decisions.list() }))
  ),
  CommandHandler.make(SetDecisionPreference, (p) =>
    must(async (s) => ({
      decisions: await s.decisions.set(p.id, {
        ...(p.enabled !== undefined && { enabled: p.enabled })
      })
    }))
  ),
  // The writing styles (PRDCT-5166): the host's store, the whole view each
  // way; the store's refusal is the person's sentence.
  QueryHandler.make(ListWritingStyles, () => ask((s) => s.writingStyles.list())),
  CommandHandler.make(SaveWritingStyle, (p) =>
    must((s) =>
      s.writingStyles.save({
        ...(p.id !== undefined && { id: p.id }),
        name: p.name,
        description: p.description,
        text: p.text,
        statusCard: p.statusCard
      })
    )
  ),
  CommandHandler.make(DeleteWritingStyle, (p) => must((s) => s.writingStyles.remove(p.id))),
  CommandHandler.make(SetDefaultWritingStyle, (p) => must((s) => s.writingStyles.setDefault(p.id))),
  CommandHandler.make(ImportClaudeOutputStyle, () => must((s) => s.writingStyles.importClaude())),
  // The integrations (PRDCT-4410): the host's ElevenLabs key, sealed there.
  // Every one may be refused (a host with no integrations, a key refused by
  // the service); the key goes in redacted and comes back in no answer.
  QueryHandler.make(ReadIntegrations, () => call((s) => s.integrations.read())),
  CommandHandler.make(SetElevenLabsKey, (p) =>
    call((s) => s.integrations.setElevenLabsKey(Redacted.value(p.apiKey)))
  ),
  CommandHandler.make(CheckElevenLabs, () => call((s) => s.integrations.checkElevenLabs())),
  CommandHandler.make(RemoveElevenLabsKey, () => call((s) => s.integrations.removeElevenLabsKey())),
  CommandHandler.make(SetElevenLabsVoice, (p) =>
    call((s) => s.integrations.setElevenLabsVoice(p.voiceId, p.voiceName, p.modelId))
  ),
  QueryHandler.make(ListElevenLabsVoices, () => call((s) => s.integrations.listElevenLabsVoices())),
  // The Jev key (PRDCT-5179): the same road, sealed beside the ElevenLabs one.
  CommandHandler.make(SetJevKey, (p) =>
    call((s) => s.integrations.setJevKey(Redacted.value(p.apiKey)))
  ),
  CommandHandler.make(CheckJev, () => call((s) => s.integrations.checkJev())),
  CommandHandler.make(RemoveJevKey, () => call((s) => s.integrations.removeJevKey())),
  // Preferences: the icon needs a Dock, which this server may not have.
  CommandHandler.make(SetAppIcon, (p) => call((s) => s.preferences.setAppIcon(p.icon))),
  // The Antasphere account (PRDCT-3259): the server owns the login, or says
  // it has none. The sign-in's answer carries the handoff to this caller and
  // to nobody else; the status-changed event the source emits carries the
  // status alone.
  QueryHandler.make(ReadAntasphereAccount, () => ask((s) => s.antasphere.status())),
  CommandHandler.make(SignInWithAntasphere, () => call((s) => s.antasphere.signIn())),
  CommandHandler.make(ConfirmAntasphereHandoff, (p) =>
    call(async (s) => ({
      current: await s.antasphere.confirmHandoff({
        url: Redacted.value(p.url),
        generation: p.generation
      })
    }))
  ),
  CommandHandler.make(CancelAntasphereSignIn, () => call((s) => s.antasphere.cancel())),
  CommandHandler.make(SignOutOfAntasphere, () => call((s) => s.antasphere.signOut())),
  CommandHandler.make(DismissAntasphereFailure, () => call((s) => s.antasphere.dismiss())),
  // Workspaces
  QueryHandler.make(LoadWorkspaceState, () => ask((s) => s.workspaces.load())),
  CommandHandler.make(UpdateWorkspaceRegistry, (p) =>
    must((s) => s.workspaces.updateRegistry(p.workspaces, p.origin, p.base))
  ),
  CommandHandler.make(AddWorkspace, (p) =>
    must((s) =>
      s.workspaces.add(
        {
          rootDir: p.rootDir,
          ...(p.key !== undefined && { key: p.key }),
          ...(p.claudeAccount !== undefined && { claudeAccount: p.claudeAccount }),
          ...(p.name !== undefined && { name: p.name }),
          ...(p.profileFile !== undefined && { profileFile: p.profileFile })
        },
        p.origin
      )
    )
  ),
  CommandHandler.make(UpdateWorkspacePins, (p) =>
    must((s) => s.workspaces.updatePins(p.scope, p.pins, p.origin))
  ),
  CommandHandler.make(SetLastActiveWorkspace, (p) =>
    must(async (s) => {
      await s.workspaces.setLastActive(p.workspaceId)
      return { ok: true as const }
    })
  ),
  // ── Lane B (harness wave): provider connections ──
  // PRDCT-4426: the key arrives redacted in `SetProviderConnectionKey` alone,
  // is opened here and handed to the source; every answer says `hasKey`.
  QueryHandler.make(ListProviderConnections, () => ask((s) => s.providerConnections.list())),
  CommandHandler.make(AddProviderConnection, (p) =>
    call((s) =>
      s.providerConnections.add({
        company: p.company,
        label: p.label,
        baseUrl: p.baseUrl,
        wireFormat: p.wireFormat
      })
    )
  ),
  CommandHandler.make(RenameProviderConnection, (p) =>
    call((s) => s.providerConnections.rename(p.id, p.label))
  ),
  CommandHandler.make(RemoveProviderConnection, (p) =>
    call((s) => s.providerConnections.remove(p.id))
  ),
  CommandHandler.make(SetProviderConnectionKey, (p) =>
    call((s) => s.providerConnections.setKey(p.id, Redacted.value(p.apiKey)))
  ),
  // Lane C of the harness wave (PRDCT-4496): the models catalogue. A host
  // with none says so; a failed fetch is a stale answer, never a refusal.
  QueryHandler.make(ReadModelsCatalog, (p) => call((s) => s.modelsCatalog.read(p))),
  // Lane C of the harness wave (PRDCT-4496): a connection's usage line. A
  // host with none says so; an unknown connection is a line, never a refusal.
  QueryHandler.make(ReadProviderUsage, (p) => call((s) => s.providerUsage.read(p))),
  // PRDCT-4551: what Pi and OpenCode tabs used, per connection. A host that
  // runs no tabs says so.
  QueryHandler.make(ReadHarnessUsage, (p) => call((s) => s.harnessUsage.read(p)))
] as const
