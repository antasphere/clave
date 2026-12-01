import { isChatProfileRef, resolveProfileRef } from '../../../shared/open-session-modes'
import { isDefaultClaudeAlias } from '../../../shared/claude-models'
import { isValidModelName } from '../../../shared/model-name'
import { profileModel, profileNamesModel, type LauncherFamily } from '../../../shared/agent-launch'
import type { InteractionMode } from '../../../shared/harness'
import {
  profilesFor,
  selectedChatProfile,
  selectedLaunchProfile
} from '../store/launch-profile-store'

/**
 * The model a launch will run, as far as this Mac knows before the spawn
 * (PRDCT-4302): what the pool judges each account by, so a Fable week spent
 * never costs a launch on Opus its account (`accountForLaunch`). A CHAT
 * launch starts on the model its profile names itself (PRDCT-5505), else on
 * the one last picked in a chat composer of its adapter (main's
 * `chat-model-default.ts`, kept in the `chatModels` preference); a terminal
 * CLI starts on its own default, which this Mac cannot read, so such a
 * launch is judged on the shared caps alone, and so is a chat whose profile
 * names a model Clave does not pass on (a Vertex id).
 */
type PooledProvider = 'claude' | 'codex'

/** The chat adapter a launch profile stands for (`isChatProfileRef`: the
 *  family's built-in chat, or the chat form of one of its saved profiles),
 *  or null for a terminal. */
export function chatAdapterOf(provider: PooledProvider, launchProfileId: string): string | null {
  return isChatProfileRef(provider, launchProfileId) ? `${provider}-chat` : null
}

/**
 * The launch profile an open on this Mac that names no profile and no chat
 * flag resolves (`clave_launch_options`' `openProfileId`, PRDCT-4485): the
 * launcher's rule (`transportProfileFor`, launch-session.ts) and the open's
 * (`mcp-server.ts` turns an omitted chat into the interaction mode's, Claude
 * on Windows aside, then `resolveProfileRef` takes the chat default): the
 * family's chat default under a chat interaction mode, else its selected
 * profile. A family with no chat view answers its selected profile.
 */
export function localOpenProfileId(
  family: LauncherFamily,
  interactionMode: InteractionMode,
  workspaceId: string | null,
  platform: string | undefined = typeof window !== 'undefined'
    ? window.electronAPI?.platform
    : undefined
): string {
  const terminal = interactionMode === 'terminal' || (family === 'claude' && platform === 'win32')
  return (
    resolveProfileRef(
      { mode: family },
      selectedChatProfile(family, workspaceId),
      terminal ? 'terminal' : interactionMode
    ) ?? selectedLaunchProfile(family, workspaceId).id
  )
}

/** The model the launch will run, or undefined when this Mac cannot know
 *  it. `launchProfileId` absent means the family's selected profile in the
 *  workspace, the way main resolves it. */
export async function rememberedLaunchModel(
  provider: PooledProvider,
  launchProfileId: string | undefined,
  workspaceId: string | null,
  read: (adapterId: string) => Promise<string | null | undefined> = (adapterId) =>
    window.electronAPI?.launchRememberedModel?.(adapterId) ?? Promise.resolve(undefined)
): Promise<string | undefined> {
  const selected =
    launchProfileId === undefined ? selectedLaunchProfile(provider, workspaceId) : undefined
  const profileId = launchProfileId ?? selected!.id
  const adapterId = chatAdapterOf(provider, profileId)
  if (!adapterId) return undefined
  // The spawn's own rule (`pty-manager.ts`, PRDCT-5505): a profile that names
  // a model starts on it, never on the last pick. The profile is the one the
  // window holds by that id; one it does not hold is judged by the last pick.
  const profile = selected ?? profilesFor(provider).find((p) => p.id === profileId)
  if (profileNamesModel(profile)) return profileModel(profile)
  // One read, from main (PRDCT-4420): until 11 November 2026 this asked
  // `preferences:get`, which answers from `clave-preferences.json`, while the
  // composer's pick is written to `preferences.json`; the launch never knew
  // its model and the suggested account was judged on the shared caps alone.
  const model = await read(adapterId).catch(() => undefined)
  if (typeof model !== 'string' || !isValidModelName(model)) return undefined
  if (adapterId === 'claude-chat' && isDefaultClaudeAlias(model)) return undefined
  return model
}
