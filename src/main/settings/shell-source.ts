/**
 * The shell's settings source: the managers' module singletons, the login
 * jobs (main has the PTY) and the Dock. The in-process server reads and
 * writes the settings through it (`server/clave-server.ts` hands it to
 * `startEmbedded`), and so do the IPC handlers, so the two routes are one
 * truth and one stream of events.
 *
 * The Antasphere account (PRDCT-3259) is the server's: the shell holds the
 * manager only while the server runs in-process. With the server elsewhere,
 * attached to one running under another process or started by the shell as
 * its own separate child (the packaged default on macOS), the shell builds
 * none, so no stored session under the app's own user data is restored or
 * offered as a login: the window asks the server, and the IPC route refuses.
 * Which it is follows the ONE launch decision main takes (`server-launch.ts`,
 * from the environment, the command line, whether the app is packaged and
 * the platform); this module decides nothing of its own. It used to resolve
 * the mode from the environment alone, which left a separate server with a
 * shell manager no login reached, refusing the server's handoff at the open.
 *
 * Under `--test-no-activate` the object is also reachable as
 * `globalThis.__claveE2E.settings` (the test hooks' namespace, lane A's name),
 * the seam the end-to-end specs replace a usage read on (they used to replace
 * the IPC handler, which the server route never goes through). A spec assigns
 * a method of the object; both routes call it at call time.
 */
import type { SettingsSourceService } from '@clave/server'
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
import { applyAppIcon } from '../app-icon'
import { AntasphereAccountManager } from '../antasphere-account'
import { shellOwnsAntasphereAccount } from '../server-boot'
import { serverLaunch } from '../server-launch'
import { TEST_NO_ACTIVATE } from '../test-mode'
import { helperPreferences, installHelperPreferences } from '../helpers/preferences'
import { installWritingStyles, writingStylesStore } from '../writing-styles/store'
import { elevenLabsIntegration } from '../integrations/elevenlabs'
import { jevIntegration } from '../integrations/jev'
import { setHelperConfigSource } from '../helpers/registry'
import {
  decisionPreferences,
  installDecisionPreferences,
  refuseDecisionsHere
} from '../decisions/preferences'
// Lane C of the harness wave (PRDCT-4496): the models catalogue
import { modelsCatalog } from '../models-catalog'
// Lane C of the harness wave (PRDCT-4496): a connection's usage line
import { providerUsageView } from '../provider-usage'

/** What a helper asked of main says when a server runs them (PRDCT-4330). */
export const HELPERS_RUN_ON_SERVER = "Helpers run on Clave's server."
import { settingsSourceFromManagers } from './source'

/** The Antasphere account manager, while this process is the server; null
 *  when the server runs elsewhere (attached, or the shell's own separate
 *  child). `index.ts` shuts it down at quit; the IPC handler asks it which
 *  login generation a browser handoff may be opened for. */
export const shellAntasphereAccount: AntasphereAccountManager | null = shellOwnsAntasphereAccount(
  serverLaunch
)
  ? new AntasphereAccountManager({})
  : null

/** Whether main owns this Mac's helpers (PRDCT-4330): only while the server
 *  runs in this process. With a server behind the window (the separate
 *  child, the packaged default, or an attached daemon), that server owns the
 *  preference and the accounts and runs every helper; main keeps no
 *  preference, runs no helper, and its IPC route refuses (the window asks
 *  the server). */
const shellOwnsHelpers = serverLaunch.mode === 'in-process'

export const shellSettingsSource: SettingsSourceService = settingsSourceFromManagers({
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
  // A workspace the server adds is trusted in this process's `.clave` trust
  // store (PRDCT-5822), the one the in-process server is handed. Loaded on
  // first use: the module reaches Electron's paths.
  trustRoot: (root) => import('../workspace-files').then((m) => m.workspaceFiles().trustRoot(root)),
  ...(shellOwnsHelpers && { helpers: helperPreferences }),
  // The decisions (PRDCT-5179), like the helpers: main's only while it is
  // the server, the process that holds the Jev key.
  ...(shellOwnsHelpers && { decisions: decisionPreferences }),
  // The writing styles, like the helpers, belong to whichever process is the
  // server (PRDCT-5166): main only while it runs in-process.
  ...(shellOwnsHelpers && { writingStyles: writingStylesStore }),
  // The integrations, like the helpers, belong to whichever process is the
  // server (PRDCT-4410): main only while it runs in-process.
  ...(shellOwnsHelpers && { integrations: elevenLabsIntegration }),
  // The Jev key (PRDCT-5179), sealed beside the ElevenLabs one: the same owner.
  ...(shellOwnsHelpers && { jev: jevIntegration }),
  // Lane C of the harness wave (PRDCT-4496): the models catalogue, the
  // server's like the integrations: main's only while it runs in-process.
  ...(shellOwnsHelpers && { modelsCatalog }),
  // Lane C of the harness wave (PRDCT-4496): a connection's usage line, the
  // server's like the catalogue: main's only while it runs in-process.
  ...(shellOwnsHelpers && { providerUsage: { view: providerUsageView } }),
  // PRDCT-4551: what Pi and OpenCode tabs used, counted where the tabs run:
  // main only while it runs the server in-process. Loaded on first use.
  ...(shellOwnsHelpers && {
    harnessUsage: () => import('../harness-usage').then((m) => m.harnessUsage())
  }),
  // Loaded on first use so this module's own import graph reaches no PTY
  // backend (a unit test loads it without one); the app's boot imports the
  // same login manager statically, so in the app nothing loads twice.
  logins: () => import('../account-login').then((m) => m.accountLoginManager),
  applyAppIcon,
  ...(shellAntasphereAccount && { antasphere: shellAntasphereAccount }),
  // ── Lane B (harness wave): provider connections ──
  // The machine's own, like its Claude accounts (PRDCT-4426): passed always,
  // loaded on first use (the manager's graph reaches Effect, `source.ts`).
  providerConnections: () =>
    import('../provider-connections').then((m) => m.providerConnectionsManager)
})

// In-process, main is the server: every helper of this Mac runs here and
// reads this Mac's preference at each call (PRDCT-4330). With a server of its
// own behind the window, THE choke point: main's runner refuses every helper,
// whoever calls it and by whatever road (a fallback to IPC at boot, Sync all,
// a caller added later), so nothing ever runs here on defaults.
if (shellOwnsHelpers) installHelperPreferences(helperPreferences)
else setHelperConfigSource(() => ({ refused: HELPERS_RUN_ON_SERVER }))
// The decisions keep the same rule (PRDCT-5179): main runs them only as the
// server; otherwise every one is refused here before the key is read.
if (shellOwnsHelpers) installDecisionPreferences(decisionPreferences)
else refuseDecisionsHere()
// The tabs main spawns in-process read this Mac's writing styles (PRDCT-5166);
// with a server behind the window the tabs are its, and so are the styles.
if (shellOwnsHelpers) installWritingStyles(writingStylesStore)

if (TEST_NO_ACTIVATE) {
  const hooks = globalThis as { __claveE2E?: { settings?: SettingsSourceService } }
  ;(hooks.__claveE2E ??= {}).settings = shellSettingsSource
}
