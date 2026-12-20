import { BrowserWindow, ipcMain } from 'electron'
import { usageManager } from '../usage-manager'
import { codexUsageManager } from '../codex-usage'
import { shellSettingsSource as settings } from '../settings/shell-source'
import { TEST_NO_ACTIVATE } from '../test-mode'
import { getClaveServerEndpoint } from '../server/endpoint'

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

const PI_RANGES = ['today', '7d', '30d', 'all'] as const
type PiRange = (typeof PI_RANGES)[number]

/** The usage reads over IPC, from the same settings source the server
 *  answers from: a read, the snapshot for a window that just opened, and the
 *  push of every read (polled or asked for) to every window, so the foot of
 *  one window and the settings page of another show the same number. */
export function registerUsageHandlers(): void {
  // The account argument is optional so a caller written before accounts
  // existed still reads the machine's own login.
  ipcMain.handle('usage:get-limits', (_event, accountId?: unknown, options?: { force?: boolean }) =>
    settings.usage.readClaude(
      typeof accountId === 'string' && accountId ? accountId : undefined,
      options?.force === true
    )
  )
  ipcMain.handle('usage:claude-snapshot', () => settings.usage.claudeSnapshot())
  ipcMain.handle(
    'usage:get-codex-limits',
    (_event, accountId?: unknown, options?: { force?: boolean }) =>
      settings.usage.readCodex(
        typeof accountId === 'string' && accountId ? accountId : undefined,
        options?.force === true
      )
  )
  ipcMain.handle('usage:codex-snapshot', () => settings.usage.codexSnapshot())
  ipcMain.handle('usage:get-antigravity-limits', (_event, options?: { force?: boolean }) =>
    settings.usage.readAntigravity(options?.force === true)
  )
  ipcMain.handle('usage:get-vibe-limits', (_event, options?: { force?: boolean }) =>
    settings.usage.readVibe(options?.force === true)
  )
  ipcMain.handle('usage:get-pi', (_event, range: unknown) =>
    settings.usage.readPi(PI_RANGES.includes(range as PiRange) ? (range as PiRange) : 'today')
  )

  settings.subscribe((event) => {
    if (event._tag === 'usage.claude_read')
      broadcast('usage:claude-account', { accountId: event.accountId, result: event.result })
    else if (event._tag === 'usage.codex_read')
      broadcast('usage:codex-account', { accountId: event.accountId, result: event.result })
  })

  // The five-minute clock, for every account of both providers. Not under
  // the E2E flag: a test instance stubs the reads and must never reach the
  // keychain, the network or a codex binary on its own. And only while the
  // server runs in this process (wave 5): with the server in another
  // process the windows read the usage through it on their own clock
  // (`usage-store.ts`) and hear nothing of this one, so a read here would
  // spend each account's quota a second time for nobody.
  if (!TEST_NO_ACTIVATE) {
    const anyWindow = (): boolean => BrowserWindow.getAllWindows().some((win) => !win.isDestroyed())
    const shouldRun = (): boolean =>
      shouldPollUsage(getClaveServerEndpoint()?.mode ?? null, anyWindow())
    usageManager.startPolling(undefined, shouldRun)
    codexUsageManager.startPolling(undefined, shouldRun)
  }
}

/**
 * Whether main's five-minute usage poll reads now: a window is open, and the
 * server runs in this process or none is named yet (a boot that has not
 * decided, or that failed, keeps the poll it always had). With the server in
 * another process the windows read the usage through it and hear nothing of
 * main's reads, which would spend each account's quota a second time. Pure.
 */
export function shouldPollUsage(
  mode: 'in-process' | 'attached' | null,
  anyWindow: boolean
): boolean {
  return anyWindow && mode !== 'attached'
}
