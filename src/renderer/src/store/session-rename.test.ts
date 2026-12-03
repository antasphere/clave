/**
 * What a tab's name sends to its record (PRDCT-5678): a person's rename, a
 * person's reset to the folder's name, and an automatic title. A rename or a
 * handover gives a tab its name on the record, and with it the rank the
 * chain reads; an automatic title must never clear it, even from a window
 * whose store has not heard of that name yet. The session store reads
 * localStorage and the preload bridge at import time, so both are stubbed
 * before importing it, as session-nest.test.ts does.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from './session-types'

const setSessionDisplayName = vi.fn(async () => undefined)
let useSessionStore: typeof import('./session-store').useSessionStore

beforeAll(async () => {
  const mem = new Map<string, string>()
  ;(globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k)
  }
  ;(globalThis as unknown as { window: unknown }).window = globalThis
  ;(globalThis as unknown as { electronAPI: unknown }).electronAPI = {
    captureTabClosed: () => {},
    setSessionDisplayName
  }
  useSessionStore = (await import('./session-store')).useSessionStore
})

const FOLDER = 'invoice-export'
const session = (over: Partial<Session> = {}): Session =>
  ({
    id: 'tab',
    cwd: `/w/${FOLDER}`,
    folderName: FOLDER,
    name: FOLDER,
    alive: true,
    activityStatus: 'idle',
    promptWaiting: null,
    claudeMode: true,
    antigravityMode: false,
    codexMode: false,
    dangerousMode: false,
    claudeSessionId: null,
    sessionType: 'local',
    workspaceId: 'ws',
    ...over
  }) as unknown as Session

const nameOf = (): string | undefined =>
  useSessionStore.getState().sessions.find((s) => s.id === 'tab')?.name

beforeEach(() => {
  setSessionDisplayName.mockClear()
  useSessionStore.setState({ sessions: [session()] })
})

describe('an automatic title never clears a name on the record', () => {
  it('sends nothing for a title equal to the folder’s name', () => {
    useSessionStore.getState().autoRenameSession('tab', FOLDER)
    expect(setSessionDisplayName).not.toHaveBeenCalled()
    expect(nameOf()).toBe(FOLDER)
  })

  it('sends nothing for an empty title on a tab shown under its folder’s name', () => {
    useSessionStore.getState().autoRenameSession('tab', '   ')
    expect(setSessionDisplayName).not.toHaveBeenCalled()
    expect(nameOf()).toBe(FOLDER)
  })

  it('sends nothing for a title equal to the folder’s name after an earlier one', () => {
    // The window shows the earlier automatic title; the next one is the
    // folder's: the store says the folder's, the record keeps the earlier.
    useSessionStore.setState({ sessions: [session({ name: 'Invoice export' })] })
    useSessionStore.getState().autoRenameSession('tab', FOLDER)
    expect(setSessionDisplayName).not.toHaveBeenCalled()
    expect(nameOf()).toBe(FOLDER)
  })

  it('still keeps an ordinary automatic title, as not the person’s', () => {
    useSessionStore.getState().autoRenameSession('tab', ' Invoice export ')
    expect(setSessionDisplayName).toHaveBeenCalledExactlyOnceWith('tab', 'Invoice export', false)
    expect(nameOf()).toBe('Invoice export')
  })

  it('leaves a person’s reset sending no name', () => {
    useSessionStore.setState({
      sessions: [session({ name: 'Lane · Invoice export', userRenamed: true })]
    })
    useSessionStore.getState().resetSessionName('tab')
    expect(setSessionDisplayName).toHaveBeenCalledExactlyOnceWith('tab', null, false)
    expect(nameOf()).toBe(FOLDER)
  })
})
