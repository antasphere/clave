import {
  profileModel,
  profileNamesModel,
  type LauncherFamily,
  type LaunchProfile
} from '../../shared/agent-launch'
import { eventsProfile, launchProfileManager } from '../launch-profile-manager'
import { rememberedChatModel } from './chat-model-default'

/**
 * The model a launch that names none will run, as main decides it at spawn
 * (`pty-manager.ts`, `spawn`): the profile named, else the family's selected
 * profile in the workspace; a chat on it starts on the model its profile
 * names itself, else on the one last picked in a chat composer of its adapter
 * (PRDCT-5505); a terminal CLI on its own default, which this Mac cannot
 * read (undefined: the shared caps alone judge it). A chat profile naming a
 * model Clave does not pass on (a Vertex id) runs what its CLI reads there,
 * unknown here too.
 *
 * The roads that pick an account before the spawn (an agent's open, a pinned
 * group on the server, a routine) judge the account by this model, so a
 * Fable week spent never lands a chat that will run Fable on that account
 * while another has room (PRDCT-4253). The renderer's twin is
 * `renderer/src/lib/launch-model.ts`.
 */
export function rememberedSpawnModel(
  family: LauncherFamily,
  launchProfileId: string | undefined,
  workspaceId: string | null | undefined
): string | undefined {
  const selected =
    launchProfileId === undefined ? launchProfileManager.resolve(family, workspaceId) : undefined
  const events = eventsProfile(launchProfileId ?? selected?.id)
  if (!events) return undefined
  // The profile as the spawn reads it. One main no longer resolves refuses
  // the spawn itself: the last pick answers for it here, as it always did.
  let profile: LaunchProfile | undefined = selected
  if (!profile)
    try {
      profile = launchProfileManager.resolve(family, workspaceId, launchProfileId)
    } catch {
      profile = undefined
    }
  return profileNamesModel(profile) ? profileModel(profile) : rememberedChatModel(events.adapterId)
}
