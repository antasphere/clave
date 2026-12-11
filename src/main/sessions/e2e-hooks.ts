/**
 * The end-to-end suite's seam into the sessions, under `--test-no-activate`
 * only. The specs used to wrap an IPC handler (`ipcMain._invokeHandlers`) to
 * see what the composer wrote; the writes now cross the server, so the thing
 * to wrap is the session host, and this is where a spec finds it:
 * `globalThis.__claveE2E.sessionHost`. Nothing else of the sessions is
 * exposed, and outside test mode nothing is. The namespace is shared with the
 * other domains (lane B's terminal journal lives beside this): it is created
 * when absent and extended in place, never replaced, so whichever domain
 * installs first, the others' hooks stay.
 */
import type {
  PluginsService,
  RoutinesService,
  SessionHostService,
  SettingsSourceService
} from '@clave/server'
import type { ForwardRegistry } from '@clave/server/forward-registry'
import type { SessionStream } from '../../shared/session-model'
import type { AccountUsageManager } from '../usage-manager'
import type { TitleGenerationTestHooks } from '../title-generator'
import { TEST_NO_ACTIVATE } from '../test-mode'

export interface E2eHooks {
  /** Lane A: the sessions' host, wrapped by the chat and terminal-view specs. */
  sessionHost: SessionHostService
  // ── Lane B: the terminal journal's file (`src/main/terminal-journal.ts`) ──
  terminalJournal: { file: string }
  /** Lane D: the settings source the server reads, stubbed by the quota
   *  specs (the shell's in `settings/shell-source.ts`; the standalone entry
   *  installs its own). */
  settings: SettingsSourceService
  /** Lane C of wave 3: the echo adapter's injection, for the chat specs
   *  that used to send a synthetic frame to the window over IPC; the frame
   *  now enters where the session lives and reaches the window over its own
   *  transport (`adapters/echo-adapter.ts`). */
  echo: { inject: (sessionId: string, stream: SessionStream) => void }
  // ── Lane D (wave 3): which road each agent tool took (`src/main/mcp/roads.ts`) ──
  mcpRoads: { command: string; road: 'server' | 'window' }[]
  // ── Wave 5, lane C: the plugin service the server answers from (`plugins/plugin-service.ts`),
  // wrapped by the specs that watch a view's lease, in whichever process hosts it ──
  plugins: PluginsService
  /** Recording-provider fixture access. Never installed outside hidden test mode. */
  usageClock: {
    claude: AccountUsageManager
    codex: AccountUsageManager
    start: (intervalMs?: number) => void
  }
  /** ADR 0004: the routines service the server answers from, for the specs
   *  that drive a tick by hand instead of waiting on the clock. */
  routines: RoutinesService & { tick(): Promise<boolean>; refresh(): Promise<void> }
  // ── Lane B (server wave): the token "Copy token" would have put on the
  // clipboard. A hidden test instance must never write the person's
  // clipboard, so under test mode it lands here instead. ──
  serverSetup: { copiedToken: string | null }
  // ── PRDCT-4165: the lines main wrote about the servers' connections
  // (`src/main/server-connections/connection-log.ts`), oldest first, so a
  // spec reads what the log says without reading the person's log file. ──
  fleetLog: string[]
  // ── PRDCT-4473: the forwards, for the spec that opens a socket from a real
  // window across both hops. On a server, the registry of the ports it
  // forwards (a spec registers its own target there); in main, a forward
  // opened as the window's IPC handler opens one, answering its local url.
  // Neither reaches the preload. ──
  forwards: ForwardRegistry
  openForward: (serverId: string, lease: string) => Promise<string>
  // ── PRDCT-4832: the update key, never registered with the OS under test
  // mode: the accelerators that would be held, and a press of the key. ──
  updatesKey: { registered: () => string[]; press: () => boolean }
  // ── PRDCT-4980: the presentation windows open now (`presentation/presentation-windows.ts`) ──
  presentations: {
    list: () => {
      sessionId: string
      presentationId: string
      url: string
      title: string
      windowId: number
      ownerWebContentsId: number
      displayId: number | null
    }[]
    /** The links a presentation's page sent to the browser, kept here under test mode. */
    linksOpened: () => string[]
    /** What main answered each window's show: taken, or not this window's. */
    answers: () => { sessionId: string; ownerWebContentsId: number; taken: boolean }[]
  }
  /** The native mobile wave: the title opt-out and the one-shot's resolver of
   *  `src/main/title-generator.ts`, for the fixture's checks from inside the
   *  daemon and for its mutation that lets a one-shot through while the
   *  daemon still announces titles off, so its recorder catches the call. */
  titles: TitleGenerationTestHooks
  // ── later lanes add theirs here ──
}

/** Install what a domain exposes; a domain passes its own fields and no other. */
export function installE2eHooks(hooks: Partial<E2eHooks>): void {
  if (!TEST_NO_ACTIVATE) return
  const g = globalThis as typeof globalThis & { __claveE2E?: Partial<E2eHooks> }
  g.__claveE2E ??= {}
  Object.assign(g.__claveE2E, hooks)
}
