/**
 * A routine's launch parameters resolved to a spawn (ADR 0004), through the
 * very functions `clave_open_session` resolves a tab with and not a copy of
 * them: `resolveSpawnModes` for the agent, the model and the skip flag;
 * `resolveProfileRef` with the workspace's chat default for the form and
 * the profile; the served account resolution for the account. A missing
 * field falls back to the workspace's launch default; an invalid one fails
 * the run with the reason, never a silent fallback.
 *
 * Pure over the facts a process states (`LaunchFacts`), so the rules have
 * tests of their own and both entries (Electron main, the standalone
 * server) feed it from what they have.
 */
import type { RoutineAgent, RoutineDeclaration, RoutineForm } from '@clave/contract/routines'
import {
  HARNESSES,
  HARNESS_BY_ID,
  type HarnessId,
  type InteractionMode
} from '../../shared/harness'
import { firstPoolOf, isAccountPoolId } from '../../shared/connection'
import { poolsOf } from '../../shared/launch-options'
import type { SpawnOptions } from '@clave/contract/sessions'
import { routineWorkspace } from '@clave/contract/server-name'
import type { ProviderConnectionView } from '@clave/contract/settings/connections'
import {
  providerConnectionSpawnFields,
  resolveProviderConnection
} from '../../shared/provider-connection-pick'
import {
  AGENT_CAPABILITIES,
  BUILT_IN_LAUNCH_PROFILES,
  type LaunchProfilePreferences,
  type LauncherFamily,
  type PiThinkingLevel
} from '../../shared/agent-launch'
import { isValidEffort } from '../../shared/effort'
import {
  CHAT_PROFILE_IDS,
  DANGEROUS_MODE_FAMILIES,
  chatDefaultFor,
  chatOfInteractionMode,
  isChatProfileRef,
  resolveProfileRef,
  resolveSpawnModes
} from '../../shared/open-session-modes'
import { type AccountFacts, resolveAccountRef, spawnFieldsOf } from '../mcp/served-accounts'

/** Every harness of the table: a routine's schema narrows it to its four
 *  agents, the daemon's `clave_open_session` resolves any of them here. */
const AGENTS: ReadonlySet<string> = new Set<string>(HARNESSES.map((h) => h.id))
const namesOf = (pick: (h: (typeof HARNESSES)[number]) => boolean): string =>
  HARNESSES.filter(pick)
    .map((h) => h.name)
    .join(', ')
/** The refusal of an account for a harness Clave holds no connection for
 *  (Antigravity): Pi and OpenCode take one of their stored connections (PRDCT-4496). */
export const accountRefusal = (agent: HarnessId): string =>
  `The account argument applies to harnesses with a connection pool (${namesOf((h) => poolsOf(h).length > 0)}); ${HARNESS_BY_ID[agent].name} runs on the login inside the harness.`
/** The refusal of a model for a harness that takes none on its command line. */
export const modelRefusal = (agent: HarnessId): string =>
  `The model argument applies to harnesses that take a model (${namesOf((h) => h.takesModel)}); ${HARNESS_BY_ID[agent].name} takes none on its command line.`
const FORMS: ReadonlySet<string> = new Set<RoutineForm>(['chat', 'terminal'])
const THINKING: ReadonlySet<string> = new Set<PiThinkingLevel>([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
])

export interface LaunchFacts extends AccountFacts {
  /** The launch profile preferences this server runs on (the chat default and the custom profiles). */
  preferences(): LaunchProfilePreferences
  /** The model a launch naming none will run once spawned (main's
   *  `rememberedSpawnModel`), which its account is judged by (PRDCT-4253);
   *  absent or undefined when the process cannot know it. */
  launchModel?(
    family: 'claude' | 'codex',
    launchProfileId: string | undefined,
    workspaceId: string | undefined
  ): string | undefined
  /** The stored provider connections serving a harness, never a key
   *  (`providerConnectionsManager.forHarness`, PRDCT-4496): what an account
   *  on a Pi or OpenCode launch names. Absent, the process holds none. */
  providerConnectionsFor?(harness: HarnessId): readonly ProviderConnectionView[]
}

export type ResolvedLaunch =
  | {
      ok: true
      agent: RoutineAgent
      form: RoutineForm
      /** What the spawn is told, every field the parameters decided. */
      spawn: SpawnOptions
      model: string | null
      account: string | null
    }
  | { ok: false; reason: string }

/** The agents a routine's report reaches: their session calls Clave's MCP
 *  tools and is handed the routine's report contract. */
export const REPORTING_AGENTS: ReadonlySet<RoutineAgent> = new Set<RoutineAgent>([
  'claude',
  'codex'
])

/** Why a routine on an agent outside REPORTING_AGENTS is refused, in plain
 *  words. Pi has Clave's tools since PRDCT-4507; what it lacks is the
 *  routine's report contract (PRDCT-4511). An agent with no tools says so. */
export function cannotReportReason(agent: RoutineAgent): string {
  const label = HARNESS_BY_ID[agent].name
  return AGENT_CAPABILITIES[agent].claveTools === 'supported'
    ? `this agent cannot report: ${label} has Clave's tools, but a routine does not hand its report to ${label} yet`
    : `this agent cannot report: ${label} has no Clave tools`
}

/** What a launch is resolved from: a routine's declaration, or the daemon's
 *  `clave_open_session` arguments laid out the same way (any harness, every
 *  permission mode a spawn may name, no workspace when the server has none). */
export interface LaunchRequest {
  readonly name: string
  readonly workspaceId?: string | null | undefined
  readonly launch: Omit<RoutineDeclaration['launch'], 'agent' | 'permissionMode'> & {
    readonly agent?: string | undefined
    readonly permissionMode?: string | undefined
  }
}

/**
 * The form a daemon's `clave_open_session` opens (PRDCT-4485): the call's
 * `chat` when it says, else the person's launcher (`chatOfInteractionMode`:
 * their interaction mode for a harness with a chat view and no profile
 * named), else the named profile's own form; a harness with no chat view
 * runs in a terminal. `chat`/`profile` are the call's, a built-in chat id
 * already read as the chat view.
 */
export function openFormOf(
  agent: HarnessId,
  call: { readonly chat?: boolean | undefined; readonly profile?: string | undefined },
  interactionMode: InteractionMode
): RoutineForm {
  const decided = chatOfInteractionMode(
    {
      mode: agent,
      ...(call.chat !== undefined ? { chat: call.chat } : {}),
      ...(call.profile ? { profile: call.profile } : {})
    },
    interactionMode
  )
  if (decided === true) return 'chat'
  if (decided === false || HARNESS_BY_ID[agent].chatAdapterId === null) return 'terminal'
  return call.profile !== undefined && isChatProfileRef(agent, call.profile) ? 'chat' : 'terminal'
}

/**
 * The launch profile a resolved launch runs on: `profileRef` (already in the
 * form's shape) when one is named, else the chat default of the workspace
 * for a chat, else undefined (main runs the family's selected profile).
 * Throws what `resolveProfileRef` refuses.
 */
function launchProfileIdOf(
  preferences: LaunchProfilePreferences,
  agent: HarnessId,
  form: RoutineForm,
  profileRef: string | undefined,
  workspaceId: string | null | undefined
): string | undefined {
  return resolveProfileRef(
    {
      mode: agent,
      chat: form === 'chat',
      ...(profileRef !== undefined ? { profile: profileRef } : {})
    },
    form === 'chat' ? chatDefaultFor(preferences, agent, workspaceId ?? null) : undefined
  )
}

/**
 * The launch profile a daemon's open that names no profile and no chat flag
 * resolves (`openFormOf` then `resolveLaunch`'s profile step, the same two
 * functions): the harness's chat default under a chat interaction mode,
 * undefined for a terminal (main then runs the family's selected profile).
 * `clave_launch_options` judges its `defaultModel` on it, so the listing and
 * the open cannot drift (verifier, round 2).
 */
export function openProfileIdFor(
  preferences: LaunchProfilePreferences,
  family: HarnessId,
  interactionMode: InteractionMode,
  workspaceId?: string | null
): string | undefined {
  return launchProfileIdOf(
    preferences,
    family,
    openFormOf(family, {}, interactionMode),
    undefined,
    workspaceId
  )
}

export function resolveLaunch(routine: LaunchRequest, facts: LaunchFacts): ResolvedLaunch {
  const p = routine.launch
  const fail = (reason: string): ResolvedLaunch => ({ ok: false, reason })
  // A machine routine (PRDCT-6246) has no workspace: none of a workspace's
  // settings (chat default, model, account) applies to it.
  const workspaceId = routineWorkspace(routine.workspaceId)

  const agent = (p.agent ?? 'claude') as RoutineAgent
  if (!AGENTS.has(agent))
    return fail(`agent "${String(p.agent)}" is not one of ${[...AGENTS].join(', ')}`)
  // The chat is the form a run is watched in (its blocked and done states);
  // an agent with no chat view runs in a terminal.
  const form = (p.form ?? (CHAT_PROFILE_IDS[agent] ? 'chat' : 'terminal')) as RoutineForm
  if (!FORMS.has(form)) return fail(`form "${String(p.form)}" is not chat or terminal`)
  if (form === 'chat' && !CHAT_PROFILE_IDS[agent])
    return fail(
      `form "chat" needs a harness with a chat view (${namesOf((h) => h.chatAdapterId !== null)}); ${HARNESS_BY_ID[agent as HarnessId].name} has none`
    )

  if (p.dangerousMode === true && !DANGEROUS_MODE_FAMILIES.has(agent as LauncherFamily))
    return fail(
      `dangerousMode is for ${namesOf((h) => DANGEROUS_MODE_FAMILIES.has(h.id as LauncherFamily))}; ${agent} has no such flag`
    )
  if (p.permissionMode !== undefined && agent !== 'claude')
    return fail(`permissionMode is for claude; ${agent} takes none`)
  if (p.effort !== undefined && agent !== 'claude' && agent !== 'codex')
    return fail(`effort is for claude and codex; ${agent} takes none here`)
  if (p.effort !== undefined && !isValidEffort(p.effort))
    return fail(`effort "${p.effort}" is not a level Claude knows`)
  if (p.thinking !== undefined && agent !== 'pi')
    return fail(`thinking is for pi; ${agent} takes none`)
  if (p.thinking !== undefined && !THINKING.has(p.thinking))
    return fail(
      `thinking "${p.thinking}" is not one of off, minimal, low, medium, high, xhigh, max`
    )
  if (p.provider !== undefined && agent !== 'pi')
    return fail(`provider is for pi; ${agent} takes none`)
  const harness = HARNESS_BY_ID[agent as HarnessId]
  if (p.model !== undefined && !harness.takesModel) return fail(modelRefusal(harness.id))
  // An account names a connection of the harness's pools: an account of
  // Claude's or Codex's, a stored key of Pi's or OpenCode's (PRDCT-4496).
  if (p.account !== undefined && poolsOf(harness).length === 0)
    return fail(accountRefusal(harness.id))

  const modes = resolveSpawnModes({
    mode: agent,
    ...(p.dangerousMode !== undefined ? { dangerous: p.dangerousMode } : {}),
    ...(p.model !== undefined ? { model: p.model } : {})
  })
  const family = modes.family as LauncherFamily

  // The profile: by id or by name among the family's, the built-ins first;
  // a chat run takes the profile's chat form, or the workspace's chat default.
  const preferences = facts.preferences()
  const profiles = [...BUILT_IN_LAUNCH_PROFILES, ...preferences.customProfiles].filter(
    (profile) => profile.family === family
  )
  let profileRef: string | undefined
  if (p.profile !== undefined) {
    if (form === 'chat' && isChatProfileRef(family, p.profile)) profileRef = p.profile
    else {
      const found =
        profiles.find((x) => x.id === p.profile) ??
        profiles.find((x) => x.name.toLowerCase() === p.profile!.toLowerCase())
      if (!found)
        return fail(
          `launch profile "${p.profile}" is not a ${family} profile here (${profiles.map((x) => `"${x.name}"`).join(', ')})`
        )
      profileRef =
        form === 'chat'
          ? found.builtIn
            ? CHAT_PROFILE_IDS[agent]
            : `chat:${family}:${found.id}`
          : found.id
    }
  }
  let launchProfileId: string | undefined
  try {
    launchProfileId = launchProfileIdOf(
      preferences,
      agent as HarnessId,
      form,
      profileRef,
      workspaceId
    )
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }

  // The account (ADR 0002): a harness with a connection pool only, the pool's pick for `any` or nothing.
  let accountFields: SpawnOptions = {}
  let account: string | null = null
  const pool = firstPoolOf(harness)
  if (isAccountPoolId(pool)) {
    try {
      // A routine naming no model runs the one main remembers for its chat:
      // the account is judged for that one, never on the shared caps alone.
      const model = modes.model ?? facts.launchModel?.(pool, launchProfileId, workspaceId)
      // Nothing named in a workspace naming a Claude account: that account
      // and no other (PRDCT-6183); a label that no longer resolves throws its
      // refusal, which fails the run below in that sentence.
      const resolved = resolveAccountRef(facts, pool, p.account, model, workspaceId)
      accountFields = spawnFieldsOf(pool, resolved)
      account = resolved.label
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error))
    }
  } else if (pool && p.account !== undefined) {
    // A provider pool (PRDCT-4496): the stored connection the account names,
    // by id, by label or `any` for the first with a key; with none named the
    // harness runs on its own login, no connection.
    const picked = resolveProviderConnection(
      harness,
      facts.providerConnectionsFor?.(harness.id) ?? [],
      p.account
    )
    if (!picked.ok) return fail(picked.reason)
    accountFields = providerConnectionSpawnFields(picked.connection)
    account = picked.connection.label
  }

  return {
    ok: true,
    agent,
    form,
    model: modes.model ?? null,
    account,
    spawn: {
      claudeMode: modes.claudeMode,
      antigravityMode: modes.antigravityMode,
      codexMode: modes.codexMode,
      piMode: modes.piMode,
      opencodeMode: modes.opencodeMode,
      vibeMode: modes.vibeMode,
      dangerousMode: modes.dangerousMode,
      ...(modes.model !== undefined ? { model: modes.model } : {}),
      ...(launchProfileId !== undefined ? { launchProfileId } : {}),
      ...accountFields,
      ...(p.effort !== undefined ? { effort: p.effort } : {}),
      ...(p.permissionMode !== undefined && !modes.dangerousMode
        ? { permissionMode: p.permissionMode }
        : {}),
      ...(agent === 'pi' && p.provider !== undefined ? { piProvider: p.provider } : {}),
      ...(agent === 'pi' && p.thinking !== undefined ? { piThinking: p.thinking } : {})
    }
  }
}
