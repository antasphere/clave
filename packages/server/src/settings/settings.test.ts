import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startEmbedded, type EmbeddedServer } from '../embedded'
import { FakeSource, Peer } from '../test-support'
import { FakeSettingsSource } from './test-support'

let server: EmbeddedServer
let fake: FakeSettingsSource

const headers = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json'
})
const get = (path: string): Promise<Response> =>
  fetch(`${server.url}${path}`, { headers: headers(server.token) })
const post = (path: string, body: unknown): Promise<Response> =>
  fetch(`${server.url}${path}`, {
    method: 'POST',
    headers: headers(server.token),
    body: JSON.stringify(body)
  })

beforeEach(async () => {
  fake = new FakeSettingsSource()
  server = await startEmbedded({
    ports: { sessions: new FakeSource(), settings: fake },
    helloTimeoutMs: 200
  })
})
afterEach(async () => {
  await server.stop()
})

describe('the settings group of the HTTP API', () => {
  it('lists the Claude accounts, and adds one', async () => {
    const empty = await get('/accounts/claude')
    expect(empty.status).toBe(200)
    expect(await empty.json()).toEqual([])
    const added = await post('/accounts/claude', { label: 'Work' })
    expect([200, 201]).toContain(added.status)
    const account = (await added.json()) as { id: string }
    expect(account).toMatchObject({ label: 'Work', hasToken: false })
    const listed = await get('/accounts/claude')
    expect(listed.status).toBe(200)
    expect(await listed.json()).toEqual([account])
  })

  it('hands the token to the source and to no answer', async () => {
    const { id } = (await (await post('/accounts/claude', { label: 'Work' })).json()) as {
      id: string
    }
    const set = await post('/accounts/claude/token', {
      id,
      token: 'sk-ant-oat01-secret-for-the-test'
    })
    expect(set.status).toBe(200)
    const text = await set.text()
    expect(text).not.toContain('sk-ant')
    expect(Array.isArray((JSON.parse(text) as { windows: unknown }).windows)).toBe(true)
    expect(fake.secrets).toEqual(['sk-ant-oat01-secret-for-the-test'])
    const listed = await get('/accounts/claude')
    const listedText = await listed.text()
    expect(listedText).not.toContain('sk-ant')
    expect(JSON.parse(listedText)).toEqual([expect.objectContaining({ id, hasToken: true })])
  })

  it('passes the usage parameters through, decoded', async () => {
    expect((await get('/usage/claude?accountId=a&force=true')).status).toBe(200)
    expect(fake.calls.at(-1)).toEqual({ method: 'usage.readClaude', args: ['a', true] })
    expect((await get('/usage/claude')).status).toBe(200)
    expect(fake.calls.at(-1)).toEqual({ method: 'usage.readClaude', args: [undefined, false] })
    expect((await get('/usage/antigravity?force=true')).status).toBe(200)
    expect(fake.calls.at(-1)).toEqual({ method: 'usage.readAntigravity', args: [true] })
    const vibe = await get('/usage/vibe?force=true')
    expect(vibe.status).toBe(200)
    expect(fake.calls.at(-1)).toEqual({ method: 'usage.readVibe', args: [true] })
    expect(await vibe.json()).toMatchObject({ windows: [{ usedPercentage: 40 }] })
    expect((await get('/usage/vibe')).status).toBe(200)
    expect(fake.calls.at(-1)).toEqual({ method: 'usage.readVibe', args: [false] })
    const pi = await get('/usage/pi?range=7d')
    expect(pi.status).toBe(200)
    expect(fake.calls.at(-1)).toEqual({ method: 'usage.readPi', args: ['7d'] })
    expect(await pi.json()).toMatchObject({ range: '7d' })
    expect((await get('/usage/pi?range=never')).status).toBe(400)
  })

  it('answers a refused capability as the declared failure, the secret in no answer', async () => {
    fake.refuse.login = true
    const login = await post('/accounts/login', { provider: 'claude', accountId: 'a' })
    expect(login.status).toBe(422)
    const body = (await login.json()) as { message: string }
    expect(body).toMatchObject({ _tag: 'CapabilityUnavailable', capability: 'login' })
    expect(body.message.length).toBeGreaterThan(0)

    const apiKey = await post('/accounts/login/api-key', { accountId: 'a', apiKey: 'sk-test-key' })
    expect(apiKey.status).toBe(422)
    const apiKeyText = await apiKey.text()
    expect(apiKeyText).not.toContain('sk-test-key')
    expect(JSON.parse(apiKeyText)).toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'login'
    })
    expect(fake.secrets).toContain('sk-test-key')

    // Typing into or cancelling a login a server does not run is refused the same way.
    expect((await post('/accounts/login/input', { jobId: 'j', text: 'code' })).status).toBe(422)
    expect((await post('/accounts/login/cancel', { jobId: 'j' })).status).toBe(422)

    fake.refuse.appIcon = true
    const icon = await post('/preferences/app-icon', { icon: 'light' })
    expect(icon.status).toBe(422)
    expect(await icon.json()).toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'appIcon'
    })

    fake.refuse = {}
    const started = await post('/accounts/login', { provider: 'claude', accountId: 'a' })
    expect([200, 201]).toContain(started.status)
    expect(await started.json()).toMatchObject({ status: 'running', provider: 'claude' })
    const iconSet = await post('/preferences/app-icon', { icon: 'light' })
    expect([200, 204]).toContain(iconSet.status)
  })

  it('recognises a plain tagged refusal, and only where the definition declares it', async () => {
    Object.assign(fake.usage, {
      readPi: () => {
        throw { _tag: 'CapabilityUnavailable', capability: 'usage', message: 'nope' }
      }
    })
    // ReadPiUsage declares no failure: a refusal there is a defect.
    expect((await get('/usage/pi?range=7d')).status).toBe(500)

    Object.assign(fake.preferences, {
      setAppIcon: () => {
        throw { _tag: 'CapabilityUnavailable', capability: 'appIcon', message: 'plain' }
      }
    })
    const icon = await post('/preferences/app-icon', { icon: 'light' })
    expect(icon.status).toBe(422)
    expect(await icon.json()).toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'appIcon',
      message: 'plain'
    })
  })

  it('answers a manager’s refusal as the declared failure with its sentence, on a command only', async () => {
    const { id } = (await (await post('/accounts/claude', { label: 'Work' })).json()) as {
      id: string
    }
    const refused = await post('/accounts/claude/token', { id, token: 'not-a-token' })
    expect(refused.status).toBe(422)
    expect(await refused.json()).toEqual({
      _tag: 'SettingsRefused',
      message: 'That does not look like a Claude Code token (expected sk-ant-…).'
    })
    // A subclass of Error is not a refusal: a TypeError in the source is a defect.
    Object.assign(fake.claudeAccounts, {
      clearToken: () => {
        throw new TypeError('bug')
      }
    })
    expect((await post('/accounts/claude/token/clear', { id })).status).toBe(500)
    // A query never refuses: a plain Error there is a defect too.
    Object.assign(fake.claudeAccounts, {
      migrated: () => {
        throw new Error('no')
      }
    })
    expect((await get('/accounts/claude/migrated')).status).toBe(500)
  })

  it('answers a source that throws as a defect, never an empty list', async () => {
    Object.assign(fake.claudeAccounts, {
      list: () => {
        throw new Error('boom')
      }
    })
    expect((await get('/accounts/claude')).status).toBe(500)
  })

  it('refuses a payload the bus cannot decode', async () => {
    expect((await post('/accounts/claude', {})).status).toBe(400)
  })
})

describe('the helpers on the server (PRDCT-4330)', () => {
  it('lists the host’s helpers and writes one field, passing only what was sent', async () => {
    const listed = await get('/helpers')
    expect(listed.status).toBe(200)
    expect(await listed.json()).toEqual({ helpers: fake.helperList })
    const set = await post('/helpers', { helperId: 'tab-title', model: 'sonnet' })
    expect(set.status).toBe(200)
    expect(await set.json()).toEqual({
      helpers: [expect.objectContaining({ id: 'tab-title', model: 'sonnet', enabled: true })]
    })
    expect(fake.calls.filter((c) => c.method === 'helpers.set')).toEqual([
      { method: 'helpers.set', args: ['tab-title', { model: 'sonnet' }] }
    ])
    const off = await post('/helpers', {
      helperId: 'tab-title',
      enabled: false,
      model: null,
      account: { kind: 'account', accountId: 'helpers' }
    })
    expect(await off.json()).toEqual({
      helpers: [
        expect.objectContaining({
          enabled: false,
          model: 'haiku',
          account: { kind: 'account', accountId: 'helpers' }
        })
      ]
    })
    expect(fake.calls.at(-1)?.args).toEqual([
      'tab-title',
      { enabled: false, model: null, account: { kind: 'account', accountId: 'helpers' } }
    ])
  })

  it('refuses an unknown helper with its sentence, and an account it cannot decode', async () => {
    const unknown = await post('/helpers', { helperId: 'nope', enabled: false })
    expect(unknown.status).toBe(422)
    expect(await unknown.json()).toEqual({
      _tag: 'SettingsRefused',
      message: 'There is no helper "nope" on this machine.'
    })
    expect(
      (await post('/helpers', { helperId: 'tab-title', account: { kind: 'someone' } })).status
    ).toBe(400)
  })
})

describe('the decisions on the server (PRDCT-5179)', () => {
  it('lists the host’s decisions and switches one, passing only what was sent', async () => {
    const listed = await get('/decisions')
    expect(listed.status).toBe(200)
    expect(await listed.json()).toEqual({ decisions: fake.decisionList })
    const off = await post('/decisions', { id: 'tab-project', enabled: false })
    expect(off.status).toBe(200)
    expect(await off.json()).toEqual({
      decisions: [expect.objectContaining({ id: 'tab-project', enabled: false })]
    })
    const untouched = await post('/decisions', { id: 'tab-project' })
    expect(await untouched.json()).toEqual({
      decisions: [expect.objectContaining({ id: 'tab-project', enabled: false })]
    })
    expect(fake.calls.filter((c) => c.method === 'decisions.set')).toEqual([
      { method: 'decisions.set', args: ['tab-project', { enabled: false }] },
      { method: 'decisions.set', args: ['tab-project', {}] }
    ])
  })

  it('refuses an unknown decision with its sentence, and a switch it cannot decode', async () => {
    const unknown = await post('/decisions', { id: 'nope', enabled: false })
    expect(unknown.status).toBe(422)
    expect(await unknown.json()).toEqual({
      _tag: 'SettingsRefused',
      message: 'There is no decision "nope" on this machine.'
    })
    expect((await post('/decisions', { id: 'tab-project', enabled: 'yes' })).status).toBe(400)
  })
})

describe('the writing styles on the server (PRDCT-5166)', () => {
  it('lists the host’s styles, every field, and saves a draft as it was sent', async () => {
    fake.styles = { ...fake.styles, claudeOutputStyle: { name: 'Field notes' } }
    const listed = await get('/writing-styles')
    expect(listed.status).toBe(200)
    expect(await listed.json()).toEqual(fake.styles)
    const draft = {
      name: 'Plain',
      description: 'Plainly.',
      text: 'Write plainly.',
      statusCard: true
    }
    const saved = await post('/writing-styles', draft)
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({
      styles: [{ id: 'brief' }, { id: 'plain', ...draft, builtIn: false }],
      claudeOutputStyle: { name: 'Field notes' }
    })
    expect(fake.calls.filter((c) => c.method === 'writingStyles.save')).toEqual([
      { method: 'writingStyles.save', args: [draft] }
    ])
    await post('/writing-styles', { ...draft, id: 'plain', name: 'Plainer' })
    expect(fake.calls.at(-1)?.args).toEqual([{ ...draft, id: 'plain', name: 'Plainer' }])
  })

  it('sets and clears the default, deletes and imports, each answering the view', async () => {
    const set = await post('/writing-styles/default', { id: 'brief' })
    expect(set.status).toBe(200)
    expect(await set.json()).toMatchObject({ defaultStyleId: 'brief' })
    expect(await (await post('/writing-styles/default', { id: null })).json()).toMatchObject({
      defaultStyleId: null
    })
    expect(fake.calls.at(-1)).toEqual({ method: 'writingStyles.setDefault', args: [null] })
    const removed = await post('/writing-styles/delete', { id: 'brief' })
    expect(await removed.json()).toMatchObject({ styles: [] })
    expect(fake.calls.at(-1)).toEqual({ method: 'writingStyles.remove', args: ['brief'] })
    const imported = await post('/writing-styles/import-claude', {})
    expect(imported.status).toBe(422)
    expect(await imported.json()).toEqual({
      _tag: 'SettingsRefused',
      message: 'Claude Code has no output style of yours to import.'
    })
  })

  it('refuses with the store’s sentence, and a draft it cannot decode', async () => {
    const unknown = await post('/writing-styles/default', { id: 'gone' })
    expect(unknown.status).toBe(422)
    expect(await unknown.json()).toEqual({
      _tag: 'SettingsRefused',
      message: 'This style no longer exists.'
    })
    expect((await post('/writing-styles', { name: 'No text' })).status).toBe(400)
  })
})

describe('the integrations on the server (PRDCT-4410)', () => {
  const KEY = 'xi-server-test-key'
  it('hands the ElevenLabs key to the source and to no answer', async () => {
    const before = await get('/integrations')
    expect(before.status).toBe(200)
    expect(await before.json()).toMatchObject({ elevenLabs: { configured: false } })
    const set = await post('/integrations/elevenlabs/key', { apiKey: KEY })
    expect(set.status).toBe(200)
    const text = await set.text()
    expect(text).not.toContain(KEY)
    expect(JSON.parse(text)).toMatchObject({ elevenLabs: { configured: true, tier: 'creator' } })
    expect(fake.secrets).toEqual([KEY])
    expect(fake.calls.find((c) => c.method === 'integrations.setElevenLabsKey')?.args).toEqual([])
    expect(await (await get('/integrations')).text()).not.toContain(KEY)
  })

  it('checks, lists the voices, sets one with its model, and removes the key', async () => {
    await post('/integrations/elevenlabs/key', { apiKey: KEY })
    expect((await post('/integrations/elevenlabs/check', {})).status).toBe(200)
    const voices = await get('/integrations/elevenlabs/voices')
    expect(voices.status).toBe(200)
    expect(await voices.json()).toEqual({
      voices: [
        { voiceId: 'v1', name: 'Voice one', category: 'premade', labels: {}, previewUrl: null }
      ]
    })
    const voice = await post('/integrations/elevenlabs/voice', {
      voiceId: 'v1',
      voiceName: 'Voice one',
      modelId: 'eleven_multilingual_v2'
    })
    expect(await voice.json()).toMatchObject({
      elevenLabs: { voiceId: 'v1', voiceName: 'Voice one', modelId: 'eleven_multilingual_v2' }
    })
    expect(
      (
        await post('/integrations/elevenlabs/voice', {
          voiceId: 'v1',
          voiceName: 'Voice one',
          modelId: 'eleven_v9'
        })
      ).status
    ).toBe(400)
    const removed = await post('/integrations/elevenlabs/remove', {})
    expect(await removed.json()).toMatchObject({ elevenLabs: { configured: false } })
  })

  it('says a refusal in its sentence, and a host with none as unavailable', async () => {
    const voices = await get('/integrations/elevenlabs/voices')
    expect(voices.status).toBe(422)
    expect(await voices.json()).toEqual({
      _tag: 'SettingsRefused',
      message: 'No ElevenLabs key on this machine.'
    })
    fake.refuse.integrations = true
    const read = await get('/integrations')
    expect(read.status).toBe(422)
    expect(await read.json()).toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'integrations'
    })
    expect((await post('/integrations/elevenlabs/key', { apiKey: KEY })).status).toBe(422)
    expect(fake.secrets).toEqual([])
  })
})

describe('the Jev key on the server (PRDCT-5179)', () => {
  const KEY = 'jev-server-test-key'
  it('hands the key to the source and to no answer, and keeps the other card', async () => {
    const before = await get('/integrations')
    expect(await before.json()).toMatchObject({
      elevenLabs: { configured: false },
      jev: { configured: false }
    })
    const set = await post('/integrations/jev/key', { apiKey: KEY })
    expect(set.status).toBe(200)
    const text = await set.text()
    expect(text).not.toContain(KEY)
    expect(JSON.parse(text)).toMatchObject({
      elevenLabs: { configured: false },
      jev: { configured: true, setAt: 1 }
    })
    expect(fake.secrets).toEqual([KEY])
    expect(fake.calls.find((c) => c.method === 'integrations.setJevKey')?.args).toEqual([])
    expect(await (await get('/integrations')).text()).not.toContain(KEY)
  })

  it('checks and removes the key', async () => {
    await post('/integrations/jev/key', { apiKey: KEY })
    const checked = await post('/integrations/jev/check', {})
    expect(checked.status).toBe(200)
    expect(await checked.json()).toMatchObject({ jev: { configured: true, checkedAt: 2 } })
    const removed = await post('/integrations/jev/remove', {})
    expect(await removed.json()).toMatchObject({ jev: { configured: false, setAt: null } })
  })

  it('says a refusal in its sentence, and a host with none as unavailable', async () => {
    const check = await post('/integrations/jev/check', {})
    expect(check.status).toBe(422)
    expect(await check.json()).toEqual({
      _tag: 'SettingsRefused',
      message: 'No Jev key on this machine.'
    })
    fake.refuse.integrations = true
    const set = await post('/integrations/jev/key', { apiKey: KEY })
    expect(set.status).toBe(422)
    expect(await set.json()).toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'integrations'
    })
    expect((await post('/integrations/jev/remove', {})).status).toBe(422)
    expect(fake.secrets).toEqual([])
  })
})

describe('the settings events on the push channel', () => {
  const welcomed = async (): Promise<Peer> => {
    const peer = new Peer(server.url.replace('http', 'ws') + '/push')
    await peer.opened
    peer.send({ _tag: 'hello', token: server.token, client: 'test' })
    expect(await peer.next()).toMatchObject({ _tag: 'welcome', serverId: server.serverId })
    expect(await peer.next()).toMatchObject({
      _tag: 'event',
      event: { _tag: 'workspaces.state_changed', origin: null }
    })
    return peer
  }

  it('tells each socket the workspace list at its welcome, that socket alone', async () => {
    await post('/workspaces/registry', {
      workspaces: [{ id: 'w', name: 'W', rootDir: '/w', profileFile: null, createdAt: 1 }]
    })
    const first = await welcomed()
    const second = new Peer(server.url.replace('http', 'ws') + '/push')
    await second.opened
    second.send({ _tag: 'hello', token: server.token, client: 'test' })
    expect(await second.next()).toMatchObject({ _tag: 'welcome' })
    expect(await second.next()).toMatchObject({
      _tag: 'event',
      seq: 0,
      event: {
        _tag: 'workspaces.state_changed',
        workspaces: [{ id: 'w', rootDir: '/w' }],
        origin: null,
        revision: 1,
        instance: 'fake-settings'
      }
    })
    // The first socket hears nothing of the second one's welcome.
    expect(await first.silence()).toBe(true)
  })

  it('adds a workspace over POST /workspaces/add, the key carried both ways, the change told (PRDCT-5822)', async () => {
    const peer = await welcomed()
    const added = await post('/workspaces/add', {
      rootDir: '/srv/acme',
      key: 'acme',
      profileFile: null,
      origin: 'w1'
    })
    expect(added.status).toBe(200)
    const workspace = {
      id: 'ws-1',
      name: '/srv/acme',
      rootDir: '/srv/acme',
      profileFile: null,
      createdAt: 1,
      key: 'acme'
    }
    expect(await added.json()).toEqual({
      ok: true,
      created: true,
      accountChanged: false,
      workspace,
      workspaces: [workspace],
      pins: [],
      revision: 1,
      instance: 'fake-settings'
    })
    expect(fake.calls.at(-1)).toEqual({
      method: 'workspaces.add',
      args: [{ rootDir: '/srv/acme', key: 'acme', profileFile: null }, 'w1']
    })
    expect(await peer.next()).toMatchObject({
      _tag: 'event',
      event: { _tag: 'workspaces.state_changed', origin: 'w1', workspaces: [workspace] }
    })
    // The registry the welcome tells carries the key.
    expect(
      ((await (await get('/workspaces')).json()) as { workspaces: unknown[] }).workspaces
    ).toEqual([workspace])

    const refused = await post('/workspaces/add', { rootDir: 'srv/acme' })
    expect(refused.status).toBe(200)
    expect(await refused.json()).toEqual({
      ok: false,
      reason: 'not-absolute',
      message: 'Choose an absolute folder.'
    })
    expect(fake.calls.at(-1)).toEqual({
      method: 'workspaces.add',
      args: [{ rootDir: 'srv/acme' }, undefined]
    })
    expect(await peer.silence()).toBe(true)
    // A payload without a root is the contract's to refuse.
    expect((await post('/workspaces/add', { key: 'acme' })).status).toBe(400)
  })

  it("carries a workspace's Claude account both ways, its replacement and its refusal (PRDCT-6183)", async () => {
    await post('/accounts/claude', { label: 'Build login' })
    await post('/accounts/claude', { label: 'Other login' })
    const added = await post('/workspaces/add', {
      rootDir: '/srv/acme',
      claudeAccount: 'Build login'
    })
    expect(await added.json()).toMatchObject({
      ok: true,
      created: true,
      accountChanged: false,
      workspace: { rootDir: '/srv/acme', claudeAccount: 'Build login' }
    })
    expect(fake.calls.at(-1)).toEqual({
      method: 'workspaces.add',
      args: [{ rootDir: '/srv/acme', claudeAccount: 'Build login' }, undefined]
    })
    const replaced = await post('/workspaces/add', {
      rootDir: '/srv/acme',
      claudeAccount: 'Other login'
    })
    expect(await replaced.json()).toMatchObject({
      ok: true,
      created: false,
      accountChanged: true,
      workspace: { claudeAccount: 'Other login' }
    })
    // The registry read keeps the field.
    expect(
      ((await (await get('/workspaces')).json()) as { workspaces: unknown[] }).workspaces
    ).toEqual([expect.objectContaining({ claudeAccount: 'Other login' })])
    const refused = await post('/workspaces/add', { rootDir: '/srv/acme', claudeAccount: 'Gone' })
    expect(await refused.json()).toEqual({
      ok: false,
      reason: 'unknown-account',
      message:
        'No Claude account is labelled "Gone" on this server: add it first (clave account add).'
    })
    // A registry write keeps it too.
    const written = await post('/workspaces/registry', {
      workspaces: [
        {
          id: 'w',
          name: 'W',
          rootDir: '/w',
          profileFile: null,
          createdAt: 1,
          claudeAccount: 'Build login'
        }
      ]
    })
    expect(await written.json()).toMatchObject({
      ok: true,
      workspaces: [{ claudeAccount: 'Build login' }]
    })
  })

  it('republishes every source event, and nothing for a write that changed nothing', async () => {
    const peer = await welcomed()
    fake.emit({ _tag: 'accounts.claude_changed', accounts: [] })
    expect(await peer.next()).toMatchObject({
      _tag: 'event',
      event: { _tag: 'accounts.claude_changed', accounts: [] }
    })

    const pins = await post('/workspaces/pins', { scope: null, pins: [{ a: 1 }], origin: 'w1' })
    expect(pins.status).toBe(200)
    // The write answers the state's stamp, and the event carries the same
    // (PRDCT-3405): what a window compares a fold against.
    expect(await pins.json()).toEqual({
      ok: true,
      workspaces: [],
      pins: [{ a: 1 }],
      revision: 1,
      instance: 'fake-settings'
    })
    expect(await peer.next()).toMatchObject({
      _tag: 'event',
      event: {
        _tag: 'workspaces.state_changed',
        origin: 'w1',
        pins: [{ a: 1 }],
        revision: 1,
        instance: 'fake-settings'
      }
    })

    const refused = await post('/workspaces/pins', { scope: 'bad', pins: [] })
    expect(refused.status).toBe(200)
    expect(await refused.json()).toEqual({ ok: false, reason: 'invalid-key' })
    expect(await peer.silence()).toBe(true)
  })

  it('holds one subscription while the server runs and releases it on stop', async () => {
    expect(fake.listenerCount()).toBe(1)
    await server.stop()
    expect(fake.listenerCount()).toBe(0)
    // afterEach stops it again; restart one so that stays harmless.
    server = await startEmbedded({ ports: { sessions: new FakeSource(), settings: fake } })
  })
})

describe('a server with no settings behind it', () => {
  it('refuses every settings call, never answering an empty store', async () => {
    const bare = await startEmbedded({ ports: { sessions: new FakeSource() } })
    try {
      const auth = headers(bare.token)
      const list = await fetch(`${bare.url}/accounts/claude`, { headers: auth })
      expect(list.status).toBeGreaterThanOrEqual(500)
      const login = await fetch(`${bare.url}/accounts/login`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ provider: 'claude', accountId: 'a' })
      })
      expect(login.status).toBe(422)
      expect(await login.json()).toMatchObject({
        _tag: 'CapabilityUnavailable',
        capability: 'login'
      })
    } finally {
      await bare.stop()
    }
  })
})

describe('the Antasphere account on the server (PRDCT-3259)', () => {
  const STATUS_KEYS = [
    'account',
    'expiresAt',
    'issuerHost',
    'lastFailure',
    'loginStartedAt',
    'phase',
    'renewable',
    'secureStorage',
    'signedInAt'
  ]

  it('answers the status as the read model, and nothing more', async () => {
    const res = await get('/accounts/antasphere')
    expect(res.status).toBe(200)
    const body = (await res.json()) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(STATUS_KEYS)
    expect(body).toMatchObject({ phase: 'signed-out', account: null })
  })

  it('a sign-in answers the handoff to the caller alone: never on the push channel', async () => {
    const peer = new Peer(server.url.replace('http', 'ws') + '/push')
    await peer.opened
    peer.send({ _tag: 'hello', token: server.token, client: 'test' })
    expect(await peer.next()).toMatchObject({ _tag: 'welcome' })
    expect(await peer.next()).toMatchObject({
      _tag: 'event',
      event: { _tag: 'workspaces.state_changed' }
    })
    const res = await post('/accounts/antasphere/sign-in', {})
    expect([200, 201]).toContain(res.status)
    const body = (await res.json()) as {
      status: Record<string, unknown>
      handoff: { url: string; generation: number } | null
    }
    expect(body.status.phase).toBe('signing-in')
    expect(body.handoff).toEqual({ url: 'https://issuer.test/authorize?state=s1', generation: 1 })
    // The status-changed event the sign-in caused carries the status only.
    const frame = (await peer.next()) as { _tag: string; event: Record<string, unknown> }
    expect(frame).toMatchObject({
      _tag: 'event',
      event: { _tag: 'accounts.antasphere_changed', status: { phase: 'signing-in' } }
    })
    expect(JSON.stringify(frame)).not.toContain('authorize')
    expect(Object.keys(frame.event).sort()).toEqual(['_tag', 'status'])
    // The confirmation: the exact handoff while the login waits, and nothing else.
    const confirmed = await post('/accounts/antasphere/handoff/confirm', body.handoff)
    expect([200, 201]).toContain(confirmed.status)
    expect(await confirmed.json()).toEqual({ current: true })
    const other = await post('/accounts/antasphere/handoff/confirm', {
      ...body.handoff,
      generation: 2
    })
    expect(await other.json()).toEqual({ current: false })
    expect(await peer.silence()).toBe(true)
    // The four commands answer the status; a cancel, a sign-out and a dismiss too.
    const cancel = await post('/accounts/antasphere/cancel', {})
    expect([200, 201]).toContain(cancel.status)
    expect(await cancel.json()).toMatchObject({ phase: 'signed-out', lastFailure: 'cancelled' })
    expect(await peer.next()).toMatchObject({
      _tag: 'event',
      event: { _tag: 'accounts.antasphere_changed', status: { lastFailure: 'cancelled' } }
    })
    const dismiss = await post('/accounts/antasphere/dismiss', {})
    expect([200, 201]).toContain(dismiss.status)
    expect(await dismiss.json()).toMatchObject({ phase: 'signed-out', lastFailure: null })
    const out = await post('/accounts/antasphere/sign-out', {})
    expect([200, 201]).toContain(out.status)
    expect(await out.json()).toMatchObject({ phase: 'signed-out', account: null })
    // Once the login is over, the handoff it issued confirms as nothing.
    const stale = await post('/accounts/antasphere/handoff/confirm', body.handoff)
    expect(await stale.json()).toEqual({ current: false })
    expect(
      fake.calls.filter((c) => c.method.startsWith('antasphere.')).map((c) => c.method)
    ).toEqual([
      'antasphere.signIn',
      'antasphere.confirmHandoff',
      'antasphere.confirmHandoff',
      'antasphere.cancel',
      'antasphere.dismiss',
      'antasphere.signOut',
      'antasphere.confirmHandoff'
    ])
    peer.ws.close()
  })

  it('a server without the account refuses the commands as the declared failure', async () => {
    fake.refuse.antasphere = true
    for (const path of ['sign-in', 'cancel', 'sign-out', 'dismiss', 'handoff/confirm']) {
      const res = await post(
        `/accounts/antasphere/${path}`,
        path === 'handoff/confirm' ? { url: 'https://issuer.test/a', generation: 1 } : {}
      )
      expect(res.status, path).toBe(422)
      expect(await res.json()).toMatchObject({
        _tag: 'CapabilityUnavailable',
        capability: 'antasphereAccount'
      })
    }
    // The status read, a query, has no declared failure: a defect, never a fake status.
    expect((await get('/accounts/antasphere')).status).toBe(500)
  })
})

// ── Lane B (harness wave): provider connections ──
describe('the provider connections on the server (PRDCT-4426)', () => {
  const KEY = 'sk-test-provider-0123456789'

  it('adds, renames, takes a key and removes, the key in no answer', async () => {
    const texts: string[] = []
    const read = async (response: Response): Promise<unknown> => {
      const text = await response.text()
      texts.push(text)
      return JSON.parse(text)
    }
    const empty = await get('/connections/providers')
    expect(empty.status).toBe(200)
    expect(await read(empty)).toEqual([])

    const added = await post('/connections/providers', { company: 'moonshot', label: 'Work' })
    expect([200, 201]).toContain(added.status)
    const connection = (await read(added)) as { id: string }
    expect(connection).toMatchObject({ label: 'Work', company: 'moonshot', hasKey: false })

    const renamed = await post('/connections/providers/rename', {
      id: connection.id,
      label: 'Kimi at work'
    })
    expect(renamed.status).toBe(200)
    expect(await read(renamed)).toMatchObject({ id: connection.id, label: 'Kimi at work' })

    const keyed = await post('/connections/providers/key', { id: connection.id, apiKey: KEY })
    expect(keyed.status).toBe(200)
    expect(await read(keyed)).toMatchObject({ id: connection.id, hasKey: true })
    expect(fake.providerKeysSet).toBe(1)
    expect(fake.calls.find((c) => c.method === 'providerConnections.setKey')?.args).toEqual([
      connection.id
    ])
    const listed = await get('/connections/providers')
    expect(await read(listed)).toEqual([expect.objectContaining({ hasKey: true })])

    const removed = await post('/connections/providers/remove', { id: connection.id })
    expect(removed.status).toBe(200)
    expect(await read(removed)).toBe(true)
    expect(await read(await get('/connections/providers'))).toEqual([])

    for (const text of texts) expect(text).not.toContain('sk-test-provider')
  })

  it('says an unknown connection in its sentence', async () => {
    const rename = await post('/connections/providers/rename', { id: 'nope', label: 'x' })
    expect(rename.status).toBe(422)
    expect(await rename.json()).toEqual({ _tag: 'SettingsRefused', message: 'No such connection.' })
    const key = await post('/connections/providers/key', { id: 'nope', apiKey: KEY })
    expect(key.status).toBe(422)
    expect(await key.text()).not.toContain('sk-test-provider')
    expect(fake.providerKeysSet).toBe(0)
    expect((await post('/connections/providers', { company: 'nobody' })).status).toBe(400)
  })

  it('publishes one accounts.providers_changed per change, never a key', async () => {
    const peer = new Peer(server.url.replace('http', 'ws') + '/push')
    await peer.opened
    peer.send({ _tag: 'hello', token: server.token, client: 'test' })
    expect(await peer.next()).toMatchObject({ _tag: 'welcome' })
    expect(await peer.next()).toMatchObject({ event: { _tag: 'workspaces.state_changed' } })
    const added = (await (await post('/connections/providers', { company: 'zai' })).json()) as {
      id: string
    }
    const first = await peer.next()
    expect(first).toMatchObject({
      _tag: 'event',
      event: { _tag: 'accounts.providers_changed', connections: [{ id: added.id }] }
    })
    await post('/connections/providers/key', { id: added.id, apiKey: KEY })
    const second = await peer.next()
    expect(second).toMatchObject({
      event: { _tag: 'accounts.providers_changed', connections: [{ hasKey: true }] }
    })
    expect(JSON.stringify(second)).not.toContain('sk-test-provider')
    expect(await peer.silence()).toBe(true)
  })

  it('a server with no settings behind it refuses them, never an empty list', async () => {
    const bare = await startEmbedded({ ports: { sessions: new FakeSource() } })
    try {
      const auth = headers(bare.token)
      const list = await fetch(`${bare.url}/connections/providers`, { headers: auth })
      expect(list.status).toBeGreaterThanOrEqual(500)
      const add = await fetch(`${bare.url}/connections/providers`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ company: 'moonshot' })
      })
      expect(add.status).toBe(422)
      expect(await add.json()).toMatchObject({
        _tag: 'CapabilityUnavailable',
        capability: 'providerConnections'
      })
    } finally {
      await bare.stop()
    }
  })
})

// Lane C of the harness wave (PRDCT-4496): the models catalogue
describe('the models catalogue on the server (PRDCT-4496)', () => {
  it('answers the whole catalogue, and the ids asked for in their order, the flag decoded', async () => {
    const all = await get('/models-catalog')
    expect(all.status).toBe(200)
    expect(await all.json()).toEqual(fake.catalog)
    const some = await get('/models-catalog?providerIds=openrouter,nobody,deepseek&force=true')
    expect(some.status).toBe(200)
    expect(
      ((await some.json()) as { providers: { id: string }[] }).providers.map((p) => p.id)
    ).toEqual(['openrouter', 'deepseek'])
    expect(fake.calls.filter((c) => c.method === 'modelsCatalog.read').map((c) => c.args)).toEqual([
      [{}],
      [{ providerIds: ['openrouter', 'nobody', 'deepseek'], force: true }]
    ])
  })

  it('says a host with none as unavailable, and a server with no settings the same', async () => {
    fake.refuse.modelsCatalog = true
    const read = await get('/models-catalog')
    expect(read.status).toBe(422)
    expect(await read.json()).toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'modelsCatalog'
    })
    const bare = await startEmbedded({ ports: { sessions: new FakeSource() } })
    try {
      const res = await fetch(`${bare.url}/models-catalog`, { headers: headers(bare.token) })
      expect(res.status).toBe(422)
      expect(await res.json()).toMatchObject({ capability: 'modelsCatalog' })
    } finally {
      await bare.stop()
    }
  })
})

// Lane C of the harness wave (PRDCT-4496): a connection's usage line
describe('a connection’s usage line on the server (PRDCT-4496)', () => {
  it('answers the line of the connection asked for, an unknown one as a line, the flag decoded', async () => {
    const known = await get('/provider-usage?connectionId=conn-deepseek')
    expect(known.status).toBe(200)
    expect(await known.json()).toEqual({ kind: 'balance', left: '12.50', currency: 'USD' })
    const forced = await get('/provider-usage?connectionId=nobody&force=true')
    expect(forced.status).toBe(200)
    expect(await forced.json()).toEqual({
      kind: 'unknown',
      reason: 'The connection is not known here.'
    })
    expect(fake.calls.filter((c) => c.method === 'providerUsage.read').map((c) => c.args)).toEqual([
      [{ connectionId: 'conn-deepseek' }],
      [{ connectionId: 'nobody', force: true }]
    ])
  })

  it('says a host with none as unavailable, and a server with no settings the same', async () => {
    fake.refuse.providerUsage = true
    const read = await get('/provider-usage?connectionId=conn-deepseek')
    expect(read.status).toBe(422)
    expect(await read.json()).toMatchObject({
      _tag: 'CapabilityUnavailable',
      capability: 'providerUsage'
    })
    const bare = await startEmbedded({ ports: { sessions: new FakeSource() } })
    try {
      const res = await fetch(`${bare.url}/provider-usage?connectionId=conn-deepseek`, {
        headers: headers(bare.token)
      })
      expect(res.status).toBe(422)
      expect(await res.json()).toMatchObject({ capability: 'providerUsage' })
    } finally {
      await bare.stop()
    }
  })
})

// PRDCT-4551: what Pi and OpenCode tabs used, per connection
describe('the Pi and OpenCode usage per connection on the server (PRDCT-4551)', () => {
  it('answers the rows of the range asked for, the flag decoded', async () => {
    const read = await get('/harness-usage?range=7d&force=true')
    expect(read.status).toBe(200)
    expect(await read.json()).toMatchObject({
      range: '7d',
      rows: [{ harness: 'pi', connectionId: 'conn-minimax', billing: 'plan', requests: 3 }],
      unavailable: []
    })
    expect(fake.calls.filter((c) => c.method === 'harnessUsage.read').map((c) => c.args)).toEqual([
      [{ range: '7d', force: true }]
    ])
  })

  it('says a host that runs no tabs as unavailable', async () => {
    fake.refuse.harnessUsage = true
    const read = await get('/harness-usage?range=today')
    expect(read.status).toBe(422)
    expect(await read.json()).toMatchObject({ capability: 'harnessUsage' })
  })
})
