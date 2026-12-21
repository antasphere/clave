import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { Effect } from 'effect'
import { loadUsageClockScenario } from './usage-clock.fixtures'
import type { SettingsEvent } from '@clave/contract/settings'
import type { Workspace } from '../../shared/workspace-types'
import { ClaudeAccountsManager } from '../claude-accounts'
import { CodexAccountsManager } from '../codex-accounts'
import { AccountUsageManager } from '../usage-manager'
import { PiUsageManager } from '../pi-usage'
import { LaunchProfileManager } from '../launch-profile-manager'
import { PreferencesManager } from '../preferences-manager'
import { WorkspaceManager } from '../workspace-manager'
import { HelperPreferences } from '../helpers/preferences'
import { DecisionPreferences } from '../decisions/preferences'
import { WritingStylesStore, WRITING_STYLES_FILE } from '../writing-styles/store'
import { ElevenLabsIntegration } from '../integrations/elevenlabs'
import type { LoginJob } from '../account-login'
import { electronTestPorts, tempDataDir } from '../ports/testing'
import {
  DEFAULT_ACCOUNT_ID,
  type AntasphereAccountLike,
  type JevLike,
  type LoginJobsLike,
  type SettingsManagers,
  // ── Lane B (harness wave): provider connections ──
  type ProviderConnectionsLike,
  settingsSourceFromManagers
} from './source'
import type { AntasphereAccountStatus } from '../../shared/antasphere-account-types'

const TOKEN = 'sk-ant-oat01-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const READ = { windows: [], fetchedAt: 1 }

let dir: string
let managers: SettingsManagers
/** Every account id the stubbed usage read was asked for. */
let reads: string[]

function build(): SettingsManagers {
  const ports = electronTestPorts(dir)
  const claudeAccounts = new ClaudeAccountsManager(ports)
  const codexAccounts = new CodexAccountsManager(ports)
  const stubRead = (id: string): Promise<typeof READ> => {
    reads.push(id)
    return Promise.resolve(READ)
  }
  return {
    claudeAccounts,
    codexAccounts,
    claudeUsage: new AccountUsageManager(
      {
        ids: () => claudeAccounts.list().map((a) => a.id),
        exists: (id) => !!claudeAccounts.get(id),
        read: stubRead
      },
      DEFAULT_ACCOUNT_ID
    ),
    codexUsage: new AccountUsageManager(
      {
        ids: () => codexAccounts.list().map((a) => a.id),
        exists: (id) => !!codexAccounts.get(id),
        read: stubRead
      },
      DEFAULT_ACCOUNT_ID
    ),
    piUsage: new PiUsageManager(),
    launchProfiles: new LaunchProfileManager(ports),
    preferences: new PreferencesManager(ports),
    workspaces: new WorkspaceManager(ports)
  }
}

function filesUnder(root: string): string[] {
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(root, entry.name)
    if (entry.isDirectory()) return filesUnder(full)
    return entry.isFile() ? [full] : []
  })
}

const job = (provider: 'claude' | 'codex', accountId: string): LoginJob => ({
  id: `job-${accountId}`,
  provider,
  accountId,
  status: 'running',
  url: null,
  awaitingCode: false,
  message: null,
  startedAt: 1
})

beforeEach(() => {
  dir = tempDataDir('clave-settings-source-')
  reads = []
  managers = build()
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('the settings source over the real managers', () => {
  it('emits an account change once, reads with a new token, and keeps the token sealed', async () => {
    const source = settingsSourceFromManagers(managers)
    const events: SettingsEvent[] = []
    source.subscribe((event) => events.push(event))
    const getLimits = vi.spyOn(managers.claudeUsage, 'getLimits')

    const account = await source.claudeAccounts.add('Work')
    const changes = events.filter((e) => e._tag === 'accounts.claude_changed')
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({
      accounts: expect.arrayContaining([expect.objectContaining({ id: account.id, label: 'Work' })])
    })

    const read = await source.claudeAccounts.setToken(account.id, TOKEN)
    expect(read).toEqual(READ)
    expect(getLimits).toHaveBeenCalledWith(account.id, { force: true })
    expect(reads).toEqual([account.id])
    const listed = await source.claudeAccounts.list()
    expect(listed.find((a) => a.id === account.id)).toMatchObject({ hasToken: true })

    const files = filesUnder(dir)
    expect(files).toContain(path.join(dir, 'claude-accounts-credentials.json'))
    for (const file of files) expect(fs.readFileSync(file, 'utf8'), file).not.toContain(TOKEN)
  })

  it('refuses a login where it has no login manager, and has no job to list', async () => {
    const source = settingsSourceFromManagers(managers)
    await expect(source.logins.start('claude', 'a')).rejects.toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'login'
    })
    await expect(source.logins.startApiKey('a', 'sk-test')).rejects.toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'login'
    })
    expect(await source.logins.list()).toEqual([])
    await expect(source.logins.input('j', 'x')).rejects.toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'login'
    })
    await expect(source.logins.cancel('j')).rejects.toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'login'
    })
  })

  it('refuses the app icon without a Dock, and paints it with one', async () => {
    const source = settingsSourceFromManagers(managers)
    await expect(
      Promise.resolve().then(() => source.preferences.setAppIcon('light'))
    ).rejects.toMatchObject({ _tag: 'CapabilityUnavailable', capability: 'appIcon' })
    expect(managers.preferences.get('appIcon')).toBe('dark')

    const applyAppIcon = vi.fn()
    const docked = settingsSourceFromManagers({ ...build(), applyAppIcon })
    await docked.preferences.setAppIcon('light')
    expect(applyAppIcon).toHaveBeenCalledTimes(1)
    expect(applyAppIcon).toHaveBeenCalledWith('light')
    // The second build shares the directory: a fresh manager reads what was written.
    expect(new PreferencesManager(electronTestPorts(dir)).get('appIcon')).toBe('light')
  })

  it('refuses the helpers without a store, and writes them to this host’s with one (PRDCT-4330)', async () => {
    const bare = settingsSourceFromManagers(managers)
    await expect(Promise.resolve().then(() => bare.helpers.list())).rejects.toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'helpers'
    })
    const source = settingsSourceFromManagers({
      ...build(),
      helpers: new HelperPreferences(electronTestPorts(dir))
    })
    const after = await source.helpers.set('tab-title', {
      enabled: false,
      account: { kind: 'machine' }
    })
    expect(after.find((h) => h.id === 'tab-title')).toMatchObject({
      enabled: false,
      account: { kind: 'machine' }
    })
    // On this host's disk: the runner of either process reads it there.
    expect(new HelperPreferences(electronTestPorts(dir)).configFor('tab-title')).toEqual({
      enabled: false,
      claudeProfileId: null
    })
  })

  it('refuses the decisions without a store, and writes them to this host’s with one (PRDCT-5179)', async () => {
    const bare = settingsSourceFromManagers(managers)
    await expect(Promise.resolve().then(() => bare.decisions.list())).rejects.toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'decisions'
    })
    const source = settingsSourceFromManagers({
      ...build(),
      decisions: new DecisionPreferences(electronTestPorts(dir))
    })
    expect((await source.decisions.list()).find((d) => d.id === 'tab-project')).toMatchObject({
      enabled: true
    })
    const after = await source.decisions.set('tab-project', { enabled: false })
    expect(after.find((d) => d.id === 'tab-project')).toMatchObject({ enabled: false })
    // On this host's disk: the runner of either process reads it there.
    expect(new DecisionPreferences(electronTestPorts(dir)).configFor('tab-project')).toEqual({
      enabled: false
    })
    await expect(
      Promise.resolve().then(() => source.decisions.set('nope', { enabled: false }))
    ).rejects.toThrow('There is no decision "nope" on this machine.')
  })

  it('refuses the writing styles without a store, and writes them to this host’s with one (PRDCT-5166)', async () => {
    const bare = settingsSourceFromManagers(managers)
    await expect(Promise.resolve().then(() => bare.writingStyles.list())).rejects.toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'writingStyles',
      message: 'This server keeps no writing styles.'
    })
    const home = tempDataDir('clave-source-claude-home-')
    const source = settingsSourceFromManagers({
      ...build(),
      writingStyles: new WritingStylesStore(electronTestPorts(dir), { claudeHome: () => home })
    })
    const saved = await source.writingStyles.save({
      name: 'Plain',
      description: '',
      text: 'Write plainly.',
      statusCard: false
    })
    expect(saved.styles.at(-1)).toMatchObject({ id: 'plain', builtIn: false })
    expect((await source.writingStyles.setDefault('plain')).defaultStyleId).toBe('plain')
    // On this host's disk: the spawn of either process reads it there.
    expect(JSON.parse(fs.readFileSync(path.join(dir, WRITING_STYLES_FILE), 'utf-8'))).toMatchObject(
      { defaultStyleId: 'plain', styles: [{ id: 'plain' }] }
    )
    await expect(
      Promise.resolve().then(() => source.writingStyles.remove('brief'))
    ).rejects.toThrow('The built-in styles cannot be deleted.')
  })

  it('refuses the integrations without a store, and seals the key on this host with one (PRDCT-4410)', async () => {
    const bare = settingsSourceFromManagers(managers)
    await expect(Promise.resolve().then(() => bare.integrations.read())).rejects.toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'integrations',
      message: 'This server has no integrations.'
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ tier: 'free' }), { status: 200 }))
    )
    try {
      const source = settingsSourceFromManagers({
        ...build(),
        integrations: new ElevenLabsIntegration(electronTestPorts(dir), {
          baseUrl: () => 'http://elevenlabs.test'
        })
      })
      const answer = await source.integrations.setElevenLabsKey('xi-source-test-key')
      expect(answer.elevenLabs).toMatchObject({ configured: true, tier: 'free' })
      expect(JSON.stringify(answer)).not.toContain('xi-source-test-key')
      expect(fs.readFileSync(path.join(dir, 'integrations.json'), 'utf-8')).not.toContain(
        'xi-source-test-key'
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('carries both keys’ statuses in every integrations answer, and refuses Jev without a store (PRDCT-5179)', async () => {
    const jevKeys: string[] = []
    let jevStatus = {
      configured: false,
      setAt: null,
      checkedAt: null,
      lastError: null
    } as ReturnType<JevLike['status']>
    const jev: JevLike = {
      status: () => jevStatus,
      setKey: async (apiKey) => {
        jevKeys.push(apiKey)
        return (jevStatus = { configured: true, setAt: 5, checkedAt: 5, lastError: null })
      },
      check: async () => (jevStatus = { ...jevStatus, checkedAt: 6 }),
      removeKey: async () =>
        (jevStatus = { configured: false, setAt: null, checkedAt: null, lastError: null })
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ tier: 'free' }), { status: 200 }))
    )
    try {
      const integrations = new ElevenLabsIntegration(electronTestPorts(dir), {
        baseUrl: () => 'http://elevenlabs.test'
      })
      const noJev = settingsSourceFromManagers({ ...build(), integrations })
      expect(await noJev.integrations.read()).not.toHaveProperty('jev')
      await expect(
        Promise.resolve().then(() => noJev.integrations.setJevKey('jev-source-test-key'))
      ).rejects.toMatchObject({ _tag: 'CapabilityUnavailable', capability: 'integrations' })
      expect(jevKeys).toEqual([])

      const source = settingsSourceFromManagers({ ...build(), integrations, jev })
      const set = await source.integrations.setJevKey('jev-source-test-key')
      expect(set).toMatchObject({
        elevenLabs: { configured: false },
        jev: { configured: true, setAt: 5 }
      })
      expect(JSON.stringify(set)).not.toContain('jev-source-test-key')
      expect(jevKeys).toEqual(['jev-source-test-key'])
      // An ElevenLabs write keeps the Jev card, and a Jev write the ElevenLabs one.
      const eleven = await source.integrations.setElevenLabsKey('xi-source-test-key')
      expect(eleven).toMatchObject({
        elevenLabs: { configured: true, tier: 'free' },
        jev: { configured: true }
      })
      for (const answer of [
        await source.integrations.read(),
        await source.integrations.checkElevenLabs(),
        await source.integrations.checkJev(),
        await source.integrations.setElevenLabsVoice('v1', 'Voice one', undefined)
      ])
        expect(answer).toMatchObject({
          elevenLabs: { configured: true },
          jev: { configured: true }
        })
      expect(await source.integrations.removeJevKey()).toMatchObject({
        elevenLabs: { configured: true },
        jev: { configured: false }
      })
      expect(await source.integrations.removeElevenLabsKey()).toMatchObject({
        elevenLabs: { configured: false },
        jev: { configured: false }
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('loads the login manager once, and emits its progress', async () => {
    let progress: ((job: LoginJob) => void) | null = null
    const fakeLogins: LoginJobsLike = {
      startClaudeLogin: (accountId) => job('claude', accountId),
      startCodexLogin: (accountId) => job('codex', accountId),
      startCodexApiKeyLogin: async (accountId) => job('codex', accountId),
      sendInput: () => {},
      cancel: () => {},
      list: () => [],
      onProgress: (listener) => {
        progress = listener
        return () => {}
      }
    }
    const logins = vi.fn(async () => fakeLogins)
    const source = settingsSourceFromManagers({ ...managers, logins })
    const events: SettingsEvent[] = []
    source.subscribe((event) => events.push(event))

    expect(await source.logins.start('claude', 'a')).toEqual(job('claude', 'a'))
    expect(await source.logins.start('codex', 'b')).toEqual(job('codex', 'b'))
    expect(logins).toHaveBeenCalledTimes(1)

    expect(progress).not.toBeNull()
    const landed = { ...job('claude', 'a'), status: 'done' as const }
    progress!(landed)
    expect(events).toContainEqual({ _tag: 'accounts.login_progressed', job: landed })
  })

  it('validates the workspace writes and emits a change only for one that landed', async () => {
    const source = settingsSourceFromManagers(managers)
    const events: SettingsEvent[] = []
    source.subscribe((event) => events.push(event))
    const ws1 = { id: 'ws1', name: 'One', rootDir: '/tmp/x', profileFile: null, createdAt: 1 }

    // Every write that lands answers the state's stamp, and the change event
    // carries the same one (PRDCT-3405): a window compares a fold with it.
    const first = await source.workspaces.updateRegistry([ws1], 'w1')
    expect(first).toEqual({
      ok: true,
      workspaces: [ws1],
      pins: [],
      revision: 1,
      instance: expect.any(String)
    })
    const instance = (first as { instance: string }).instance
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      _tag: 'workspaces.state_changed',
      origin: 'w1',
      workspaces: [ws1],
      revision: 1,
      instance
    })
    expect(await source.workspaces.load()).toMatchObject({ revision: 1, instance })

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const bad = { id: 'bad key', name: 'x', rootDir: '', profileFile: null, createdAt: 1 }
    expect(await source.workspaces.updateRegistry([bad], undefined)).toEqual({
      ok: false,
      reason: 'invalid'
    })
    expect(await source.workspaces.updatePins('not a key!', [], undefined)).toEqual({
      ok: false,
      reason: 'invalid-key'
    })
    expect(events).toHaveLength(1)
    error.mockRestore()

    // A refused write bumps nothing: the next landed one is revision 2.
    expect(await source.workspaces.updatePins(null, [{ p: 1 }], undefined)).toEqual({
      ok: true,
      workspaces: [ws1],
      pins: [{ p: 1 }],
      revision: 2,
      instance
    })
    expect(events).toHaveLength(2)
    expect(events[1]).toMatchObject({
      _tag: 'workspaces.state_changed',
      origin: null,
      pins: expect.arrayContaining([{ p: 1 }]),
      revision: 2,
      instance
    })

    await source.workspaces.setLastActive('ws1')
    expect((await source.workspaces.load()).lastActiveWorkspaceId).toBe('ws1')
    // The last-active workspace is not part of what the change event carries,
    // so setting it moves no revision.
    expect((await source.workspaces.load()).revision).toBe(2)
    await source.workspaces.setLastActive('bad key')
    expect((await source.workspaces.load()).lastActiveWorkspaceId).toBeNull()
  })

  // PRDCT-5822: the server adds a workspace itself.
  it('adds a workspace, trusts its root and tells every window; an answer with no change tells nobody', async () => {
    const trusted: string[] = []
    const source = settingsSourceFromManagers({
      ...managers,
      trustRoot: (root) => void trusted.push(root)
    })
    const events: SettingsEvent[] = []
    source.subscribe((event) => events.push(event))
    const root = fs.realpathSync(tempDataDir('clave-source-add-'))
    try {
      const added = await source.workspaces.add({ rootDir: root, key: 'acme' }, undefined)
      expect(added).toMatchObject({
        ok: true,
        created: true,
        workspace: { rootDir: root, key: 'acme' },
        pins: [],
        revision: 1
      })
      const ws = (added as { workspace: Workspace }).workspace
      expect((added as unknown as { workspaces: Workspace[] }).workspaces).toEqual([ws])
      expect(trusted).toEqual([root])
      // An add from a script names no window: every window hears it.
      expect(events).toEqual([
        {
          _tag: 'workspaces.state_changed',
          workspaces: [ws],
          pins: [],
          origin: null,
          revision: 1,
          instance: expect.any(String)
        }
      ])

      // The same root again: answered, nothing written, nothing told, nothing trusted again.
      expect(await source.workspaces.add({ rootDir: root }, 'w1')).toMatchObject({
        ok: true,
        created: false,
        workspace: ws,
        workspaces: [ws],
        revision: 1
      })
      expect(events).toHaveLength(1)
      expect(trusted).toEqual([root])

      // A refusal is an answer, never a throw, and changes nothing.
      expect(await source.workspaces.add({ rootDir: 'relative' }, 'w1')).toEqual({
        ok: false,
        reason: 'not-absolute',
        message: 'Choose an absolute folder.'
      })
      // What a renderer sends over IPC is checked: a key that is not a string is a bad key.
      expect(
        await source.workspaces.add({ rootDir: root, key: 7 as unknown as string }, 'w1')
      ).toMatchObject({ ok: false, reason: 'invalid-key' })
      expect(events).toHaveLength(1)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  // PRDCT-6183: the add names the workspace's Claude account, matched
  // against this server's own accounts.
  it('adds a workspace with its Claude account, replaces it on the same root, and refuses a label naming no account', async () => {
    const source = settingsSourceFromManagers(managers)
    const events: SettingsEvent[] = []
    source.subscribe((event) => events.push(event))
    await source.claudeAccounts.add('Build login')
    await source.claudeAccounts.add('Other login')
    const root = fs.realpathSync(tempDataDir('clave-source-add-'))
    try {
      const added = await source.workspaces.add(
        { rootDir: root, claudeAccount: 'Build login' },
        undefined
      )
      expect(added).toMatchObject({
        ok: true,
        created: true,
        accountChanged: false,
        workspace: { rootDir: root, claudeAccount: 'Build login' }
      })
      expect(events.filter((e) => e._tag === 'workspaces.state_changed')).toHaveLength(1)
      // Another label on the same root replaces it, and every window hears it.
      const replaced = await source.workspaces.add(
        { rootDir: root, claudeAccount: 'Other login' },
        undefined
      )
      expect(replaced).toMatchObject({
        ok: true,
        created: false,
        accountChanged: true,
        workspace: { claudeAccount: 'Other login' }
      })
      const told = events.filter((e) => e._tag === 'workspaces.state_changed')
      expect(told).toHaveLength(2)
      expect(told[1]).toMatchObject({ workspaces: [{ claudeAccount: 'Other login' }] })
      // The same root with no account: as it stands.
      expect(await source.workspaces.add({ rootDir: root }, 'w1')).toMatchObject({
        ok: true,
        created: false,
        accountChanged: false,
        workspace: { claudeAccount: 'Other login' }
      })
      expect(await source.workspaces.add({ rootDir: root, claudeAccount: 'Gone' }, 'w1')).toEqual({
        ok: false,
        reason: 'unknown-account',
        message:
          'No Claude account is labelled "Gone" on this server: add it first (clave account add).'
      })
      expect(
        await source.workspaces.add({ rootDir: root, claudeAccount: 'Default' }, 'w1')
      ).toMatchObject({ ok: false, reason: 'default-account' })
      // What a renderer sends over IPC is checked: a label that is not a string is a bad label.
      expect(
        await source.workspaces.add({ rootDir: root, claudeAccount: 7 as unknown as string }, 'w1')
      ).toMatchObject({ ok: false, reason: 'invalid-account' })
      expect(events.filter((e) => e._tag === 'workspaces.state_changed')).toHaveLength(2)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps a registry entry with a Claude account, and refuses a malformed one (PRDCT-6183)', async () => {
    const source = settingsSourceFromManagers(managers)
    const ws = (claudeAccount: string): Workspace => ({
      id: 'one',
      name: 'one',
      rootDir: '/srv/one',
      profileFile: null,
      createdAt: 1,
      claudeAccount
    })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await source.workspaces.updateRegistry([ws('a\nb')], undefined)).toEqual({
      ok: false,
      reason: 'invalid'
    })
    error.mockRestore()
    expect(await source.workspaces.updateRegistry([ws('Build login')], undefined)).toMatchObject({
      ok: true
    })
    expect((await source.workspaces.load()).workspaces[0].claudeAccount).toBe('Build login')
  })

  it('answers and tells an add whose root the trust store failed to take', async () => {
    const source = settingsSourceFromManagers({
      ...managers,
      trustRoot: () => Promise.reject(new Error('trust store unavailable'))
    })
    const events: SettingsEvent[] = []
    source.subscribe((event) => events.push(event))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const root = fs.realpathSync(tempDataDir('clave-source-add-'))
    try {
      expect(await source.workspaces.add({ rootDir: root }, undefined)).toMatchObject({
        ok: true,
        created: true
      })
      expect(events).toHaveLength(1)
      expect(error).toHaveBeenCalledOnce()
    } finally {
      error.mockRestore()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('names the window that added, and adds with no trust store at all', async () => {
    const source = settingsSourceFromManagers(managers)
    const events: SettingsEvent[] = []
    source.subscribe((event) => events.push(event))
    const root = fs.realpathSync(tempDataDir('clave-source-add-'))
    try {
      expect(await source.workspaces.add({ rootDir: root }, 'w1')).toMatchObject({
        ok: true,
        created: true
      })
      expect(events[0]).toMatchObject({ _tag: 'workspaces.state_changed', origin: 'w1' })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('refuses a registry where two workspaces carry one key, and keeps the key it writes (PRDCT-5822)', async () => {
    const source = settingsSourceFromManagers(managers)
    const ws = (id: string, key?: string): Workspace => ({
      id,
      name: id,
      rootDir: `/srv/${id}`,
      profileFile: null,
      createdAt: 1,
      ...(key !== undefined && { key })
    })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(
      await source.workspaces.updateRegistry([ws('one', 'acme'), ws('two', 'acme')], undefined)
    ).toEqual({ ok: false, reason: 'invalid' })
    expect(await source.workspaces.updateRegistry([ws('one', 'bad key')], undefined)).toEqual({
      ok: false,
      reason: 'invalid'
    })
    error.mockRestore()
    expect((await source.workspaces.load()).workspaces).toEqual([])
    const written = await source.workspaces.updateRegistry(
      [ws('one', 'acme'), ws('two', 'project-a'), ws('three')],
      undefined
    )
    expect(written).toMatchObject({ ok: true })
    expect((await source.workspaces.load()).workspaces.map((w) => w.key)).toEqual([
      'acme',
      'project-a',
      undefined
    ])
    // Written to the state file, read back by a fresh manager.
    const fresh = new WorkspaceManager(electronTestPorts(dir))
    expect(fresh.getWorkspaces().map((w) => w.key)).toEqual(['acme', 'project-a', undefined])
  })

  it('refuses a registry write made against a stamp that has moved on (#241)', async () => {
    const source = settingsSourceFromManagers(managers)
    const ws = (id: string): Workspace => ({
      id,
      name: id,
      rootDir: `/srv/${id}`,
      profileFile: null,
      createdAt: 1
    })
    const read = await source.workspaces.load()
    const base = { revision: read.revision, instance: read.instance }
    // Another writer lands first.
    expect(await source.workspaces.updateRegistry([ws('other')], undefined)).toMatchObject({
      ok: true
    })
    expect(await source.workspaces.updateRegistry([ws('mine')], undefined, base)).toEqual({
      ok: false,
      reason: 'stale'
    })
    expect((await source.workspaces.load()).workspaces.map((w) => w.id)).toEqual(['other'])
    const now = await source.workspaces.load()
    expect(
      await source.workspaces.updateRegistry([ws('other'), ws('mine')], undefined, {
        revision: now.revision,
        instance: now.instance
      })
    ).toMatchObject({ ok: true, revision: now.revision + 1 })
    expect(
      await source.workspaces.updateRegistry([], undefined, {
        revision: now.revision + 1,
        instance: 'gone'
      })
    ).toEqual({ ok: false, reason: 'stale' })
  })

  it('reads the machine login when the usage read names no account', async () => {
    const source = settingsSourceFromManagers(managers)
    const getLimits = vi.spyOn(managers.claudeUsage, 'getLimits')
    await source.usage.readClaude(undefined, false)
    expect(getLimits).toHaveBeenLastCalledWith(DEFAULT_ACCOUNT_ID, { force: false })
    await source.usage.readClaude('', true)
    expect(getLimits).toHaveBeenLastCalledWith('default', { force: true })
    await source.usage.readClaude('abc', true)
    expect(getLimits).toHaveBeenLastCalledWith('abc', { force: true })
  })

  it('reads Vibe’s plan from its manager, and refuses it where the host hands none', async () => {
    const without = settingsSourceFromManagers(managers)
    expect(() => without.usage.readVibe(false)).toThrow('This server reads no Vibe usage.')
    const vibeUsage = { getLimits: vi.fn(async () => READ) }
    const source = settingsSourceFromManagers({ ...managers, vibeUsage })
    expect(await source.usage.readVibe(true)).toEqual(READ)
    expect(vibeUsage.getLimits).toHaveBeenLastCalledWith(undefined, { force: true })
    await source.usage.readVibe(false)
    expect(vibeUsage.getLimits).toHaveBeenLastCalledWith(undefined, { force: false })
  })

  it('emits every usage read, the poller’s included, as an event', async () => {
    const source = settingsSourceFromManagers(managers)
    const events: SettingsEvent[] = []
    source.subscribe((event) => events.push(event))
    const account = await source.claudeAccounts.add('Polled')
    // What the five-minute clock does: a read the window never asked for.
    await managers.claudeUsage.getLimits(account.id, { force: true })
    expect(events).toContainEqual({
      _tag: 'usage.claude_read',
      accountId: account.id,
      result: READ
    })
    await managers.codexUsage.getLimits('default', { force: true })
    expect(events.filter((e) => e._tag === 'usage.codex_read')).toHaveLength(1)
  })

  it('forgets a removed account’s cached read', async () => {
    const source = settingsSourceFromManagers(managers)
    const account = await source.claudeAccounts.add('Gone')
    await source.claudeAccounts.setToken(account.id, TOKEN)
    expect(Object.keys(await source.usage.claudeSnapshot())).toContain(account.id)
    expect(await source.claudeAccounts.remove(account.id)).toBe(true)
    expect(Object.keys(await source.usage.claudeSnapshot())).not.toContain(account.id)
  })

  it('keeps delivering to the other listeners when one throws', async () => {
    const source = settingsSourceFromManagers(managers)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    source.subscribe(() => {
      throw new Error('listener down')
    })
    const second: SettingsEvent[] = []
    source.subscribe((event) => second.push(event))
    await source.claudeAccounts.add('Work')
    expect(second.map((e) => e._tag)).toContain('accounts.claude_changed')
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })
})

describe('the Antasphere account through the source (PRDCT-3259)', () => {
  const status = (phase: 'signed-out' | 'signing-in' | 'signed-in'): AntasphereAccountStatus => ({
    phase,
    account: null,
    issuerHost: 'issuer.test',
    signedInAt: null,
    expiresAt: null,
    renewable: false,
    loginStartedAt: null,
    lastFailure: null,
    secureStorage: true
  })

  it('refuses every account call where it has no login manager: nothing local stands in', async () => {
    const source = settingsSourceFromManagers(managers)
    expect(source.antasphere).toBeDefined()
    for (const call of [
      () => source.antasphere.status(),
      () => source.antasphere.signIn(),
      () => source.antasphere.confirmHandoff({ url: 'https://issuer.test/a', generation: 1 }),
      () => source.antasphere.cancel(),
      () => source.antasphere.signOut(),
      () => source.antasphere.dismiss()
    ]) {
      await expect((async () => call())()).rejects.toMatchObject({
        _tag: 'CapabilityUnavailable',
        capability: 'antasphereAccount'
      })
    }
  })

  it('owns the manager: answers from it, emits its changes once, asks nothing at build', async () => {
    let change: ((s: AntasphereAccountStatus) => void) | null = null
    const calls: string[] = []
    const fake: AntasphereAccountLike = {
      status: () => status('signed-out'),
      start: async () => {
        calls.push('start')
        return {
          status: status('signing-in'),
          handoff: { url: 'https://issuer.test/authorize?state=s', generation: 3 }
        }
      },
      confirmHandoff: (handoff) => {
        calls.push(`confirm:${handoff.generation}`)
        return handoff.generation === 3
      },
      cancel: () => {
        calls.push('cancel')
        return status('signed-out')
      },
      signOut: async () => {
        calls.push('signOut')
        return status('signed-out')
      },
      dismissFailure: () => {
        calls.push('dismiss')
        return status('signed-out')
      },
      onChange: (listener) => {
        change = listener
        return () => {}
      }
    }
    const source = settingsSourceFromManagers({ ...build(), antasphere: fake })
    // Nothing is asked of the manager by building the source: the entry
    // restores the session when its ports can be used, not at module load.
    expect(calls).toEqual([])
    const events: SettingsEvent[] = []
    source.subscribe((event) => events.push(event))
    expect(await source.antasphere.status()).toMatchObject({ phase: 'signed-out' })
    const signedIn = await source.antasphere.signIn()
    expect(signedIn.handoff?.generation).toBe(3)
    expect(await source.antasphere.confirmHandoff(signedIn.handoff!)).toBe(true)
    expect(await source.antasphere.confirmHandoff({ ...signedIn.handoff!, generation: 2 })).toBe(
      false
    )
    await source.antasphere.cancel()
    await source.antasphere.dismiss()
    await source.antasphere.signOut()
    expect(calls).toEqual(['start', 'confirm:3', 'confirm:2', 'cancel', 'dismiss', 'signOut'])
    expect(change).not.toBeNull()
    change!(status('signed-in'))
    expect(events).toEqual([{ _tag: 'accounts.antasphere_changed', status: status('signed-in') }])
  })
})

describe('usage-clock/accounts recording scenario', () => {
  it('polls both live account lists and publishes every read, including accounts added later', async () => {
    const source = settingsSourceFromManagers(managers)
    const events: SettingsEvent[] = []
    source.subscribe((event) => events.push(event))
    const initial = await Effect.runPromise(loadUsageClockScenario(source))
    console.log(
      JSON.stringify({
        scenario: 'usage-clock/accounts',
        runId: initial.runId,
        accounts: initial.values.accounts
      })
    )
    vi.useFakeTimers()
    try {
      managers.claudeUsage.startPolling()
      managers.codexUsage.startPolling()
      await vi.advanceTimersByTimeAsync(5_000)
      const before = reads.length
      const lateClaude = await source.claudeAccounts.add('Late Claude')
      const lateCodex = await source.codexAccounts.add('Late Codex', 'chatgpt')
      await vi.advanceTimersByTimeAsync(295_000)
      expect(reads.length).toBeGreaterThan(before)
      expect(reads).toContain(lateClaude.id)
      expect(reads).toContain(lateCodex.id)
      expect(events).toContainEqual({
        _tag: 'usage.claude_read',
        accountId: lateClaude.id,
        result: READ
      })
      expect(events).toContainEqual({
        _tag: 'usage.codex_read',
        accountId: lateCodex.id,
        result: READ
      })
      managers.claudeUsage.stopPolling()
      managers.codexUsage.stopPolling()
      const stopped = reads.length
      await vi.advanceTimersByTimeAsync(600_000)
      expect(reads).toHaveLength(stopped)
    } finally {
      managers.claudeUsage.stopPolling()
      managers.codexUsage.stopPolling()
      vi.useRealTimers()
    }
  })
})

// ── Lane B (harness wave): provider connections ──
describe('the provider connections through the source (PRDCT-4426)', () => {
  const KEY = 'sk-test-provider-0123456789'
  type Connection = ReturnType<ProviderConnectionsLike['list']>[number]
  const view = (id: string, label: string, hasKey = false): Connection => ({
    id,
    label,
    company: 'moonshot',
    kind: 'key',
    pool: 'moonshot',
    endpoints: [{ wireFormat: 'openai-chat', baseUrl: 'https://provider.example.test/v1' }],
    needsKey: true,
    hasKey,
    keySetAt: hasKey ? 2 : null,
    createdAt: 1
  })
  /** A manager that records each call (never a key) and lets the test fire its change. */
  function fakeManager(): ProviderConnectionsLike & {
    calls: Array<{ method: string; args: unknown[] }>
    fire: (connections: Connection[]) => void
  } {
    const calls: Array<{ method: string; args: unknown[] }> = []
    const listeners = new Set<(connections: Connection[]) => void>()
    return {
      calls,
      fire: (connections) => {
        for (const listener of listeners) listener(connections)
      },
      list: () => {
        calls.push({ method: 'list', args: [] })
        return [view('pc-1', 'Work')]
      },
      add: (input) => {
        calls.push({ method: 'add', args: [input] })
        return view('pc-2', input.label ?? 'Moonshot')
      },
      rename: (id, label) => {
        calls.push({ method: 'rename', args: [id, label] })
        return id === 'pc-1' ? view('pc-1', label) : undefined
      },
      remove: async (id) => {
        calls.push({ method: 'remove', args: [id] })
        return id === 'pc-1'
      },
      setKey: async (id, apiKey) => {
        calls.push({ method: 'setKey', args: [id, apiKey.length] })
        return view(id, 'Work', true)
      },
      onChange: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    }
  }

  it('forwards each call to the manager, and says an unknown connection', async () => {
    const manager = fakeManager()
    const source = settingsSourceFromManagers({
      ...managers,
      providerConnections: async () => manager
    })
    expect(await source.providerConnections.list()).toEqual([view('pc-1', 'Work')])
    const input = { company: 'moonshot' as const, label: 'Kimi', baseUrl: undefined }
    expect(await source.providerConnections.add(input)).toMatchObject({ id: 'pc-2', label: 'Kimi' })
    expect(await source.providerConnections.rename('pc-1', 'Renamed')).toMatchObject({
      label: 'Renamed'
    })
    await expect(
      Promise.resolve().then(() => source.providerConnections.rename('nope', 'x'))
    ).rejects.toThrow(/No such connection/)
    expect(await source.providerConnections.remove('pc-1')).toBe(true)
    const keyed = await source.providerConnections.setKey('pc-1', KEY)
    expect(keyed).toMatchObject({ hasKey: true })
    expect(JSON.stringify(keyed)).not.toContain('sk-test-provider')
    expect(manager.calls.map((c) => c.method)).toEqual([
      'list',
      'add',
      'rename',
      'rename',
      'remove',
      'setKey'
    ])
    expect(manager.calls[1].args).toEqual([input])
    expect(manager.calls[5].args).toEqual(['pc-1', KEY.length])
  })

  it('loads the manager once, at the first call, and emits each change as one accounts.providers_changed', async () => {
    const manager = fakeManager()
    let loads = 0
    const source = settingsSourceFromManagers({
      ...managers,
      providerConnections: async () => {
        loads++
        return manager
      }
    })
    const events: SettingsEvent[] = []
    source.subscribe((event) => events.push(event))
    expect(loads).toBe(0)
    await Promise.all([source.providerConnections.list(), source.providerConnections.list()])
    expect(loads).toBe(1)
    manager.fire([view('pc-1', 'Work', true)])
    expect(events).toEqual([
      { _tag: 'accounts.providers_changed', connections: [view('pc-1', 'Work', true)] }
    ])
  })

  it('refuses them where it has no manager: nothing local stands in', async () => {
    const bare = settingsSourceFromManagers(managers)
    await expect(
      Promise.resolve().then(() => bare.providerConnections.list())
    ).rejects.toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'providerConnections',
      message: 'This server stores no provider connections.'
    })
    await expect(
      Promise.resolve().then(() => bare.providerConnections.setKey('pc-1', KEY))
    ).rejects.toMatchObject({ _tag: 'CapabilityUnavailable' })
  })
})
