/**
 * The launcher's chevron menu (PRDCT-4423): which tool, which model, who
 * pays, one level each. The menu is rendered on the server with the menu
 * primitives replaced by plain elements that draw every level at once and
 * keep the handlers of each item, so a test reads the whole tree in one
 * markup string and "clicks" an item by calling its handler. The machine's
 * source, the stores and the launch path are fakes the test sets.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'

type Handlers = {
  onSelect?: (event?: { preventDefault(): void }) => void
  onClick?: () => void
  onCheckedChange?: (on: boolean) => void
  checked?: boolean
  disabled?: boolean
}

const { select } = vi.hoisted(() => ({
  select:
    <T,>(state: () => T) =>
    (selector: (s: T) => unknown): unknown =>
      selector(state())
}))

const g = vi.hoisted(() => ({
  items: [] as { attrs: Record<string, unknown>; handlers: Handlers }[],
  launches: [] as unknown[],
  pinned: [] as unknown[],
  openSettings: vi.fn(),
  installed: {} as Record<string, boolean>,
  interactionMode: 'chat' as string,
  harnesses: {} as Record<string, { preferredModel?: string; permissionDefault?: string }>,
  accounts: {
    claude: [
      { id: 'work', label: 'Work', title: 'Work', headroom: null },
      { id: 'home', label: 'Home', title: 'Home', headroom: null }
    ],
    codex: [{ id: 'default', label: 'Default', title: 'Default', headroom: null }]
  } as Record<string, { id: string; label: string; title: string; headroom: null }[]>,
  customProfiles: [] as { id: string; name: string; family: string; pi?: { model?: string } }[],
  /** Accounts out of credits for a model: `${account}:${model}`. */
  spent: new Set<string>(),
  /** Stored provider connections of Pi and OpenCode (PRDCT-4496). */
  providerConnections: [] as { id: string; label: string; company: string }[],
  catalog: null as unknown,
  usageLines: {} as Record<string, string>,
  /** What each connection's tabs used today (PRDCT-4551). */
  harnessLines: {} as Record<string, string>,
  /** The Claude account the workspace names (PRDCT-6183), and whether the
   *  source finds it (a label gone suggests no connection). */
  claudeAccount: undefined as string | undefined,
  noSuggestion: false,
  /** The window's active workspace, and the server it belongs to (null: this Mac). */
  active: 'ws',
  activeServer: null as string | null,
  /** The kind the agent button replays. */
  setupKind: 'claude' as string,
  /** The menu's open handlers, as the menu primitive is handed them, the
   *  latest render's last. */
  openMenu: [] as ((open: boolean) => void)[]
}))

vi.mock('@clave/ui/components', () => {
  const dataOf = (props: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(props).filter(([key]) => key.startsWith('data-')))
  const Box = ({ children }: { children?: ReactNode }): ReactNode => <div>{children}</div>
  const Item = (
    props: Record<string, unknown> & Handlers & { children?: ReactNode }
  ): ReactNode => {
    g.items.push({
      attrs: dataOf(props),
      handlers: {
        onSelect: props.onSelect,
        onClick: props.onClick,
        onCheckedChange: props.onCheckedChange,
        checked: props.checked,
        disabled: props.disabled
      }
    })
    return (
      <div
        role="menuitem"
        {...dataOf(props)}
        data-disabled={props.disabled ? 'true' : undefined}
        data-checked={props.checked ? 'true' : undefined}
        title={props.title as string | undefined}
      >
        {props.children}
      </div>
    )
  }
  const Menu = ({
    children,
    onOpenChange
  }: {
    children?: ReactNode
    onOpenChange?: (open: boolean) => void
  }): ReactNode => {
    if (onOpenChange) g.openMenu.push(onOpenChange)
    return <div>{children}</div>
  }
  return {
    DropdownMenu: Menu,
    DropdownMenuTrigger: Box,
    DropdownMenuContent: Box,
    DropdownMenuItem: Item,
    DropdownMenuCheckboxItem: Item,
    DropdownMenuLabel: Box,
    DropdownMenuSeparator: () => <hr />,
    DropdownMenuShortcut: ({ children }: { children?: ReactNode }) => (
      <kbd data-shortcut>{children}</kbd>
    ),
    DropdownMenuSub: ({ children }: { children?: ReactNode }) => <div data-sub="">{children}</div>,
    DropdownMenuSubTrigger: Item,
    DropdownMenuSubContent: Box
  }
})

vi.mock('../../store/agent-store', () => ({ useAgentStore: select(() => ({ agents: [] })) }))
vi.mock('../../store/location-store', () => ({
  useLocationStore: select(() => ({ locations: [] }))
}))
vi.mock('../../store/claude-profile-store', () => ({
  useClaudeProfileStore: select(() => ({ profiles: [], selectedProfileId: 'work' }))
}))
vi.mock('../../store/codex-account-store', () => ({
  useCodexAccountStore: select(() => ({ accounts: [], selectedAccountId: 'default' }))
}))
vi.mock('../../store/usage-store', () => ({
  useClaudeAccountsUsage: select(() => ({ byAccount: {} })),
  useCodexAccountsUsage: select(() => ({ byAccount: {} }))
}))
vi.mock('../../store/workspace-store', () => ({
  useWorkspaceStore: select(() => ({ activeWorkspaceId: g.active })),
  getWorkspaceById: () => ({
    id: g.active,
    rootDir: '/repo',
    ...(g.claudeAccount !== undefined && { claudeAccount: g.claudeAccount })
  }),
  workspaceServer: (id: string | null) => (id === g.active ? g.activeServer : null)
}))
vi.mock('../../store/launch-prefs', () => ({
  useLaunchPrefsStore: select(() => ({ byWorkspace: {} })),
  getLastAgentSetup: () => ({
    kind: g.setupKind,
    dangerousMode: false,
    ...(g.setupKind === 'claude' && { model: 'claude-opus-5-5' })
  })
}))
vi.mock('../../lib/launch-session', () => ({
  launchSession: async (request: unknown) => {
    g.launches.push(request)
    return 'new'
  }
}))
vi.mock('../../store/launch-profile-store', () => ({
  useLaunchProfileStore: select(() => ({ preferences: {} })),
  setWorkspaceLaunchProfile: async (...args: unknown[]) => {
    g.pinned.push(args)
  }
}))
vi.mock('../../store/server-settings-store', () => ({
  loadServerSettings: async () => {},
  startServerSettingsEvents: () => {},
  useServerSettingsStore: select(() => ({ byServer: {} }))
}))
vi.mock('../agents/AgentPickerPopover', () => ({ AgentPickerPopover: () => null }))
vi.mock('../../store/keymap-store', () => ({
  useShortcutLabel: (id: string) => `⌘${id}`
}))
vi.mock('../../store/fleet-store', () => ({
  useFleetStore: select(() => ({ connections: [], statuses: {} }))
}))
vi.mock('../../store/pairing-store', () => ({
  usePairingStore: select(() => ({ servers: {} })),
  pairedServerWorkspaces: () => []
}))
vi.mock('../../store/session-store', () => ({
  useSessionStore: { getState: () => ({ openSettings: g.openSettings }) }
}))
vi.mock('../../store/launch-settings-store', () => ({
  useLaunchSettingsStore: select(() => ({
    interactionMode: g.interactionMode,
    harnesses: g.harnesses
  }))
}))
vi.mock('../../store/agent-updates-store', () => ({
  useAgentUpdatesStore: select(() => ({
    agents: Object.entries(g.installed).map(([id, installed]) => ({ id, installed }))
  }))
}))
vi.mock('../../lib/launch-source', () => {
  const builtIn = (family: string): { id: string; name: string; family: string } => ({
    id: `builtin-${family}`,
    name: family,
    family
  })
  const source = {
    serverId: 'local',
    name: 'This Mac',
    ready: true,
    profilesFor: (family: string) => [
      builtIn(family),
      ...g.customProfiles.filter((p) => p.family === family)
    ],
    selectedProfileId: (family: string) => `builtin-${family}`,
    accounts: (family: string) => g.accounts[family] ?? [],
    selectedAccountId: (family: string) => g.accounts[family]?.[0]?.id ?? null,
    chatProfileId: (family: string) =>
      family === 'claude' || family === 'codex' ? `${family}-chat` : undefined,
    connections: (family: string, model: string | undefined) => {
      const list = (g.accounts[family] ?? []).map((a) => ({
        id: a.id,
        label: a.label,
        headroom: `${a.label} headroom`,
        summary: undefined,
        usable: !g.spent.has(`${a.id}:${model}`),
        suggested: false
      }))
      const pick = g.noSuggestion ? undefined : list.find((c) => c.usable)
      if (pick) pick.suggested = true
      return list
    },
    providerConnections: () => g.providerConnections,
    catalog: () => g.catalog,
    usageLine: (id: string) => g.usageLines[id] ?? null,
    harnessUsageLine: (id: string) => g.harnessLines[id] ?? null
  }
  // A server's source suggests the account its workspace names when it is
  // handed that workspace (`serverLaunchSource`'s fourth argument), as the
  // real one does through `connectionsForModel`; without it, the pool's pick.
  const serverSource = (
    serverId: string,
    name: string,
    _settings: unknown,
    workspaceId?: unknown
  ): typeof source => ({
    ...source,
    serverId,
    name,
    connections: (family: string, model: string | undefined) => {
      const list = source.connections(family, model)
      const named =
        family === 'claude' && workspaceId === g.active && g.claudeAccount !== undefined
          ? list.find((c) => c.label === g.claudeAccount)
          : undefined
      return named ? list.map((c) => ({ ...c, suggested: c.id === named.id })) : list
    }
  })
  return { localLaunchSource: () => source, serverLaunchSource: serverSource }
})

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { FakeNode, withFakeDom } from '../../lib/fake-dom'
import { SessionLauncher } from './SessionLauncher'

const render = (): string => {
  g.items = []
  return renderToStaticMarkup(<SessionLauncher onRemoteLaunch={() => {}} />)
}
const item = (attr: string, value?: string): { handlers: Handlers } => {
  const found = g.items.find((i) =>
    value === undefined ? attr in i.attrs : i.attrs[attr] === value
  )
  if (!found) throw new Error(`no item ${attr}=${value}`)
  return found
}
const rows = (html: string): string[] =>
  [...html.matchAll(/data-harness-row="([^"]+)"/g)].map((m) => m[1])
const launched = (): { setup: Record<string, unknown> } =>
  g.launches.at(-1) as { setup: Record<string, unknown> }

beforeEach(() => {
  g.launches = []
  g.pinned = []
  g.openSettings.mockReset()
  g.installed = {}
  g.interactionMode = 'chat'
  g.harnesses = {}
  g.customProfiles = []
  g.spent = new Set()
  g.providerConnections = []
  g.catalog = null
  g.usageLines = {}
  g.harnessLines = {}
  g.claudeAccount = undefined
  g.noSuggestion = false
  g.active = 'ws'
  g.activeServer = null
  g.setupKind = 'claude'
  g.openMenu = []
  vi.stubGlobal('window', {})
})

describe("the agent button's account, in a workspace naming a Claude account (PRDCT-6183)", () => {
  const agentTitle = (html: string): string =>
    /data-launcher-agent="[^"]*"[^>]*title="([^"]*)"|title="([^"]*)"[^>]*data-launcher-agent/
      .exec(html)
      ?.slice(1)
      .find(Boolean) ?? ''
  it('names the label as written, not found, when the source finds no account of it', () => {
    g.claudeAccount = 'Gone login'
    g.noSuggestion = true
    expect(agentTitle(render())).toContain('Gone login (not found)')
  })
  it('says how many accounts carry the label when it is on more than one', () => {
    const claude = g.accounts.claude
    g.accounts.claude = [
      { id: 'a1', label: 'Build login', title: 'Build login', headroom: null },
      { id: 'a2', label: 'Build login', title: 'Build login', headroom: null }
    ]
    try {
      g.claudeAccount = 'Build login'
      g.noSuggestion = true
      expect(agentTitle(render())).toContain('Build login (2 accounts)')
    } finally {
      g.accounts.claude = claude
    }
  })
  it("on a server's workspace, names that server's account of the label, not the pool's pick", () => {
    const claude = g.accounts.claude
    g.accounts.claude = [
      { id: 'srv-other', label: 'Other login', title: 'Other login', headroom: null },
      { id: 'srv-build', label: 'Build login', title: 'Build login', headroom: null }
    ]
    try {
      g.active = 'clave-owner:workspace:srv:acme'
      g.activeServer = 'srv'
      g.claudeAccount = 'Build login'
      expect(agentTitle(render())).toContain('· Build login —')
    } finally {
      g.accounts.claude = claude
    }
  })
  it('a Codex button never says "(not found)", whatever the workspace names', () => {
    const codex = g.accounts.codex
    g.accounts.codex = [
      { id: 'default', label: 'Default', title: 'Default', headroom: null },
      { id: 'k2', label: 'Second key', title: 'Second key', headroom: null }
    ]
    try {
      g.setupKind = 'codex'
      g.claudeAccount = 'Gone login'
      g.noSuggestion = true
      const title = agentTitle(render())
      expect(title).not.toContain('(not found)')
      expect(title).toContain('· Default —')
    } finally {
      g.accounts.codex = codex
    }
  })
  it('names the suggested account when the label is found, and the selection elsewhere, as before', () => {
    g.claudeAccount = 'Build login'
    expect(agentTitle(render())).toContain('· Work —')
    g.claudeAccount = undefined
    g.noSuggestion = true
    expect(agentTitle(render())).toContain('· Work —')
  })
})

describe('the rows are the installed harnesses', () => {
  it('lists the six harnesses by name in table order, none checked yet counting as installed', () => {
    const html = render()
    expect(rows(html)).toEqual(['claude', 'codex', 'antigravity', 'pi', 'opencode', 'vibe'])
    for (const name of ['Claude Code', 'Codex', 'Antigravity', 'Pi', 'OpenCode', 'Mistral Vibe'])
      expect(html).toContain(name)
    // The old variant rows are gone; Agents lives inside the Claude Code row.
    expect(html).not.toContain('skip permissions)')
    expect(html).not.toContain('YOLO')
    expect(html).not.toContain('Claude Agents')
    expect(html).toContain('Agents…')
    expect(html).toContain('⌘newClaude')
    expect(html).toContain('⌘newPi')
  })

  it('drops a harness a check found missing', () => {
    g.installed = { codex: false, antigravity: true }
    expect(rows(render())).toEqual(['claude', 'antigravity', 'pi', 'opencode', 'vibe'])
  })

  it('says so when no harness is installed, and opens the harness settings', () => {
    g.installed = {
      claude: false,
      codex: false,
      antigravity: false,
      pi: false,
      opencode: false,
      vibe: false
    }
    const html = render()
    expect(rows(html)).toEqual([])
    expect(html).toContain('No harness installed')
    expect(item('data-no-harness').handlers.disabled).toBe(true)
    item('data-install-harness').handlers.onSelect!()
    expect(g.openSettings).toHaveBeenCalledWith('agents')
  })
})

describe('a click on a row launches at once', () => {
  // A row names no profile: the transport comes from the interaction mode on
  // the launch road (`transportProfileFor`, launch-session.ts), the same for
  // the agent button and the shortcuts (the verifier's round 1 found the
  // rows alone followed the mode).
  it('runs the preferred model, naming no profile, so the launch road derives the transport', async () => {
    g.harnesses = { claude: { preferredModel: 'claude-fable-5-1[1m]' } }
    render()
    item('data-harness-row', 'claude').handlers.onClick!()
    await Promise.resolve()
    expect(launched().setup).toEqual({
      kind: 'claude',
      dangerousMode: false,
      model: 'claude-fable-5-1[1m]'
    })
    // The transport is not a pick: it never becomes the workspace's profile.
    expect(g.pinned).toEqual([])
  })

  it('names no model when none is preferred, whatever the mode', async () => {
    g.interactionMode = 'terminal'
    render()
    item('data-harness-row', 'codex').handlers.onClick!()
    await Promise.resolve()
    expect(launched().setup).toEqual({ kind: 'codex', dangerousMode: false })
  })

  it('Antigravity’s row opens its models and still launches on a click', async () => {
    render()
    item('data-harness-row', 'antigravity').handlers.onClick!()
    await Promise.resolve()
    expect(launched().setup).toEqual({ kind: 'antigravity', dangerousMode: false })
  })

  it('Mistral Vibe’s row launches a Vibe tab on its preferred model', async () => {
    g.harnesses = { vibe: { preferredModel: 'devstral-2' } }
    render()
    item('data-harness-row', 'vibe').handlers.onClick!()
    await Promise.resolve()
    expect(launched().setup).toEqual({ kind: 'vibe', dangerousMode: false, model: 'devstral-2' })
  })

  it('Agents… starts claude agents, with no profile named', async () => {
    render()
    item('data-harness-agents').handlers.onSelect!()
    await Promise.resolve()
    expect(launched().setup).toEqual({ kind: 'claude-agents', dangerousMode: false })
  })
})

describe('hover: the models, then who pays', () => {
  it('offers the Claude models, the preferred one checked', () => {
    g.harnesses = { claude: { preferredModel: 'claude-opus-5-5' } }
    const html = render()
    for (const name of ['Opus 5.5', 'Fable 5.1', 'Sonnet 5.5', 'Haiku 4.5'])
      expect(html).toContain(name)
    expect(html).toMatch(/data-harness-model="claude-opus-5-5"[^]*?<svg/)
  })

  it('disables a model no connection has credits for, with the hint', () => {
    g.spent = new Set(['work:claude-fable-5-1[1m]', 'home:claude-fable-5-1[1m]'])
    const html = render()
    expect(item('data-harness-model', 'claude-fable-5-1[1m]').handlers.disabled).toBe(true)
    expect(html).toContain('No connection with Fable credits')
    expect(item('data-harness-model', 'claude-opus-5-5').handlers.disabled).toBeFalsy()
  })

  it('lists the connections for a model, the suggested one badged, and launches on the one picked', async () => {
    g.spent = new Set(['work:claude-opus-5-5'])
    const html = render()
    const opus = html.slice(html.indexOf('data-harness-model="claude-opus-5-5"'))
    const connections = opus.slice(0, opus.indexOf('data-harness-model="claude-fable-5-1[1m]"'))
    expect(connections).toMatch(/data-harness-connection="home" data-suggested="true"/)
    expect(connections).toContain('Suggested')
    expect(connections).toContain('Home headroom')
    const home = g.items.find(
      (i) =>
        i.attrs['data-harness-connection'] === 'home' && i.handlers.onSelect && !i.handlers.disabled
    )!
    home.handlers.onSelect!()
    await Promise.resolve()
    expect(launched().setup).toEqual({
      kind: 'claude',
      dangerousMode: false,
      model: 'claude-opus-5-5',
      claudeProfileId: 'home'
    })
  })

  it('a single connection makes the model a click item, with no connections level', () => {
    const html = render()
    // Codex has one account here: no codex connection rows.
    expect(html).not.toContain('data-harness-connection="default"')
    // Its models are read from its CLI when the menu opens.
    expect(item('data-harness-model', 'loading').handlers.disabled).toBe(true)
  })

  it('Pi offers its default and the models its saved profiles pin, with no connections', async () => {
    g.customProfiles = [{ id: 'pi-local', name: 'Local', family: 'pi', pi: { model: 'qwen3' } }]
    render()
    item('data-harness-model', 'qwen3').handlers.onSelect!()
    await Promise.resolve()
    expect(launched().setup).toMatchObject({ kind: 'pi', model: 'qwen3' })
    expect(launched().setup).not.toHaveProperty('claudeProfileId')
    item('data-harness-model', 'default').handlers.onSelect!()
    await Promise.resolve()
    expect(launched().setup).not.toHaveProperty('model')
  })
})

describe('Pi and OpenCode on a stored provider connection (PRDCT-4496)', () => {
  const catalog = {
    fetchedAt: 1,
    stale: false,
    providers: [
      {
        id: 'deepseek',
        name: 'DeepSeek',
        models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat', reasoning: false, toolCall: true }]
      }
    ]
  }

  it('without a connection, OpenCode offers its default alone and nothing else changes', () => {
    const html = render()
    expect(html).toContain('data-harness-row="opencode"')
    expect(html).not.toContain('data-harness-connection="c1"')
  })

  it('lists the catalogue models of a connection, the connection under each with its usage line', async () => {
    g.providerConnections = [{ id: 'c1', label: 'My DeepSeek', company: 'deepseek' }]
    g.catalog = catalog
    g.usageLines = { c1: 'Pay per use' }
    g.harnessLines = { c1: '10.4K tokens · $0.01 today' }
    const html = render()
    // OpenCode is the last row: its submenu runs to the end of the markup.
    const opencode = html.slice(html.indexOf('data-harness-row="opencode"'))
    expect(opencode).toContain('data-harness-model="deepseek-chat"')
    expect(opencode).toContain('DeepSeek Chat')
    expect(opencode).toMatch(/data-harness-connection="c1"[^]*?My DeepSeek[^]*?Pay per use/)
    // PRDCT-4551: the connection's own usage, a line of its own beside the
    // provider's, never mixed into it.
    expect(opencode).toMatch(
      /Pay per use<\/span><span[^>]*data-connection-usage="c1"[^>]*>10\.4K tokens · \$0\.01 today<\/span>/
    )
    expect(opencode).not.toContain('Suggested')
    const rowsOf = g.items.filter((i) => i.attrs['data-harness-connection'] === 'c1')
    // Pi and OpenCode, each under its default and its catalogue model.
    expect(rowsOf).toHaveLength(4)
    rowsOf.at(-1)!.handlers.onSelect!()
    await Promise.resolve()
    expect(launched().setup).toEqual({
      kind: 'opencode',
      dangerousMode: false,
      model: 'deepseek-chat',
      connectionId: 'c1',
      connectionLabel: 'My DeepSeek'
    })
  })

  it('says loading while the catalogue is read', () => {
    g.providerConnections = [{ id: 'c1', label: 'My DeepSeek', company: 'deepseek' }]
    g.catalog = 'loading'
    render()
    expect(
      g.items.filter((i) => i.attrs['data-harness-model'] === 'loading').length
    ).toBeGreaterThanOrEqual(2)
  })
})

describe('Skip permissions, a switch under each harness that can skip (PRDCT-4659)', () => {
  // The switch arms the launches picked after it; the real menu proves that
  // flow end to end (tests/e2e/launcher-submenu-aim.spec.mjs), since this
  // static render keeps no state between two clicks.
  const switches = (): { id: string; handlers: Handlers }[] =>
    g.items
      .filter((i) => typeof i.attrs['data-harness-skip-permissions'] === 'string')
      .map((i) => ({
        id: i.attrs['data-harness-skip-permissions'] as string,
        handlers: i.handlers
      }))
  const titleOf = (html: string, id: string): string =>
    new RegExp(`data-harness-skip-permissions="${id}"[^>]*title="([^"]*)"`).exec(html)?.[1] ?? ''

  it('sits under the harnesses whose CLI can start without prompts, off, naming the shortcut', () => {
    const html = render()
    expect(switches().map((s) => s.id)).toEqual(['claude', 'codex', 'opencode', 'vibe'])
    expect(switches().every((s) => !s.handlers.checked && !s.handlers.disabled)).toBe(true)
    expect(titleOf(html, 'claude')).toContain(
      '⌘newDangerousClaude starts one on the default model.'
    )
    expect(titleOf(html, 'codex')).toContain('⌘newYoloCodex starts one on the default model.')
    expect(titleOf(html, 'opencode')).not.toContain('starts one')
    // Mistral Vibe has no default shortcut, as OpenCode.
    expect(titleOf(html, 'vibe')).not.toContain('starts one')
  })

  it('keeps the menu open when turned on, so a model or a connection is picked next', () => {
    render()
    const preventDefault = vi.fn()
    switches()[0].handlers.onSelect!({ preventDefault })
    expect(preventDefault).toHaveBeenCalled()
    expect(switches()[0].handlers.onCheckedChange).toBeTypeOf('function')
  })

  it('is on and fixed when the default rung already skips, and the row says so', () => {
    expect(render()).not.toContain('data-harness-skips-permissions')
    g.harnesses = { claude: { permissionDefault: 'bypassPermissions' } }
    const html = render()
    expect(html).toContain('data-harness-skips-permissions="claude"')
    expect(html).not.toContain('data-harness-skips-permissions="codex"')
    const claude = switches().find((s) => s.id === 'claude')!
    expect(claude.handlers.checked).toBe(true)
    expect(claude.handlers.disabled).toBe(true)
    // Another rung is not a skip.
    g.harnesses = { codex: { permissionDefault: 'workspace-write' } }
    expect(render()).not.toContain('data-harness-skips-permissions')
  })
})

describe('Advanced: the saved launch profiles', () => {
  it('appears only beside a saved profile, never lists a chat twin, and pins the one picked', async () => {
    expect(render()).not.toContain('data-harness-advanced')
    g.customProfiles = [
      { id: 'work', name: 'Work CLI', family: 'claude' },
      { id: 'chat:claude:work', name: 'Work CLI (chat)', family: 'claude' },
      { id: 'claude-chat', name: 'Claude (chat)', family: 'claude' }
    ]
    const html = render()
    expect(html).toContain('data-harness-advanced="claude"')
    expect(html).toContain('data-launch-profile-entry="work"')
    expect(html).not.toContain('data-launch-profile-entry="chat:claude:work"')
    expect(html).not.toContain('data-launch-profile-entry="claude-chat"')
    item('data-launch-profile-entry', 'work').handlers.onSelect!()
    await Promise.resolve()
    expect(launched().setup).toMatchObject({ kind: 'claude', launchProfileId: 'work' })
    expect(g.pinned).toEqual([['ws', 'claude', 'work']])
  })
  it('beside a saved Vibe profile, lists it and never the Vibe chats: the mode opens those', () => {
    g.customProfiles = [
      { id: 'own', name: 'Own Vibe', family: 'vibe' },
      { id: 'chat:vibe:own', name: 'Own Vibe (chat)', family: 'vibe' },
      { id: 'vibe-chat', name: 'Mistral Vibe (chat)', family: 'vibe' }
    ]
    const html = render()
    expect(html).toContain('data-harness-advanced="vibe"')
    expect(html).toContain('data-launch-profile-entry="own"')
    expect(html).not.toContain('data-launch-profile-entry="chat:vibe:own"')
    expect(html).not.toContain('data-launch-profile-entry="vibe-chat"')
  })
})

describe('the agent button says what a click does', () => {
  it('reads harness · model · connection', () => {
    const html = render()
    expect(html).toContain('New session — Claude Code · Opus 5.5 · Work')
  })
})

describe("Mistral Vibe's models, read from Vibe at every opening of the menu", () => {
  type Models = { id: string; label: string }[]
  /** The launcher mounted, the menu opened once with `read` answering the
   *  model lists; what the Vibe row offers after the answer landed. */
  const opened = async (
    read: (adapterId: string) => Promise<Models> | undefined
  ): Promise<{ asked: string[]; offered: { id: string; label: string }[] }> => {
    const asked: string[] = []
    let offeredAfter: { id: string; label: string }[] = []
    await withFakeDom(async (document) => {
      // The menu is measured when it opens: the fake DOM has no layout.
      Object.assign(FakeNode.prototype, { getBoundingClientRect: () => ({ left: 0 }) })
      Object.assign(globalThis, {
        electronAPI: {
          adaptersModels: (adapterId: string) => {
            asked.push(adapterId)
            return read(adapterId)
          }
        }
      })
      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container as unknown as HTMLElement)
      const offered = (): { id: string; label: string }[] => {
        const row = container.all().find((n) => n.attributes['data-harness-row'] === 'vibe')!
        return row
          .parentNode!.all()
          .filter((n) => 'data-harness-model' in n.attributes)
          .map((n) => ({ id: n.attributes['data-harness-model']!, label: n.textContent }))
      }
      try {
        await act(async () => root.render(<SessionLauncher onRemoteLaunch={() => {}} />))
        await act(async () => g.openMenu.at(-1)!(true))
        offeredAfter = offered()
        await act(async () => root.unmount())
      } finally {
        delete (globalThis as Record<string, unknown>).electronAPI
        delete (FakeNode.prototype as unknown as Record<string, unknown>).getBoundingClientRect
      }
    })
    return { asked, offered: offeredAfter }
  }
  const none = (): Promise<Models> => Promise.resolve([])

  it('says loading until the list is read', () => {
    const html = render()
    const vibe = html.slice(html.indexOf('data-harness-row="vibe"'))
    expect(vibe.slice(0, vibe.indexOf('data-harness-skip-permissions'))).toContain(
      'data-harness-model="loading"'
    )
  })

  it("asks main for the list of Vibe's chat adapter, beside Antigravity's", async () => {
    const { asked } = await opened(none)
    expect(asked).toContain('vibe-chat')
    expect(asked).toContain('antigravity-chat')
  })

  it('offers Default and then each model Vibe lists, by its alias', async () => {
    const { offered } = await opened((adapterId) =>
      adapterId === 'vibe-chat'
        ? Promise.resolve([
            { id: 'devstral-2', label: 'Devstral 2' },
            { id: 'mistral-medium-3', label: 'Mistral Medium 3' }
          ])
        : none()
    )
    expect(offered).toEqual([
      { id: 'default', label: 'Default' },
      { id: 'devstral-2', label: 'Devstral 2' },
      { id: 'mistral-medium-3', label: 'Mistral Medium 3' }
    ])
  })

  it('offers Default alone when the list could not be read', async () => {
    const { offered } = await opened((adapterId) =>
      adapterId === 'vibe-chat' ? Promise.reject(new Error('Sign in')) : none()
    )
    expect(offered).toEqual([{ id: 'default', label: 'Default' }])
  })

  it('offers Default alone when Vibe lists no model', async () => {
    const { offered } = await opened(none)
    expect(offered).toEqual([{ id: 'default', label: 'Default' }])
  })
})
