/**
 * The settings domains as one group of the HTTP API (`../api.ts` adds it to
 * `ClaveApi`): commands as POST endpoints, queries as GET endpoints, through
 * the framework's CQRS bridge, so the bus validates, authorizes and traces
 * every call whatever transport brought it. The paths name the resource;
 * every definition is the one the module files export.
 */
import { ApiGroup, HttpCqrs } from '@structure-ai/http'
import {
  AddClaudeAccount,
  AddCodexAccount,
  CancelAccountLogin,
  ClearClaudeAccountToken,
  ClearCodexAccountCredential,
  ListAccountLogins,
  ListClaudeAccounts,
  ListCodexAccounts,
  ListMigratedClaudeAccounts,
  ReadAntigravityUsage,
  ReadClaudeUsage,
  ReadClaudeUsageSnapshot,
  ReadCodexUsage,
  ReadCodexUsageSnapshot,
  ReadPiUsage,
  ReadVibeUsage,
  RemoveClaudeAccount,
  RemoveCodexAccount,
  RenameClaudeAccount,
  RenameCodexAccount,
  ReorderClaudeAccounts,
  ReorderCodexAccounts,
  SendAccountLoginInput,
  SetClaudeAccountToken,
  StartAccountLogin,
  StartCodexApiKeyLogin
} from './accounts'
import {
  CancelAntasphereSignIn,
  ConfirmAntasphereHandoff,
  DismissAntasphereFailure,
  ReadAntasphereAccount,
  SignInWithAntasphere,
  SignOutOfAntasphere
} from './antasphere'
import {
  DeleteLaunchProfile,
  ListLaunchProfiles,
  SetGlobalLaunchProfile,
  SetWorkspaceLaunchProfile,
  UpsertLaunchProfile
} from './launch-profiles'
import { ListHelperPreferences, SetHelperPreference } from './helpers'
import { ListDecisions, SetDecisionPreference } from './decisions'
import {
  DeleteWritingStyle,
  ImportClaudeOutputStyle,
  ListWritingStyles,
  SaveWritingStyle,
  SetDefaultWritingStyle
} from './writing-styles'
import {
  CheckElevenLabs,
  ListElevenLabsVoices,
  ReadIntegrations,
  RemoveElevenLabsKey,
  SetElevenLabsKey,
  SetElevenLabsVoice,
  CheckJev,
  RemoveJevKey,
  SetJevKey
} from './integrations'
import { SetAppIcon } from './preferences'
import {
  AddWorkspace,
  LoadWorkspaceState,
  SetLastActiveWorkspace,
  UpdateWorkspacePins,
  UpdateWorkspaceRegistry
} from './workspaces'
// ── Lane B (harness wave): provider connections ──
import {
  AddProviderConnection,
  ListProviderConnections,
  RemoveProviderConnection,
  RenameProviderConnection,
  SetProviderConnectionKey
} from './connections'
// Lane C of the harness wave (PRDCT-4496): the models catalogue
import { ReadModelsCatalog } from './models-catalog'
// Lane C of the harness wave (PRDCT-4496): a connection's usage line
import { ReadProviderUsage } from './provider-usage'
// PRDCT-4551: what Pi and OpenCode tabs used, per connection
import { ReadHarnessUsage } from './harness-usage'

export const settingsGroup = ApiGroup.make('settings')
  // Claude accounts
  .add(HttpCqrs.queryEndpoint('listClaudeAccounts', '/accounts/claude', ListClaudeAccounts))
  .add(
    HttpCqrs.queryEndpoint(
      'listMigratedClaudeAccounts',
      '/accounts/claude/migrated',
      ListMigratedClaudeAccounts
    )
  )
  .add(HttpCqrs.commandEndpoint('addClaudeAccount', '/accounts/claude', AddClaudeAccount))
  .add(
    HttpCqrs.commandEndpoint('renameClaudeAccount', '/accounts/claude/rename', RenameClaudeAccount)
  )
  .add(
    HttpCqrs.commandEndpoint(
      'reorderClaudeAccounts',
      '/accounts/claude/reorder',
      ReorderClaudeAccounts
    )
  )
  .add(
    HttpCqrs.commandEndpoint('removeClaudeAccount', '/accounts/claude/remove', RemoveClaudeAccount)
  )
  .add(
    HttpCqrs.commandEndpoint(
      'setClaudeAccountToken',
      '/accounts/claude/token',
      SetClaudeAccountToken
    )
  )
  .add(
    HttpCqrs.commandEndpoint(
      'clearClaudeAccountToken',
      '/accounts/claude/token/clear',
      ClearClaudeAccountToken
    )
  )
  // Codex accounts
  .add(HttpCqrs.queryEndpoint('listCodexAccounts', '/accounts/codex', ListCodexAccounts))
  .add(HttpCqrs.commandEndpoint('addCodexAccount', '/accounts/codex', AddCodexAccount))
  .add(HttpCqrs.commandEndpoint('renameCodexAccount', '/accounts/codex/rename', RenameCodexAccount))
  .add(
    HttpCqrs.commandEndpoint(
      'reorderCodexAccounts',
      '/accounts/codex/reorder',
      ReorderCodexAccounts
    )
  )
  .add(HttpCqrs.commandEndpoint('removeCodexAccount', '/accounts/codex/remove', RemoveCodexAccount))
  .add(
    HttpCqrs.commandEndpoint(
      'clearCodexAccountCredential',
      '/accounts/codex/credential/clear',
      ClearCodexAccountCredential
    )
  )
  // Login jobs
  .add(HttpCqrs.commandEndpoint('startAccountLogin', '/accounts/login', StartAccountLogin))
  .add(
    HttpCqrs.commandEndpoint(
      'startCodexApiKeyLogin',
      '/accounts/login/api-key',
      StartCodexApiKeyLogin
    )
  )
  .add(
    HttpCqrs.commandEndpoint(
      'sendAccountLoginInput',
      '/accounts/login/input',
      SendAccountLoginInput
    )
  )
  .add(HttpCqrs.commandEndpoint('cancelAccountLogin', '/accounts/login/cancel', CancelAccountLogin))
  .add(HttpCqrs.queryEndpoint('listAccountLogins', '/accounts/login', ListAccountLogins))
  // The Antasphere account (PRDCT-3259): the status, and the four commands
  // that move it; the sign-in's answer alone carries the browser handoff.
  .add(
    HttpCqrs.queryEndpoint('readAntasphereAccount', '/accounts/antasphere', ReadAntasphereAccount)
  )
  .add(
    HttpCqrs.commandEndpoint(
      'signInWithAntasphere',
      '/accounts/antasphere/sign-in',
      SignInWithAntasphere
    )
  )
  .add(
    HttpCqrs.commandEndpoint(
      'confirmAntasphereHandoff',
      '/accounts/antasphere/handoff/confirm',
      ConfirmAntasphereHandoff
    )
  )
  .add(
    HttpCqrs.commandEndpoint(
      'cancelAntasphereSignIn',
      '/accounts/antasphere/cancel',
      CancelAntasphereSignIn
    )
  )
  .add(
    HttpCqrs.commandEndpoint(
      'signOutOfAntasphere',
      '/accounts/antasphere/sign-out',
      SignOutOfAntasphere
    )
  )
  .add(
    HttpCqrs.commandEndpoint(
      'dismissAntasphereFailure',
      '/accounts/antasphere/dismiss',
      DismissAntasphereFailure
    )
  )
  // Usage
  .add(HttpCqrs.queryEndpoint('readClaudeUsage', '/usage/claude', ReadClaudeUsage))
  .add(
    HttpCqrs.queryEndpoint(
      'readClaudeUsageSnapshot',
      '/usage/claude/snapshot',
      ReadClaudeUsageSnapshot
    )
  )
  .add(HttpCqrs.queryEndpoint('readCodexUsage', '/usage/codex', ReadCodexUsage))
  .add(
    HttpCqrs.queryEndpoint(
      'readCodexUsageSnapshot',
      '/usage/codex/snapshot',
      ReadCodexUsageSnapshot
    )
  )
  .add(HttpCqrs.queryEndpoint('readAntigravityUsage', '/usage/antigravity', ReadAntigravityUsage))
  .add(HttpCqrs.queryEndpoint('readVibeUsage', '/usage/vibe', ReadVibeUsage))
  .add(HttpCqrs.queryEndpoint('readPiUsage', '/usage/pi', ReadPiUsage))
  // Launch profiles
  .add(HttpCqrs.queryEndpoint('listLaunchProfiles', '/launch-profiles', ListLaunchProfiles))
  .add(HttpCqrs.commandEndpoint('upsertLaunchProfile', '/launch-profiles', UpsertLaunchProfile))
  .add(
    HttpCqrs.commandEndpoint('deleteLaunchProfile', '/launch-profiles/delete', DeleteLaunchProfile)
  )
  .add(
    HttpCqrs.commandEndpoint(
      'setGlobalLaunchProfile',
      '/launch-profiles/global',
      SetGlobalLaunchProfile
    )
  )
  .add(
    HttpCqrs.commandEndpoint(
      'setWorkspaceLaunchProfile',
      '/launch-profiles/workspace',
      SetWorkspaceLaunchProfile
    )
  )
  // The helpers (PRDCT-4330)
  .add(HttpCqrs.queryEndpoint('listHelperPreferences', '/helpers', ListHelperPreferences))
  .add(HttpCqrs.commandEndpoint('setHelperPreference', '/helpers', SetHelperPreference))
  // The decisions (PRDCT-5179): one switch each, on the machine that runs them
  .add(HttpCqrs.queryEndpoint('listDecisions', '/decisions', ListDecisions))
  .add(HttpCqrs.commandEndpoint('setDecisionPreference', '/decisions', SetDecisionPreference))
  // The writing styles (PRDCT-5166): the machine's styles and its default
  .add(HttpCqrs.queryEndpoint('listWritingStyles', '/writing-styles', ListWritingStyles))
  .add(HttpCqrs.commandEndpoint('saveWritingStyle', '/writing-styles', SaveWritingStyle))
  .add(HttpCqrs.commandEndpoint('deleteWritingStyle', '/writing-styles/delete', DeleteWritingStyle))
  .add(
    HttpCqrs.commandEndpoint(
      'setDefaultWritingStyle',
      '/writing-styles/default',
      SetDefaultWritingStyle
    )
  )
  .add(
    HttpCqrs.commandEndpoint(
      'importClaudeOutputStyle',
      '/writing-styles/import-claude',
      ImportClaudeOutputStyle
    )
  )
  // The integrations (PRDCT-4410): the ElevenLabs key sealed on the machine
  .add(HttpCqrs.queryEndpoint('readIntegrations', '/integrations', ReadIntegrations))
  .add(
    HttpCqrs.commandEndpoint('setElevenLabsKey', '/integrations/elevenlabs/key', SetElevenLabsKey)
  )
  .add(
    HttpCqrs.commandEndpoint('checkElevenLabs', '/integrations/elevenlabs/check', CheckElevenLabs)
  )
  .add(
    HttpCqrs.commandEndpoint(
      'removeElevenLabsKey',
      '/integrations/elevenlabs/remove',
      RemoveElevenLabsKey
    )
  )
  .add(
    HttpCqrs.commandEndpoint(
      'setElevenLabsVoice',
      '/integrations/elevenlabs/voice',
      SetElevenLabsVoice
    )
  )
  .add(
    HttpCqrs.queryEndpoint(
      'listElevenLabsVoices',
      '/integrations/elevenlabs/voices',
      ListElevenLabsVoices
    )
  )
  // The Jev key (PRDCT-5179), sealed beside the ElevenLabs one
  .add(HttpCqrs.commandEndpoint('setJevKey', '/integrations/jev/key', SetJevKey))
  .add(HttpCqrs.commandEndpoint('checkJev', '/integrations/jev/check', CheckJev))
  .add(HttpCqrs.commandEndpoint('removeJevKey', '/integrations/jev/remove', RemoveJevKey))
  // Preferences
  .add(HttpCqrs.commandEndpoint('setAppIcon', '/preferences/app-icon', SetAppIcon))
  // Workspaces
  .add(HttpCqrs.queryEndpoint('loadWorkspaceState', '/workspaces', LoadWorkspaceState))
  .add(
    HttpCqrs.commandEndpoint(
      'updateWorkspaceRegistry',
      '/workspaces/registry',
      UpdateWorkspaceRegistry
    )
  )
  .add(HttpCqrs.commandEndpoint('addWorkspace', '/workspaces/add', AddWorkspace))
  .add(HttpCqrs.commandEndpoint('updateWorkspacePins', '/workspaces/pins', UpdateWorkspacePins))
  .add(
    HttpCqrs.commandEndpoint(
      'setLastActiveWorkspace',
      '/workspaces/last-active',
      SetLastActiveWorkspace
    )
  )
  // ── Lane B (harness wave): provider connections ──
  .add(
    HttpCqrs.queryEndpoint(
      'listProviderConnections',
      '/connections/providers',
      ListProviderConnections
    )
  )
  .add(
    HttpCqrs.commandEndpoint(
      'addProviderConnection',
      '/connections/providers',
      AddProviderConnection
    )
  )
  .add(
    HttpCqrs.commandEndpoint(
      'renameProviderConnection',
      '/connections/providers/rename',
      RenameProviderConnection
    )
  )
  .add(
    HttpCqrs.commandEndpoint(
      'removeProviderConnection',
      '/connections/providers/remove',
      RemoveProviderConnection
    )
  )
  .add(
    HttpCqrs.commandEndpoint(
      'setProviderConnectionKey',
      '/connections/providers/key',
      SetProviderConnectionKey
    )
  )
  // Lane C of the harness wave (PRDCT-4496): the models catalogue
  .add(HttpCqrs.queryEndpoint('readModelsCatalog', '/models-catalog', ReadModelsCatalog))
  // Lane C of the harness wave (PRDCT-4496): a connection's usage line
  .add(HttpCqrs.queryEndpoint('readProviderUsage', '/provider-usage', ReadProviderUsage))
  // PRDCT-4551: what Pi and OpenCode tabs used, per connection
  .add(HttpCqrs.queryEndpoint('readHarnessUsage', '/harness-usage', ReadHarnessUsage))
