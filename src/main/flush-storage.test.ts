/**
 * The flush at quit (PRDCT-4500): the app's own storage, and every server
 * page profile made this run, storage and cookies, with no failure stopping
 * the others or the quit. Electron is faked down to the default session; the
 * server profiles are stand-ins registered as `server-profiles.ts` does.
 */
import { describe, expect, it, vi } from 'vitest'

const defaultSession = { flushStorageData: vi.fn() }

vi.mock('electron', () => ({ session: { defaultSession } }))

const { flushRendererStorage } = await import('./flush-storage')
const { rememberServerProfile } = await import('./forwards/server-profile-registry')

interface StandIn {
  flushStorageData: ReturnType<typeof vi.fn>
  cookieFlushes: number
  cookies: { flushStore: () => Promise<void> }
}

const standIn = (fails: 'storage' | 'cookies' | 'none' = 'none'): StandIn => {
  const profile: StandIn = {
    flushStorageData: vi.fn(() => {
      if (fails === 'storage') throw new Error('storage flush failed')
    }),
    cookieFlushes: 0,
    // A plain function, not a spy: a spy follows the promise it returns,
    // which would hide a rejection the code under test leaves unhandled.
    cookies: {
      flushStore: (): Promise<void> => {
        profile.cookieFlushes += 1
        return fails === 'cookies'
          ? Promise.reject(new Error('cookie flush failed'))
          : Promise.resolve()
      }
    }
  }
  return profile
}

describe('flushRendererStorage', () => {
  it('flushes the default session and every server profile, a failing one stopping nothing', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const first = standIn()
    const broken = standIn('storage')
    const rejecting = standIn('cookies')
    const last = standIn()
    rememberServerProfile('persist:view-server-first', first as never)
    rememberServerProfile('persist:view-server-broken', broken as never)
    rememberServerProfile('persist:view-server-rejecting', rejecting as never)
    rememberServerProfile('persist:view-server-last', last as never)

    // A rejected cookie flush is caught, never an unhandled rejection.
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => void unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      expect(() => flushRendererStorage()).not.toThrow()
      await new Promise((resolve) => setTimeout(resolve, 20))
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
    expect(unhandled).toEqual([])

    expect(defaultSession.flushStorageData).toHaveBeenCalledTimes(1)
    for (const profile of [first, broken, rejecting, last])
      expect(profile.flushStorageData).toHaveBeenCalledTimes(1)
    for (const profile of [first, rejecting, last]) expect(profile.cookieFlushes).toBe(1)
    quiet.mockRestore()
  })
})
