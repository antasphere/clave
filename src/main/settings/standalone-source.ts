/**
 * The standalone server's settings source: the same managers, on the
 * standalone ports (JSON documents under the server's data directory, the
 * macOS Keychain or Linux encrypted files for secrets), with one login job
 * (a Codex API key, `daemon-logins.ts`, set from the server's own shell by
 * `scripts/server-accounts.mjs`) and no Dock. A browser login or an icon
 * asked of this server answers `CapabilityUnavailable` with the reason.
 *
 * The Antasphere account (PRDCT-3259) it does own: the same manager as the
 * shell's, on these ports, its issuer read off this process's environment,
 * its session sealed through the platform secret port and
 * restored from the data directory at start. No browser opens here: a
 * sign-in answers the handoff to the client that asked, and the shell on
 * the other end opens it.
 *
 * Installing the ports happens here, once, before any manager is touched:
 * the managers resolve their ports lazily and would otherwise throw with the
 * fix named (`ports/registry.ts`). Nothing here imports Electron; the entry
 * runs under Bun.
 */
import type { SettingsSourceService } from '@clave/server'
import { installSettingsPorts, keychainFileFromEnv, standalonePorts } from '../ports'
import { AntasphereAccountManager } from '../antasphere-account'
import { claudeAccountsManager } from '../claude-accounts'
import { codexAccountsManager } from '../codex-accounts'
import { usageManager } from '../usage-manager'
import { codexUsageManager } from '../codex-usage'
import { antigravityUsageManager } from '../antigravity-cli'
import { vibeUsageManager } from '../vibe-facts'
import { piUsageManager } from '../pi-usage'
import { launchProfileManager } from '../launch-profile-manager'
import { preferencesManager } from '../preferences-manager'
import { workspaceManager } from '../workspace-manager'
import { helperPreferences, installHelperPreferences } from '../helpers/preferences'
import { installWritingStyles, writingStylesStore } from '../writing-styles/store'
import { elevenLabsIntegration } from '../integrations/elevenlabs'
import { jevIntegration } from '../integrations/jev'
import { decisionPreferences, installDecisionPreferences } from '../decisions/preferences'
import { settingsSourceFromManagers } from './source'
import { TEST_NO_ACTIVATE } from '../test-mode'
import { installE2eHooks } from '../sessions/e2e-hooks'
// Lane C of the harness wave (PRDCT-4496): the models catalogue
import { modelsCatalog } from '../models-catalog'
// Lane C of the harness wave (PRDCT-4496): a connection's usage line
import { providerUsageView } from '../provider-usage'

export interface StandaloneSettings {
  settings: SettingsSourceService
  /** The login the settings serve, itself (PRDCT-4448): the devices port reads its
   *  status synchronously at every check and hears its every change. */
  antasphere: AntasphereAccountManager
  /** The server is stopping: nothing of the login stays listening or fires later. */
  shutdown: () => void
}

export function standaloneSettingsSource(
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env,
  options: {
    /** The `.clave` trust store of this server (its workspace files): a
     *  workspace the server adds is trusted there (PRDCT-5822). */
    trustRoot?: (root: string) => void
  } = {}
): StandaloneSettings {
  installSettingsPorts(standalonePorts({ dataDir, keychainFile: keychainFileFromEnv(env) }))
  // Every account diagnostic goes to STDERR: the server's stdout is the
  // launcher's protocol (`scripts/server-process.mjs` reads one JSON line
  // off it, the first), and the manager's default logger is `console.log`,
  // which put a restored session's line there ahead of the announcement.
  // What is logged is the event name and the manager's own safe fields
  // (codes, a port, a boolean), never a token, a URL or the hub's text.
  const antasphere = new AntasphereAccountManager({
    env,
    log: (event, fields) =>
      process.stderr.write(
        `[antasphere-account] ${event}${fields ? ` ${JSON.stringify(fields)}` : ''}\n`
      )
  })
  // The helpers run here read this server's preference at each call (PRDCT-4330).
  installHelperPreferences(helperPreferences)
  // And the decisions read its switches, on its own Jev key (PRDCT-5179).
  installDecisionPreferences(decisionPreferences)
  // The tabs this server spawns read its writing styles (PRDCT-5166).
  installWritingStyles(writingStylesStore)
  // The ports are installed: the stored session is read back now. A state,
  // never a rejection; a login is never what stops the server from starting.
  void antasphere.restore()
  const settings = settingsSourceFromManagers({
    claudeAccounts: claudeAccountsManager,
    codexAccounts: codexAccountsManager,
    claudeUsage: usageManager,
    codexUsage: codexUsageManager,
    antigravityUsage: antigravityUsageManager,
    vibeUsage: vibeUsageManager,
    piUsage: piUsageManager,
    launchProfiles: launchProfileManager,
    preferences: preferencesManager,
    workspaces: workspaceManager,
    ...(options.trustRoot && { trustRoot: options.trustRoot }),
    helpers: helperPreferences,
    decisions: decisionPreferences,
    writingStyles: writingStylesStore,
    integrations: elevenLabsIntegration,
    // The Jev key (PRDCT-5179), sealed beside the ElevenLabs one.
    jev: jevIntegration,
    // Lane C of the harness wave (PRDCT-4496): the models catalogue
    modelsCatalog,
    // Lane C of the harness wave (PRDCT-4496): a connection's usage line
    providerUsage: { view: providerUsageView },
    // PRDCT-4551: what this server's Pi and OpenCode tabs used, per
    // connection. Loaded on first use (its graph reaches the terminal backend).
    harnessUsage: () => import('../harness-usage').then((m) => m.harnessUsage()),
    // Loaded on first use, as the shell's: the daemon's login reaches the
    // login shell's environment through the terminal backend, which the
    // source's own import graph must not reach (`boot-graph.test.ts`).
    logins: () => import('./daemon-logins').then((m) => m.daemonLogins()),
    antasphere,
    // ── Lane B (harness wave): provider connections ──
    // Loaded on first use, as the shell's (`source.ts` says why).
    providerConnections: () =>
      import('../provider-connections').then((m) => m.providerConnectionsManager)
  })
  // The accounts and their usage events belong to this process. Main's
  // clock is suppressed when it attaches, and a renderer only refreshes
  // accounts it has viewed. Enumerate the server's live account lists on
  // every tick, including accounts added after launch.
  const startUsagePolling = (intervalMs?: number): void => {
    usageManager.startPolling(intervalMs)
    codexUsageManager.startPolling(intervalMs)
  }
  // Hidden test instances must never read a personal provider on their own.
  // The fixture installs recording reads before explicitly starting the clock.
  installE2eHooks({
    usageClock: { claude: usageManager, codex: codexUsageManager, start: startUsagePolling }
  })
  if (!TEST_NO_ACTIVATE) startUsagePolling()
  return {
    settings,
    antasphere,
    shutdown: () => {
      usageManager.stopPolling()
      codexUsageManager.stopPolling()
      antasphere.shutdown()
    }
  }
}
