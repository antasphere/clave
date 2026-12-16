import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ElectronAPI } from './index.d'
import { resourceKey } from '../../packages/contract/src/fleet'
import { nestRefusalIn } from '../shared/nest-tools'
import {
  HANDOVER_DIFFERENT_MACHINES,
  HANDOVER_SERVER_TOO_OLD,
  HANDOVER_TAB_GONE,
  handoverRefusalIn
} from '../shared/handover-tools'

const mocks = vi.hoisted(() => ({
  exposed: new Map<string, unknown>(),
  invoke: vi.fn(),
  disabled: new Set<string>(),
  /** The stamp each saved connection reports (its address and credential's digest). */
  stamps: new Map<string, string>(),
  calls: [] as Array<{ owner: string; method: string; args: unknown[] }>,
  /** What a server's `nest` throws instead of answering, when set. */
  nestAnswers: null as unknown,
  /** What a server's `handOver` and `previewHandOver` throw instead of answering. */
  handoverAnswers: null as unknown,
  listeners: new Map<string, Set<(...args: unknown[]) => void>>(),
  registries: new Map<string, Array<Record<string, unknown>>>(),
  revisions: new Map<string, number>(),
  /** Runs once before the next registry write lands: another Mac writing in between. */
  interleave: null as null | ((owner: string) => void),
  /** Holds the next registry reads until released, answering as `instance`. */
  held: [] as Array<{ release: () => void }>,
  hold: null as null | {
    instance: string
    revision: number
    workspaces?: Array<Record<string, unknown>>
  },
  events: new Map<string, (value: unknown) => void>(),
  /** The push event listeners each owner's backing holds, so a test can emit. */
  pushListeners: new Map<string, Set<(envelope: unknown) => void>>(),
  /** When set, a server batch waits for it before answering: the test emits
   *  progress while the batch is in flight. */
  holdBatch: null as Promise<void> | null,
  /** When set, owner a's watch waits for it before answering. */
  holdWatchA: null as Promise<void> | null,
  /** When set, owner b's next map waits for it before answering. */
  holdWatchB: null as Promise<void> | null,
  /** The push status listeners each owner's backing holds, so a test can reopen. */
  pushStatusListeners: new Map<string, Set<(state: string, detail: unknown) => void>>(),
  /** A third owner, listed only when a test asks for it. */
  withC: false,
  /** The servers released before the add command (PRDCT-5822): their router
   *  answers `/workspaces/add` with its 404, the client's tagged error. */
  addMissing: new Set<string>()
}))
vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (name: string, value: unknown) => mocks.exposed.set(name, value)
  },
  ipcRenderer: {
    invoke: mocks.invoke,
    send: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn()
  },
  webUtils: {}
}))
vi.mock('@clave/client/node', () => ({
  connectThroughNode: async (endpoint: { url: string }) => {
    const owner = endpoint.url.includes('owner-a')
      ? 'a'
      : endpoint.url.includes('owner-c')
        ? 'c'
        : 'b'
    const call =
      (method: string, result: unknown) =>
      async (...args: unknown[]) => {
        mocks.calls.push({ owner, method, args })
        return result
      }
    return {
      api: {
        dispose: async () => {},
        sessions: {
          history: call('history', { owner, items: [] }),
          timeline: call('timeline', {
            items: [
              {
                event: {
                  type: 'user_message',
                  text: 'hello',
                  attachments: [
                    {
                      id: 'f',
                      delivery: 'session',
                      sessionId: 'other',
                      name: 'Other',
                      agent: 'Codex',
                      cwd: '/repo'
                    }
                  ]
                },
                position: { generation: owner, sequence: 3 }
              }
            ],
            cursor: { generation: owner, sequence: 4 },
            before: 3,
            truncated: true
          }),
          list: call('list', []),
          listAdoptable: call('records', []),
          stop: call('stop', undefined),
          keepOnRecord: call('keepOnRecord', undefined),
          nest: async (id: string, under: string | null) => {
            mocks.calls.push({ owner, method: 'nest', args: [id, under] })
            if (mocks.nestAnswers) throw mocks.nestAnswers
            return { id, under, changed: true }
          },
          handOver: async (from: string, to: string, options: unknown) => {
            mocks.calls.push({ owner, method: 'handOver', args: [from, to, options] })
            if (mocks.handoverAnswers) throw mocks.handoverAnswers
            return {
              from,
              to,
              kind: 'fold',
              name: 'Lane · Invoice export',
              changed: true,
              renamed: [{ id: to, name: 'Lane · Invoice export' }],
              nested: [
                { id: from, under: to },
                { id: 'helper', under: null }
              ],
              openers: [
                { id: to, openedBy: 'coord' },
                { id: 'gone', openedBy: null }
              ],
              work: [{ id: to, work: { unit: 'u', role: 'lead', from } }],
              fold: [from],
              placeSuccessor: 'before'
            }
          },
          previewHandOver: async (from: string) => {
            mocks.calls.push({ owner, method: 'previewHandOver', args: [from] })
            if (mocks.handoverAnswers) throw mocks.handoverAnswers
            return {
              name: 'Lane · Invoice export',
              under: 'lead',
              openedBy: 'coord',
              workspaceId: 'ws-1',
              kind: 'fold',
              launch: { cwd: '/srv/lane', mode: 'claude', profile: 'yolo', style: 'quiet' }
            }
          }
        },
        sidebar: {
          getLayout: call('layout', {
            windowKey: 'server',
            revision: 0,
            groups: [],
            displayOrder: []
          })
        },
        settings: {
          workspaces: {
            load: async () => {
              const hold = mocks.hold
              if (hold) {
                const snapshot = [...(mocks.registries.get(owner) ?? [])]
                await new Promise<void>((release) => mocks.held.push({ release }))
                return {
                  workspaces: hold.workspaces ?? snapshot,
                  revision: hold.revision,
                  instance: hold.instance
                }
              }
              return {
                workspaces: mocks.registries.get(owner) ?? [],
                revision: mocks.revisions.get(owner) ?? 0,
                instance: owner
              }
            },
            // The server's add (PRDCT-5822), its rule in small: the folder
            // checked, the same root answered, an overlap or a taken key refused.
            add: async (input: {
              rootDir: string
              key?: string
              name?: string
              claudeAccount?: string
            }) => {
              mocks.calls.push({ owner, method: 'add', args: [input] })
              if (mocks.addMissing.has(owner))
                throw Object.assign(new Error('needs an update'), { _tag: 'WorkspaceAddMissing' })
              const list = mocks.registries.get(owner) ?? []
              const revision = mocks.revisions.get(owner) ?? 0
              const answer = (
                created: boolean,
                workspace: Record<string, unknown>
              ): Record<string, unknown> => ({
                ok: true,
                created,
                workspace,
                workspaces: mocks.registries.get(owner) ?? [],
                pins: [],
                revision: mocks.revisions.get(owner) ?? 0,
                instance: owner
              })
              const refused = (reason: string, message: string): Record<string, unknown> => ({
                ok: false,
                reason,
                message
              })
              const root = input.rootDir
              if (root.endsWith('.txt'))
                return refused('not-a-folder', 'That path is not a folder.')
              const same = list.find((w) => w.rootDir === root)
              if (same) return answer(false, same)
              const holder = input.key && list.find((w) => w.key === input.key)
              if (holder)
                return refused(
                  'key-taken',
                  `The key ${input.key} already names the workspace at ${String(holder.rootDir)}.`
                )
              const inside = (a: string, b: string): boolean => b === a || b.startsWith(`${a}/`)
              if (
                list.some((w) => inside(String(w.rootDir), root) || inside(root, String(w.rootDir)))
              )
                return refused(
                  'overlap',
                  'That folder overlaps a workspace already on this server.'
                )
              const workspace = {
                id: `added-${list.length}`,
                name: input.name ?? 'Added',
                rootDir: root,
                profileFile: null,
                createdAt: 4,
                ...(input.key !== undefined && { key: input.key }),
                ...(input.claudeAccount !== undefined && { claudeAccount: input.claudeAccount })
              }
              mocks.registries.set(owner, [...list, workspace])
              mocks.revisions.set(owner, revision + 1)
              return answer(true, workspace)
            },
            updateRegistry: async (
              workspaces: Array<Record<string, unknown>>,
              _origin?: string,
              base?: { revision: number; instance: string }
            ) => {
              const hook = mocks.interleave
              mocks.interleave = null
              hook?.(owner)
              mocks.calls.push({ owner, method: 'update-registry', args: [workspaces] })
              const revision = mocks.revisions.get(owner) ?? 0
              if (base && (base.instance !== owner || base.revision !== revision))
                return { ok: false, reason: 'stale' }
              mocks.registries.set(owner, [...workspaces])
              mocks.revisions.set(owner, revision + 1)
              return { ok: true, workspaces, pins: [], revision: revision + 1, instance: owner }
            }
          }
        },
        workspaceFiles: {
          trustRoot: async (root: string) => {
            mocks.calls.push({ owner, method: 'trustRoot', args: [root] })
          }
        },
        files: {
          stat: async (location: { path: string }) => {
            mocks.calls.push({ owner, method: 'stat', args: [location] })
            return {
              type: location.path.endsWith('.txt') ? 'file' : 'directory',
              size: 0,
              modified: 0
            }
          },
          read: call('file-read', { content: owner, binary: false, truncated: false, size: 1 }),
          prepareAttachment: call('prepare', {
            id: 'file',
            path: '/remote/image.png',
            name: 'image.png',
            size: 8,
            mimeType: 'image/png',
            delivery: 'image'
          })
        },
        requests: { watch: () => () => {}, resolve: call('resolve', { accepted: true }) },
        // ── Wave wcs1023, lane C: the git domain, every path a server path ──
        git: {
          status: async (cwd: string) => {
            mocks.calls.push({ owner, method: 'git.status', args: [cwd] })
            if (cwd === '/plain')
              return {
                isRepo: false,
                branch: '',
                ahead: 0,
                behind: 0,
                hasUpstream: false,
                files: [],
                repoRoot: ''
              }
            return {
              isRepo: true,
              branch: 'main',
              ahead: 0,
              behind: 0,
              hasUpstream: true,
              files: [],
              repoRoot: '/repo',
              worktree: {
                of: '/main',
                base: null,
                baseLabel: '',
                ahead: 0,
                behind: 0,
                merged: false,
                createdAt: null,
                lastCommit: null
              }
            }
          },
          statusBatch: async (paths: string[]) => {
            mocks.calls.push({ owner, method: 'git.statusBatch', args: [paths] })
            return paths.map((path) => ({
              path,
              status: {
                isRepo: true,
                branch: 'main',
                ahead: 0,
                behind: 0,
                hasUpstream: true,
                files: [],
                repoRoot: path
              }
            }))
          },
          discover: call('git.discover', {
            repos: [{ name: 'nested', path: '/repo/nested' }],
            truncated: false
          }),
          stage: call('git.stage', undefined),
          commit: call('git.commit', { hash: 'abc', branch: 'main' }),
          syncWatches: async (
            namespace: string,
            generation: number,
            subscriptions: Array<{ id: string; paths: string[] }>
          ) => {
            // One-shot: the first map of owner a (or b) waits, the next ones answer.
            const hold = owner === 'a' ? mocks.holdWatchA : owner === 'b' ? mocks.holdWatchB : null
            if (hold) {
              if (owner === 'a') mocks.holdWatchA = null
              else mocks.holdWatchB = null
              await hold
            }
            mocks.calls.push({
              owner,
              method: 'git.syncWatches',
              args: [namespace, generation, subscriptions]
            })
            return subscriptions
          },
          magicSync: async (paths: string[], batchId?: string) => {
            mocks.calls.push({ owner, method: 'git.magicSync', args: [paths, batchId] })
            if (mocks.holdBatch) await mocks.holdBatch
            return paths.map((repoPath) => ({ repoPath, actions: ['committed'], error: null }))
          }
        }
      },
      push: {
        status: 'open',
        connect: () => {},
        close: () => {},
        onStatus: (listener: (state: string, detail: unknown) => void) => {
          const set = mocks.pushStatusListeners.get(owner) ?? new Set()
          set.add(listener)
          mocks.pushStatusListeners.set(owner, set)
          return () => {
            set.delete(listener)
          }
        },
        onEvent: (listener: (envelope: unknown) => void) => {
          // Lane B's tests push through the one callback per owner; lane C's
          // through the set, so both lanes' emitters reach the fleet client.
          mocks.events.set(owner, listener)
          const set = mocks.pushListeners.get(owner) ?? new Set()
          set.add(listener)
          mocks.pushListeners.set(owner, set)
          return () => {
            set.delete(listener)
          }
        },
        onRequest: () => () => {},
        whenOpen: async () => {},
        subscribe: () => () => {},
        subscribed: async (id: string) => ({ id })
      }
    }
  }
}))
let api: ElectronAPI
beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  mocks.calls.length = 0
  mocks.disabled.clear()
  mocks.stamps.clear()
  mocks.events.clear()
  mocks.registries.clear()
  mocks.revisions.clear()
  mocks.interleave = null
  mocks.hold = null
  mocks.held.length = 0
  mocks.registries.set('a', [
    { id: 'ws-a', name: 'Repo', rootDir: '/srv/repo', profileFile: null, createdAt: 1 }
  ])
  mocks.registries.set('b', [
    { id: 'ws-a', name: 'Other', rootDir: '/home/b', profileFile: null, createdAt: 2 }
  ])
  mocks.pushListeners.clear()
  mocks.pushStatusListeners.clear()
  mocks.withC = false
  mocks.addMissing.clear()
  mocks.holdBatch = null
  mocks.holdWatchA = null
  mocks.holdWatchB = null
  mocks.invoke.mockReset().mockImplementation(defaultInvoke)
})
async function defaultInvoke(channel: string, ...args: unknown[]): Promise<unknown> {
  {
    if (channel === 'server:fleet:list')
      return ['a', 'b', ...(mocks.withC ? ['c'] : [])].map((id) => ({
        id,
        name: id,
        url: `http://owner-${id}`,
        enabled: !mocks.disabled.has(id),
        stamp: mocks.stamps.get(id) ?? 'one'
      }))
    if (channel === 'server:fleet:disconnect') {
      mocks.disabled.add(String(args[0]))
      return null
    }
    if (channel === 'server:fleet:connect') {
      mocks.disabled.delete(String(args[0]))
      return null
    }
    if (channel === 'server:fleet:endpoint')
      return { url: `http://owner-${args[0]}`, token: 'test-only' }
    if (channel === 'sessions:history') return { owner: 'local', items: [] }
    if (channel === 'sessions:timeline')
      return {
        items: [],
        cursor: { generation: 'local', sequence: 0 },
        before: null,
        truncated: false
      }
    // The Mac's own repo watcher answers the paths it was given.
    if (channel === 'git:watch-repos') return args[1]
    if (channel === 'sessions:files')
      return { kind: 'upload', name: 'image.png', base64: 'aW1hZ2U=', image: false }
    return null
  }
}
beforeEach(async () => {
  await import('./index')
  api = mocks.exposed.get('electronAPI') as ElectronAPI
  await api.fleetList()
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('desktop owner routing', () => {
  it('connects again when the address or credential changed elsewhere (PRDCT-6217)', async () => {
    const endpointReads = (): number =>
      mocks.invoke.mock.calls.filter(
        ([channel, id]) => channel === 'server:fleet:endpoint' && id === 'a'
      ).length
    await api.sessionsTimeline(resourceKey('session', 'a', 'same'))
    const first = endpointReads()
    expect(first).toBeGreaterThan(0)
    // The same stamp: the connection is kept, its endpoint not read again.
    await api.fleetList()
    await api.sessionsTimeline(resourceKey('session', 'a', 'same'))
    expect(endpointReads()).toBe(first)
    // A token replaced by `clave server add` (or another window): connected again.
    mocks.stamps.set('a', 'two')
    await api.fleetList()
    await api.sessionsTimeline(resourceKey('session', 'a', 'same'))
    expect(endpointReads()).toBeGreaterThan(first)
  })
  it('drops its connection when the server is turned off elsewhere, the stamp unchanged (PRDCT-6217)', async () => {
    const endpointReads = (): number =>
      mocks.invoke.mock.calls.filter(
        ([channel, id]) => channel === 'server:fleet:endpoint' && id === 'a'
      ).length
    await api.sessionsTimeline(resourceKey('session', 'a', 'same'))
    const first = endpointReads()
    // Another window (or `clave server rm`'s neighbour) turns it off, then on.
    mocks.disabled.add('a')
    await api.fleetList()
    mocks.disabled.delete('a')
    await api.fleetList()
    // The connection was torn down while it was off: this window connects again.
    await api.sessionsTimeline(resourceKey('session', 'a', 'same'))
    expect(endpointReads()).toBeGreaterThan(first)
  })
  it('reads a timeline from its qualified owner, retaining cursor/positions and scoping session references', async () => {
    for (const owner of ['a', 'b']) {
      const page = await api.sessionsTimeline(resourceKey('session', owner, 'same'), 5, 20)
      expect(page).toMatchObject({
        cursor: { generation: owner, sequence: 4 },
        before: 3,
        truncated: true,
        items: [
          {
            position: { generation: owner, sequence: 3 },
            event: { attachments: [{ sessionId: resourceKey('session', owner, 'other') }] }
          }
        ]
      })
    }
    expect(await api.sessionsTimeline('same')).toMatchObject({ cursor: { generation: 'local' } })
    expect(mocks.calls.filter((c) => c.method === 'timeline')).toEqual(
      ['a', 'b'].map((owner) => ({ owner, method: 'timeline', args: ['same', 5, 20] }))
    )
    await api.fleetDisconnect('a')
    const before = mocks.invoke.mock.calls.filter(
      ([channel]) => channel === 'sessions:timeline'
    ).length
    await expect(api.sessionsTimeline(resourceKey('session', 'a', 'same'))).rejects.toThrow(
      /not connected/
    )
    expect(
      mocks.invoke.mock.calls.filter(([channel]) => channel === 'sessions:timeline')
    ).toHaveLength(before)
  })
  it('routes colliding session IDs to exactly their owner and leaves local history local', async () => {
    for (const owner of ['a', 'b']) {
      expect(await api.sessionsHistory(resourceKey('session', owner, 'same'))).toMatchObject({
        owner
      })
    }
    expect(await api.sessionsHistory('same')).toMatchObject({ owner: 'local' })
    expect(mocks.calls.filter((c) => c.method === 'history')).toEqual([
      { owner: 'a', method: 'history', args: ['same', undefined, undefined] },
      { owner: 'b', method: 'history', args: ['same', undefined, undefined] }
    ])
  })
  it('does not send a remote stop to local IPC or another server', async () => {
    await api.killSession(resourceKey('session', 'b', 'same'))
    expect(mocks.calls.filter((c) => c.method === 'stop')).toEqual([
      { owner: 'b', method: 'stop', args: ['same'] }
    ])
    expect(mocks.invoke.mock.calls.filter(([channel]) => channel === 'pty:kill')).toEqual([])
  })
  it('keeps a `/clear` of a server tab on that server’s record, never on the Mac’s (PRDCT-4321)', async () => {
    await api.setSessionClaudeSessionId(resourceKey('session', 'b', 'same'), 'conv-2')
    expect(mocks.calls.filter((c) => c.method === 'keepOnRecord')).toEqual([
      { owner: 'b', method: 'keepOnRecord', args: ['same', { claudeSessionId: 'conv-2' }] }
    ])
    expect(
      mocks.invoke.mock.calls.filter(([channel]) => channel === 'session:set-claude-session-id')
    ).toEqual([])
  })
  it('nests a server tab on its server, both ends by their wire ids, the answer keyed (PRDCT-4997)', async () => {
    const child = resourceKey('session', 'b', 'child')
    const parent = resourceKey('session', 'b', 'parent')
    expect(await api.sessionsNest(child, parent)).toEqual({
      id: child,
      under: parent,
      changed: true
    })
    expect(await api.sessionsNest(child, null)).toEqual({ id: child, under: null, changed: true })
    expect(mocks.calls.filter((c) => c.method === 'nest')).toEqual([
      { owner: 'b', method: 'nest', args: ['child', 'parent'] },
      { owner: 'b', method: 'nest', args: ['child', null] }
    ])
  })
  it('nests a Mac tab on the Mac’s own road, never on a server (PRDCT-4997)', async () => {
    // This harness names no server of the Mac's own: its road refuses, and
    // no server of the fleet is asked.
    await expect(api.sessionsNest('child', 'parent')).rejects.toThrow(
      'Clave server is not available'
    )
    expect(mocks.calls.filter((c) => c.method === 'nest')).toEqual([])
  })
  it('a server’s no crosses marked as a refusal, a call it never answered as it came (PRDCT-4997)', async () => {
    const child = resourceKey('session', 'b', 'child')
    const parent = resourceKey('session', 'b', 'parent')
    try {
      mocks.nestAnswers = Object.assign(new Error('A tab cannot be nested under itself'), {
        _tag: 'NestRefused'
      })
      const refused = await api.sessionsNest(child, parent).catch((e: unknown) => e)
      expect(nestRefusalIn((refused as Error).message)).toBe('A tab cannot be nested under itself')
      mocks.nestAnswers = new Error('socket hang up')
      const silent = await api.sessionsNest(child, parent).catch((e: unknown) => e)
      expect(nestRefusalIn((silent as Error).message)).toBeNull()
    } finally {
      mocks.nestAnswers = null
    }
  })
  it('its own refusal of a pair split across machines is marked too (PRDCT-4997)', async () => {
    const split = await api
      .sessionsNest(resourceKey('session', 'b', 'child'), resourceKey('session', 'a', 'parent'))
      .catch((e: unknown) => e)
    expect(nestRefusalIn((split as Error).message)).toBe(
      'The two tabs are on different machines: a tab is nested under a tab of its own machine'
    )
  })
  it('refuses a pair split across machines before any server is asked (PRDCT-4997)', async () => {
    const words =
      'The two tabs are on different machines: a tab is nested under a tab of its own machine'
    await expect(
      api.sessionsNest(resourceKey('session', 'b', 'child'), resourceKey('session', 'a', 'parent'))
    ).rejects.toThrow(words)
    await expect(api.sessionsNest('child', resourceKey('session', 'a', 'parent'))).rejects.toThrow(
      words
    )
    await expect(api.sessionsNest(resourceKey('session', 'a', 'child'), 'parent')).rejects.toThrow(
      words
    )
    expect(mocks.calls.filter((c) => c.method === 'nest')).toEqual([])
  })
  it('hears a server’s session.nested with both ends keyed by that server (PRDCT-4997)', async () => {
    await api.sessionsNest(resourceKey('session', 'a', 'x'), null)
    const heard = vi.fn()
    api.onSessionNested(heard)
    const emit = (event: unknown): void => {
      for (const listener of mocks.pushListeners.get('a') ?? [])
        listener({ id: 'e1', seq: 1, at: 1, event })
    }
    emit({ _tag: 'session.nested', id: 'child', under: 'parent' })
    emit({ _tag: 'session.nested', id: 'child', under: null })
    expect(heard.mock.calls).toEqual([
      [{ id: resourceKey('session', 'a', 'child'), under: resourceKey('session', 'a', 'parent') }],
      [{ id: resourceKey('session', 'a', 'child'), under: null }]
    ])
  })
  it('hands a server tab over on its server, by wire ids, every id of the plan keyed (PRDCT-5678)', async () => {
    const k = (id: string): string => resourceKey('session', 'b', id)
    expect(await api.sessionsHandOver(k('from'), k('to'), 'Lane · Billing')).toEqual({
      from: k('from'),
      to: k('to'),
      kind: 'fold',
      name: 'Lane · Invoice export',
      changed: true,
      renamed: [{ id: k('to'), name: 'Lane · Invoice export' }],
      nested: [
        { id: k('from'), under: k('to') },
        { id: k('helper'), under: null }
      ],
      openers: [
        { id: k('to'), openedBy: k('coord') },
        { id: k('gone'), openedBy: null }
      ],
      work: [{ id: k('to'), work: { unit: 'u', role: 'lead', from: k('from') } }],
      fold: [k('from')],
      placeSuccessor: 'before'
    })
    expect(await api.sessionsPreviewHandOver(k('from'))).toEqual({
      name: 'Lane · Invoice export',
      under: k('lead'),
      openedBy: k('coord'),
      workspaceId: resourceKey('workspace', 'b', 'ws-1'),
      kind: 'fold',
      // A profile id and a style are that machine's own: no key.
      launch: { cwd: '/srv/lane', mode: 'claude', profile: 'yolo', style: 'quiet' }
    })
    expect(
      mocks.calls.filter((c) => c.method === 'handOver' || c.method === 'previewHandOver')
    ).toEqual([
      { owner: 'b', method: 'handOver', args: ['from', 'to', { name: 'Lane · Billing' }] },
      { owner: 'b', method: 'previewHandOver', args: ['from'] }
    ])
  })
  it('refuses a handover across machines before any server is asked, marked (PRDCT-5678)', async () => {
    for (const [from, to] of [
      [resourceKey('session', 'b', 'from'), resourceKey('session', 'a', 'to')],
      ['from', resourceKey('session', 'a', 'to')],
      [resourceKey('session', 'a', 'from'), 'to']
    ]) {
      const split = await api.sessionsHandOver(from!, to!).catch((e: unknown) => e)
      expect(handoverRefusalIn((split as Error).message)).toBe(HANDOVER_DIFFERENT_MACHINES)
    }
    expect(mocks.calls.filter((c) => c.method === 'handOver')).toEqual([])
  })
  it('says a server’s no, a tab gone and a server too old in words; a silent call as it came (PRDCT-5678)', async () => {
    const from = resourceKey('session', 'b', 'from')
    const to = resourceKey('session', 'b', 'to')
    const said = async (answer: unknown): Promise<string | null> => {
      mocks.handoverAnswers = answer
      const error = await api.sessionsHandOver(from, to).catch((e: unknown) => e)
      const preview = await api.sessionsPreviewHandOver(from).catch((e: unknown) => e)
      expect((preview as Error).message).toBe((error as Error).message)
      return handoverRefusalIn((error as Error).message)
    }
    try {
      const rule = Object.assign(new Error('A tab cannot hand over to itself'), {
        _tag: 'HandoverRefused'
      })
      expect(await said(rule)).toBe('A tab cannot hand over to itself')
      expect(
        await said(Object.assign(new Error('{}'), { _tag: 'SessionNotFound', id: 'from' }))
      ).toBe(HANDOVER_TAB_GONE)
      // The client's HandoverMissing: the router of a server before PRDCT-5678 answered 404.
      const older = Object.assign(new Error('no handover route'), { _tag: 'HandoverMissing' })
      expect(await said(older)).toBe(HANDOVER_SERVER_TOO_OLD)
      expect(await said(new Error('socket hang up'))).toBeNull()
    } finally {
      mocks.handoverAnswers = null
    }
  })
  it('hears a server’s session.opener_changed with both ends keyed by that server (PRDCT-5678)', async () => {
    await api.sessionsNest(resourceKey('session', 'a', 'x'), null)
    const heard = vi.fn()
    api.onSessionOpenerChanged(heard)
    const emit = (event: unknown): void => {
      for (const listener of mocks.pushListeners.get('a') ?? [])
        listener({ id: 'e1', seq: 1, at: 1, event })
    }
    emit({ _tag: 'session.opener_changed', id: 'next', openedBy: 'coord' })
    emit({ _tag: 'session.opener_changed', id: 'next', openedBy: null })
    expect(heard.mock.calls).toEqual([
      [{ id: resourceKey('session', 'a', 'next'), openedBy: resourceKey('session', 'a', 'coord') }],
      [{ id: resourceKey('session', 'a', 'next'), openedBy: null }]
    ])
  })
  it('hears a server’s session.page_changed keyed by that server (PRDCT-6508)', async () => {
    await api.sessionsNest(resourceKey('session', 'a', 'x'), null)
    const heard = vi.fn()
    api.onSessionPageChanged(heard)
    const emit = (event: unknown): void => {
      for (const listener of mocks.pushListeners.get('a') ?? [])
        listener({ id: 'e1', seq: 1, at: 1, event })
    }
    const page = { url: 'http://localhost:4100/', title: 'Dash' }
    emit({ _tag: 'session.page_changed', id: 'tab', page, servingSessionId: 'serve' })
    emit({ _tag: 'session.page_changed', id: 'tab', page: null, servingSessionId: null })
    expect(heard.mock.calls).toEqual([
      [
        {
          id: resourceKey('session', 'a', 'tab'),
          page,
          servingSessionId: resourceKey('session', 'a', 'serve')
        }
      ],
      [{ id: resourceKey('session', 'a', 'tab'), page: null, servingSessionId: null }]
    ])
  })
  it('keeps a `/clear` of a Mac tab on the Mac, with no server asked', async () => {
    await api.setSessionClaudeSessionId('same', 'conv-2')
    expect(
      mocks.invoke.mock.calls.filter(([channel]) => channel === 'session:set-claude-session-id')
    ).toEqual([['session:set-claude-session-id', 'same', 'conv-2']])
    expect(mocks.calls.filter((c) => c.method === 'keepOnRecord')).toEqual([])
  })
  it('converts selected Mac file bytes before preparing on the owning endpoint', async () => {
    await api.sessionsFiles.prepare(resourceKey('session', 'a', 'same'), { path: '/mac/image.png' })
    const prepare = mocks.calls.find((c) => c.method === 'prepare')
    expect(prepare).toEqual({
      owner: 'a',
      method: 'prepare',
      args: [
        {
          sessionId: 'same',
          source: { kind: 'upload', name: 'image.png', base64: 'aW1hZ2U=', image: false }
        }
      ]
    })
    expect(
      mocks.invoke.mock.calls.some(
        ([channel, request]) => channel === 'sessions:files' && request.type === 'prepare'
      )
    ).toBe(false)
  })
  it('routes identical file paths and request IDs independently by owner', async () => {
    for (const owner of ['a', 'b']) {
      expect((await api.readFile(resourceKey('file', owner, '/repo'), 'notes.txt')).content).toBe(
        owner
      )
      await api.fleetResolve(resourceKey('request', owner, 'same'), {
        type: 'permission',
        optionId: 'allow'
      })
    }
    expect(mocks.calls.filter((c) => c.method === 'resolve')).toEqual(
      ['a', 'b'].map((owner) => ({
        owner,
        method: 'resolve',
        args: [{ requestId: 'same', response: { type: 'permission', optionId: 'allow' } }]
      }))
    )
    await expect(
      api.readFile(resourceKey('file', 'a', '/repo'), resourceKey('file', 'b', '/repo/notes.txt'))
    ).rejects.toThrow(/different server owners/)
  })
  it('rejects an intentionally disconnected owner without any local history fallback', async () => {
    await api.fleetDisconnect('a')
    await expect(api.sessionsHistory(resourceKey('session', 'a', 'same'))).rejects.toThrow(
      /not connected/
    )
    expect(
      mocks.invoke.mock.calls.filter(([channel]) => channel === 'sessions:history')
    ).toHaveLength(0)
    expect(await api.sessionsHistory(resourceKey('session', 'b', 'same'))).toMatchObject({
      owner: 'b'
    })
  })
  it('keeps remote filesystem sources off the Mac upload path', async () => {
    await api.sessionsFiles.prepare(resourceKey('session', 'a', 'same'), {
      path: resourceKey('file', 'a', '/repo/picture.png')
    })
    expect(mocks.calls.find((c) => c.method === 'prepare')?.args).toEqual([
      { sessionId: 'same', source: { kind: 'file', root: '/', path: '/repo/picture.png' } }
    ])
    expect(
      mocks.invoke.mock.calls.filter(([channel]) => channel === 'sessions:files')
    ).toHaveLength(0)
    await expect(
      api.sessionsFiles.prepare(resourceKey('session', 'b', 'same'), {
        path: resourceKey('file', 'a', '/repo/picture.png')
      })
    ).rejects.toThrow(/another server/)
  })
  it('refuses a remote attachment source for a local session before calling Mac IPC', async () => {
    await expect(
      api.sessionsFiles.prepare('local-session', {
        path: resourceKey('file', 'a', '/repo/picture.png')
      })
    ).rejects.toThrow(/another server/)
    expect(
      mocks.invoke.mock.calls.filter(([channel]) => channel === 'sessions:files')
    ).toHaveLength(0)
  })
})

it('treats focus on a remote file as no local plugin session context', async () => {
  await api.pluginsContext(resourceKey('file', 'a', '/repo/notes.txt'))
  expect(mocks.invoke.mock.calls.filter(([channel]) => channel === 'plugins:context')).toHaveLength(
    0
  )
})

describe('server workspaces', () => {
  beforeEach(async () => {
    // Opens each server's backing, and with it the socket the lists come over.
    await api.fleetWorkspaces('a')
    await api.fleetWorkspaces('b')
  })

  it('reads each server registry with ids wrapped to their owner', async () => {
    const heard: Array<{ serverId: string }> = []
    api.onFleetWorkspaces((update) => heard.push(update))
    expect(await api.fleetWorkspaces('a')).toEqual([
      {
        id: resourceKey('workspace', 'a', 'ws-a'),
        name: 'Repo',
        rootDir: '/srv/repo',
        profileFile: null,
        createdAt: 1
      }
    ])
    expect((await api.fleetWorkspaces('b')).map((w) => w.id)).toEqual([
      resourceKey('workspace', 'b', 'ws-a')
    ])
    // A read answers its caller alone: the renderer's list comes from the socket.
    expect(heard).toEqual([])
  })

  it('asks its own server to add a folder, and writes no registry itself (PRDCT-5822)', async () => {
    const heard: Array<{ serverId: string; workspaces: Array<{ id: string }> }> = []
    api.onFleetWorkspaces((update) => heard.push(update))
    const added = await api.fleetAddWorkspace('a', { rootDir: '/srv/other/' })
    expect(added).toMatchObject({ name: 'Added', rootDir: '/srv/other', profileFile: null })
    expect(added.id).toBe(resourceKey('workspace', 'a', 'added-1'))
    expect(mocks.calls.filter((c) => c.method === 'add')).toEqual([
      { owner: 'a', method: 'add', args: [{ rootDir: '/srv/other' }] }
    ])
    expect(mocks.calls.filter((c) => c.method === 'update-registry')).toEqual([])
    expect(mocks.registries.get('b')).toHaveLength(1)
    // The answer is not published; the change it made comes as a push.
    expect(heard).toEqual([])
  })

  it('carries a key to the server and back on the workspace (PRDCT-5822)', async () => {
    const added = await api.fleetAddWorkspace('a', { rootDir: '/srv/acme', key: 'acme' })
    expect(added).toMatchObject({ rootDir: '/srv/acme', key: 'acme' })
    expect(mocks.calls.filter((c) => c.method === 'add').at(-1)?.args).toEqual([
      { rootDir: '/srv/acme', key: 'acme' }
    ])
    // The key names one workspace: another root asked with it is refused, in the server's words.
    await expect(
      api.fleetAddWorkspace('a', { rootDir: '/srv/project-a', key: 'acme' })
    ).rejects.toThrow('The key acme already names the workspace at /srv/acme.')
    // And the server's list keeps the key on the workspace it relays.
    const heard: Array<{ workspaces: Array<{ key?: string }> }> = []
    api.onFleetWorkspaces((update) => heard.push(update))
    mocks.events.get('a')!({
      event: {
        _tag: 'workspaces.state_changed',
        workspaces: [
          { id: 'k', name: 'K', rootDir: '/k', profileFile: null, createdAt: 3, key: 'acme' }
        ],
        pins: [],
        origin: null,
        revision: 9,
        instance: 'a'
      }
    })
    expect(heard.at(-1)?.workspaces[0].key).toBe('acme')
  })

  it("carries a workspace's Claude account to the server and back, and keeps it on the relayed list (PRDCT-6183)", async () => {
    const added = await api.fleetAddWorkspace('a', {
      rootDir: '/srv/acme',
      claudeAccount: 'Build login'
    })
    expect(added).toMatchObject({ rootDir: '/srv/acme', claudeAccount: 'Build login' })
    expect(mocks.calls.filter((c) => c.method === 'add').at(-1)?.args).toEqual([
      { rootDir: '/srv/acme', claudeAccount: 'Build login' }
    ])
    // The list the server pushes keeps it on the scoped workspace, and a
    // workspace naming none carries no field.
    const heard: Array<{ workspaces: Array<{ claudeAccount?: string }> }> = []
    api.onFleetWorkspaces((update) => heard.push(update))
    mocks.events.get('a')!({
      event: {
        _tag: 'workspaces.state_changed',
        workspaces: [
          {
            id: 'k',
            name: 'K',
            rootDir: '/k',
            profileFile: null,
            createdAt: 3,
            claudeAccount: 'Build login'
          },
          { id: 'n', name: 'N', rootDir: '/n', profileFile: null, createdAt: 3 }
        ],
        pins: [],
        origin: null,
        revision: 9,
        instance: 'a'
      }
    })
    expect(heard.at(-1)?.workspaces[0].claudeAccount).toBe('Build login')
    expect(heard.at(-1)?.workspaces[1]).not.toHaveProperty('claudeAccount')
    // And the read for the caller alone.
    mocks.registries.set('a', [
      {
        id: 'k',
        name: 'K',
        rootDir: '/k',
        profileFile: null,
        createdAt: 3,
        claudeAccount: 'Build login'
      }
    ])
    expect((await api.fleetWorkspaces('a'))[0]).toMatchObject({ claudeAccount: 'Build login' })
  })

  it('answers the same root as the workspace it already is', async () => {
    const added = await api.fleetAddWorkspace('a', { rootDir: '/srv/repo' })
    expect(added.id).toBe(resourceKey('workspace', 'a', 'ws-a'))
    expect(mocks.registries.get('a')).toHaveLength(1)
  })

  it('throws the server’s refusal of a file and an overlap, and refuses a relative path itself', async () => {
    await expect(api.fleetAddWorkspace('a', { rootDir: '/srv/notes.txt' })).rejects.toThrow(
      'That path is not a folder.'
    )
    await expect(api.fleetAddWorkspace('a', { rootDir: 'srv/x' })).rejects.toThrow(
      'Choose an absolute folder on the server.'
    )
    await expect(api.fleetAddWorkspace('a', { rootDir: '/srv/repo/sub' })).rejects.toThrow(
      'That folder overlaps a workspace already on this server.'
    )
    await expect(api.fleetAddWorkspace('a', { rootDir: '/srv' })).rejects.toThrow('overlaps')
    // Round 7 (B7-F2): another spelling of the same folder is that folder.
    expect((await api.fleetAddWorkspace('a', { rootDir: '/srv//x/../repo/' })).id).toBe(
      resourceKey('workspace', 'a', 'ws-a')
    )
    expect(mocks.calls.filter((c) => c.method === 'add').map((c) => c.owner)).not.toContain('b')
    expect(mocks.calls.filter((c) => c.method === 'update-registry')).toEqual([])
  })

  it('sends a folder in one spelling', async () => {
    const added = await api.fleetAddWorkspace('a', { rootDir: '/srv//x/./y/../z/' })
    expect(added.rootDir).toBe('/srv/x/z')
    expect(mocks.calls.filter((c) => c.method === 'add').at(-1)?.args).toEqual([
      { rootDir: '/srv/x/z' }
    ])
  })

  describe('a server released before the add command', () => {
    beforeEach(() => {
      mocks.addMissing.add('a')
    })

    it('is asked the older way: checked on its disk, written against its stamp, trusted', async () => {
      const added = await api.fleetAddWorkspace('a', { rootDir: '/srv/other/' })
      expect(added).toMatchObject({ name: 'Other', rootDir: '/srv/other', profileFile: null })
      expect(mocks.calls.filter((c) => c.method === 'stat')).toEqual([
        { owner: 'a', method: 'stat', args: [{ root: '/', path: '/srv/other' }] }
      ])
      const writes = mocks.calls.filter((c) => c.method === 'update-registry')
      expect(writes.map((w) => w.owner)).toEqual(['a'])
      const written = writes[0].args[0] as Array<{ id: string; rootDir: string }>
      expect(written.map((w) => w.rootDir)).toEqual(['/srv/repo', '/srv/other'])
      expect(written.every((w) => !w.id.startsWith('clave-owner:'))).toBe(true)
      expect(mocks.calls.filter((c) => c.method === 'trustRoot')).toEqual([
        { owner: 'a', method: 'trustRoot', args: ['/srv/other'] }
      ])
    })

    it('refuses the root of the disk there too (verifier F2)', async () => {
      await expect(api.fleetAddWorkspace('a', { rootDir: '/' })).rejects.toThrow(
        'Choose a project folder, not the root of the disk.'
      )
      expect(mocks.calls.filter((c) => c.method === 'update-registry')).toEqual([])
      expect(mocks.calls.filter((c) => c.method === 'trustRoot')).toEqual([])
    })

    it('refuses a file and an overlap there too, writing nothing', async () => {
      await expect(api.fleetAddWorkspace('a', { rootDir: '/srv/notes.txt' })).rejects.toThrow(
        'That path is not a folder.'
      )
      await expect(api.fleetAddWorkspace('a', { rootDir: '/srv/repo/sub' })).rejects.toThrow(
        'overlaps'
      )
      expect(mocks.calls.filter((c) => c.method === 'update-registry')).toEqual([])
      expect(mocks.calls.filter((c) => c.method === 'trustRoot')).toEqual([])
    })

    it('keeps an addition another Mac made between this read and this write', async () => {
      mocks.interleave = (owner) => {
        // Mac B adds its own workspace on the same server meanwhile.
        mocks.registries.set(owner, [
          ...(mocks.registries.get(owner) ?? []),
          { id: 'from-b', name: 'B', rootDir: '/srv/b', profileFile: null, createdAt: 9 }
        ])
        mocks.revisions.set(owner, (mocks.revisions.get(owner) ?? 0) + 1)
      }
      await api.fleetAddWorkspace('a', { rootDir: '/srv/mine' })
      expect(mocks.registries.get('a')!.map((w) => w.rootDir)).toEqual([
        '/srv/repo',
        '/srv/b',
        '/srv/mine'
      ])
      expect(mocks.calls.filter((c) => c.method === 'update-registry')).toHaveLength(2)
    })
  })

  it('removes a workspace from its owner only', async () => {
    await api.fleetRemoveWorkspace(resourceKey('workspace', 'b', 'ws-a'))
    const writes = mocks.calls.filter((c) => c.method === 'update-registry')
    expect(writes).toEqual([{ owner: 'b', method: 'update-registry', args: [[]] }])
    expect(mocks.registries.get('a')).toHaveLength(1)
    await expect(api.fleetRemoveWorkspace('local-workspace')).rejects.toThrow(
      'Not a server workspace'
    )
  })

  // #257: a reorder writes its own server's registry, in the order given.
  it('reorders a server registry and keeps what another Mac added meanwhile', async () => {
    const row = (id: string): Record<string, unknown> => ({
      id,
      name: id,
      rootDir: `/srv/${id}`,
      profileFile: null,
      createdAt: 1
    })
    mocks.registries.set('a', [row('one'), row('two'), row('three')])
    mocks.interleave = (owner) => {
      mocks.interleave = null
      mocks.registries.set(owner, [...(mocks.registries.get(owner) ?? []), row('from-b')])
      mocks.revisions.set(owner, (mocks.revisions.get(owner) ?? 0) + 1)
    }
    const key = (id: string): string => resourceKey('workspace', 'a', id)
    await api.fleetReorderWorkspaces('a', [key('three'), key('one'), key('two')])
    expect(mocks.registries.get('a')!.map((w) => w.id)).toEqual(['three', 'one', 'two', 'from-b'])
    const writes = mocks.calls.filter((c) => c.method === 'update-registry')
    expect(writes.every((w) => w.owner === 'a')).toBe(true)
    expect(mocks.registries.get('b')).toHaveLength(1)
    await expect(
      api.fleetReorderWorkspaces('a', [resourceKey('workspace', 'b', 'ws-a')])
    ).rejects.toThrow('Not a workspace of this server')
  })

  const push = (owner: string, rootDir: string, revision: number, instance: string): void =>
    mocks.events.get(owner)!({
      event: {
        _tag: 'workspaces.state_changed',
        workspaces: [{ id: rootDir, name: rootDir, rootDir, profileFile: null, createdAt: 3 }],
        pins: [],
        origin: null,
        revision,
        instance
      }
    })
  const listen = (owner: string): string[][] => {
    const seen: string[][] = []
    api.onFleetWorkspaces((u) => {
      if (u.serverId === owner) seen.push(u.workspaces.map((w) => w.rootDir))
    })
    return seen
  }
  const row = (rootDir: string): Array<Record<string, unknown>> => [
    { id: rootDir, name: rootDir, rootDir, profileFile: null, createdAt: 2 }
  ]
  /** Holds `answers.length` reads, each answered by the instance and list given. */
  const holdReads = async (
    answers: Array<{ instance: string; revision: number; rootDir?: string }>
  ): Promise<Array<Promise<unknown>>> => {
    const reads: Array<Promise<unknown>> = []
    for (const answer of answers) {
      mocks.hold = {
        instance: answer.instance,
        revision: answer.revision,
        workspaces: answer.rootDir ? row(answer.rootDir) : []
      }
      reads.push(api.fleetWorkspaces('a'))
      for (let n = 0; n < 50 && mocks.held.length < reads.length; n++)
        await vi.advanceTimersByTimeAsync(1)
    }
    mocks.hold = null
    expect(mocks.held).toHaveLength(answers.length)
    return reads
  }

  it('takes each newer change of one process and drops an equal or older one', async () => {
    const seen = listen('a')
    push('a', '/welcome', 5, 'a')
    // A change that crossed the welcome list: already in it.
    push('a', '/crossed', 5, 'a')
    push('a', '/older', 4, 'a')
    push('a', '/next', 6, 'a')
    expect(seen).toEqual([['/welcome'], ['/next']])
  })

  it('takes a list from a restarted server whatever its revision', async () => {
    const seen = listen('a')
    push('a', '/before', 9, 'a')
    push('a', '/restarted', 1, 'a-restarted')
    push('a', '/after', 2, 'a-restarted')
    expect(seen).toEqual([['/before'], ['/restarted'], ['/after']])
  })

  it('publishes no read answer, whatever process answers and in whatever order', async () => {
    // The sequences of rounds 2 to 7: reads answered by the process the
    // server was restarted out of and by the new one, sent after the live
    // list came, answered in either order. Only the socket's list stays.
    const orders = [
      [0, 1],
      [1, 0]
    ]
    for (const order of orders) {
      const seen = listen('a')
      push('a', '/pushed', 2, `a-new-${order.join('')}`)
      const reads = await holdReads([
        { instance: 'a', revision: 50, rootDir: '/retired' },
        { instance: `a-new-${order.join('')}`, revision: 3, rootDir: '/answered' }
      ])
      for (const i of order) {
        mocks.held[i].release()
        await reads[i]
      }
      mocks.held.length = 0
      expect(seen).toEqual([['/pushed']])
    }
  })

  it('publishes no write answer: the change it made comes as a push', async () => {
    const seen = listen('a')
    await api.fleetAddWorkspace('a', { rootDir: '/srv/mine' })
    expect(seen).toEqual([])
    push('a', '/srv/mine', 1, 'a')
    expect(seen).toEqual([['/srv/mine']])
  })

  it('relays a server registry change with the ids of that server', async () => {
    const heard: Array<{ serverId: string; workspaces: Array<{ id: string }> }> = []
    api.onFleetWorkspaces((update) => heard.push(update))
    mocks.events.get('a')!({
      event: {
        _tag: 'workspaces.state_changed',
        workspaces: [{ id: 'new', name: 'New', rootDir: '/n', profileFile: null, createdAt: 3 }],
        pins: [],
        origin: null,
        revision: 2,
        instance: 'a'
      }
    })
    expect(heard).toEqual([
      {
        serverId: 'a',
        workspaces: [
          {
            id: resourceKey('workspace', 'a', 'new'),
            name: 'New',
            rootDir: '/n',
            profileFile: null,
            createdAt: 3
          }
        ]
      }
    ])
  })

  // Round 7 of verification (B7-F1): the verifier's own reproductions, kept as regression tests.

  describe('verifier whole-rule retired instance', () => {
    it('does not resurrect a removed workspace from a later-sent retired reply', async () => {
      const seen = listen('a')
      // The old process's list, then the new process's socket: its registry is empty.
      push('a', '/srv/repo', 0, 'a')
      mocks.events.get('a')!({
        event: {
          _tag: 'workspaces.state_changed',
          workspaces: [],
          pins: [],
          origin: null,
          revision: 1,
          instance: 'a-new'
        }
      })
      expect(seen.at(-1)).toEqual([])
      // A read sent before the live list, and one sent after it that the
      // retired process answers last.
      const [earlier, later] = await holdReads([
        { instance: 'a-new', revision: 1 },
        { instance: 'a', revision: 0, rootDir: '/srv/repo' }
      ])
      mocks.held[0].release()
      await earlier
      expect(seen.at(-1)).toEqual([])
      mocks.held[1].release()
      await later
      expect(seen.at(-1)).toEqual([])
    })

    it('does not resurrect it on first connect either', async () => {
      const seen = listen('a')
      const [earlier, later] = await holdReads([
        { instance: 'a-new', revision: 1 },
        { instance: 'a', revision: 0, rootDir: '/srv/repo' }
      ])
      mocks.held[0].release()
      await earlier
      mocks.held[1].release()
      await later
      expect(seen).toEqual([])
      // The welcome list of the live process is what the renderer gets.
      mocks.events.get('a')!({
        event: {
          _tag: 'workspaces.state_changed',
          workspaces: [],
          pins: [],
          origin: null,
          revision: 1,
          instance: 'a-new'
        }
      })
      expect(seen).toEqual([[]])
    })
  })
})

// ── Wave wcs1023, lane C: the git panel on a server's checkout (#242) ──
describe('git routing by the owner of the repository key', () => {
  const emit = (owner: string, event: unknown): void => {
    for (const listener of mocks.pushListeners.get(owner) ?? [])
      listener({ id: 'e1', seq: 1, at: 1, event })
  }
  it('reads a server repository on its owner and keys every path it answers', async () => {
    const status = await api.getGitStatus(resourceKey('file', 'a', '/repo'))
    expect(mocks.calls.filter((c) => c.method === 'git.status')).toEqual([
      { owner: 'a', method: 'git.status', args: ['/repo'] }
    ])
    expect(status.repoRoot).toBe(resourceKey('file', 'a', '/repo'))
    expect(status.worktree?.of).toBe(resourceKey('file', 'a', '/main'))
    const found = await api.discoverGitRepos(resourceKey('file', 'b', '/repo'), true)
    expect(found.repos.map((r) => r.path)).toEqual([resourceKey('file', 'b', '/repo/nested')])
    expect(mocks.calls.filter((c) => c.method === 'git.discover')).toEqual([
      { owner: 'b', method: 'git.discover', args: ['/repo', true] }
    ])
    expect(
      mocks.invoke.mock.calls.filter(([channel]) => String(channel).startsWith('git:'))
    ).toEqual([])
  })
  it('answers a server folder that is no repository as it is, with nothing keyed', async () => {
    const status = await api.getGitStatus(resourceKey('file', 'a', '/plain'))
    expect(status).toMatchObject({ isRepo: false, repoRoot: '' })
    expect(status.worktree).toBeUndefined()
  })
  it('keeps a Mac repository on the Mac, a plain path with no server in it', async () => {
    await api.getGitStatus('/repo')
    await api.gitStage('/repo', ['a.ts'])
    expect(
      mocks.invoke.mock.calls.filter(([channel]) => String(channel).startsWith('git:'))
    ).toEqual([
      ['git:status', '/repo'],
      ['git:stage', '/repo', ['a.ts']]
    ])
    expect(mocks.calls.filter((c) => c.method.startsWith('git.'))).toEqual([])
  })
  it('sends a write to the owning server with the server path, never to the Mac', async () => {
    await api.gitStage(resourceKey('file', 'a', '/repo'), ['a.ts'])
    expect(await api.gitCommit(resourceKey('file', 'a', '/repo'), 'feat: x')).toEqual({
      hash: 'abc',
      branch: 'main'
    })
    expect(mocks.calls.filter((c) => c.method.startsWith('git.'))).toEqual([
      { owner: 'a', method: 'git.stage', args: ['/repo', ['a.ts']] },
      { owner: 'a', method: 'git.commit', args: ['/repo', 'feat: x'] }
    ])
    expect(
      mocks.invoke.mock.calls.filter(([channel]) => String(channel).startsWith('git:'))
    ).toEqual([])
  })
  it('runs a batch on its one owner and refuses a batch that spans two servers', async () => {
    const results = await api.gitMagicSync([resourceKey('file', 'a', '/repo')])
    expect(results).toEqual([
      { repoPath: resourceKey('file', 'a', '/repo'), actions: ['committed'], error: null }
    ])
    expect(mocks.calls.filter((c) => c.method === 'git.magicSync')).toEqual([
      { owner: 'a', method: 'git.magicSync', args: [['/repo'], expect.stringMatching(/^mac-/)] }
    ])
    await expect(
      api.gitMagicSync([resourceKey('file', 'a', '/repo'), resourceKey('file', 'b', '/repo')])
    ).rejects.toThrow(/two servers/)
    await expect(api.gitMagicSync(['/repo', resourceKey('file', 'b', '/repo')])).rejects.toThrow(
      /two servers/
    )
    expect(mocks.calls.filter((c) => c.method === 'git.magicSync')).toHaveLength(1)
    expect(mocks.invoke.mock.calls.filter(([channel]) => channel === 'git:magic-sync')).toEqual([])
  })
  const maps = (owner: string): unknown[][] =>
    mocks.calls
      .filter((c) => c.owner === owner && c.method === 'git.syncWatches')
      .map((c) => [c.args[1], c.args[2]])
  it('sends each owner this Mac’s complete map, and tells the asking panel what is watched', async () => {
    const watched = await api.gitWatchRepos('git-status-1', [
      '/repo',
      resourceKey('file', 'a', '/repo'),
      resourceKey('file', 'b', '/other')
    ])
    expect(new Set(watched)).toEqual(
      new Set(['/repo', resourceKey('file', 'a', '/repo'), resourceKey('file', 'b', '/other')])
    )
    expect(mocks.invoke.mock.calls.filter(([channel]) => channel === 'git:watch-repos')).toEqual([
      ['git:watch-repos', 'git-status-1', ['/repo']]
    ])
    // One namespace for this Mac on every owner, the map of that owner only.
    const namespaces = new Set(
      mocks.calls.filter((c) => c.method === 'git.syncWatches').map((c) => c.args[0])
    )
    expect(namespaces.size).toBe(1)
    expect([...namespaces][0]).toMatch(/^mac-[a-z0-9]+$/)
    // The first map of each owner is generation 1 with the panel's share; the
    // connection the sync waited for may send the same map once more.
    const only = (owner: string, map: unknown): void => {
      expect(maps(owner)[0]).toEqual([1, map])
      for (const [, sent] of maps(owner)) expect(sent).toEqual(map)
    }
    only('a', [{ id: 'git-status-1', paths: ['/repo'] }])
    only('b', [{ id: 'git-status-1', paths: ['/other'] }])
    // A second panel joins the map; the first panel's entry stays as it was.
    await api.gitWatchRepos('git-multi-1', [resourceKey('file', 'a', '/two')])
    expect(maps('a').at(-1)).toEqual([
      expect.any(Number),
      [
        { id: 'git-status-1', paths: ['/repo'] },
        { id: 'git-multi-1', paths: ['/two'] }
      ]
    ])
    // Unwatching sends the map without the panel, to the owners that held it.
    await api.gitUnwatchRepos('git-status-1')
    expect(maps('a').at(-1)).toEqual([expect.any(Number), [{ id: 'git-multi-1', paths: ['/two'] }]])
    expect(maps('b').at(-1)).toEqual([expect.any(Number), []])
    // Generations only ever grow on an owner.
    for (const owner of ['a', 'b']) {
      const gens = maps(owner).map(([g]) => g as number)
      expect([...gens].sort((x, y) => x - y)).toEqual(gens)
    }
    expect(mocks.invoke.mock.calls.filter(([channel]) => channel === 'git:unwatch-repos')).toEqual([
      ['git:unwatch-repos', 'git-status-1']
    ])
  })
  it('reports a stale answer as nothing when the map moved on while an owner answered', async () => {
    await api.getGitStatus(resourceKey('file', 'a', '/repo'))
    let release = (): void => {}
    mocks.holdWatchA = new Promise<void>((resolve) => {
      release = resolve
    })
    const older = api.gitWatchRepos('moving', [resourceKey('file', 'a', '/one')])
    const newer = await api.gitWatchRepos('moving', [resourceKey('file', 'a', '/two')])
    expect(newer).toEqual([resourceKey('file', 'a', '/two')])
    release()
    expect(await older).toEqual([])
    // Generation 2 named `/two`; the server keeps it whichever map it took
    // last, since generation 1 is older. Nothing is re-sent.
    expect(maps('a')).toEqual([
      [2, [{ id: 'moving', paths: ['/two'] }]],
      [1, [{ id: 'moving', paths: ['/one'] }]]
    ])
  })
  it('sends the map without a panel that closed while its first map was still in flight', async () => {
    await api.getGitStatus(resourceKey('file', 'a', '/repo'))
    let release = (): void => {}
    mocks.holdWatchA = new Promise<void>((resolve) => {
      release = resolve
    })
    const watching = api.gitWatchRepos('late', [resourceKey('file', 'a', '/repo')])
    await api.gitUnwatchRepos('late')
    release()
    expect(await watching).toEqual([])
    expect(maps('a')).toEqual([
      [2, []],
      [1, [{ id: 'late', paths: ['/repo'] }]]
    ])
  })
  it('syncs an owner at a connection even while a sync to it is in flight; the crossed answer is nothing', async () => {
    await api.getGitStatus(resourceKey('file', 'a', '/repo'))
    let release = (): void => {}
    mocks.holdWatchA = new Promise<void>((resolve) => {
      release = resolve
    })
    const watching = api.gitWatchRepos('panel', [resourceKey('file', 'a', '/repo')])
    await vi.advanceTimersByTimeAsync(10)
    // Owner a's push channel reopens while generation 1 is still in flight (a
    // daemon restarted under it): the map goes again, to the daemon that is there.
    for (const listener of mocks.pushStatusListeners.get('a') ?? []) listener('open', {})
    await vi.waitFor(() => expect(maps('a')).toHaveLength(1))
    expect(maps('a')).toEqual([[2, [{ id: 'panel', paths: ['/repo'] }]]])
    release()
    // The earlier answer crossed that connection: it is reported as nothing
    // (the daemon that gave it may be gone), the panel polls until its next set.
    expect(await watching).toEqual([])
    expect(maps('a')).toEqual([
      [2, [{ id: 'panel', paths: ['/repo'] }]],
      [1, [{ id: 'panel', paths: ['/repo'] }]]
    ])
  })
  it('reports nothing for an answer that crossed a connection of its owner', async () => {
    await api.getGitStatus(resourceKey('file', 'a', '/repo'))
    let release = (): void => {}
    mocks.holdWatchA = new Promise<void>((resolve) => {
      release = resolve
    })
    const watching = api.gitWatchRepos('panel', [resourceKey('file', 'a', '/repo')])
    await vi.advanceTimersByTimeAsync(10)
    // Owner a drops and comes back (a daemon restarted) while generation 1 is
    // still held by the old connection: the new connection gets the map...
    await api.fleetDisconnect('a')
    await api.fleetConnect('a')
    await vi.waitFor(() => expect(maps('a').some(([g]) => g === 2)).toBe(true))
    release()
    // ...and the late answer, true of a daemon that may be gone, is reported
    // as nothing: the panel polls until its next set.
    expect(await watching).toEqual([])
  })
  it('edits the maps before waiting on the Mac, so an unwatch that runs meanwhile wins', async () => {
    await api.getGitStatus(resourceKey('file', 'a', '/repo'))
    let releaseLocal = (): void => {}
    const heldLocal = new Promise<void>((resolve) => {
      releaseLocal = resolve
    })
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'git:watch-repos') {
        await heldLocal
        return args[1]
      }
      return defaultInvoke(channel, ...args)
    })
    const watching = api.gitWatchRepos('mixed', ['/mac', resourceKey('file', 'a', '/repo')])
    await api.gitUnwatchRepos('mixed')
    releaseLocal()
    const watched = await watching
    // The watch's remote answer is stale (the map moved on): no server key is
    // reported; the owner's last map names nothing of `mixed`.
    expect(watched.filter((key) => key.startsWith('clave-owner:'))).toEqual([])
    expect(maps('a')).toEqual([
      [1, [{ id: 'mixed', paths: ['/repo'] }]],
      [2, []]
    ])
    mocks.invoke.mockImplementation(defaultInvoke)
  })
  it('does not let an older unwatch waiting on the Mac delete a newer set', async () => {
    await api.getGitStatus(resourceKey('file', 'a', '/repo'))
    await api.gitWatchRepos('again', [resourceKey('file', 'a', '/old')])
    let releaseLocal = (): void => {}
    const heldLocal = new Promise<void>((resolve) => {
      releaseLocal = resolve
    })
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'git:unwatch-repos') {
        await heldLocal
        return null
      }
      return defaultInvoke(channel, ...args)
    })
    const unwatching = api.gitUnwatchRepos('again')
    expect(await api.gitWatchRepos('again', [resourceKey('file', 'a', '/new')])).toEqual([
      resourceKey('file', 'a', '/new')
    ])
    releaseLocal()
    await unwatching
    // The unwatch deleted its entry and sent that map before waiting on the
    // Mac; the newer watch then sent the map with `/new`, which is the last
    // one the owner applies.
    expect(maps('a').at(-1)).toEqual([expect.any(Number), [{ id: 'again', paths: ['/new'] }]])
    mocks.invoke.mockImplementation(defaultInvoke)
  })
  it('drops an owner’s answer from a multi-owner call when the panel’s entry there moved on', async () => {
    await api.getGitStatus(resourceKey('file', 'a', '/repo'))
    await api.getGitStatus(resourceKey('file', 'b', '/repo'))
    let releaseB = (): void => {}
    mocks.holdWatchB = new Promise<void>((resolve) => {
      releaseB = resolve
    })
    // Owner a answers at once (its `/one` is collected); owner b's answer is
    // held. Meanwhile the same panel asks a newer set: `/two` on a, `/x` on b.
    const older = api.gitWatchRepos('multi', [
      resourceKey('file', 'a', '/one'),
      resourceKey('file', 'b', '/x')
    ])
    await vi.advanceTimersByTimeAsync(10)
    const newer = await api.gitWatchRepos('multi', [
      resourceKey('file', 'a', '/two'),
      resourceKey('file', 'b', '/x')
    ])
    expect(new Set(newer)).toEqual(
      new Set([resourceKey('file', 'a', '/two'), resourceKey('file', 'b', '/x')])
    )
    releaseB()
    // The older call reports b (its entry there is still `/x`) but not a's
    // `/one`, which the panel no longer asks for (verifier round 7, V7-F2).
    expect(await older).toEqual([resourceKey('file', 'b', '/x')])
  })
  it('sends an owner the complete map at every connection, the first one included', async () => {
    // Owner c exists but is disabled: never connected so far.
    mocks.withC = true
    mocks.disabled.add('c')
    await api.fleetList()
    expect(await api.gitWatchRepos('early-panel', [resourceKey('file', 'c', '/repo')])).toEqual([])
    expect(maps('c')).toEqual([])
    await api.fleetConnect('c')
    await vi.waitFor(() => expect(maps('c')).toHaveLength(1))
    expect(maps('c')).toEqual([[2, [{ id: 'early-panel', paths: ['/repo'] }]]])
  })
  it('sends an owner that comes back the current map: a removal asked while it was unreachable included', async () => {
    await api.gitWatchRepos('offline-panel', [resourceKey('file', 'a', '/repo')])
    await api.gitWatchRepos('kept-panel', [resourceKey('file', 'a', '/kept')])
    await api.fleetDisconnect('a')
    await api.gitUnwatchRepos('offline-panel')
    await api.gitWatchRepos('kept-panel', ['/mac-only'])
    mocks.calls.length = 0
    await api.fleetConnect('a')
    await vi.waitFor(() => expect(maps('a').length).toBeGreaterThanOrEqual(1))
    // The map sent at the reconnection names neither panel: both left owner
    // a's map while it was unreachable; its generation is above the two that
    // failed offline (a connection may be reported twice by the fleet client:
    // then the same map goes twice, which changes nothing).
    for (const [generation, map] of maps('a')) {
      expect(generation as number).toBeGreaterThanOrEqual(5)
      expect(map).toEqual([])
    }
    // An owner with nothing of this Mac's in its history is not written to.
    expect(maps('b')).toEqual([])
  })
  it('forwards a server’s batch progress only for a batch this Mac started, by its id, while it runs', async () => {
    await api.getGitStatus(resourceKey('file', 'a', '/repo'))
    const progress: Array<{ repoPath: string; done: number }> = []
    api.onGitBatchProgress((p) => progress.push({ repoPath: p.repoPath, done: p.done }))
    const tick = (owner: string, repoPath: string, done: number, batchId?: string): void =>
      emit(owner, {
        _tag: 'git.batch_progress',
        op: 'sync',
        phase: 'pushing',
        repoPath,
        repoName: 'repo',
        done,
        total: 1,
        ...(batchId !== undefined && { batchId })
      })
    let release = (): void => {}
    mocks.holdBatch = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = api.gitMagicSync([resourceKey('file', 'a', '/repo')])
    const second = api.gitMagicSync([resourceKey('file', 'a', '/repo')])
    await vi.waitFor(() =>
      expect(mocks.calls.filter((c) => c.method === 'git.magicSync')).toHaveLength(2)
    )
    const ids = mocks.calls.filter((c) => c.method === 'git.magicSync').map((c) => c.args[1])
    expect(ids[0]).not.toEqual(ids[1])
    tick('a', '/repo', 1, ids[0] as string) // this Mac's first batch
    tick('a', '/repo', 1, 'another-mac:7') // another Mac, same op, same repository
    tick('a', '/repo', 1) // an old server that stamps no id
    mocks.holdBatch = null
    release()
    await first
    await second
    tick('a', '/repo', 1, ids[1] as string) // over: a late event
    expect(progress).toEqual([{ repoPath: resourceKey('file', 'a', '/repo'), done: 1 }])
  })
  it('keeps forwarding a batch still in flight when an overlapping one has answered', async () => {
    await api.getGitStatus(resourceKey('file', 'a', '/repo'))
    const progress: string[] = []
    api.onGitBatchProgress((p) => progress.push(p.repoPath))
    let release = (): void => {}
    mocks.holdBatch = new Promise<void>((resolve) => {
      release = resolve
    })
    const slow = api.gitMagicSync([resourceKey('file', 'a', '/slow')])
    await vi.waitFor(() =>
      expect(mocks.calls.filter((c) => c.method === 'git.magicSync')).toHaveLength(1)
    )
    mocks.holdBatch = null
    await api.gitMagicSync([resourceKey('file', 'a', '/quick')])
    const [slowId] = mocks.calls.filter((c) => c.method === 'git.magicSync').map((c) => c.args[1])
    emit('a', {
      _tag: 'git.batch_progress',
      op: 'sync',
      phase: 'pushing',
      repoPath: '/slow',
      repoName: 'slow',
      done: 1,
      total: 1,
      batchId: slowId
    })
    release()
    await slow
    expect(progress).toEqual([resourceKey('file', 'a', '/slow')])
  })
})
