import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_SERVER_ID, resourceKey } from '@clave/contract/fleet'

const api = {
  spawnSession: vi.fn(async () => ({ id: 'mac-terminal' })),
  fleetStart: vi.fn(async () => ({ id: 'server-new' })),
  fleetSnapshot: vi.fn(async () => ({ records: [] as unknown[] })),
  killSession: vi.fn(async () => {}),
  onSessionExit: vi.fn<(id: string, cb: () => void) => () => void>(() => () => {})
}
let registry: typeof import('./toolbar-terminal-registry')
beforeAll(async () => {
  vi.stubGlobal('window', { electronAPI: api })
  registry = await import('./toolbar-terminal-registry')
})
beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockClear()
})

const toolbarRecord = (
  id: string,
  key: string,
  state: { running: boolean; live: boolean }
): Record<string, unknown> => ({
  id,
  cwd: '/srv/repo',
  folderName: 'repo',
  claudeMode: false,
  antigravityMode: false,
  codexMode: false,
  link: { kind: 'toolbar', key },
  ...state
})

describe('a server workspace button’s key (PRDCT-5370)', () => {
  const path = `/srv/${'deep/'.repeat(60)}default.clave`
  const named = (server: string): string => resourceKey('file', server, path)

  it('is the same at every boot and on every Mac, whatever each calls the server', () => {
    expect(registry.serverToolbarKey(named('server-a'), 0, 1)).toBe(
      registry.serverToolbarKey(named('server-b'), 0, 1)
    )
  })

  it('names the file, the group and the button apart', () => {
    const keys = new Set([
      registry.serverToolbarKey(named('server-a'), 0, 0),
      registry.serverToolbarKey(named('server-a'), 0, 1),
      registry.serverToolbarKey(named('server-a'), 1, 0),
      registry.serverToolbarKey(resourceKey('file', 'server-a', `${path}x`), 0, 0)
    ])
    expect(keys.size).toBe(4)
  })

  it('stays within the 200 characters a session link may hold, for any path', () => {
    expect(named('server-a').length).toBeGreaterThan(200)
    expect(registry.serverToolbarKey(named('server-a'), 12, 34).length).toBeLessThanOrEqual(200)
  })
})

describe('ending a toolbar terminal', () => {
  it('ends it once, however many unmounts ask', () => {
    registry.endToolbarSession('end-once')
    registry.endToolbarSession('end-once')
    expect(api.killSession).toHaveBeenCalledTimes(1)
    expect(api.killSession).toHaveBeenCalledWith('end-once')
  })
})

describe('the terminal a server already runs for a button', () => {
  it('is one whose shell still runs, never an exited one or one this window ended', async () => {
    api.fleetSnapshot.mockResolvedValueOnce({
      records: [
        toolbarRecord('exited', 'k1', { running: true, live: false }),
        toolbarRecord('stopped', 'k1', { running: false, live: false }),
        toolbarRecord('other-key', 'k2', { running: true, live: true }),
        toolbarRecord('alive', 'k1', { running: true, live: true })
      ]
    })
    expect(await registry.liveServerToolbarSession('server-a', 'k1')).toBe('alive')

    registry.endToolbarSession('being-ended')
    api.fleetSnapshot.mockResolvedValueOnce({
      records: [toolbarRecord('being-ended', 'k3', { running: true, live: true })]
    })
    expect(await registry.liveServerToolbarSession('server-a', 'k3')).toBeNull()
  })
})

describe('opening a toolbar button’s terminal', () => {
  const button = { key: 'k-open', cwd: '/srv/repo', command: 'echo hi' }

  it('on a server, a persistent button takes in the terminal the server already runs', async () => {
    api.fleetSnapshot.mockResolvedValueOnce({
      records: [toolbarRecord('running-there', 'k-open', { running: true, live: true })]
    })
    const id = await registry.openToolbarTerminal({
      ...button,
      serverId: 'server-a',
      persistent: true
    })
    expect(id).toBe('running-there')
    expect(api.fleetStart).not.toHaveBeenCalled()
  })

  it('on a server, a plain button starts a terminal of its own, even beside a running one', async () => {
    api.fleetSnapshot.mockResolvedValue({
      records: [toolbarRecord('someone-elses', 'k-open', { running: true, live: true })]
    })
    const id = await registry.openToolbarTerminal({
      ...button,
      serverId: 'server-a',
      persistent: false
    })
    expect(id).toBe('server-new')
    expect(api.fleetStart).toHaveBeenCalledWith('server-a', '/srv/repo', {
      claudeMode: false,
      initialCommand: 'echo hi',
      autoExecute: true,
      link: { kind: 'toolbar', key: 'k-open' }
    })
    api.fleetSnapshot.mockReset()
    api.fleetSnapshot.mockResolvedValue({ records: [] })
  })

  it('on this Mac, it starts here as before, never on a server', async () => {
    const id = await registry.openToolbarTerminal({
      ...button,
      serverId: LOCAL_SERVER_ID,
      persistent: true
    })
    expect(id).toBe('mac-terminal')
    expect(api.spawnSession).toHaveBeenCalledWith('/srv/repo', {
      claudeMode: false,
      initialCommand: 'echo hi',
      autoExecute: true,
      link: { kind: 'toolbar', key: 'k-open' }
    })
    expect(api.fleetStart).not.toHaveBeenCalled()
    expect(api.fleetSnapshot).not.toHaveBeenCalled()
  })
})

describe('a terminal whose popover closed before it answered', () => {
  it('a persistent one keeps running, kept for the next click', () => {
    registry.settleUnshownToolbarTerminal('k-settle-kept', 'kept-terminal', true)
    expect(api.killSession).not.toHaveBeenCalled()
    expect(registry.getPersistentToolbarSession('k-settle-kept')).toBe('kept-terminal')
  })

  it('any other ends with it', () => {
    registry.settleUnshownToolbarTerminal('k-settle-plain', 'plain-terminal', false)
    expect(api.killSession).toHaveBeenCalledWith('plain-terminal')
    expect(registry.getPersistentToolbarSession('k-settle-plain')).toBeNull()
  })
})

describe('a persistent terminal whose shell exits', () => {
  it('leaves the registry and is ended, listened to once however often it is adopted', () => {
    registry.adoptPersistentToolbarSession('k-exit', 'exiting-terminal')
    registry.adoptPersistentToolbarSession('k-exit', 'exiting-terminal')
    expect(api.onSessionExit).toHaveBeenCalledTimes(1)
    const [, exited] = api.onSessionExit.mock.calls[0]
    exited()
    expect(registry.getPersistentToolbarSession('k-exit')).toBeNull()
    expect(api.killSession).toHaveBeenCalledWith('exiting-terminal')
  })
})
