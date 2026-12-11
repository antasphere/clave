import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileStorage } from '../ports/storage'
import type { SettingsPorts } from '../ports/registry'
import { ServerConnectionRegistry } from './registry'

describe('saved server connection registry', () => {
  let dir: string
  let ports: SettingsPorts
  let registry: ServerConnectionRegistry
  const secret = 'private-bearer-do-not-publish'
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'clave-vps-a-registry-'))
    const values = new Map<string, string>()
    let next = 0
    ports = {
      storage: fileStorage(dir),
      secrets: {
        available: async () => true,
        seal: vi.fn(async (plain) => {
          const key = `sealed-${++next}`
          values.set(key, plain)
          return key
        }),
        open: async (key) => values.get(key),
        discard: vi.fn(async (key) => {
          values.delete(key)
        })
      }
    }
    let id = 0
    registry = new ServerConnectionRegistry(ports, () => `server-${++id}`)
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const input = (): { name: string; url: string; token: string } => ({
    name: 'My VPS',
    url: 'http://100.64.0.1:8123',
    token: secret
  })

  it('persists stable identity and only sealed references, returning secret-free DTOs', async () => {
    const a = await registry.save(input())
    const b = await registry.save({ ...input(), name: 'Second VPS' })
    expect(a.id).not.toBe(b.id)
    expect(registry.list()).toEqual([a, b])
    const text = readFileSync(join(dir, 'server-connections.json'), 'utf8')
    expect(text).not.toContain(secret)
    expect(text).toContain('sealed-1')
    expect(statSync(join(dir, 'server-connections.json')).mode & 0o777).toBe(0o600)
    expect(JSON.stringify(registry.list())).not.toMatch(/token|credential|sealed-/)
    const reload = new ServerConnectionRegistry(ports)
    expect(reload.list()).toEqual([a, b])
    expect(await reload.endpoint(a.id)).toEqual({ url: a.url, token: secret })
    expect(
      (await registry.save({ id: a.id, name: 'Renamed', url: 'https://vps.tailnet.test' })).id
    ).toBe(a.id)
  })
  it('stamps each connection by its address and credential, never by the token itself (PRDCT-6217)', async () => {
    const a = await registry.save(input())
    expect(a.stamp).toMatch(/^[0-9a-f]{16}$/)
    expect(a.stamp).not.toContain(secret)
    // Turning it off and on, or renaming it, keeps the stamp: the connection is the same.
    expect(registry.disconnect(a.id).stamp).toBe(a.stamp)
    expect(registry.connect(a.id).stamp).toBe(a.stamp)
    expect((await registry.save({ id: a.id, name: 'Renamed', url: a.url })).stamp).toBe(a.stamp)
    // A new token, or a new address, moves it: a window holding the old one connects again.
    const token = await registry.save({ id: a.id, name: 'Renamed', url: a.url, token: 'other' })
    expect(token.stamp).not.toBe(a.stamp)
    const address = await registry.save({
      id: a.id,
      name: 'Renamed',
      url: 'https://vps.tailnet.test'
    })
    expect(address.stamp).not.toBe(token.stamp)
    expect(new ServerConnectionRegistry(ports).list()[0].stamp).toBe(address.stamp)
  })
  it('distinguishes disabling from removal and preserves credentials across reconnect', async () => {
    const a = await registry.save(input())
    expect(registry.disconnect(a.id).enabled).toBe(false)
    await expect(registry.endpoint(a.id)).rejects.toThrow(/disconnected/i)
    expect(new ServerConnectionRegistry(ports).list()[0].enabled).toBe(false)
    expect(registry.connect(a.id).enabled).toBe(true)
    expect((await registry.endpoint(a.id)).token).toBe(secret)
    expect(ports.secrets.discard).not.toHaveBeenCalled()
    await registry.remove(a.id)
    expect(registry.list()).toEqual([])
    expect(ports.secrets.discard).toHaveBeenCalledWith('sealed-1')
    await expect(registry.endpoint(a.id)).rejects.toThrow(/unknown/i)
  })
  it('rotates a credential only after successful persistence', async () => {
    const a = await registry.save(input())
    const originalWrite = ports.storage.write
    ports.storage.write = () => {
      throw new Error('disk full')
    }
    await expect(registry.save({ ...input(), id: a.id, token: 'replacement' })).rejects.toThrow(
      /save/i
    )
    expect((await registry.endpoint(a.id)).token).toBe(secret)
    expect(ports.secrets.discard).toHaveBeenCalledWith('sealed-2')
    expect(ports.secrets.discard).not.toHaveBeenCalledWith('sealed-1')
    ports.storage.write = originalWrite
    await registry.save({ ...input(), id: a.id, token: 'replacement' })
    expect((await registry.endpoint(a.id)).token).toBe('replacement')
    expect(ports.secrets.discard).toHaveBeenCalledWith('sealed-1')
  })
  it('does not forget a credential or mutate state when remove/disable persistence fails', async () => {
    const a = await registry.save(input())
    ports.storage.write = () => {
      throw new Error('disk full')
    }
    await expect(registry.remove(a.id)).rejects.toThrow()
    expect(() => registry.disconnect(a.id)).toThrow()
    expect(registry.list()).toEqual([a])
    expect((await registry.endpoint(a.id)).token).toBe(secret)
    expect(ports.secrets.discard).not.toHaveBeenCalled()
  })
  it('fails closed when encryption or credentials are unavailable', async () => {
    ports.secrets.available = async () => false
    await expect(registry.save(input())).rejects.toThrow(/secure/i)
    expect(registry.list()).toEqual([])
    ports.secrets.available = async () => true
    const a = await registry.save(input())
    ports.secrets.open = async () => undefined
    await expect(registry.endpoint(a.id)).rejects.toThrow(/credential/i)
  })
  it('validates untrusted shape, URLs and token bounds without disclosing input', async () => {
    for (const bad of [
      null,
      {},
      { ...input(), name: '' },
      { ...input(), url: 'file:///etc/passwd' },
      { ...input(), url: 'http://user:pass@host' },
      { ...input(), url: 'http://host/?token=secret' },
      { ...input(), url: 'http://host/#secret' },
      { ...input(), url: 'http://host/path' },
      { ...input(), token: '' },
      { ...input(), token: 'line\nbreak' },
      { ...input(), token: 'x'.repeat(8193) },
      { ...input(), id: 'local' }
    ]) {
      await expect(registry.save(bad as never)).rejects.toThrow()
    }
    expect(registry.list()).toEqual([])
    expect((await registry.save({ ...input(), url: '100.64.0.1:8123' })).url).toBe(
      'http://100.64.0.1:8123'
    )
  })
  it('does not overwrite malformed persisted data or load duplicate/local identities', () => {
    for (const content of [
      '{bad',
      '{"v":2,"connections":[]}',
      '{"v":1,"connections":[{"id":"local"}]}'
    ]) {
      ports.storage.write('server-connections.json', content)
      expect(() => new ServerConnectionRegistry(ports).list()).toThrow(/saved server/i)
      expect(ports.storage.read('server-connections.json')).toBe(content)
    }
  })
  it('fails closed on a first-load read error across all operations and retries after recovery', async () => {
    const saved = await registry.save(input())
    const file = join(dir, 'server-connections.json')
    const original = readFileSync(file, 'utf8')
    const fresh = new ServerConnectionRegistry(ports, () => 'server-replacement')
    chmodSync(file, 0)
    try {
      // Prove this exercises an actual read failure, not a missing document.
      expect(() => readFileSync(file, 'utf8')).toThrow()
      const unreadable = /saved server connections could not be read/i
      for (const operation of [
        () => fresh.list(),
        () => fresh.connect(saved.id),
        () => fresh.disconnect(saved.id)
      ])
        expect(operation).toThrow(unreadable)
      for (const operation of [
        () => fresh.save({ ...input(), name: 'replacement' }),
        () => fresh.remove(saved.id),
        () => fresh.endpoint(saved.id)
      ])
        await expect(operation()).rejects.toThrow(unreadable)
      expect(ports.secrets.seal).toHaveBeenCalledTimes(1)
      expect(ports.secrets.discard).not.toHaveBeenCalled()
    } finally {
      chmodSync(file, 0o600)
    }
    expect(readFileSync(file, 'utf8')).toBe(original)
    // A failed read must not cache an empty snapshot in this same instance.
    expect(fresh.list()).toEqual([saved])
    expect((await fresh.endpoint(saved.id)).token).toBe(secret)
    const added = await fresh.save({ ...input(), name: 'second server' })
    expect(fresh.list()).toEqual([saved, added])
  })
  it('refuses lossy-only adapters and redacts checked-read errors without changing the document', async () => {
    await registry.save(input())
    const file = join(dir, 'server-connections.json')
    const original = readFileSync(file, 'utf8')
    const checked = ports.storage.readChecked
    delete ports.storage.readChecked
    expect(() => new ServerConnectionRegistry(ports).list()).toThrow(/saved server/i)
    ports.storage.readChecked = () => {
      throw new Error(`private adapter error: ${secret}`)
    }
    const fresh = new ServerConnectionRegistry(ports)
    const redacted = 'Saved server connections could not be read. The document was left unchanged.'
    expect(() => fresh.list()).toThrow(redacted)
    expect(() => fresh.list()).not.toThrow(secret)
    await expect(fresh.save(input())).rejects.toThrow(redacted)
    await expect(fresh.save(input())).rejects.not.toThrow(secret)
    expect(readFileSync(file, 'utf8')).toBe(original)
    expect(ports.secrets.seal).toHaveBeenCalledTimes(1)
    ports.storage.readChecked = checked
    expect(fresh.list()).toHaveLength(1)
  })
})
