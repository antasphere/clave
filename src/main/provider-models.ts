/**
 * A provider's models with no session of it open (`adapters:models` on the
 * Mac, and the agent tool on a Clave server). Kept out of the IPC handlers
 * module, which imports Electron, so the daemon can list Codex's models.
 */
import type { ModelOption } from '../shared/session-model'
import { buildSpawnEnv, codexHomeForSpawn, getLoginShellEnv } from './pty-manager'
import { sessionManager } from './sessions/session-manager'
import { ClaudeAdapter } from './sessions/adapters/claude-adapter'
import { CodexAdapter } from './sessions/adapters/codex-adapter'
import { EchoAdapter } from './sessions/adapters/echo-adapter'
import { launchProfileManager } from './launch-profile-manager'
import { antigravityCommand, listAntigravityModels } from './antigravity-cli'
import { listVibeModels } from './vibe-facts'

/** One list per adapter per boot: the Claude list costs a process start,
 *  the Codex one an app-server start, and neither changes while the app
 *  runs. A list that failed is asked again next time. */
const modelLists = new Map<string, Promise<ModelOption[]>>()
/** A list the agent's own CLI gives, with no session of the app's: it
 *  follows the plan and a CLI that updates itself under a running app (a new
 *  Gemini arrives that way), so it is good for five minutes. Antigravity's is
 *  `agy models`; Vibe's, which has no such command, a session of its protocol
 *  binary that never runs (`vibe-facts.ts`). */
const CLI_LIST_MS = 5 * 60_000
/** And one that failed (signed out) for a minute: not a process per menu. */
const CLI_FAILED_MS = 60_000
interface CliList {
  read: () => Promise<ModelOption[]>
  /** The last list is answered at once while a new one is read, once it is
   *  older than five minutes. For a read too slow to wait on (Vibe's is a
   *  Python process and a session, four to six seconds): whoever asks gets
   *  the list of the ask before, and the one after gets the new one. A read
   *  that fails forgets the list, so a sign-out is said. */
  keepsLast?: boolean
}
const CLI_LISTS: Record<string, CliList> = {
  // `agy models`, never a throwaway session: each one would stay in the
  // person's conversation list.
  'antigravity-chat': { read: () => listAntigravityModels({ command: antigravityCommand() }) },
  'vibe-chat': { read: () => listVibeModels(), keepsLast: true }
}
const cliListedAt = new Map<string, number>()
/** The last list a `keepsLast` read gave, and whether one is being read. */
const lastLists = new Map<string, ModelOption[]>()
const reading = new Set<string>()
export function providerModels(adapterId: string, cwd: string): Promise<ModelOption[]> {
  const cli = Object.hasOwn(CLI_LISTS, adapterId) ? CLI_LISTS[adapterId] : undefined
  const cached = modelLists.get(adapterId)
  const last = cli?.keepsLast ? lastLists.get(adapterId) : undefined
  if (cached && (!cli || Date.now() - (cliListedAt.get(adapterId) ?? 0) < CLI_LIST_MS))
    return last && reading.has(adapterId) ? Promise.resolve(last) : cached
  if (cli) cliListedAt.set(adapterId, Date.now())
  const adapter = sessionManager.getAdapter(adapterId)
  const listing: Promise<ModelOption[]> = cli
    ? cli.read()
    : adapter instanceof ClaudeAdapter
      ? adapter.listModels(cwd)
      : adapter instanceof CodexAdapter
        ? adapter.listModelsWithoutSession(
            cwd,
            launchProfileManager.resolve('codex', undefined, 'codex-chat'),
            buildSpawnEnv(getLoginShellEnv(), { codexHome: codexHomeForSpawn('codex', undefined) })
          )
        : adapter instanceof EchoAdapter
          ? adapter.models()
          : Promise.reject(new Error(`No model list without a session for ${adapterId}`))
  modelLists.set(adapterId, listing)
  if (cli?.keepsLast) {
    reading.add(adapterId)
    listing.then(
      (models) => {
        lastLists.set(adapterId, models)
        reading.delete(adapterId)
      },
      () => {
        lastLists.delete(adapterId)
        reading.delete(adapterId)
      }
    )
  }
  listing.catch(() => {
    if (cli) cliListedAt.set(adapterId, Date.now() - (CLI_LIST_MS - CLI_FAILED_MS))
    else modelLists.delete(adapterId)
  })
  return last ? Promise.resolve(last) : listing
}
