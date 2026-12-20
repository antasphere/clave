/**
 * The sidebar foot follows a model switch made from the chip (seam A/B,
 * PRDCT-4255 over PRDCT-4256): main pushes the model the CLI applied, the
 * served-events listener writes it on the session in the store, and the foot
 * reads the caps for THAT model. A foot that read no model (or the one the
 * tab was opened on) keeps showing the shared week after a switch to Fable,
 * whose cap is out: the reader is told there is room while the chat stops.
 *
 * The real session store (read live, see the mock), the real listener and the real readout functions;
 * only the account's read is canned, and the bridge is a fake that lets the
 * test push the change as main does.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const g = vi.hoisted(() => {
  const store = new Map<string, string>()
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
    key: () => null,
    get length() {
      return store.size
    }
  }
  const modelChanged: ((p: { id: string; model: string }) => void)[] = []
  const window = {
    localStorage,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    electronAPI: {
      onSessionModelChanged: (cb: (p: { id: string; model: string }) => void) => {
        modelChanged.push(cb)
        return () => undefined
      }
    } as Record<string, unknown>
  }
  const document = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    visibilityState: 'visible'
  }
  Object.assign(globalThis, { localStorage, window, document })
  const week = Date.now() + 3 * 86_400_000
  const windows = [
    {
      key: 'weekly_all',
      label: 'Weekly · all models',
      kind: 'weekly_all',
      scope: null,
      usedPercentage: 38,
      resetsAt: week,
      severity: 'normal'
    },
    {
      key: 'weekly_scoped:Fable',
      label: 'Weekly · Fable',
      kind: 'weekly_scoped',
      scope: 'Fable',
      usedPercentage: 100,
      resetsAt: week,
      severity: 'critical'
    }
  ]
  /** Vibe's read: its one monthly window, unless a test sets others. */
  const vibe = {
    windows: [
      {
        key: 'vibe-monthly',
        label: 'Monthly · Pro',
        kind: 'monthly',
        scope: null as string | null,
        usedPercentage: 42,
        resetsAt: Date.now() + 9 * 86_400_000,
        severity: null
      }
    ]
  }
  /** The turn-end reads, recorded rather than run. */
  const turnReads = { vibe: 0, antigravity: 0 }
  return { modelChanged, windows, vibe, turnReads }
})

vi.mock('../../store/usage-store', async (original) => {
  const real = await original<typeof import('../../store/usage-store')>()
  const read = { status: 'ready', data: { windows: g.windows }, error: null, load: async () => {} }
  return {
    ...real,
    claudeUsageStore: () => () => read,
    codexUsageStore: () => () => read,
    useAntigravityUsageStore: () => ({
      ...read,
      data: {
        windows: [
          ['gemini-weekly', 'Gemini', 'weekly_scoped', 10],
          ['gemini-5h', 'Gemini', 'session', 20],
          ['3p-weekly', 'Claude/GPT', 'weekly_scoped', 100]
        ].map(([key, scope, kind, usedPercentage]) => ({
          key,
          scope,
          kind,
          usedPercentage,
          label: key,
          resetsAt: null,
          severity: null
        }))
      }
    }),
    useVibeUsageStore: () => ({ ...read, data: { windows: g.vibe.windows } }),
    refreshVibeUsageAfterTurn: () => void g.turnReads.vibe++,
    refreshAntigravityUsageAfterTurn: () => void g.turnReads.antigravity++
  }
})
// The usage per connection (PRDCT-4551), read live as the session store is.
vi.mock('../../store/harness-usage-store', async (original) => {
  const real = await original<typeof import('../../store/harness-usage-store')>()
  return { ...real, useHarnessUsage: real.harnessUsageFor }
})
// A server render reads a zustand store's INITIAL state (its server
// snapshot), so the hook reads the live one instead; getState and setState
// stay the real store's, which the listener writes through.
vi.mock('../../store/session-store', async (original) => {
  const real = await original<typeof import('../../store/session-store')>()
  const live = Object.assign(
    (select: (s: ReturnType<typeof real.useSessionStore.getState>) => unknown) =>
      select(real.useSessionStore.getState()),
    real.useSessionStore
  )
  return { ...real, useSessionStore: live }
})
// The panel's painted ground is a canvas, which no test here looks at.
vi.mock('../ui/BrandField', () => ({ BrandField: () => null }))
vi.mock('../../lib/switch-account', () => ({
  accountForLaunch: () => ({ id: 'default', label: 'Default' })
}))

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { resourceKey } from '@clave/contract/fleet'
import { withFakeDom } from '../../lib/fake-dom'
import { useSessionStore } from '../../store/session-store'
import { initServedToolsEvents } from '../../lib/served-events'
import { SidebarFooter } from './SidebarFooter'
import { LOCAL_SERVER_ID } from '@clave/contract/fleet'
import { useHarnessUsageStore } from '../../store/harness-usage-store'

const capShown = (): string | null =>
  /data-usage-cap="([^"]*)"/.exec(renderToStaticMarkup(<SidebarFooter />))?.[1] ?? null

beforeEach(() => {
  useSessionStore.setState({
    sessions: [
      {
        id: 'tab',
        cwd: '/repo',
        sessionType: 'local',
        claudeMode: true,
        claudeProfileId: 'default',
        model: 'claude-opus-5-5'
      } as never
    ],
    focusedSessionId: 'tab'
  })
})

it('the foot follows the model main pushes after a chip switch', () => {
  initServedToolsEvents()
  // On Opus: the Fable cap is not this tab's; the shared week governs.
  expect(capShown()).toBe('Overall')
  // The person picks Fable from the chip; the CLI applies it; main pushes it.
  for (const cb of g.modelChanged) cb({ id: 'tab', model: 'claude-fable-5-1' })
  expect(useSessionStore.getState().sessions[0].model).toBe('claude-fable-5-1')
  expect(capShown()).toBe('Fable')
  // And back: the foot leaves the Fable cap when the tab leaves Fable.
  for (const cb of g.modelChanged) cb({ id: 'tab', model: 'claude-opus-5-5' })
  expect(capShown()).toBe('Overall')
})

it('an OpenCode tab’s connection line is a control like the usage lines, not plain text (PRDCT-4427)', () => {
  useSessionStore.setState({
    sessions: [
      {
        id: 'oc',
        cwd: '/repo',
        sessionType: 'local',
        claudeMode: false,
        opencodeMode: true,
        connectionId: 'conn-ds',
        connectionLabel: 'DeepSeek'
      } as never
    ],
    focusedSessionId: 'oc'
  })
  const html = renderToStaticMarkup(<SidebarFooter />)
  const line = /<(\w+)[^>]*data-connection-line="conn-ds"[^>]*>/.exec(html)
  // A button (keyboard reach, a click that opens Settings on Connections),
  // with the class the foot's other lines carry.
  expect(line?.[1]).toBe('button')
  expect(line?.[0]).toContain('class="sidebar-footer-line"')
  expect(line?.[0]).toContain('title="OpenCode · Connection: DeepSeek"')
  expect(html).toContain('>OpenCode · DeepSeek</span></button>')
})

// PRDCT-4551: the foot shows the focused tab's own figure, never Pi's total
// of every session: a tab on a connection, that connection's today; a tab on
// none, its harness's own sign-in's. The connection line stays the separate
// control it is.
it('a Pi tab on a connection shows that connection’s today, an OpenCode tab on none its sign-in’s', () => {
  const row = (over: Record<string, unknown>): Record<string, unknown> => ({
    harness: 'pi',
    connectionId: null,
    label: 'x',
    billing: 'plan',
    removed: false,
    requests: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: 0,
    sessions: 0,
    ...over
  })
  useHarnessUsageStore.setState({
    byKey: {
      [`${LOCAL_SERVER_ID}\u0000today`]: {
        status: 'ready',
        readAt: Date.now(),
        view: {
          range: 'today',
          rows: [
            row({ connectionId: 'conn-moon', label: 'Moonshot', requests: 3, totalTokens: 1200 }),
            row({
              connectionId: 'conn-moon-2',
              label: 'Moonshot 2',
              requests: 9,
              totalTokens: 9999
            }),
            row({ label: 'Pi sign-in', billing: 'signIn', requests: 5, totalTokens: 77777 }),
            row({
              harness: 'opencode',
              label: 'OpenCode sign-in',
              // Every record of the day on a provider billed per use.
              billing: 'payPerUse',
              requests: 2,
              totalTokens: 10_400,
              cost: 0.0137
            })
          ],
          unavailable: []
        } as never
      }
    }
  })
  try {
    useSessionStore.setState({
      sessions: [
        {
          id: 'pi',
          cwd: '/repo',
          sessionType: 'local',
          claudeMode: false,
          piMode: true,
          connectionId: 'conn-moon',
          connectionLabel: 'Moonshot'
        } as never
      ],
      focusedSessionId: 'pi'
    })
    const html = renderToStaticMarkup(<SidebarFooter />)
    const line = /<(\w+)[^>]*data-connection-line="conn-moon"[^>]*>/.exec(html)
    expect(line?.[1]).toBe('button')
    expect(line?.[0]).toContain('title="Pi · Connection: Moonshot"')
    expect(html).toContain('>Pi · Moonshot</span></button>')
    // The usage line: that connection's own, on a plan with no cost.
    const usage = /<button[^>]*data-usage-provider="pi"[^>]*>.*?<\/button>/.exec(html)?.[0]
    expect(usage).toContain('data-connection-usage="conn-moon"')
    expect(usage).toContain('>3 requests · 1.2K tokens today</span>')
    expect(usage).not.toContain('$')
    expect(html).not.toContain('9999')
    expect(html).not.toContain('Local totals')
    // The connection line is not the usage line (two controls).
    expect(line?.[0]).not.toContain('data-usage-provider')

    useSessionStore.setState({
      sessions: [
        {
          id: 'oc',
          cwd: '/repo',
          sessionType: 'local',
          claudeMode: false,
          opencodeMode: true
        } as never
      ],
      focusedSessionId: 'oc'
    })
    const oc = renderToStaticMarkup(<SidebarFooter />)
    const ocUsage = /<button[^>]*data-usage-provider="opencode"[^>]*>.*?<\/button>/.exec(oc)?.[0]
    expect(ocUsage).toContain('data-connection-usage="sign-in"')
    // Named, as a connection's line is (PRDCT-4551): whose figure it is.
    expect(ocUsage).toContain('>OpenCode sign-in · 10.4K tokens · $0.01 today</span>')
  } finally {
    useHarnessUsageStore.setState({ byKey: {} })
  }
})

it('an Antigravity tab shows the group of models its model draws on', () => {
  const on = (model: string): string | null => {
    useSessionStore.setState({
      sessions: [
        { id: 'tab', cwd: '/repo', sessionType: 'local', antigravityMode: true, model } as never
      ],
      focusedSessionId: 'tab'
    })
    return capShown()
  }
  expect(on('gemini-4-neon')).toBe('Gemini')
  expect(on('claude-opus-5-5')).toBe('Claude/GPT')
})

it("a Vibe tab shows the headroom of Vibe's monthly window, named Vibe", () => {
  useSessionStore.setState({
    sessions: [
      {
        id: 'tab',
        cwd: '/repo',
        sessionType: 'local',
        vibeMode: true,
        model: 'devstral-2'
      } as never
    ],
    focusedSessionId: 'tab'
  })
  const html = renderToStaticMarkup(<SidebarFooter />)
  const line = /<button[^>]*data-usage-provider="vibe"[^>]*>.*?<\/button>/.exec(html)?.[0]
  expect(line).toContain('data-usage-cap="Monthly · Pro"')
  expect(line).toContain('58% left')
  expect(line).toContain('· Vibe · Monthly · Pro')
  // Never Claude's caps for a Vibe tab.
  expect(html).not.toContain('data-usage-provider="claude"')
})

it('a Vibe tab reads every window Vibe reports, whatever model the tab is on', () => {
  const before = g.vibe.windows
  g.vibe.windows = [
    { ...before[0], usedPercentage: 10 },
    { ...before[0], key: 'vibe-other', label: 'Other', scope: 'Other', usedPercentage: 90 }
  ]
  try {
    useSessionStore.setState({
      sessions: [
        {
          id: 'tab',
          cwd: '/repo',
          sessionType: 'local',
          vibeMode: true,
          model: 'devstral-2'
        } as never
      ],
      focusedSessionId: 'tab'
    })
    expect(capShown()).toBe('Other')
  } finally {
    g.vibe.windows = before
  }
})

describe('a turn that ends reads the usage of its agent again', () => {
  /** The foot mounted (its turn-end watch is an effect), then a tab of
   *  `flag` on `id` working and back to idle; what that ending read. */
  const turnEndsOn = async (
    id: string,
    flag: 'vibeMode' | 'antigravityMode'
  ): Promise<{ vibe: number; antigravity: number }> => {
    g.turnReads.vibe = 0
    g.turnReads.antigravity = 0
    const tab = (agentState: string): never =>
      ({ id, cwd: '/repo', sessionType: 'local', [flag]: true, agentState }) as never
    useSessionStore.setState({ sessions: [tab('idle')], focusedSessionId: null })
    await withFakeDom(async (document) => {
      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container as unknown as HTMLElement)
      try {
        await act(async () => root.render(<SidebarFooter />))
        await act(async () => useSessionStore.setState({ sessions: [tab('working')] }))
        await act(async () => useSessionStore.setState({ sessions: [tab('idle')] }))
      } finally {
        await act(async () => root.unmount())
      }
    })
    return { ...g.turnReads }
  }

  it("a local Vibe tab's turn reads Vibe's usage once", async () => {
    expect(await turnEndsOn('tab', 'vibeMode')).toEqual({ vibe: 1, antigravity: 0 })
  })

  it("a server's Vibe tab's turn reads nothing of this Mac's Vibe", async () => {
    expect(await turnEndsOn(resourceKey('session', 'studio-box', 'tab'), 'vibeMode')).toEqual({
      vibe: 0,
      antigravity: 0
    })
  })

  it("an Antigravity tab's turn still reads Antigravity's, never Vibe's", async () => {
    expect(await turnEndsOn('tab', 'antigravityMode')).toEqual({ vibe: 0, antigravity: 1 })
  })
})
