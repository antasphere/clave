/**
 * The models the launcher offers on a harness's row (`SessionLauncher.tsx`'s
 * `modelsFor`), as this Mac's own MCP server lists them for an agent
 * (`clave_launch_options`): Claude's from the table, Codex's from its
 * adapter (unavailable when the list fails or is empty), Antigravity's and
 * Vibe's from their own CLI within a budget, after a `Default` row
 * (unavailable when the list fails, is empty or is late). Pi's and OpenCode's
 * are the served road's own (`provider-launch-listing.ts`, over the shell's
 * `catalog` and stored connections); any other harness, none.
 *
 * Apart from the server module, which loads Electron: `read` is the
 * provider's list with no session open (`providerModels`).
 */
import type { HarnessId } from '../../shared/harness'
import type { LaunchModel } from '../../shared/launch-options'
import type { ModelOption } from '../../shared/session-model'
import { CLAUDE_MODELS } from '../../shared/claude-models'
import { antigravityLaunchModels } from '../../shared/antigravity'
import { vibeLaunchModels } from '../../shared/vibe'
import { cliListWithinBudget } from '../../shared/within-budget'

export async function macLaunchModels(
  harness: HarnessId,
  read: (adapterId: 'codex-chat' | 'antigravity-chat' | 'vibe-chat') => Promise<ModelOption[]>
): Promise<readonly LaunchModel[] | 'unavailable'> {
  if (harness === 'claude')
    return CLAUDE_MODELS.map((model) => ({
      id: model.id,
      label: model.name,
      family: model.alias.charAt(0).toUpperCase() + model.alias.slice(1)
    }))
  if (harness === 'codex') {
    const models = await read('codex-chat').catch((): ModelOption[] => [])
    return models.length > 0
      ? models.map((model) => ({ id: model.id, label: model.label, family: model.label }))
      : 'unavailable'
  }
  if (harness === 'antigravity') {
    const models = await cliListWithinBudget('antigravity', read('antigravity-chat'))
    return models === 'unavailable' ? models : antigravityLaunchModels(models)
  }
  if (harness === 'vibe') {
    const models = await cliListWithinBudget('vibe', read('vibe-chat'))
    return models === 'unavailable' ? models : vibeLaunchModels(models)
  }
  return []
}
