import { describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { sessionManager } from './sessions/session-manager'
import { EchoAdapter } from './sessions/adapters/echo-adapter'
import { syncPluginAdapters } from './sessions/plugin-adapters'
import type { PluginRecord } from './plugins/plugin-store'
import {
  LaunchProfileManager,
  defaultViewFor,
  eventsProfile,
  isEchoLaunchProfile
} from './launch-profile-manager'
import { eachTestPorts, electronTestPorts } from './ports/testing'

type TestPorts = ReturnType<ReturnType<typeof eachTestPorts>[number][1]>

const PROFILES_FILE = 'agent-launch-profiles.json'

function withManager(
  makePorts: () => TestPorts,
  test: (manager: LaunchProfileManager, ports: TestPorts) => void
): void {
  const ports = makePorts()
  try {
    test(new LaunchProfileManager(ports), ports)
  } finally {
    fs.rmSync(ports.dir, { recursive: true, force: true })
  }
}

describe.each(eachTestPorts())('LaunchProfileManager on %s', (_name, makePorts) => {
  // OpenCode's and Pi's saved profiles have a chat form too (lane D, PRDCT-4427),
  // and Mistral Vibe's, run through the `vibe-acp` beside its command.
  it.each(['claude', 'codex', 'opencode', 'pi', 'vibe'] as const)(
    'offers a %s chat variant using the saved command and arguments',
    (family) => {
      const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
      const lookup = vi.spyOn(sessionManager, 'getAdapter').mockReturnValue(new EchoAdapter())
      try {
        Object.defineProperty(process, 'platform', { value: 'darwin' })
        withManager(makePorts, (manager, ports) => {
          const profile = {
            id: 'work',
            name: 'Work',
            family,
            command: ['wrapper', 'arg with spaces', family],
            additionalArgs: ['--profile', 'work']
          }
          manager.upsert(profile)
          const id = `chat:${family}:work`
          expect(manager.getPreferences().customProfiles).toContainEqual(
            expect.objectContaining({
              ...profile,
              id,
              name: 'Work (chat)',
              sourceProfileId: 'work'
            })
          )
          expect(manager.resolve(family, null, id).command).toEqual(profile.command)
          expect(manager.resolve(family, null, id).additionalArgs).toEqual(profile.additionalArgs)
          expect(eventsProfile(id)?.adapterId).toBe(`${family}-chat`)
          expect(defaultViewFor(id)).toBe('clave.chat-view/chat')
          manager.setGlobalDefault(family, id)
          manager.setWorkspaceDefault('workspace', family, id)
          const reloaded = new LaunchProfileManager(ports)
          expect(reloaded.resolve(family, 'workspace').id).toBe(id)
          // A preferences round trip must not persist synthetic profile copies.
          reloaded.replace(reloaded.getPreferences())
          const stored = JSON.parse(
            fs.readFileSync(path.join(ports.dir, PROFILES_FILE), 'utf8')
          ).customProfiles
          expect(stored).toContainEqual(profile)
          expect(stored.some((item: { id: string }) => item.id === id)).toBe(false)
          expect(reloaded.resolve(family, 'workspace').id).toBe(id)
          reloaded.upsert({ ...profile, command: ['updated', family] })
          expect(reloaded.resolve(family, 'workspace').command).toEqual(['updated', family])
          const preferences = reloaded.delete('work')
          expect(preferences.globalDefaults[family]).toBeUndefined()
          expect(preferences.workspaceOverrides.workspace[family]).toBeUndefined()
          expect(() => reloaded.resolve(family, null, id)).toThrow(/no longer exists/)
        })
      } finally {
        Object.defineProperty(process, 'platform', platform)
        lookup.mockRestore()
      }
    }
  )

  it('persists custom profiles with global and workspace defaults', () => {
    withManager(makePorts, (manager, ports) => {
      manager.upsert({
        id: 'tokenops-claude',
        name: 'Claude through TokenOps',
        family: 'claude',
        command: ['tokenops', 'run', '--', 'env', '-u', 'ANTHROPIC_API_KEY', 'claude'],
        additionalArgs: []
      })
      manager.setGlobalDefault('claude', 'tokenops-claude')
      manager.setWorkspaceDefault('workspace-1', 'claude', 'tokenops-claude')

      const reloaded = new LaunchProfileManager(ports)
      expect(reloaded.resolve('claude').command).toEqual([
        'tokenops',
        'run',
        '--',
        'env',
        '-u',
        'ANTHROPIC_API_KEY',
        'claude'
      ])
      expect(reloaded.resolve('claude', 'workspace-1').id).toBe('tokenops-claude')
      if (process.platform !== 'win32')
        expect(fs.statSync(path.join(ports.dir, PROFILES_FILE)).mode & 0o777).toBe(0o600)
    })
  })

  it('removes stale defaults when a custom profile is deleted', () => {
    withManager(makePorts, (manager) => {
      manager.upsert({
        id: 'pi-custom',
        name: 'Pi custom',
        family: 'pi',
        command: ['pi'],
        additionalArgs: []
      })
      manager.setGlobalDefault('pi', 'pi-custom')
      manager.setWorkspaceDefault('workspace-1', 'pi', 'pi-custom')

      const preferences = manager.delete('pi-custom')
      expect(preferences.customProfiles).toEqual([])
      expect(preferences.globalDefaults.pi).toBeUndefined()
      expect(preferences.workspaceOverrides['workspace-1']?.pi).toBeUndefined()
      expect(manager.resolve('pi', 'workspace-1').id).toBe('builtin-pi')
    })
  })

  it('falls back to built-ins when persisted JSON is malformed', () => {
    withManager(makePorts, (_manager, ports) => {
      fs.writeFileSync(path.join(ports.dir, PROFILES_FILE), '{nope')
      expect(new LaunchProfileManager(ports).resolve('codex').id).toBe('builtin-codex')
    })
  })

  it('does not allow a custom profile to replace an immutable built-in', () => {
    withManager(makePorts, (manager) => {
      expect(() =>
        manager.upsert({
          id: 'builtin-claude',
          name: 'Replaced Claude',
          family: 'claude',
          command: ['other-claude'],
          additionalArgs: []
        })
      ).toThrow('Invalid launch profile')
      expect(manager.resolve('claude').command).toEqual(['claude'])
    })
  })

  it('rejects malformed workspace override keys', () => {
    withManager(makePorts, (manager) => {
      for (const key of [
        '../other',
        'clave-owner:workspace:server-1',
        'clave-owner:workspace:server-1:ws:extra',
        'clave-owner:session:server-1:ws',
        'clave-owner:workspace:server%2D1:ws',
        `clave-owner:workspace:server-1:${'w'.repeat(200)}`
      ])
        expect(() => manager.setWorkspaceDefault(key, 'pi', 'builtin-pi'), key).toThrow(
          'Invalid workspace id'
        )
    })
  })

  it('keeps a default for a workspace that lives on a Clave server (#241)', () => {
    withManager(makePorts, (manager) => {
      const key = 'clave-owner:workspace:server-1:ws-on-server'
      manager.setWorkspaceDefault(key, 'pi', 'builtin-pi')
      expect(manager.getPreferences().workspaceOverrides[key]).toEqual({ pi: 'builtin-pi' })
      manager.setWorkspaceDefault(key, 'pi', null)
      expect(manager.getPreferences().workspaceOverrides[key]).toEqual({})
    })
  })
})

it('echo detection is a non-throwing predicate and resolution does not clone preferences', () => {
  const clone = vi.spyOn(globalThis, 'structuredClone')
  try {
    expect(isEchoLaunchProfile('dev-echo-adapter')).toBe(false)
    expect(isEchoLaunchProfile('builtin-claude')).toBe(false)
    expect(isEchoLaunchProfile(null)).toBe(false)
    withManager(electronTestPorts, (manager) =>
      expect(manager.resolve('claude').id).toBe('builtin-claude')
    )
    expect(clone).not.toHaveBeenCalled()
  } finally {
    clone.mockRestore()
  }
})

it('lists event profiles only with registered adapters and hides Claude chat on Windows', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const lookup = vi.spyOn(sessionManager, 'getAdapter').mockReturnValue(undefined)
  try {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    withManager(electronTestPorts, (manager) => {
      expect(manager.getPreferences().customProfiles).toEqual([])
      lookup.mockReturnValue(new EchoAdapter())
      expect(manager.getPreferences().customProfiles.map((profile) => profile.id)).toEqual([
        'claude-chat',
        'codex-chat',
        'antigravity-chat',
        'opencode-chat',
        'pi-chat',
        'vibe-chat'
      ])
      expect(
        manager.getPreferences().customProfiles.find((profile) => profile.id === 'vibe-chat')
      ).toMatchObject({
        name: 'Mistral Vibe (chat)',
        family: 'vibe',
        command: ['vibe'],
        adapterId: 'vibe-chat'
      })
      Object.defineProperty(process, 'platform', { value: 'win32' })
      expect(manager.getPreferences().customProfiles.map((profile) => profile.id)).toEqual([
        'codex-chat',
        'antigravity-chat',
        'opencode-chat',
        'pi-chat',
        'vibe-chat'
      ])
      expect(() => manager.setGlobalDefault('claude', 'claude-chat')).toThrow(
        'Unknown launch profile'
      )
    })
  } finally {
    Object.defineProperty(process, 'platform', platform)
    lookup.mockRestore()
  }
})

it('keeps the development echo profile exclusive to the Claude family', async () => {
  const argv = process.argv.slice()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clave-echo-family-'))
  try {
    process.argv.push('--dev-echo-adapter')
    vi.resetModules()
    const { LaunchProfileManager: DevManager } = await import('./launch-profile-manager')
    const manager = new DevManager(electronTestPorts(dir))
    expect(() => manager.setGlobalDefault('codex', 'dev-echo-adapter')).toThrow(/Claude-family/)
    expect(manager.setGlobalDefault('claude', 'dev-echo-adapter').globalDefaults.claude).toBe(
      'dev-echo-adapter'
    )
  } finally {
    process.argv.splice(0, process.argv.length, ...argv)
    fs.rmSync(dir, { recursive: true, force: true })
    vi.resetModules()
  }
})

/** A store record for a plugin contributing one adapter, as the registry reads it. */
function adapterPlugin(enabled: boolean): PluginRecord {
  return {
    id: 'acme.agent',
    version: '1.0.0',
    source: 'bundled',
    enabled,
    permissionsGranted: ['sessions.write'],
    installedAt: new Date().toISOString(),
    directory: '/tmp/acme-agent',
    contentDigest: 'digest',
    status: 'active',
    panels: [],
    actions: [],
    commands: [],
    toolbar: [],
    generation: 0,
    manifest: {
      id: 'acme.agent',
      name: 'Acme agent',
      version: '1.0.0',
      kind: 'plugin',
      engines: { clave: '>=1.0.0' },
      ui: 'none',
      uiEntry: undefined,
      permissions: ['sessions.write'],
      contributes: {
        panels: [],
        commands: [],
        toolbar: [],
        sidebarSections: [],
        views: [],
        marks: [],
        actions: [],
        adapters: [
          {
            id: 'acme-agent',
            name: 'Acme (plugin)',
            entry: 'provider.cjs',
            command: ['acme', '--stdio'],
            capabilities: { permissions: true, questions: false, resume: false }
          }
        ]
      }
    } as PluginRecord['manifest']
  }
}

it('refuses a stored default whose plugin is switched off, instead of starting a terminal', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const echo = new EchoAdapter()
  const lookup = vi
    .spyOn(sessionManager, 'getAdapter')
    .mockImplementation((id: string) =>
      id === 'claude-chat' || id === 'codex-chat' ? echo : undefined
    )
  try {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    syncPluginAdapters({ list: () => [adapterPlugin(true)] })
    withManager(electronTestPorts, (manager) => {
      manager.setGlobalDefault('claude', 'acme-agent')
      expect(manager.resolve('claude').id).toBe('acme-agent')
      // Switched off, the stored default still points at it. The shared resolver
      // would hand back the family's built-in, which is a terminal Claude.
      syncPluginAdapters({ list: () => [adapterPlugin(false)] })
      expect(() => manager.resolve('claude')).toThrow(
        'Acme (plugin) is not enabled; enable it in Settings → Plugins'
      )
      // Uninstalled entirely, it is still named rather than silently replaced.
      syncPluginAdapters({ list: () => [] })
      expect(() => manager.resolve('claude')).toThrow('Acme (plugin) is no longer installed')
      // A workspace override is the same story.
      manager.setWorkspaceDefault('workspace-1', 'claude', null)
      expect(() => manager.resolve('claude', 'workspace-1')).toThrow('no longer installed')
    })
  } finally {
    syncPluginAdapters({ list: () => [] })
    Object.defineProperty(process, 'platform', { value: platform.value })
    lookup.mockRestore()
  }
})

it('leaves an ordinary deleted profile to the built-in fallback', () => {
  withManager(electronTestPorts, (manager) => {
    manager.upsert({
      id: 'gone-custom',
      name: 'Gone',
      family: 'claude',
      command: ['x'],
      additionalArgs: []
    })
    manager.setGlobalDefault('claude', 'gone-custom')
    manager.delete('gone-custom')
    // Nothing to name and nothing to refuse: this is what the fallback is for.
    expect(manager.resolve('claude').id).toBe('builtin-claude')
  })
})

it('derives a launch profile from an enabled adapter plugin and hides it once disabled', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const echo = new EchoAdapter()
  const lookup = vi
    .spyOn(sessionManager, 'getAdapter')
    .mockImplementation((id: string) =>
      id === 'claude-chat' || id === 'codex-chat' ? echo : undefined
    )
  try {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    syncPluginAdapters({ list: () => [adapterPlugin(true)] })
    withManager(electronTestPorts, (manager) => {
      const profiles = manager.getPreferences().customProfiles
      expect(profiles.map((profile) => profile.id)).toEqual([
        'claude-chat',
        'codex-chat',
        'acme-agent'
      ])
      const acme = profiles.find((profile) => profile.id === 'acme-agent')!
      // The command is the manifest's, verbatim, and the profile joins the Claude family.
      expect(acme.command).toEqual(['acme', '--stdio'])
      expect(acme.name).toBe('Acme (plugin)')
      expect(acme.family).toBe('claude')
      expect(manager.resolve('claude', null, 'acme-agent').id).toBe('acme-agent')
      // It is an events profile, so it is reserved against a user-authored one.
      expect(() =>
        manager.upsert({
          id: 'acme-agent',
          name: 'Mine',
          family: 'claude',
          command: ['mine'],
          additionalArgs: []
        })
      ).toThrow('Reserved events profile')
    })
    syncPluginAdapters({ list: () => [adapterPlugin(false)] })
    withManager(electronTestPorts, (manager) => {
      expect(manager.getPreferences().customProfiles.map((profile) => profile.id)).toEqual([
        'claude-chat',
        'codex-chat'
      ])
    })
    // Disabled hides new launches; the id still resolves to its adapter, so a
    // stale launch is refused by name instead of silently starting a shell.
    expect(eventsProfile('acme-agent')?.adapterId).toBe('acme-agent')
  } finally {
    syncPluginAdapters({ list: () => [] })
    Object.defineProperty(process, 'platform', platform)
    lookup.mockRestore()
  }
})
// A one-shot Clave runs for a session (its tab's title) must start the Claude
// CLI, whatever the session runs: found when the chat spec's echo fixture was
// handed the one-shot and printed its arguments back as the tab's name.
describe('the profile that starts the Claude CLI for a one-shot', () => {
  const work = {
    id: 'work',
    name: 'Work',
    family: 'claude' as const,
    command: ['/opt/agents/claude-work', '--profile', 'work'],
    additionalArgs: ['--add-dir', '/tmp']
  }
  function onDarwinWithChat(test: () => void): void {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const echo = new EchoAdapter()
    const lookup = vi
      .spyOn(sessionManager, 'getAdapter')
      .mockImplementation((id: string) =>
        id === 'claude-chat' || id === 'codex-chat' ? echo : undefined
      )
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin' })
      test()
    } finally {
      syncPluginAdapters({ list: () => [] })
      Object.defineProperty(process, 'platform', { value: platform.value })
      lookup.mockRestore()
    }
  }

  it("a Claude session's own profile, terminal or chat, carrying its command", () => {
    onDarwinWithChat(() =>
      withManager(electronTestPorts, (manager) => {
        manager.upsert(work)
        expect(manager.resolveClaudeCli(null, 'work').command).toEqual(work.command)
        expect(manager.resolveClaudeCli(null, 'chat:claude:work').command).toEqual(work.command)
        expect(manager.resolveClaudeCli(null, 'claude-chat').command).toEqual(['claude'])
        expect(manager.resolveClaudeCli(null, 'builtin-claude').id).toBe('builtin-claude')
      })
    )
  })

  it("another family's chat is named by the workspace's default Claude", () => {
    onDarwinWithChat(() =>
      withManager(electronTestPorts, (manager) => {
        manager.upsert(work)
        manager.setGlobalDefault('claude', 'work')
        expect(manager.resolveClaudeCli(null, 'codex-chat').id).toBe('work')
        manager.setWorkspaceDefault('ws-1', 'claude', 'builtin-claude')
        expect(manager.resolveClaudeCli('ws-1', 'codex-chat').id).toBe('builtin-claude')
      })
    )
  })

  it("a plugin's agent as the default, on or off, yields the built-in claude", () => {
    onDarwinWithChat(() =>
      withManager(electronTestPorts, (manager) => {
        syncPluginAdapters({ list: () => [adapterPlugin(true)] })
        manager.setGlobalDefault('claude', 'acme-agent')
        expect(manager.resolve('claude').id).toBe('acme-agent')
        expect(manager.resolveClaudeCli(null, 'acme-agent').command).toEqual(['claude'])
        expect(manager.resolveClaudeCli(null, undefined).id).toBe('builtin-claude')
        // Switched off, `resolve` refuses the stored default by name; the title
        // is not worth that refusal.
        syncPluginAdapters({ list: () => [adapterPlugin(false)] })
        expect(() => manager.resolve('claude')).toThrow()
        expect(manager.resolveClaudeCli(null, undefined).id).toBe('builtin-claude')
      })
    )
  })

  it('a deleted profile falls through to the default', () => {
    onDarwinWithChat(() =>
      withManager(electronTestPorts, (manager) => {
        manager.upsert(work)
        manager.setGlobalDefault('claude', 'work')
        expect(manager.resolveClaudeCli(null, 'chat:claude:gone').id).toBe('work')
        expect(manager.resolveClaudeCli(null, 'gone').id).toBe('work')
      })
    )
  })
})

describe('the view a profile opens its sessions in', () => {
  it('names the chat view on both built-in chat profiles', () => {
    expect(eventsProfile('claude-chat')?.viewId).toBe('clave.chat-view/chat')
    expect(eventsProfile('codex-chat')?.viewId).toBe('clave.chat-view/chat')
    expect(defaultViewFor('claude-chat')).toBe('clave.chat-view/chat')
    expect(defaultViewFor('codex-chat')).toBe('clave.chat-view/chat')
  })
  it('names none for a terminal profile, an unknown one, or nothing at all', () => {
    for (const id of ['claude-terminal', 'tokenops-claude', 'dev-echo-adapter', null, undefined])
      expect(defaultViewFor(id)).toBeUndefined()
  })
})

// Lane D (PRDCT-4427): OpenCode in the chat view, over the ACP adapter.
describe('the OpenCode chat profile', () => {
  it('is offered when its adapter is registered, and not otherwise', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const echo = new EchoAdapter()
    let registered = true
    const lookup = vi
      .spyOn(sessionManager, 'getAdapter')
      .mockImplementation((id: string) =>
        id === 'claude-chat' || id === 'codex-chat' || (registered && id === 'opencode-chat')
          ? echo
          : undefined
      )
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin' })
      withManager(electronTestPorts, (manager) => {
        const ids = (): string[] =>
          manager.getPreferences().customProfiles.map((profile) => profile.id)
        expect(ids()).toEqual(['claude-chat', 'codex-chat', 'opencode-chat'])
        const chat = manager.resolve('opencode', null, 'opencode-chat')
        expect(chat).toMatchObject({
          id: 'opencode-chat',
          name: 'OpenCode (chat)',
          family: 'opencode',
          command: ['opencode'],
          additionalArgs: []
        })
        registered = false
        expect(ids()).toEqual(['claude-chat', 'codex-chat'])
      })
    } finally {
      Object.defineProperty(process, 'platform', platform)
      lookup.mockRestore()
    }
  })
  it('resolves through eventsProfile, the built-in and the chat form of a saved profile', () => {
    expect(eventsProfile('opencode-chat')).toMatchObject({
      adapterId: 'opencode-chat',
      family: 'opencode',
      viewId: 'clave.chat-view/chat'
    })
    expect(eventsProfile('chat:opencode:mine')).toMatchObject({
      id: 'chat:opencode:mine',
      adapterId: 'opencode-chat',
      sourceProfileId: 'mine'
    })
    expect(defaultViewFor('opencode-chat')).toBe('clave.chat-view/chat')
  })
})

// Lane D (PRDCT-4427): Pi in the chat view, over its own rpc mode.
describe('the Pi chat profile', () => {
  it('is offered when its adapter is registered, and not otherwise', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const echo = new EchoAdapter()
    let registered = true
    const lookup = vi
      .spyOn(sessionManager, 'getAdapter')
      .mockImplementation((id: string) =>
        id === 'claude-chat' || (registered && id === 'pi-chat') ? echo : undefined
      )
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin' })
      withManager(electronTestPorts, (manager) => {
        const ids = (): string[] =>
          manager.getPreferences().customProfiles.map((profile) => profile.id)
        expect(ids()).toEqual(['claude-chat', 'pi-chat'])
        expect(manager.resolve('pi', null, 'pi-chat')).toMatchObject({
          id: 'pi-chat',
          name: 'Pi (chat)',
          family: 'pi',
          command: ['pi'],
          additionalArgs: []
        })
        registered = false
        expect(ids()).toEqual(['claude-chat'])
      })
    } finally {
      Object.defineProperty(process, 'platform', platform)
      lookup.mockRestore()
    }
  })
  it('resolves through eventsProfile, the built-in and the chat form of a saved profile', () => {
    expect(eventsProfile('pi-chat')).toMatchObject({
      adapterId: 'pi-chat',
      family: 'pi',
      viewId: 'clave.chat-view/chat'
    })
    expect(eventsProfile('chat:pi:mine')).toMatchObject({
      id: 'chat:pi:mine',
      adapterId: 'pi-chat',
      sourceProfileId: 'mine'
    })
    expect(defaultViewFor('pi-chat')).toBe('clave.chat-view/chat')
  })
})
