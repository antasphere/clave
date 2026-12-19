import { CHAT_PROFILE_IDS } from '../../shared/open-session-modes'
import { codexConnection, type ConnectionPoolId } from '../../shared/connection'
import { HARNESS_BY_ID } from '../../shared/harness'
import { asPoolRow } from '../routines/facts'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { Effect, Layer } from 'effect'
import { CommandBus, HandlerRegistry, layer as buses } from '@structure-ai/cqrs'
import { InMemoryAll } from '@structure-ai/eventsourcing'
import { run, type FixtureError, type RunReport } from '@structure-ai/fixtures'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SessionHost } from '@clave/server'
import { SessionWrites } from '../../../packages/server/src/sessions/writes'
import type { Session, SessionRecord } from '@clave/contract/sessions'
import type { ProviderConnectionView } from '@clave/contract/settings/connections'
import { SERVER_LAYOUT_KEY, type SidebarGroup } from '@clave/contract/sidebar'
import { applyNest } from '@clave/contract/nest-rules'
import {
  chainRenames,
  handoverOpeners,
  handoverPlan,
  handoverPreview,
  type HandoverRecord
} from '@clave/contract/handover-rules'
import {
  applyWorkChange,
  takeoverOf,
  takeoverRenames,
  type WorkAssignment
} from '@clave/contract/work-rules'
import {
  SidebarLayouts,
  layoutsOverviewSource,
  memorySidebarStorage,
  noWindowsHost
} from '@clave/server/sidebar-layouts'
import { PendingRequests } from '../../../packages/server/src/requests/service'
import { handoverLaunch } from '../sessions/handover-launch'
import { createAgentTokenStore } from '../sessions/agent-tokens'
import { executeSecretAction } from '../secret-actions'
import { SWITCH_PROPOSE_REFUSAL, builtInProfileFamily, startStandaloneMcp } from './standalone-mcp'
import { agentSessionFixtureCatalog } from './standalone-mcp.fixtures'
import { sanitizeForPaste } from '../../shared/paste-sanitize'
import { buildProvenanceHeader } from '../../shared/exchange-provenance'
import { sessionHandlers } from '../../../packages/server/src/sessions/handlers'
import { sidebarHandlers } from '../../../packages/server/src/sidebar/handlers'
import { SidebarLayoutsPort, SidebarOverviewPort } from '../../../packages/server/src/sidebar/port'
import { ServerEvents } from '../../../packages/server/src/events'
import type { SessionHostService } from '@clave/server'
import { ArtefactsPort, type ArtefactsService } from '@clave/server'
import { ArtefactRefusal } from '../artefacts/service'
import type { HistoryConversation } from '@clave/contract/history'
import type { ServerConversations } from '../session-history/server-conversations'
// ── PRDCT-4485: the launch facts of the daemon's agent tools ──
import type { LaunchProfilePreferences } from '../../shared/agent-launch'
import type { AgentUpdateStatus } from '../../shared/agent-updates'
import type { InteractionMode } from '../../shared/harness'
import type { PoolUsageWindow } from '../../shared/account-pool'
import { usageSummaryOf } from '../../shared/usage-summary'
import type { ServedPoolAccount } from './served-core'
import { standaloneLaunchFacts, type StandaloneLaunchDeps } from './standalone-launch-facts'

const closes: Array<() => Promise<unknown> | void> = []
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close()
})
const payload = (result: Awaited<ReturnType<Client['callTool']>>): Record<string, unknown> => {
  const content = result.content as Array<{ type: string; text?: string }>
  expect(content[0].type).toBe('text')
  return JSON.parse(content[0].text!)
}
async function fixture(options: { artefacts?: ArtefactsService } = {}): Promise<{
  requests: PendingRequests
  client: Client
  other: Client
  directory: string
  url: string
}> {
  const scratch = join('/tmp', process.env.CLAVE_E2E_NS ?? 'clave-vps-d-impl')
  await mkdir(scratch, { recursive: true })
  const directory = await mkdtemp(join(scratch, 'mcp-'))
  closes.push(() => rm(directory, { force: true, recursive: true }))
  const tokens = createAgentTokenStore(join(directory, 'mcp-configs'))
  const requests = new PendingRequests()
  const mcp = await startStandaloneMcp({
    sessions: {
      ...SessionHost.none,
      get: (id) => ({
        id,
        cwd: directory,
        windowKey: 'server',
        provider: 'codex',
        adapterId: 'codex-chat',
        transport: 'events',
        state: 'working',
        createdAt: 1,
        title: 'MCP caller'
      }),
      list: () => []
    },
    requests,
    agentTools: tokens,
    ...(options.artefacts && { artefacts: options.artefacts }),
    executeSecret: async (action, value) => {
      const result = await executeSecretAction(action, value, { shell: '/bin/sh', env: {} })
      if (!result.ok) throw new Error('Action failed.')
    }
  })
  closes.push(() => mcp.close())
  tokens.announce(mcp.url)
  const clients: Client[] = []
  for (const id of ['caller', 'other']) {
    const file = tokens.mcpConfig.write(id)!
    const config = JSON.parse(await readFile(file, 'utf8'))
    const auth = config.mcpServers.clave.headers.Authorization
    const client = new Client({ name: 'isolated-test', version: '1' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mcp.url), {
        requestInit: { headers: { Authorization: auth } }
      })
    )
    closes.push(() => client.close())
    clients.push(client)
  }
  return { requests, client: clients[0], other: clients[1], directory, url: mcp.url }
}

describe('server-owned MCP without an Electron callback', () => {
  it('creates explicit approval and clarification work without a desktop and polls caller-scoped results', async () => {
    const { requests, client, other, url } = await fixture()
    const approval = payload(
      await client.callTool({
        name: 'clave_request_approval',
        arguments: { description: 'Run migration?' }
      })
    )
    expect(approval).toMatchObject({ status: 'pending', requestId: expect.any(String) })
    const question = payload(
      await client.callTool({
        name: 'clave_request_clarification',
        arguments: {
          description: 'Select a branch',
          questions: [{ question: 'Branch?', options: [{ label: 'dev' }] }]
        }
      })
    )
    expect(requests.snapshot().pending).toHaveLength(2)
    const foreign = await other.callTool({
      name: 'clave_request_result',
      arguments: { requestId: question.requestId }
    })
    expect(foreign.isError).toBe(true)
    await requests.resolve({
      requestId: approval.requestId as string,
      response: { type: 'permission', optionId: 'approve' }
    })
    await requests.resolve({
      requestId: question.requestId as string,
      response: { type: 'clarification', answers: { 'Branch?': 'dev' } }
    })
    expect(
      payload(
        await client.callTool({
          name: 'clave_request_result',
          arguments: { requestId: question.requestId }
        })
      )
    ).toMatchObject({ status: 'completed', response: { answers: { 'Branch?': 'dev' } } })
    expect(
      (await fetch(url, { method: 'POST', headers: { authorization: 'Bearer wrong' }, body: '{}' }))
        .status
    ).toBe(401)
  }, 15_000)

  it('keeps secret work after MCP disconnection and executes only the first valid client answer', async () => {
    const { requests, client, other, directory } = await fixture()
    const file = join(directory, '.env')
    const result = payload(
      await client.callTool({
        name: 'clave_request_secret',
        arguments: {
          description: 'Store the integration token',
          action: { type: 'env-file', file, key: 'API_KEY' }
        }
      })
    )
    const requestId = result.requestId as string
    await client.close()
    expect(requests.snapshot().pending).toHaveLength(1)
    const secret = 'secret-that-must-not-be-replayed'
    const responses = await Promise.all(
      [secret, 'loser-secret'].map((value) =>
        requests.resolve({
          requestId,
          response: { type: 'secret', value }
        })
      )
    )
    expect(responses.map((r) => r.accepted)).toEqual([true, false])
    expect(await readFile(file, 'utf8')).toBe(`API_KEY=${secret}\n`)
    expect(requests.result(requestId, 'caller')).toEqual({ requestId, status: 'completed' })
    expect(JSON.stringify(requests.result(requestId, 'caller'))).not.toContain(secret)
    expect(
      (await other.callTool({ name: 'clave_secret_result', arguments: { requestId } })).isError
    ).toBe(true)
  }, 15_000)

  it('validates secret actions and never returns subprocess output', async () => {
    const { requests, client, directory } = await fixture()
    expect(
      (
        await client.callTool({
          name: 'clave_request_secret',
          arguments: {
            description: 'Invalid action',
            action: { type: 'run', cwd: directory, command: 'echo inline', envVar: 'SECRET' }
          }
        })
      ).isError
    ).toBe(true)
    expect(requests.snapshot().pending).toHaveLength(0)
    const result = payload(
      await client.callTool({
        name: 'clave_request_secret',
        arguments: {
          description: 'Run a reviewed command',
          action: {
            type: 'run',
            cwd: directory,
            command: 'printf "%s" "$SECRET"',
            envVar: 'SECRET'
          }
        }
      })
    )
    const requestId = result.requestId as string
    await requests.resolve({ requestId, response: { type: 'secret', value: 'output-sentinel' } })
    const polled = payload(
      await client.callTool({ name: 'clave_secret_result', arguments: { requestId } })
    )
    expect(polled).toEqual({ requestId, status: 'completed' })
    expect(JSON.stringify(polled)).not.toContain('output-sentinel')
  }, 15_000)
})

/** What a test sets of the server's launcher (PRDCT-4485). */
interface LaunchState {
  interactionMode: InteractionMode
  switchMode: 'propose' | 'automatic'
  /** The detection's rejection, when set. */
  detectFails: string | null
}
const NOW = Date.UTC(2026, 10, 13, 12, 0, 0)
const HOUR = 3_600_000
const win = (over: Partial<PoolUsageWindow> & { kind: string }): PoolUsageWindow => ({
  scope: null,
  usedPercentage: 0,
  severity: null,
  resetsAt: null,
  ...over
})
/** Two Claude subscriptions, the first one's Fable week spent; one Codex key. */
const CLAUDE_CONNECTIONS: ServedPoolAccount[] = [
  {
    id: 'default',
    label: 'Romain',
    usable: true,
    usage: usageSummaryOf({
      windows: [
        win({ kind: 'session', usedPercentage: 20, resetsAt: NOW + 2 * HOUR }),
        win({ kind: 'weekly_all', usedPercentage: 40, resetsAt: NOW + 50 * HOUR }),
        win({
          kind: 'weekly_scoped',
          scope: 'Fable',
          usedPercentage: 100,
          severity: 'critical',
          resetsAt: NOW + 72 * HOUR
        })
      ]
    })!
  },
  {
    id: 'work',
    label: 'Work',
    usable: true,
    usage: usageSummaryOf({
      windows: [
        win({ kind: 'weekly_all', usedPercentage: 10, resetsAt: NOW + 96 * HOUR }),
        win({
          kind: 'weekly_scoped',
          scope: 'Fable',
          usedPercentage: 30,
          resetsAt: NOW + 96 * HOUR
        })
      ]
    })!
  }
]
/** A Codex API key as the facts give it: lane P's Connection (a key that
 *  reports no usage) with the pool rule's view spread over it. */
const CODEX_CONNECTIONS: ServedPoolAccount[] = [
  asPoolRow(codexConnection({ id: 'key', label: 'API key', kind: 'apiKey', hasCredential: true }))
]
/** The server's profiles: its Codex chats on the person's own "yolo" (as
 *  the fixture's `chatDefault` says), and a Pi profile pinning a model. */
const LAUNCH_PREFS: LaunchProfilePreferences = {
  version: 1,
  customProfiles: [
    { id: 'yolo', name: 'Yolo', family: 'codex', command: ['codex'], additionalArgs: ['--yolo'] },
    {
      id: 'chat:codex:yolo',
      name: 'Yolo (chat)',
      family: 'codex',
      command: ['codex'],
      additionalArgs: ['--yolo'],
      sourceProfileId: 'yolo'
    },
    {
      id: 'pi-kimi',
      name: 'Pi on Kimi',
      family: 'pi',
      command: ['pi'],
      additionalArgs: [],
      pi: { model: 'kimi-k2' }
    }
  ],
  globalDefaults: { codex: 'yolo' },
  workspaceOverrides: {}
}
const STATUSES = [
  { id: 'claude', installed: true, currentVersion: '3.1.0', lastCheckedAt: NOW - HOUR },
  { id: 'codex', installed: true, currentVersion: '0.80.0', lastCheckedAt: NOW - HOUR },
  { id: 'antigravity', installed: false, currentVersion: null, lastCheckedAt: NOW - HOUR },
  { id: 'pi', installed: true, currentVersion: '0.9.2', lastCheckedAt: NOW - HOUR },
  { id: 'opencode', installed: true, currentVersion: '2.0.1', lastCheckedAt: NOW - HOUR }
] as AgentUpdateStatus[]
function launchFake(
  state: LaunchState,
  /** The machine's workspaces naming a Claude account, by id (PRDCT-6183). */
  workspaces: Readonly<Record<string, { name: string; claudeAccount: string }>> = {},
  /** The lists read from Antigravity's and Vibe's own CLI; absent, unread. */
  cliModels: Pick<StandaloneLaunchDeps, 'antigravityModels' | 'vibeModels'> = {}
): ReturnType<typeof standaloneLaunchFacts> {
  return standaloneLaunchFacts({
    facts: {
      preferences: () => LAUNCH_PREFS,
      accounts: (pool) => (pool === 'codex' ? CODEX_CONNECTIONS : CLAUDE_CONNECTIONS),
      selectedAccountId: () => 'default',
      workspaceClaudeAccount: (id) => workspaces[id]?.claudeAccount,
      workspaceName: (id) => workspaces[id]?.name
    },
    detection: {
      detect: async () => {
        if (state.detectFails) throw new Error(state.detectFails)
        return STATUSES
      }
    },
    identity: () => ({ id: 'srv-1', name: 'build-box' }),
    preferences: (key) =>
      key === 'interactionMode'
        ? state.interactionMode
        : key === 'accountSwitchMode'
          ? state.switchMode
          : undefined,
    codexModels: async () => [{ id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' }],
    homeDir: '/home/me',
    defaultProfile: (family) => (family === 'codex' ? { id: 'yolo' } : { id: `builtin-${family}` }),
    now: () => NOW,
    ...cliModels
  })
}

interface StartedCall {
  cwd: string
  windowKey?: string | undefined
  options?: Record<string, unknown> | undefined
}
/** A host that runs sessions the way the daemon's server-owned host does: a
 *  start lands in the server sidebar, a chat tab is ready at once and a
 *  terminal waits for its first size. */
async function sessionFixture(
  hooks: {
    duringStart?: (sidebar: SidebarLayouts) => void
    renameFails?: (id: string) => boolean
    /** The records this host keeps (PRDCT-4150: the caller's workspace is
     *  read from its record). Absent, the host keeps none and refuses the
     *  listing, as `SessionHost.none` does. */
    records?: SessionRecord[]
    /** Options laid over the fixture's own `startStandaloneMcp` call. */
    options?: Partial<Parameters<typeof startStandaloneMcp>[0]>
    /** Host methods laid over the fixture's own (PRDCT-4192: `type` and
     *  `restart` spies for the messaging tools). */
    host?: Partial<SessionHostService>
    /** What the server's launcher says, laid over the fixture's (PRDCT-4485). */
    launch?: Partial<LaunchState>
  } = {}
): Promise<{
  launchState: LaunchState
  client: Client
  /** A client holding the token of another tab of this server, as that
   *  tab's agent would call the tools. */
  connectAs: (id: string) => Promise<Client>
  started: StartedCall[]
  stopped: string[]
  resized: Array<[string, number, number]>
  sessions: Map<string, Session>
  sidebar: SidebarLayouts
  host: SessionHostService
  /** The server's word of an opener, as `server-entry.ts` hands it on (PRDCT-5678). */
  followOpener: (id: string, openedBy: string | null) => void
  directory: string
}> {
  const scratch = join('/tmp', process.env.CLAVE_E2E_NS ?? 'clave-vps-d-impl')
  await mkdir(scratch, { recursive: true })
  const directory = await mkdtemp(join(scratch, 'mcp-sessions-'))
  closes.push(() => rm(directory, { force: true, recursive: true }))
  const tokens = createAgentTokenStore(join(directory, 'mcp-configs'))
  const sidebar = new SidebarLayouts(memorySidebarStorage(), noWindowsHost, {
    layoutKey: SERVER_LAYOUT_KEY
  })
  const sessions = new Map<string, Session>()
  const caller: Session = {
    id: 'caller',
    cwd: directory,
    windowKey: SERVER_LAYOUT_KEY,
    provider: 'claude',
    adapterId: 'claude-chat',
    transport: 'events',
    state: 'working',
    createdAt: 1,
    title: 'Lane lead'
  }
  sessions.set(caller.id, caller)
  const launchState: LaunchState = {
    interactionMode: 'chat',
    switchMode: 'automatic',
    detectFails: null,
    ...hooks.launch
  }
  const started: StartedCall[] = []
  const stopped: string[] = []
  const resized: Array<[string, number, number]> = []
  let next = 0
  const host: SessionHostService = {
    ...SessionHost.none,
    ...(hooks.records
      ? {
          listAdoptableRecords: (ids?: ReadonlyArray<string>) =>
            hooks.records!.filter((r) => !ids || ids.includes(r.id))
        }
      : {}),
    get: (id) => sessions.get(id),
    list: () => [...sessions.values()],
    start: async (input) => {
      started.push(input as StartedCall)
      const options = input.options ?? {}
      const id = `started-${++next}`
      const chat = typeof options.launchProfileId === 'string'
      sessions.set(id, {
        id,
        cwd: input.cwd,
        windowKey: SERVER_LAYOUT_KEY,
        provider: options.codexMode ? 'codex' : options.claudeMode ? 'claude' : 'terminal',
        adapterId: chat ? String(options.launchProfileId) : 'pty',
        transport: chat ? 'events' : 'pty',
        state: 'idle',
        createdAt: 2,
        title: 'new tab'
      })
      sidebar.placeSession(SERVER_LAYOUT_KEY, id, null)
      hooks.duringStart?.(sidebar)
      return {
        id,
        cwd: input.cwd,
        folderName: 'repo',
        alive: true,
        claudeSessionId: null,
        piSessionId: null
      }
    },
    stop: async (id) => {
      stopped.push(id)
      sessions.delete(id)
    },
    rename: (id, name) => {
      if (hooks.renameFails?.(id)) throw new Error('rename refused by the host')
      const session = sessions.get(id)
      if (!session) throw new Error('Unknown session.')
      const renamed = { ...session, title: name }
      sessions.set(id, renamed)
      return { session: renamed, chain: [] }
    },
    resize: (id, cols, rows) => {
      resized.push([id, cols, rows])
    },
    ...hooks.host
  }
  const mcp = await startStandaloneMcp({
    sessions: host,
    sidebar,
    requests: new PendingRequests(),
    agentTools: tokens,
    executeSecret: async () => {},
    // This server's Codex chats run on the person's own profile; the chat
    // form of a custom profile is a profile of this server too.
    profileFamily: (id) =>
      builtInProfileFamily(id) ?? (id === 'chat:codex:yolo' || id === 'yolo' ? 'codex' : undefined),
    chatDefault: (family) => (family === 'codex' ? 'chat:codex:yolo' : undefined),
    launch: launchFake(launchState),
    ...hooks.options
  })
  closes.push(() => mcp.close())
  tokens.announce(mcp.url)
  const connectAs = async (id: string): Promise<Client> => {
    const file = tokens.mcpConfig.write(id)!
    const config = JSON.parse(await readFile(file, 'utf8'))
    const client = new Client({ name: 'session-tools-test', version: '1' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mcp.url), {
        requestInit: { headers: { Authorization: config.mcpServers.clave.headers.Authorization } }
      })
    )
    closes.push(() => client.close())
    return client
  }
  const client = await connectAs('caller')
  return {
    client,
    connectAs,
    started,
    stopped,
    resized,
    sessions,
    sidebar,
    host,
    directory,
    launchState,
    followOpener: mcp.followOpener
  }
}
const errorText = (result: Awaited<ReturnType<Client['callTool']>>): string => {
  expect(result.isError).toBe(true)
  return (result.content as Array<{ text?: string }>).map((c) => c.text ?? '').join('\n')
}

describe('standalone MCP session tools', () => {
  it('renames the calling tab by "mine" (PRDCT-4507)', async () => {
    const { client, sessions } = await sessionFixture()
    expect(
      payload(
        await client.callTool({
          name: 'clave_rename',
          arguments: { target: 'session', id: 'mine', name: 'Lane lead, renamed' }
        })
      )
    ).toEqual({ renamed: 'caller' })
    expect(sessions.get('caller')?.title).toBe('Lane lead, renamed')
  }, 15_000)

  it('opens a Codex chat tab with its model, name and prompt, linked to its caller', async () => {
    const { client, started, sessions, directory } = await sessionFixture()
    const opened = payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: {
          cwd: directory,
          mode: 'codex',
          model: 'gpt-6.1-sol',
          name: 'Lane A verify | Codex',
          prompt: 'Read the brief and reply READY.'
        }
      })
    )
    expect(opened).toEqual({ sessionId: 'started-1', groupId: null, workspaceId: null })
    expect(started).toHaveLength(1)
    expect(started[0].cwd).toBe(directory)
    expect(started[0].options).toMatchObject({
      codexMode: true,
      claudeMode: false,
      dangerousMode: false,
      model: 'gpt-6.1-sol',
      // The chat the launcher would open on this server: its Codex default's
      // chat form, not the built-in one (the wave of 3 November 2026 got the
      // built-in and asked before every command).
      launchProfileId: 'chat:codex:yolo',
      initialPrompt: 'Read the brief and reply READY.'
    })
    expect(sessions.get('started-1')?.title).toBe('Lane A verify | Codex')
    const listed = payload(await client.callTool({ name: 'clave_list', arguments: {} }))
    const entry = (listed.sessions as Array<Record<string, unknown>>).find(
      (s) => s.id === 'started-1'
    )
    expect(entry).toMatchObject({ id: 'started-1', parentId: 'caller' })
    const self = (listed.sessions as Array<Record<string, unknown>>).find((s) => s.id === 'caller')
    expect(self?.parentId).toBeUndefined()
  }, 15_000)

  it.each([undefined, false, true])(
    'accepts attachToParent %s and keeps the messaging parent independently',
    async (attachToParent) => {
      const { client, started, directory } = await sessionFixture()
      const opened = payload(
        await client.callTool({
          name: 'clave_open_session',
          arguments: { cwd: directory, mode: 'codex', attachToParent }
        })
      )
      if (attachToParent === true) expect(started[0].options?.spawnedBy).toBe('caller')
      else expect(started[0].options).not.toHaveProperty('spawnedBy')
      // The opener rides on the record whether the tab nests or not
      // (PRDCT-4192): it is what "parent" and the reach rule read once this
      // server restarted and the in-memory map is gone.
      expect(started[0].options?.openedBy).toBe('caller')
      expect(opened).toHaveProperty('workspaceId', null)
      const listed = payload(await client.callTool({ name: 'clave_list', arguments: {} }))
        .sessions as Array<Record<string, unknown>>
      expect(listed.find((s) => s.id === opened.sessionId)?.parentId).toBe('caller')
    },
    15_000
  )

  /**
   * PRDCT-4236: `resume` on this server, which keeps no History of its own.
   * A tab that runs the conversation is answered as it is; a stopped tab that
   * holds it is resumed in place; a conversation nobody holds starts a new
   * tab on the id in the directory the caller names, and needs that
   * directory; a terminal cannot continue a conversation.
   */
  it('resume: a live holder answered, a stopped holder resumed in place, else a start on the id', async () => {
    const restarted: Array<[string, unknown, boolean | undefined, boolean | undefined]> = []
    const { client, started, directory } = await sessionFixture({
      records: [
        {
          id: 'caller',
          cwd: '/srv/repo',
          folderName: 'repo',
          claudeMode: true,
          antigravityMode: false,
          codexMode: false,
          piMode: false,
          claudeAgentsMode: false,
          dangerousMode: false,
          claudeSessionId: 'conv-live',
          running: true,
          workspaceId: 'ws-studio'
        },
        {
          id: 'old',
          cwd: '/srv/repo',
          folderName: 'repo',
          claudeMode: true,
          antigravityMode: false,
          codexMode: false,
          piMode: false,
          claudeAgentsMode: false,
          dangerousMode: false,
          claudeSessionId: 'conv-old',
          running: false
        }
      ],
      host: {
        restart: async (id, account, resendRejected, onlyIfStopped) => {
          restarted.push([id, account, resendRejected, onlyIfStopped])
          return { id, alive: true, resumed: true } as never
        }
      }
    })
    const live = payload(
      await client.callTool({ name: 'clave_open_session', arguments: { resume: 'conv-live' } })
    )
    expect(live).toMatchObject({
      sessionId: 'caller',
      alreadyOpen: true,
      resumed: false,
      workspaceId: 'ws-studio',
      conversation: 'conv-live'
    })
    expect(live).not.toHaveProperty('warnings')
    // What the call asks of the launch is said not applied to a live tab.
    const asked = payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { resume: 'conv-live', account: 'Work', permissionMode: 'plan', effort: 'high' }
      })
    )
    expect(asked).toMatchObject({ sessionId: 'caller', alreadyOpen: true, resumed: false })
    expect(asked.warnings).toEqual([
      'account, permissionMode, effort not applied: the conversation is already open in tab caller'
    ])
    const effortOnly = payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { resume: 'conv-live', effort: 'low' }
      })
    )
    expect(effortOnly.warnings).toEqual([
      'effort not applied: the conversation is already open in tab caller'
    ])
    expect(restarted).toEqual([])
    expect(started).toHaveLength(0)
    const stopped = payload(
      await client.callTool({ name: 'clave_open_session', arguments: { resume: 'conv-old' } })
    )
    expect(stopped).toMatchObject({ sessionId: 'old', alreadyOpen: true, resumed: true })
    expect(restarted).toEqual([['old', {}, false, true]])
    expect(started).toHaveLength(0)
    const fresh = payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { resume: 'conv-new', cwd: directory, name: 'Odoo again' }
      })
    )
    expect(fresh.sessionId).toBe('started-1')
    expect(started).toHaveLength(1)
    expect(started[0].options).toMatchObject({ claudeMode: true, resumeSessionId: 'conv-new' })
    expect(
      errorText(
        await client.callTool({ name: 'clave_open_session', arguments: { resume: 'conv-new' } })
      )
    ).toContain(
      "cwd is required unless resume names a conversation this server's History remembers or a tab of this server still holds."
    )
    expect(
      errorText(
        await client.callTool({
          name: 'clave_open_session',
          arguments: { resume: 'conv-new', cwd: directory, mode: 'terminal' }
        })
      )
    ).toContain('pass an agent mode, not terminal')
    expect(started).toHaveLength(1)
  }, 15_000)

  /** The caller's record, as the daemon keeps it, with or without a workspace. */
  const callerRecord = (workspaceId?: string): SessionRecord => ({
    id: 'caller',
    cwd: '/srv/repo',
    folderName: 'repo',
    claudeMode: true,
    antigravityMode: false,
    codexMode: false,
    piMode: false,
    claudeAgentsMode: false,
    dangerousMode: false,
    ...(workspaceId !== undefined ? { workspaceId } : {})
  })

  it("stamps the new tab with its caller's workspace, read from the caller's record (PRDCT-4150)", async () => {
    const { client, started, directory } = await sessionFixture({
      records: [callerRecord('ws-studio')]
    })
    const opened = payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, mode: 'codex', name: 'Verifier' }
      })
    )
    expect(started).toHaveLength(1)
    expect(started[0].options?.workspaceId).toBe('ws-studio')
    // The answer says where the tab landed (PRDCT-4193).
    expect(opened.workspaceId).toBe('ws-studio')
    // The agent inherits, it never picks: the desktop's argument stays refused.
    expect(
      errorText(
        await client.callTool({
          name: 'clave_open_session',
          arguments: { cwd: directory, workspace: 'ws-other' }
        })
      )
    ).toContain('workspace')
    expect(started).toHaveLength(1)
  }, 15_000)

  it.each([
    ['a caller whose record carries no workspace', [callerRecord()]],
    ['a host that keeps no records', undefined]
  ])(
    'leaves the new tab unstamped for %s',
    async (_case, records) => {
      const { client, started, directory } = await sessionFixture({
        ...(records ? { records } : {})
      })
      payload(
        await client.callTool({
          name: 'clave_open_session',
          arguments: { cwd: directory, mode: 'codex' }
        })
      )
      expect(started).toHaveLength(1)
      expect(started[0].options).not.toHaveProperty('workspaceId')
    },
    15_000
  )

  it('rejects a non-boolean attachment before starting a session', async () => {
    const { client, started, directory } = await sessionFixture()
    errorText(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, attachToParent: 'true' }
      })
    )
    expect(started).toHaveLength(0)
  }, 15_000)

  it('opens a terminal tab with its command and gives it a first size so the process starts', async () => {
    const { client, started, resized, directory } = await sessionFixture()
    payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, mode: 'terminal', command: 'ls' }
      })
    )
    expect(started[0].options).toMatchObject({
      claudeMode: false,
      codexMode: false,
      initialCommand: 'ls',
      autoExecute: true
    })
    expect(started[0].options?.launchProfileId).toBeUndefined()
    expect(resized).toEqual([['started-1', 120, 30]])
  }, 15_000)

  it('opens the built-in chat when the server names no chat default for the family', async () => {
    // A caller with no launch facts: the server's `chatDefault` decides.
    const { client, started, directory } = await sessionFixture({
      options: { chatDefault: () => undefined, launch: undefined }
    })
    await client.callTool({
      name: 'clave_open_session',
      arguments: { cwd: directory, mode: 'codex', name: 'Plain chat' }
    })
    expect(started[0].options).toMatchObject({ codexMode: true, launchProfileId: 'codex-chat' })
    await client.callTool({
      name: 'clave_open_session',
      arguments: { cwd: directory, mode: 'codex', chat: true, profile: 'codex-chat' }
    })
    expect(started[1].options).toMatchObject({ launchProfileId: 'codex-chat' })
  })
  it('opens a Claude terminal instead of the chat view with chat: false', async () => {
    const { client, started, resized, directory } = await sessionFixture()
    payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, chat: false, dangerous: true }
      })
    )
    expect(started[0].options).toMatchObject({ claudeMode: true, dangerousMode: true })
    expect(started[0].options?.launchProfileId).toBeUndefined()
    expect(resized).toEqual([['started-1', 120, 30]])
  }, 15_000)

  it('rejects a relative or missing directory, an unknown mode and desktop-only arguments without starting anything', async () => {
    // A caller of old, with no launch facts: `account` stays refused as before (PRDCT-4485).
    const { client, started, directory } = await sessionFixture({ options: { launch: undefined } })
    expect(
      errorText(
        await client.callTool({ name: 'clave_open_session', arguments: { cwd: 'relative/dir' } })
      )
    ).toContain('absolute')
    expect(
      errorText(
        await client.callTool({
          name: 'clave_open_session',
          arguments: { cwd: join(directory, 'missing') }
        })
      )
    ).toContain('no such directory')
    errorText(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, mode: 'emacs' }
      })
    )
    for (const extra of [{ account: 'Work' }, { window: 2 }, { workspace: 'Main' }]) {
      expect(
        errorText(
          await client.callTool({
            name: 'clave_open_session',
            arguments: { cwd: directory, ...extra }
          })
        )
      ).toContain('standalone server')
    }
    expect(started).toHaveLength(0)
  }, 15_000)

  it('closes and renames sessions, resolving "mine" to the caller and refusing an unknown id', async () => {
    const { client, stopped, sessions, directory } = await sessionFixture()
    const { sessionId } = payload(
      await client.callTool({ name: 'clave_open_session', arguments: { cwd: directory } })
    )
    payload(
      await client.callTool({
        name: 'clave_rename',
        arguments: { target: 'session', id: sessionId, name: 'Verifier' }
      })
    )
    expect(sessions.get(sessionId as string)?.title).toBe('Verifier')
    payload(
      await client.callTool({
        name: 'clave_rename',
        arguments: { target: 'session', id: 'mine', name: 'Lane lead | Claude' }
      })
    )
    expect(sessions.get('caller')?.title).toBe('Lane lead | Claude')
    errorText(
      await client.callTool({
        name: 'clave_rename',
        arguments: { target: 'session', id: 'nope', name: 'x' }
      })
    )
    payload(await client.callTool({ name: 'clave_close_session', arguments: { sessionId } }))
    expect(stopped).toEqual([sessionId])
    expect(
      errorText(
        await client.callTool({ name: 'clave_close_session', arguments: { sessionId: 'nope' } })
      )
    ).toContain('Unknown session')
    expect(stopped).toEqual([sessionId])
  }, 15_000)

  it('creates a group, opens a tab in it, moves another into it and refuses an unknown group', async () => {
    const { client, started, sidebar, directory } = await sessionFixture()
    const { groupId } = payload(
      await client.callTool({ name: 'clave_create_group', arguments: { name: 'Lane lll-1026' } })
    )
    expect(groupId).toEqual(expect.any(String))
    const inGroup = payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, mode: 'codex', groupId }
      })
    )
    expect(inGroup.groupId).toBe(groupId)
    const loose = payload(
      await client.callTool({ name: 'clave_open_session', arguments: { cwd: directory } })
    )
    payload(
      await client.callTool({
        name: 'clave_move_session',
        arguments: { sessionId: loose.sessionId, groupId }
      })
    )
    const group = sidebar.get(SERVER_LAYOUT_KEY).groups.find((g) => g.id === groupId)
    expect(group?.name).toBe('Lane lll-1026')
    expect([...(group?.sessionIds ?? [])].sort()).toEqual(
      [inGroup.sessionId, loose.sessionId].sort()
    )
    payload(
      await client.callTool({
        name: 'clave_rename',
        arguments: { target: 'group', id: groupId, name: 'Lane C' }
      })
    )
    expect(sidebar.get(SERVER_LAYOUT_KEY).groups.find((g) => g.id === groupId)?.name).toBe('Lane C')
    const before = started.length
    expect(
      errorText(
        await client.callTool({
          name: 'clave_open_session',
          arguments: { cwd: directory, groupId: 'no-such-group' }
        })
      )
    ).toContain('Unknown group')
    expect(started).toHaveLength(before)
    errorText(
      await client.callTool({
        name: 'clave_move_session',
        arguments: { sessionId: loose.sessionId, groupId: 'no-such-group' }
      })
    )
  }, 15_000)
})

describe('standalone MCP session tools: boundaries', () => {
  it('closes the calling tab with "mine"', async () => {
    const { client, stopped } = await sessionFixture()
    payload(
      await client.callTool({ name: 'clave_close_session', arguments: { sessionId: 'mine' } })
    )
    expect(stopped).toEqual(['caller'])
  }, 15_000)

  it('passes dangerous: true to a Codex agent and keeps it off by default', async () => {
    const { client, started, directory } = await sessionFixture()
    payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, mode: 'codex', dangerous: true }
      })
    )
    payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, mode: 'codex' }
      })
    )
    expect(started.map((s) => s.options?.dangerousMode)).toEqual([true, false])
    expect(started.map((s) => s.options?.codexMode)).toEqual([true, true])
  }, 15_000)

  it('refuses a profile from another family, an unknown profile and a profile on a terminal before starting', async () => {
    const { client, started, directory } = await sessionFixture()
    expect(
      errorText(
        await client.callTool({
          name: 'clave_open_session',
          arguments: { cwd: directory, mode: 'claude', profile: 'codex-chat' }
        })
      )
      // Resolved as a routine is (PRDCT-4485): the family's profiles, named.
    ).toContain('launch profile "codex-chat" is not a claude profile here ("Claude")')
    expect(
      errorText(
        await client.callTool({
          name: 'clave_open_session',
          arguments: { cwd: directory, mode: 'codex', profile: 'claude-chat' }
        })
      )
    ).toContain('launch profile "claude-chat" is not a codex profile here')
    expect(
      errorText(
        await client.callTool({
          name: 'clave_open_session',
          arguments: { cwd: directory, mode: 'terminal', profile: 'codex-chat', command: 'ls' }
        })
      )
    ).toContain('agent modes only')
    expect(
      errorText(
        await client.callTool({
          name: 'clave_open_session',
          arguments: { cwd: directory, mode: 'claude', profile: 'no-such-profile' }
        })
      )
    ).toContain('launch profile "no-such-profile" is not a claude profile here')
    expect(started).toHaveLength(0)
    payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, mode: 'claude', profile: 'claude-chat' }
      })
    )
    expect(started[0].options).toMatchObject({ claudeMode: true, launchProfileId: 'claude-chat' })
    for (const [mode, profile] of [
      ['claude', 'builtin-claude'],
      ['codex', 'builtin-codex'],
      ['pi', 'builtin-pi']
    ]) {
      payload(
        await client.callTool({
          name: 'clave_open_session',
          arguments: { cwd: directory, mode, profile, chat: false }
        })
      )
      expect(started.at(-1)?.options?.launchProfileId).toBe(profile)
    }
    expect(
      errorText(
        await client.callTool({
          name: 'clave_open_session',
          arguments: { cwd: directory, mode: 'claude', profile: 'builtin-codex', chat: false }
        })
      )
    ).toContain('launch profile "builtin-codex" is not a claude profile here ("Claude")')
  }, 15_000)

  it('reports a group deleted while the tab starts instead of claiming the placement', async () => {
    let groupId = ''
    const { client, sidebar, directory } = await sessionFixture({
      duringStart: (layouts) => {
        if (groupId) layouts.deleteGroup(SERVER_LAYOUT_KEY, groupId, 'dissolve')
      }
    })
    groupId = payload(
      await client.callTool({ name: 'clave_create_group', arguments: { name: 'Vanishing' } })
    ).groupId as string
    const opened = payload(
      await client.callTool({ name: 'clave_open_session', arguments: { cwd: directory, groupId } })
    )
    expect(opened).toMatchObject({ sessionId: 'started-1', groupId: null })
    expect(opened.warnings).toEqual([
      `Group "${groupId}" no longer exists; the tab is at the top level.`
    ])
    const layout = sidebar.get(SERVER_LAYOUT_KEY)
    expect(layout.groups).toEqual([])
    expect(layout.displayOrder).toContain('started-1')
  }, 15_000)

  it('names the started tab when a step after the start fails', async () => {
    const { client, sessions, directory } = await sessionFixture({
      renameFails: (id) => id.startsWith('started-')
    })
    const opened = payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, mode: 'codex', name: 'Verifier' }
      })
    )
    expect(opened.sessionId).toBe('started-1')
    expect(opened.warnings).toEqual([
      'The tab started but was not renamed: rename refused by the host'
    ])
    expect(sessions.has('started-1')).toBe(true)
  }, 15_000)

  it('names the started terminal when its first size fails, in the words every road uses (PRDCT-4507)', async () => {
    const { client, sessions, directory } = await sessionFixture({
      host: {
        resize: () => {
          throw new Error('made-up failure')
        }
      }
    })
    const opened = payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, mode: 'terminal' }
      })
    )
    expect(opened.sessionId).toBe('started-1')
    expect(opened.warnings).toEqual([
      'The tab started but its terminal could not be sized to start: made-up failure'
    ])
    expect(sessions.has('started-1')).toBe(true)
  }, 15_000)
})

/** A tab of the server-owned host, idle unless said otherwise. */
const tab = (id: string, over: Partial<Session> = {}): Session => ({
  id,
  cwd: '/srv/repo',
  windowKey: SERVER_LAYOUT_KEY,
  provider: 'codex',
  adapterId: 'codex-chat',
  transport: 'events',
  state: 'idle',
  createdAt: 3,
  title: id,
  ...over
})
/** A record as the daemon keeps it, a Codex chat unless said otherwise. */
const record = (id: string, over: Partial<SessionRecord> = {}): SessionRecord => ({
  id,
  cwd: '/srv/repo',
  folderName: 'repo',
  claudeMode: false,
  antigravityMode: false,
  codexMode: true,
  piMode: false,
  claudeAgentsMode: false,
  dangerousMode: false,
  ...over
})
/** `type` and `restart` spies over the fixture's sessions, in call order. */
function messagingHost(): {
  calls: string[]
  typed: Array<[string, string]>
  restarted: Array<[string, unknown, boolean, boolean | undefined]>
  bind: (sessions: Map<string, Session>) => Partial<SessionHostService>
} {
  const calls: string[] = []
  const typed: Array<[string, string]> = []
  const restarted: Array<[string, unknown, boolean, boolean | undefined]> = []
  return {
    calls,
    typed,
    restarted,
    bind: (sessions) => ({
      type: async (id, text) => {
        calls.push(`type:${id}`)
        typed.push([id, text])
        return { submitted: true, draftHandling: 'none' }
      },
      restart: async (id, account, resendRejected, onlyIfStopped) => {
        calls.push(`restart:${id}`)
        restarted.push([id, account, resendRejected, onlyIfStopped])
        const session = sessions.get(id)
        if (session) sessions.set(id, { ...session, state: 'idle' })
        return {
          id,
          cwd: '/srv/repo',
          folderName: 'repo',
          alive: true,
          claudeSessionId: null,
          piSessionId: null,
          resumed: true
        }
      }
    })
  }
}
/** The fixture with the messaging spies bound to its own sessions map. */
async function messagingFixture(
  hooks: Parameters<typeof sessionFixture>[0] = {}
): Promise<Awaited<ReturnType<typeof sessionFixture>> & ReturnType<typeof messagingHost>> {
  const spies = messagingHost()
  const bound: { sessions?: Map<string, Session> } = {}
  const lazy: Partial<SessionHostService> = {
    type: (id, text) => spies.bind(bound.sessions!).type!(id, text),
    restart: (id, account, resend, onlyIfStopped) =>
      spies.bind(bound.sessions!).restart!(id, account, resend, onlyIfStopped)
  }
  const fx = await sessionFixture({ ...hooks, host: { ...hooks.host, ...lazy } })
  bound.sessions = fx.sessions
  return { ...fx, ...spies }
}

// PRDCT-4192: the daemon's agent tools resolve and reach a tab by the same
// rule as the desktop's (`session-targets.ts`). Before it, "mine" typed the
// caller's own checkpoint into its input as its next instruction, "parent"
// was not understood and nothing kept a lane from typing into a terminal.
describe('standalone MCP messaging: the shared target rule (PRDCT-4192)', () => {
  it('takes a send to "mine" or to its own id as a checkpoint, typed nowhere and not logged', async () => {
    const { client, typed } = await messagingFixture()
    for (const ref of ['mine', 'caller']) {
      expect(
        payload(
          await client.callTool({
            name: 'clave_send_to_session',
            arguments: { sessionId: ref, message: 'Checkpoint: slice 1 green.' }
          })
        )
      ).toMatchObject({
        checkpoint: true,
        // This server keeps no exchange record, and says so.
        logged: false,
        delivered: false,
        sessionId: 'caller',
        name: 'Lane lead'
      })
    }
    expect(typed).toEqual([])
  }, 15_000)

  it('delivers to "parent" from the in-memory map, under the provenance header', async () => {
    const { client, connectAs, typed, directory } = await messagingFixture()
    const { sessionId } = payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, mode: 'codex' }
      })
    )
    const child = await connectAs(sessionId as string)
    const answer = payload(
      await child.callTool({
        name: 'clave_send_to_session',
        arguments: { sessionId: 'parent', message: 'LANE DONE' }
      })
    )
    expect(answer).toMatchObject({ delivered: true, sessionId: 'caller', name: 'Lane lead' })
    expect(typed).toEqual([
      [
        'caller',
        `${sanitizeForPaste(buildProvenanceHeader({ id: sessionId as string, name: 'new tab' }))}\nLANE DONE`
      ]
    ])
  }, 15_000)

  it("reads the opener from the record once the listener's map is empty (a restart of this server)", async () => {
    // A fresh listener: nothing was opened through it, so only the record
    // can say who opened `child`.
    const { client, connectAs, sessions, typed } = await messagingFixture({
      records: [record('child', { openedBy: 'caller' })]
    })
    sessions.set('child', tab('child'))
    const listed = payload(await client.callTool({ name: 'clave_list', arguments: {} }))
      .sessions as Array<Record<string, unknown>>
    expect(listed.find((s) => s.id === 'child')?.parentId).toBe('caller')
    const child = await connectAs('child')
    expect(
      payload(
        await child.callTool({
          name: 'clave_send_to_session',
          arguments: { sessionId: 'parent', message: 'back' }
        })
      )
    ).toMatchObject({ delivered: true, sessionId: 'caller' })
    expect(typed.map(([id]) => id)).toEqual(['caller'])
  }, 15_000)

  it('reads the record before its memory: the opener the record names wins, a record that names nobody has none (PRDCT-5678)', async () => {
    // A handover made by another caller re-pointed K's record to B; this
    // listener's memory, which no event reached, still says A. T's record
    // names nobody while the memory says R.
    const { connectAs, sessions, typed, followOpener, client } = await messagingFixture({
      records: [record('K', { openedBy: 'B' }), record('A'), record('B'), record('T'), record('R')]
    })
    for (const id of ['K', 'A', 'B', 'T', 'R', 'X']) sessions.set(id, tab(id))
    followOpener('K', 'A')
    followOpener('T', 'R')
    // X keeps no record here: the memory speaks for it.
    followOpener('X', 'A')
    const listed = payload(await client.callTool({ name: 'clave_list', arguments: {} }))
      .sessions as Array<{ id: string; parentId?: string }>
    const parentOf = (id: string): string | undefined => listed.find((s) => s.id === id)?.parentId
    expect([parentOf('K'), parentOf('T'), parentOf('X')]).toEqual(['B', undefined, 'A'])
    const k = await connectAs('K')
    expect(
      payload(
        await k.callTool({
          name: 'clave_send_to_session',
          arguments: { sessionId: 'parent', message: 'done' }
        })
      )
    ).toMatchObject({ delivered: true, sessionId: 'B' })
    const t = await connectAs('T')
    expect(
      errorText(
        await t.callTool({
          name: 'clave_send_to_session',
          arguments: { sessionId: 'parent', message: 'done' }
        })
      )
    ).toContain('This session has no live parent')
    const x = await connectAs('X')
    expect(
      payload(
        await x.callTool({
          name: 'clave_send_to_session',
          arguments: { sessionId: 'parent', message: 'done' }
        })
      )
    ).toMatchObject({ delivered: true, sessionId: 'A' })
    expect(typed.map(([id]) => id)).toEqual(['B', 'A'])
  }, 15_000)

  it('refuses a plain terminal it opened, typing nothing, and messages a tab it is not related to', async () => {
    const { client, sessions, typed, directory } = await messagingFixture()
    const terminal = payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, mode: 'terminal' }
      })
    )
    expect(
      errorText(
        await client.callTool({
          name: 'clave_send_to_session',
          arguments: { sessionId: terminal.sessionId, message: 'rm -rf /' }
        })
      )
    ).toContain('Refusing to send to a plain terminal')
    expect(typed).toEqual([])
    // PRDCT-4236: any tab of this server can be messaged, related or not.
    sessions.set('stranger', tab('stranger'))
    expect(
      payload(
        await client.callTool({
          name: 'clave_send_to_session',
          arguments: { sessionId: 'stranger', message: 'hello' }
        })
      )
    ).toMatchObject({ delivered: true, sessionId: 'stranger' })
    expect(typed.map(([id]) => id)).toEqual(['stranger'])
    expect(typed[0]?.[1]).toMatch(/\nhello$/)
  }, 15_000)

  it('resumes a stopped tab it opened with clave_resume_session and refuses a running one', async () => {
    const { client, sessions, restarted, directory } = await messagingFixture({
      records: [record('child', { openedBy: 'caller' })]
    })
    sessions.set('child', tab('child', { state: 'ended' }))
    expect(
      payload(
        await client.callTool({ name: 'clave_resume_session', arguments: { sessionId: 'child' } })
      )
    ).toEqual({
      resumed: true,
      sessionId: 'child',
      name: 'repo',
      mode: 'codex',
      alive: true,
      conversation: true
    })
    // The same tab, same account, no rejected message to send again.
    // A Resume, not a move: the host is told to refuse a running session.
    expect(restarted).toEqual([['child', {}, false, true]])
    const running = payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, mode: 'codex' }
      })
    )
    expect(
      errorText(
        await client.callTool({
          name: 'clave_resume_session',
          arguments: { sessionId: running.sessionId }
        })
      )
    ).toContain('Session "new tab" is running; there is nothing to resume.')
    expect(restarted).toHaveLength(1)
  }, 15_000)

  it('refuses a send to an ended tab with the way back, and with resume: true restarts it then types', async () => {
    const { client, sessions, calls, restarted } = await messagingFixture({
      records: [record('child', { openedBy: 'caller', displayName: 'Lane B' })]
    })
    sessions.set('child', tab('child', { state: 'ended' }))
    expect(
      errorText(
        await client.callTool({
          name: 'clave_send_to_session',
          arguments: { sessionId: 'child', message: 'continue' }
        })
      )
    ).toContain(
      'Session "Lane B" has ended; resume it with clave_resume_session, or pass resume: true to resume it and deliver.'
    )
    // Never a silent restart.
    expect(calls).toEqual([])
    expect(
      payload(
        await client.callTool({
          name: 'clave_send_to_session',
          arguments: { sessionId: 'Lane B', message: 'continue', resume: true }
        })
      )
    ).toMatchObject({ delivered: true, sessionId: 'child', name: 'Lane B' })
    expect(calls).toEqual(['restart:child', 'type:child'])
    // A Resume, not a move: the host is told to refuse a running session.
    expect(restarted).toEqual([['child', {}, false, true]])
  }, 15_000)
})

describe('agent-sessions/delegation-group fixture', () => {
  it('loads the scenario through the commands, then an agent organises and delegates into it', async () => {
    const { client, sidebar, host, sessions, started, stopped, directory } = await sessionFixture()
    const groupName = `Delegation ${randomUUID().slice(0, 8)}`
    const fixtures = await Effect.runPromise(
      agentSessionFixtureCatalog.prepare('agent-sessions/delegation-group', {
        cwd: directory,
        groupName
      })
    )
    const layer = buses.pipe(
      Layer.provide(HandlerRegistry.layer(...sidebarHandlers, ...sessionHandlers)),
      Layer.provide(SidebarLayoutsPort.layer(sidebar)),
      // The sidebar's handlers include the phone's overview, read off the same layouts.
      Layer.provide(SidebarOverviewPort.layer(layoutsOverviewSource(sidebar))),
      Layer.provide(SessionHost.layer(host)),
      // ── The mobile wave, lane B: the write command reads the ledger ──
      Layer.provide(SessionWrites.memory),
      Layer.provide(ServerEvents.layer('fixture-server').pipe(Layer.provide(InMemoryAll)))
    )
    const report = await Effect.runPromise(
      (
        run({ fixtures, enabled: true, ready: () => Effect.void }) as Effect.Effect<
          RunReport<Readonly<Record<string, unknown>>>,
          FixtureError,
          CommandBus
        >
      ).pipe(Effect.provide(layer))
    )
    expect(report.completed).toEqual(['agent-sessions/group', 'agent-sessions/tab'])
    const groupId = (report.values.group as { group: { id: string } }).group.id
    const tabId = (report.values.tab as { id: string }).id
    expect(sidebar.get(SERVER_LAYOUT_KEY).groups.map((g) => g.name)).toEqual([groupName])

    payload(
      await client.callTool({
        name: 'clave_move_session',
        arguments: { sessionId: tabId, groupId }
      })
    )
    payload(
      await client.callTool({
        name: 'clave_rename',
        arguments: { target: 'session', id: tabId, name: 'Dev server' }
      })
    )
    const delegated = payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: {
          cwd: directory,
          mode: 'codex',
          name: 'Verifier',
          groupId,
          attachToParent: true
        }
      })
    )
    const lane = payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: {
          cwd: directory,
          mode: 'codex',
          name: 'Lane lead',
          groupId,
          attachToParent: false
        }
      })
    )
    expect(started.find((s) => s.options?.spawnedBy === 'caller')).toBeDefined()
    expect(started.at(-1)?.options).not.toHaveProperty('spawnedBy')
    expect(delegated.groupId).toBe(groupId)
    const listed = payload(await client.callTool({ name: 'clave_list', arguments: {} }))
      .sessions as Array<Record<string, unknown>>
    expect(listed.find((s) => s.id === delegated.sessionId)).toMatchObject({
      parentId: 'caller',
      title: 'Verifier'
    })
    expect(listed.find((s) => s.id === lane.sessionId)).toMatchObject({
      parentId: 'caller',
      title: 'Lane lead'
    })
    expect(listed.find((s) => s.id === tabId)).toMatchObject({ title: 'Dev server' })
    expect(listed.find((s) => s.id === tabId)?.parentId).toBeUndefined()
    expect(
      [
        ...(sidebar.get(SERVER_LAYOUT_KEY).groups.find((g) => g.id === groupId)?.sessionIds ?? [])
      ].sort()
    ).toEqual([tabId, delegated.sessionId, lane.sessionId].sort())

    // The receipt outlives the test's scratch data, as the other fixtures' do.
    const scratch = join('/tmp', process.env.CLAVE_E2E_NS ?? 'clave-vps-d-impl')
    const data = await mkdtemp(join(scratch, 'fixture-sessions-'))
    const receipt = {
      scenario: 'agent-sessions/delegation-group',
      runId: report.runId,
      completed: report.completed,
      groupId,
      tabId,
      delegatedId: delegated.sessionId,
      separateLaneId: lane.sessionId,
      target: 'isolated standalone MCP over the server commands',
      data
    }
    await writeFile(join(data, 'receipt.json'), JSON.stringify(receipt, null, 2), { mode: 0o600 })
    // Cleanup is explicit and scoped to this run's tabs.
    for (const id of [delegated.sessionId, lane.sessionId, tabId])
      payload(await client.callTool({ name: 'clave_close_session', arguments: { sessionId: id } }))
    expect(stopped).toEqual([delegated.sessionId, lane.sessionId, tabId])
    expect(sessions.has(tabId)).toBe(false)
  }, 15_000)
})

describe('standalone MCP: a read of any tab, and a stopped terminal asked to resume (round 1, C1 and C4)', () => {
  it('reads a tab the caller is not related to (PRDCT-4236)', async () => {
    const read: string[] = []
    const { client, sessions } = await messagingFixture({
      host: {
        history: (id) => {
          read.push(id)
          return {
            items: [
              { event: { type: 'user_message', text: 'hi' } },
              // A streamed answer, one event per delta (PRDCT-4666).
              { event: { type: 'assistant_text', delta: 'he', final: false } },
              // Ending on a status card (PRDCT-5166).
              {
                event: {
                  type: 'assistant_text',
                  delta: 'llo\n\n```clave-status\nwhere: greeted\nnext: say yes\n```',
                  final: true
                }
              }
            ],
            before: null
          }
        }
      }
    })
    sessions.set('stranger', tab('stranger'))
    const answer = await client.callTool({
      name: 'clave_read_session',
      arguments: { sessionId: 'stranger' }
    })
    expect(answer.isError).not.toBe(true)
    expect(payload(answer)).toMatchObject({
      sessionId: 'stranger',
      lines: 4,
      text: 'You: hi\nAgent: hello\n  Where: greeted\n  Next: say yes',
      status: {
        doing: null,
        where: 'greeted',
        decide: [],
        next: 'say yes',
        needsYou: true,
        answered: false
      }
    })
    // The raw events stay out of an agent's context (PRDCT-4666).
    expect(payload(answer)).not.toHaveProperty('history')
    expect(read).toEqual(['stranger'])
  }, 15_000)

  it('reads a Vibe terminal by its record as a Vibe tab: a message is typed into it, never refused as a terminal', async () => {
    const { client, sessions, typed } = await messagingFixture({
      records: [record('vibe-tab', { codexMode: false, claudeMode: false, vibeMode: true })]
    })
    sessions.set(
      'vibe-tab',
      tab('vibe-tab', { provider: 'terminal', adapterId: 'pty', transport: 'pty' })
    )
    const answer = await client.callTool({
      name: 'clave_send_to_session',
      arguments: { sessionId: 'vibe-tab', message: 'run the tests' }
    })
    expect(answer.isError).not.toBe(true)
    expect(payload(answer)).toMatchObject({ delivered: true, sessionId: 'vibe-tab', mode: 'vibe' })
    expect(typed.map(([id]) => id)).toEqual(['vibe-tab'])
  }, 15_000)

  it('refuses a stopped plain terminal it opened even with resume: true, and restarts nothing', async () => {
    const { client, sessions, restarted, typed } = await messagingFixture({
      records: [
        record('term', {
          openedBy: 'caller',
          codexMode: false,
          claudeMode: false
        })
      ]
    })
    sessions.set('term', tab('term', { state: 'ended', provider: 'terminal', transport: 'pty' }))
    const answer = await client.callTool({
      name: 'clave_send_to_session',
      arguments: { sessionId: 'term', message: 'echo hi', resume: true }
    })
    expect(answer.isError).toBe(true)
    expect(errorText(answer)).toContain('Refusing to send to a plain terminal')
    expect(restarted).toEqual([])
    expect(typed).toEqual([])
  }, 15_000)
})

/**
 * PRDCT-4321: this server's own History. A resume of a conversation it
 * remembers, its tab deleted, finds its folder, its model and its bypass
 * there; the caller's own values win; a conversation whose transcript is gone
 * is not remembered. `clave_history` lists what the server's tabs ran.
 */
describe('standalone MCP and the server’s own History (PRDCT-4321)', () => {
  const remembered = (
    over: Partial<HistoryConversation> & { conversationId: string }
  ): HistoryConversation => ({
    sessionId: 'deleted-tab',
    name: 'Odoo research',
    title: 'Odoo accounting',
    cwd: '/srv/odoo',
    model: 'opus',
    groupId: null,
    groupName: null,
    workspaceId: null,
    firstSeenAt: '2026-11-01T10:00:00.000Z',
    lastHumanAt: '2026-11-09T10:00:00.000Z',
    lastPrompt: null,
    transcript: 'present',
    held: 'closed',
    ...over
  })
  const history = (conversations: HistoryConversation[]): ServerConversations => ({
    observe: () => {},
    closing: () => {},
    list: () => ({ conversations }),
    search: async () => ({ hits: [], filesSearched: 0, truncated: false })
  })
  /** A folder of this server's disk the remembered conversation ran in. */
  const folder = async (): Promise<string> => {
    const scratch = join('/tmp', process.env.CLAVE_E2E_NS ?? 'clave-vps-d-impl')
    await mkdir(scratch, { recursive: true })
    const dir = await mkdtemp(join(scratch, 'mcp-history-'))
    closes.push(() => rm(dir, { force: true, recursive: true }))
    return dir
  }

  it('resumes a remembered conversation in its own folder, on its model, in bypass', async () => {
    const cwd = await folder()
    const { client, started } = await sessionFixture({
      options: {
        conversations: history([
          remembered({ conversationId: 'conv-old', cwd, launch: { dangerous: true } })
        ])
      }
    })
    payload(
      await client.callTool({ name: 'clave_open_session', arguments: { resume: 'conv-old' } })
    )
    expect(started).toHaveLength(1)
    expect(started[0].cwd).toBe(cwd)
    expect(started[0].options).toMatchObject({
      claudeMode: true,
      model: 'opus',
      dangerousMode: true,
      resumeSessionId: 'conv-old'
    })
  }, 15_000)

  it('reopens a remembered conversation on the profile it ran on (its chat view)', async () => {
    const cwd = await folder()
    const { client, started } = await sessionFixture({
      options: {
        conversations: history([
          remembered({ conversationId: 'conv-old', cwd, launchProfileId: CHAT_PROFILE_IDS.claude })
        ])
      }
    })
    payload(
      await client.callTool({ name: 'clave_open_session', arguments: { resume: 'conv-old' } })
    )
    expect(started[0].options).toMatchObject({
      launchProfileId: CHAT_PROFILE_IDS.claude,
      resumeSessionId: 'conv-old'
    })
  }, 15_000)

  it('lets the call’s own cwd, model and dangerous: false win over the History', async () => {
    const cwd = await folder()
    const { client, started, directory } = await sessionFixture({
      options: {
        conversations: history([
          remembered({ conversationId: 'conv-old', cwd, launch: { dangerous: true } })
        ])
      }
    })
    payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { resume: 'conv-old', cwd: directory, model: 'sonnet', dangerous: false }
      })
    )
    expect(started).toHaveLength(1)
    expect(started[0].cwd).toBe(directory)
    expect(started[0].options).toMatchObject({
      model: 'sonnet',
      dangerousMode: false,
      resumeSessionId: 'conv-old'
    })
  }, 15_000)

  it('does not remember a conversation whose transcript is gone: cwd is required', async () => {
    const cwd = await folder()
    const { client, started } = await sessionFixture({
      options: {
        conversations: history([
          remembered({ conversationId: 'conv-old', cwd, transcript: 'gone' })
        ])
      }
    })
    expect(
      errorText(
        await client.callTool({ name: 'clave_open_session', arguments: { resume: 'conv-old' } })
      )
    ).toContain(
      "cwd is required unless resume names a conversation this server's History remembers or a tab of this server still holds."
    )
    expect(started).toHaveLength(0)
  }, 15_000)

  it('registers clave_history only when the server keeps a History', async () => {
    const without = await sessionFixture()
    expect((await without.client.listTools()).tools.map((t) => t.name)).not.toContain(
      'clave_history'
    )
    const withHistory = await sessionFixture({ options: { conversations: history([]) } })
    expect((await withHistory.client.listTools()).tools.map((t) => t.name)).toContain(
      'clave_history'
    )
  }, 15_000)

  it('clave_history: newest first, filtered by query and open, bounded by limit, with the total', async () => {
    const { client } = await sessionFixture({
      options: {
        conversations: history([
          remembered({
            conversationId: 'c-old',
            title: 'Invoices import',
            lastHumanAt: '2026-11-01T10:00:00.000Z'
          }),
          remembered({
            conversationId: 'c-new',
            title: null,
            name: 'Payroll tab',
            cwd: '/srv/payroll',
            held: 'running',
            sessionId: 'tab-live',
            lastHumanAt: '2026-11-09T10:00:00.000Z',
            launch: { dangerous: true }
          }),
          remembered({
            conversationId: 'c-mid',
            title: 'Bank sync',
            cwd: '/srv/bank',
            held: 'stopped',
            sessionId: 'tab-stopped',
            transcript: 'gone',
            lastHumanAt: '2026-11-05T10:00:00.000Z'
          })
        ])
      }
    })
    const call = async (args: Record<string, unknown>): Promise<Record<string, unknown>> =>
      payload(await client.callTool({ name: 'clave_history', arguments: args }))
    const ids = (answer: Record<string, unknown>): string[] =>
      (answer.conversations as Array<{ conversationId: string }>).map((c) => c.conversationId)

    const all = await call({})
    expect(ids(all)).toEqual(['c-new', 'c-mid', 'c-old'])
    expect(all).toMatchObject({ shown: 3, total: 3 })
    const rows = all.conversations as Array<Record<string, unknown>>
    expect(rows[0]).toMatchObject({
      conversationId: 'c-new',
      title: 'Payroll tab',
      name: 'Payroll tab',
      cwd: '/srv/payroll',
      held: 'running',
      sessionId: 'tab-live',
      transcriptExists: true,
      resumable: true,
      launch: { dangerous: true }
    })
    expect(rows[1]).toMatchObject({ transcriptExists: false, resumable: false })
    expect(rows[2]).toMatchObject({ held: 'closed', sessionId: null })

    // The query reads the title, the tab's name and the directory.
    expect(ids(await call({ query: 'INVOICES' }))).toEqual(['c-old'])
    expect(ids(await call({ query: 'payroll tab' }))).toEqual(['c-new'])
    expect(ids(await call({ query: '/srv/bank' }))).toEqual(['c-mid'])
    // Open: a tab of the server holds it, running or stopped.
    expect(ids(await call({ open: true }))).toEqual(['c-new', 'c-mid'])
    const limited = await call({ limit: 1 })
    expect(ids(limited)).toEqual(['c-new'])
    expect(limited).toMatchObject({ shown: 1, total: 3 })
    expect(await call({ open: true, limit: 1 })).toMatchObject({ shown: 1, total: 2 })
  }, 15_000)
})

describe('clave_open_artefact on the server (PRDCT-4472)', () => {
  const artefactsFor = (opened: unknown[]): ArtefactsService => ({
    ...ArtefactsPort.none,
    open: async (sessionId, path, present) => {
      opened.push(present === undefined ? [sessionId, path] : [sessionId, path, present])
      if (path.endsWith('.txt'))
        throw new ArtefactRefusal(
          'An artefact is a folder holding an HTML page, or one .html file.'
        )
      return {
        sessionId,
        target: path,
        page: `${path}/index.html`,
        title: 'deck',
        openedAt: '2026-11-12T10:00:00.000Z'
      }
    }
  })

  it('is listed when the server shows artefacts, and absent when it shows none', async () => {
    const shown = await fixture({ artefacts: artefactsFor([]) })
    const names = (await shown.client.listTools()).tools.map((t) => t.name)
    expect(names).toContain('clave_open_artefact')
    const none = await fixture()
    expect((await none.client.listTools()).tools.map((t) => t.name)).not.toContain(
      'clave_open_artefact'
    )
  })

  it("opens the artefact for the CALLER's session and answers its title and page", async () => {
    const opened: unknown[] = []
    const { client } = await fixture({ artefacts: artefactsFor(opened) })
    const answer = payload(
      await client.callTool({ name: 'clave_open_artefact', arguments: { path: '/work/deck' } })
    )
    expect(answer).toEqual({ opened: true, title: 'deck', page: '/work/deck/index.html' })
    expect(opened).toEqual([['caller', '/work/deck']])
  })

  it('passes present on to the server only when it is asked, and says it was requested (PRDCT-4980)', async () => {
    const opened: unknown[] = []
    const { client } = await fixture({ artefacts: artefactsFor(opened) })
    const asked = payload(
      await client.callTool({
        name: 'clave_open_artefact',
        arguments: { path: '/work/talk', present: true }
      })
    )
    expect(asked).toEqual({
      opened: true,
      title: 'deck',
      page: '/work/talk/index.html',
      present: 'requested'
    })
    const plain = payload(
      await client.callTool({
        name: 'clave_open_artefact',
        arguments: { path: '/work/notes', present: false }
      })
    )
    expect(plain).toEqual({ opened: true, title: 'deck', page: '/work/notes/index.html' })
    expect(opened).toEqual([
      ['caller', '/work/talk', true],
      ['caller', '/work/notes']
    ])
  })

  it('answers a refusal as an error carrying its sentence', async () => {
    const { client } = await fixture({ artefacts: artefactsFor([]) })
    const result = await client.callTool({
      name: 'clave_open_artefact',
      arguments: { path: '/work/notes.txt' }
    })
    expect(result.isError).toBe(true)
    expect((result.content as Array<{ text: string }>)[0]!.text).toBe(
      'An artefact is a folder holding an HTML page, or one .html file.'
    )
  })
})

/**
 * PRDCT-4485: the daemon's agent tools offer and resolve what its launcher
 * does. Silent when wrong: a tab started on a spent connection, a profile
 * named and quietly dropped, a switch that never happened.
 */
describe('standalone MCP: the launcher’s choices (PRDCT-4485)', () => {
  const FABLE = 'claude-fable-5-1[1m]'
  /** The caller, a Claude chat on the Fable-spent subscription. */
  const caller: SessionRecord = {
    id: 'caller',
    cwd: '/srv/repo',
    folderName: 'repo',
    claudeMode: true,
    antigravityMode: false,
    codexMode: false,
    piMode: false,
    claudeAgentsMode: false,
    dangerousMode: false,
    claudeProfileId: 'default',
    model: FABLE,
    launchProfileId: 'claude-chat'
  }
  const call = async (
    client: Client,
    name: string,
    args: Record<string, unknown>
  ): Promise<Awaited<ReturnType<Client['callTool']>>> => client.callTool({ name, arguments: args })

  it('clave_launch_options answers what this machine can launch, from the shared function', async () => {
    const { client } = await sessionFixture({
      options: {
        launch: (() => {
          const state: LaunchState = {
            interactionMode: 'chat',
            switchMode: 'automatic',
            detectFails: null
          }
          const base = launchFake(state)
          // An open passing no model lands on the remembered chat model,
          // Fable; the launcher's row passes Opus.
          return {
            ...base,
            launchModel: (family) => (family === 'claude' ? FABLE : undefined),
            harnessSettings: () => ({ claude: { preferredModel: 'claude-opus-5-5' } })
          }
        })()
      }
    })
    const options = payload(await call(client, 'clave_launch_options', {}))
    expect(options.machine).toEqual({ id: 'srv-1', name: 'build-box' })
    expect(options.interactionMode).toBe('chat')
    const harnesses = options.harnesses as Array<Record<string, unknown>>
    expect(harnesses.map((h) => h.id)).toEqual(['claude', 'codex', 'pi', 'opencode', 'vibe'])
    expect(options.notInstalled).toEqual(['Antigravity'])
    expect(options).not.toHaveProperty('warnings')
    // PRDCT-5166: this server's writing styles; no source installed, the built-in ones.
    expect((options.styles as Array<{ id: string }>).map((style) => style.id)).toEqual([
      'brief',
      'quiet'
    ])
    expect(options.defaultStyle).toBeNull()
    const [claude, codex, pi, opencode] = harnesses
    expect(claude).toMatchObject({
      installed: true,
      version: '3.1.0',
      defaultModel: FABLE,
      launcherModel: 'claude-opus-5-5'
    })
    const connections = claude.connections as Array<Record<string, unknown>>
    expect(connections.filter((c) => c.suggested).map((c) => c.id)).toEqual(['work'])
    expect(connections.map((c) => [c.id, c.exhausted])).toEqual([
      ['default', true],
      ['work', false]
    ])
    expect(typeof connections[0].headroom).toBe('string')
    expect(connections[0].headroom).toContain('Fable')
    const windows = connections[0].windows as Array<Record<string, unknown>>
    expect(windows[0]).toMatchObject({
      kind: 'session',
      leftPercent: 80,
      resetIn: expect.any(String)
    })
    expect(codex.connections).toEqual([
      expect.objectContaining({
        id: 'key',
        pool: 'codex',
        kind: 'key',
        reportsUsage: false,
        fallback: true,
        suggested: true,
        exhausted: false,
        headroom: null,
        windows: []
      })
    ])
    expect(codex.models).toEqual([
      { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', family: 'GPT-6.1 Sol', served: true, reason: null }
    ])
    expect((codex.profiles as Array<Record<string, unknown>>).find((p) => p.id === 'yolo')).toEqual(
      { id: 'yolo', name: 'Yolo', form: 'terminal', default: true }
    )
    expect(
      (codex.profiles as Array<Record<string, unknown>>).find((p) => p.id === 'chat:codex:yolo')
    ).toMatchObject({ form: 'chat', default: false })
    expect((pi.models as Array<Record<string, unknown>>).map((m) => m.id)).toEqual([
      null,
      'kimi-k2'
    ])
    expect(pi.connectionNote).toBe(
      'Clave holds no connection for Pi: it runs on the login inside the harness.'
    )
    // OpenCode lists its own default, and no catalogue model with no stored connection (PRDCT-4496).
    expect(opencode).toMatchObject({ installed: true, version: '2.0.1' })
    expect((opencode.models as Array<Record<string, unknown>>).map((m) => m.id)).toEqual([null])
  }, 15_000)

  it('clave_launch_options judges defaultModel on the profile an open with no model resolves, and the open lands on its suggested connection (verifier, round 2)', async () => {
    // Through the real facts: a chat interaction mode, the default profile
    // the built-in terminal, the fixture's chat default for Claude (the
    // built-in chat), and a remembered model only a CHAT profile answers,
    // as `rememberedSpawnModel` does.
    const asked: (string | undefined)[] = []
    const { client, started, directory } = await sessionFixture({
      options: {
        launch: (() => {
          const base = launchFake({
            interactionMode: 'chat',
            switchMode: 'automatic',
            detectFails: null
          })
          return {
            ...base,
            launchModel: (family: 'claude' | 'codex', profileId: string | undefined) => {
              if (family === 'claude') asked.push(profileId)
              return family === 'claude' && profileId === 'claude-chat' ? FABLE : undefined
            }
          }
        })()
      }
    })
    const options = payload(await call(client, 'clave_launch_options', {}))
    const claude = (options.harnesses as Array<Record<string, unknown>>).find(
      (h) => h.id === 'claude'
    )!
    expect((claude.profiles as Array<Record<string, unknown>>).find((p) => p.default)?.id).toBe(
      'builtin-claude'
    )
    expect(claude.defaultModel).toBe(FABLE)
    const suggested = (claude.connections as Array<Record<string, unknown>>).find(
      (c) => c.suggested
    )?.id
    expect(suggested).toBe('work')
    // The open with no model and no connection is judged on the same model.
    payload(await call(client, 'clave_open_session', { cwd: directory }))
    expect(started[0].options).toMatchObject({
      claudeMode: true,
      launchProfileId: 'claude-chat',
      claudeProfileId: suggested
    })
    expect(asked.every((id) => id === 'claude-chat')).toBe(true)
  }, 15_000)

  it('clave_launch_options offers Vibe’s Default then the models Vibe lists, and Antigravity’s own beside them', async () => {
    const state: LaunchState = {
      interactionMode: 'chat',
      switchMode: 'automatic',
      detectFails: null
    }
    const { client } = await sessionFixture({
      options: {
        launch: launchFake(state, undefined, {
          antigravityModels: async () => [{ id: 'gemini-4-pro', label: 'Gemini 4 Pro' }],
          vibeModels: async () => [
            {
              id: 'devstral-2',
              label: 'Devstral 2',
              efforts: [
                { id: 'low', label: 'Low' },
                { id: 'high', label: 'High' },
                { id: 'max', label: 'Max' }
              ]
            },
            {
              id: 'mistral-medium',
              label: 'Mistral Medium',
              efforts: [
                { id: 'off', label: 'Off' },
                { id: 'high', label: 'High' }
              ]
            }
          ]
        })
      }
    })
    const options = payload(await call(client, 'clave_launch_options', {}))
    const harnesses = options.harnesses as Array<Record<string, unknown>>
    const rows = (id: string): Array<Record<string, unknown>> =>
      harnesses.find((h) => h.id === id)!.models as Array<Record<string, unknown>>
    expect(rows('vibe').map((m) => [m.id, m.label, m.served])).toEqual([
      [null, 'Default', true],
      ['devstral-2', 'Devstral 2', true],
      ['mistral-medium', 'Mistral Medium', true]
    ])
    // Antigravity is not installed in this fixture, so it is absent from the
    // harnesses listed; the facts underneath still answer its own list.
    const launch = launchFake(state, undefined, {
      antigravityModels: async () => [{ id: 'gemini-4-pro', label: 'Gemini 4 Pro' }],
      vibeModels: async () => [{ id: 'devstral-2', label: 'Devstral 2' }]
    })
    expect(await launch.models('antigravity')).toEqual([
      { id: null, label: 'Default', family: 'Default' },
      { id: 'gemini-4-pro', label: 'Gemini 4 Pro', family: 'Gemini 4 Pro' }
    ])
  }, 15_000)

  it('clave_launch_options offers Vibe only its Default when Vibe lists no model', async () => {
    const state: LaunchState = {
      interactionMode: 'chat',
      switchMode: 'automatic',
      detectFails: null
    }
    const { client } = await sessionFixture({
      options: {
        launch: launchFake(state, undefined, {
          vibeModels: async () => Promise.reject(new Error('signed out'))
        })
      }
    })
    const options = payload(await call(client, 'clave_launch_options', {}))
    const vibe = (options.harnesses as Array<Record<string, unknown>>).find((h) => h.id === 'vibe')!
    expect((vibe.models as Array<Record<string, unknown>>).map((m) => m.id)).toEqual([null])
  }, 15_000)

  it('clave_launch_options lists every harness, presence unknown, when the detection fails, and says why', async () => {
    const { client } = await sessionFixture({
      launch: { detectFails: 'the login shell is unreadable' }
    })
    const options = payload(await call(client, 'clave_launch_options', {}))
    expect(options.warnings).toEqual(['the login shell is unreadable'])
    expect(options.notInstalled).toEqual([])
    const harnesses = options.harnesses as Array<Record<string, unknown>>
    expect(harnesses.map((h) => [h.id, h.installed])).toEqual([
      ['claude', null],
      ['codex', null],
      ['antigravity', null],
      ['pi', null],
      ['opencode', null],
      ['vibe', null]
    ])
  }, 15_000)

  it('opens on the connection named by id, exact name, any case, or "any" for the model, and refuses an unknown one with the list', async () => {
    const { client, started, directory } = await sessionFixture()
    const open = (args: Record<string, unknown>): ReturnType<typeof call> =>
      call(client, 'clave_open_session', { cwd: directory, ...args })
    payload(await open({ account: 'work' }))
    expect(started[0].options).toMatchObject({
      claudeMode: true,
      claudeProfileId: 'work',
      claudeProfileLabel: 'Work'
    })
    payload(await open({ account: 'Romain' }))
    expect(started[1].options).toMatchObject({ claudeProfileId: 'default' })
    payload(await open({ account: 'WORK' }))
    expect(started[2].options).toMatchObject({ claudeProfileId: 'work' })
    // The selected one is spent on Fable: "any" for a Fable tab takes the other.
    payload(await open({ account: 'any', model: FABLE }))
    expect(started[3].options).toMatchObject({ claudeProfileId: 'work', model: FABLE })
    payload(await open({ account: 'any', model: 'claude-opus-5-5' }))
    expect(started[4].options).toMatchObject({ claudeProfileId: 'default' })
    expect(errorText(await open({ account: 'Nobody' }))).toContain(
      'Unknown Claude account "Nobody". Available: "Romain" (default), "Work" (work)'
    )
    // Pi takes a stored connection (PRDCT-4496): this server stores none.
    expect(errorText(await open({ mode: 'pi', account: 'any' }))).toContain(
      'No stored connection serves Pi yet: add one in Settings → Connections.'
    )
    // Antigravity has no pool at all: still refused, in lane A's sentence.
    expect(errorText(await open({ mode: 'antigravity', account: 'any' }))).toContain(
      'The account argument applies to harnesses with a connection pool (Claude Code, Codex, Pi, OpenCode); Antigravity runs on the login inside the harness.'
    )
    expect(started).toHaveLength(5)
  }, 15_000)

  // Lane C of the harness wave (PRDCT-4496): Pi and OpenCode on the stored connections
  it('opens Pi and OpenCode on the stored connection named by id, label or "any", refuses an unknown one with the list, and lists the tab on it', async () => {
    const stored = (
      id: string,
      company: ProviderConnectionView['company'],
      label: string,
      hasKey = true
    ): ProviderConnectionView => ({
      id,
      label,
      company,
      pool: company,
      kind: 'key',
      endpoints: [{ wireFormat: 'openai-chat', baseUrl: 'https://e2e-made-up.example/v1' }],
      needsKey: true,
      hasKey,
      keySetAt: null,
      createdAt: 0
    })
    const views = [
      stored('c-ds', 'deepseek', 'No key yet', false),
      stored('c-kimi', 'moonshot', 'Kimi work')
    ]
    const state: LaunchState = {
      interactionMode: 'terminal',
      switchMode: 'automatic',
      detectFails: null
    }
    const { client, started, directory } = await sessionFixture({
      records: [
        caller,
        {
          ...caller,
          id: 'started-1',
          claudeMode: false,
          piMode: true,
          claudeProfileId: undefined,
          model: undefined,
          launchProfileId: undefined,
          connectionId: 'c-kimi',
          connectionLabel: 'Kimi (old name)'
        }
      ],
      options: {
        launch: { ...launchFake(state), providerConnectionsFor: () => views }
      }
    })
    const open = (args: Record<string, unknown>): ReturnType<typeof call> =>
      call(client, 'clave_open_session', { cwd: directory, ...args })
    payload(await open({ mode: 'pi', account: 'c-kimi' }))
    expect(started[0].options).toMatchObject({
      piMode: true,
      connectionId: 'c-kimi',
      connectionLabel: 'Kimi work'
    })
    payload(await open({ mode: 'opencode', account: 'kimi work' }))
    expect(started[1].options).toMatchObject({ opencodeMode: true, connectionId: 'c-kimi' })
    // "any": the first with a key, the unkeyed DeepSeek passed over.
    payload(await open({ mode: 'pi', account: 'any' }))
    expect(started[2].options).toMatchObject({ connectionId: 'c-kimi' })
    // Named, a connection with no key is still the answer: the spawn says why.
    payload(await open({ mode: 'pi', account: 'No key yet' }))
    expect(started[3].options).toMatchObject({ connectionId: 'c-ds' })
    // No account: the login inside the harness, no connection.
    payload(await open({ mode: 'pi' }))
    expect(started[4].options).not.toHaveProperty('connectionId')
    expect(errorText(await open({ mode: 'pi', account: 'Nobody' }))).toContain(
      'Unknown Pi connection "Nobody". Available: "Kimi work" (c-kimi), "No key yet" (c-ds)'
    )
    expect(started).toHaveLength(5)
    const rows = payload(await call(client, 'clave_list', {})).sessions as Array<
      Record<string, unknown>
    >
    expect(rows.find((r) => r.id === 'started-1')).toMatchObject({
      mode: 'pi',
      account: { id: 'c-kimi', label: 'Kimi work', exhausted: false }
    })
  }, 15_000)

  it('opens on a profile named by name, and a built-in chat id on the harness’s configured chat default', async () => {
    const { client, started, directory } = await sessionFixture()
    const open = (args: Record<string, unknown>): ReturnType<typeof call> =>
      call(client, 'clave_open_session', { cwd: directory, ...args })
    payload(await open({ mode: 'pi', profile: 'pi on kimi' }))
    expect(started[0].options).toMatchObject({ piMode: true, launchProfileId: 'pi-kimi' })
    payload(await open({ mode: 'codex', profile: 'Yolo', chat: false }))
    expect(started[1].options).toMatchObject({ codexMode: true, launchProfileId: 'yolo' })
    payload(await open({ mode: 'codex', profile: 'codex-chat' }))
    expect(started[2].options?.launchProfileId).toBe('chat:codex:yolo')
  }, 15_000)

  it('opens a Mistral Vibe tab, on the skip flag and the model it was given', async () => {
    const { client, started, directory } = await sessionFixture()
    const open = (args: Record<string, unknown>): ReturnType<typeof call> =>
      call(client, 'clave_open_session', { cwd: directory, ...args })
    payload(await open({ mode: 'vibe', dangerous: true, model: 'devstral-2', chat: false }))
    expect(started[0].options).toMatchObject({
      vibeMode: true,
      claudeMode: false,
      dangerousMode: true,
      model: 'devstral-2'
    })
    // A server with no launch facts maps a named mode into Vibe's words.
    const bare = await sessionFixture({ options: { launch: undefined } })
    payload(
      await call(bare.client, 'clave_open_session', {
        cwd: bare.directory,
        mode: 'vibe',
        permissionMode: 'acceptEdits',
        effort: 'high'
      })
    )
    expect(bare.started[0].options).toMatchObject({
      vibeMode: true,
      permissionMode: 'accept-edits',
      effort: 'high'
    })
    payload(
      await call(bare.client, 'clave_open_session', {
        cwd: bare.directory,
        mode: 'vibe',
        permissionMode: 'plan'
      })
    )
    expect(bare.started[1].options).toMatchObject({ vibeMode: true, permissionMode: 'ask' })
  }, 15_000)

  it('carries the permission mode, the effort and Pi’s provider and thinking to the spawn; autoRun false prefills', async () => {
    const { client, started, directory } = await sessionFixture()
    const open = (args: Record<string, unknown>): ReturnType<typeof call> =>
      call(client, 'clave_open_session', { cwd: directory, ...args })
    payload(await open({ mode: 'claude', permissionMode: 'plan', effort: 'high' }))
    expect(started[0].options).toMatchObject({ permissionMode: 'plan', effort: 'high' })
    payload(await open({ mode: 'codex', effort: 'xhigh' }))
    expect(started[1].options).toMatchObject({ codexMode: true, effort: 'xhigh' })
    payload(await open({ mode: 'pi', provider: 'moonshot', thinking: 'high' }))
    expect(started[2].options).toMatchObject({
      piMode: true,
      piProvider: 'moonshot',
      piThinking: 'high'
    })
    payload(await open({ mode: 'terminal', command: 'make test', autoRun: false }))
    expect(started[3].options).toMatchObject({ initialCommand: 'make test', autoExecute: false })
    for (const extra of [{ window: 2 }, { workspace: 'Main' }])
      expect(errorText(await open(extra))).toContain('not available on a standalone server')
    expect(started).toHaveLength(4)
  }, 15_000)

  it('follows the server’s interaction mode when chat is omitted: terminal opens the terminal form', async () => {
    const { client, started, directory } = await sessionFixture({
      launch: { interactionMode: 'terminal' }
    })
    payload(await call(client, 'clave_open_session', { cwd: directory, mode: 'claude' }))
    expect(started[0].options).toMatchObject({ claudeMode: true })
    expect(started[0].options?.launchProfileId).toBeUndefined()
  }, 15_000)

  it('resumes a stopped holder in place on the connection the call names', async () => {
    const restarted: unknown[][] = []
    const { client } = await sessionFixture({
      records: [{ ...caller, id: 'old', claudeSessionId: 'conv-old', running: false }],
      host: {
        restart: async (...args) => {
          restarted.push(args)
          return { id: String(args[0]), alive: true, resumed: true } as never
        }
      }
    })
    payload(await call(client, 'clave_open_session', { resume: 'conv-old', account: 'Work' }))
    expect(restarted).toEqual([
      ['old', { claudeProfileId: 'work', claudeProfileLabel: 'Work' }, false, true]
    ])
  }, 15_000)

  it('resumes a stopped holder in place with "any" on its workspace\'s Claude account, and on the pool\'s pick in one naming none (PRDCT-6183)', async () => {
    const restarted: unknown[][] = []
    const launchState: LaunchState = {
      interactionMode: 'chat',
      switchMode: 'automatic',
      detectFails: null
    }
    // On Opus the Default connection has headroom: the pool's pick is it.
    const old = (id: string, workspaceId: string): SessionRecord => ({
      ...caller,
      id,
      model: 'claude-opus-5-5',
      claudeSessionId: `conv-${id}`,
      running: false,
      workspaceId
    })
    const { client } = await sessionFixture({
      records: [old('held', 'ws-build'), old('bare', 'ws-bare')],
      options: {
        launch: launchFake(launchState, { 'ws-build': { name: 'Build', claudeAccount: 'Work' } })
      },
      host: {
        restart: async (...args) => {
          restarted.push(args)
          return { id: String(args[0]), alive: true, resumed: true } as never
        }
      }
    })
    payload(await call(client, 'clave_open_session', { resume: 'conv-held', account: 'any' }))
    payload(await call(client, 'clave_open_session', { resume: 'conv-bare', account: 'any' }))
    expect(
      restarted.map((r) => [r[0], (r[1] as { claudeProfileId?: string }).claudeProfileId])
    ).toEqual([
      ['held', 'work'],
      ['bare', 'default']
    ])
  }, 15_000)

  it('names every field a held tab does not apply: all of them on a live tab, all but the connection on a stopped one resumed in place', async () => {
    const restarted: unknown[][] = []
    const { client, started } = await sessionFixture({
      records: [
        { ...caller, id: 'live', claudeSessionId: 'conv-live', running: true },
        { ...caller, id: 'old', claudeSessionId: 'conv-old', running: false }
      ],
      host: {
        restart: async (...args) => {
          restarted.push(args)
          return { id: String(args[0]), alive: true, resumed: true } as never
        }
      }
    })
    const everything = {
      account: 'Work',
      permissionMode: 'plan',
      effort: 'high',
      model: 'claude-opus-5-5',
      profile: 'claude-chat',
      dangerous: true
    }
    const live = payload(
      await call(client, 'clave_open_session', { resume: 'conv-live', ...everything })
    )
    expect(live).toMatchObject({ sessionId: 'live', alreadyOpen: true, resumed: false })
    expect(live.warnings).toEqual([
      'account, permissionMode, effort, model, profile, dangerous not applied: the conversation is already open in tab live'
    ])
    const stopped = payload(
      await call(client, 'clave_open_session', { resume: 'conv-old', ...everything })
    )
    expect(stopped).toMatchObject({ sessionId: 'old', alreadyOpen: true, resumed: true })
    // The connection is applied: the restart carries it, the warning omits it.
    expect(restarted).toEqual([
      ['old', { claudeProfileId: 'work', claudeProfileLabel: 'Work' }, false, true]
    ])
    expect(stopped.warnings).toEqual([
      'permissionMode, effort, model, profile, dangerous not applied: the conversation was resumed in place in tab old'
    ])
    // A dangerous: false passed is a field passed, and said too.
    const one = payload(
      await call(client, 'clave_open_session', { resume: 'conv-old', dangerous: false })
    )
    expect(one.warnings).toEqual([
      'dangerous not applied: the conversation was resumed in place in tab old'
    ])
    // Nothing passed, nothing said.
    const none = payload(await call(client, 'clave_open_session', { resume: 'conv-old' }))
    expect(none).not.toHaveProperty('warnings')
    expect(started).toHaveLength(0)
  }, 15_000)

  it('clave_list says what each tab runs on: harness, model, profile and connection', async () => {
    const { client, directory } = await sessionFixture({
      records: [
        caller,
        {
          ...caller,
          id: 'started-1',
          claudeMode: false,
          codexMode: true,
          claudeProfileId: undefined,
          codexAccountId: 'key',
          model: 'gpt-6.1-sol',
          launchProfileId: 'chat:codex:yolo',
          // What the open writes on the record (PRDCT-4192), read first since
          // PRDCT-5678.
          openedBy: 'caller'
        }
      ]
    })
    payload(await call(client, 'clave_open_session', { cwd: directory, mode: 'codex' }))
    const rows = payload(await call(client, 'clave_list', {})).sessions as Array<
      Record<string, unknown>
    >
    expect(rows.find((r) => r.id === 'caller')).toMatchObject({
      mode: 'claude',
      model: FABLE,
      launchProfileId: 'claude-chat',
      account: { id: 'default', label: 'Romain', exhausted: true }
    })
    expect(rows.find((r) => r.id === 'started-1')).toMatchObject({
      parentId: 'caller',
      mode: 'codex',
      model: 'gpt-6.1-sol',
      launchProfileId: 'chat:codex:yolo',
      account: { id: 'key', label: 'API key', exhausted: false }
    })
  }, 15_000)

  async function switchFixture(
    switchMode: 'propose' | 'automatic' = 'automatic'
  ): Promise<{ client: Client; restarted: unknown[][]; directory: string }> {
    const restarted: unknown[][] = []
    const { client, directory } = await sessionFixture({
      records: [caller],
      launch: { switchMode },
      host: {
        restart: async (...args) => {
          restarted.push(args)
          return { id: String(args[0]), alive: true, resumed: true } as never
        }
      }
    })
    return { client, restarted, directory }
  }

  it('clave_switch_account moves a tab at once when the switch mode is automatic', async () => {
    const { client, restarted } = await switchFixture()
    expect(
      payload(await call(client, 'clave_switch_account', { sessionId: 'mine', account: 'Work' }))
    ).toEqual({
      sessionId: 'caller',
      account: { id: 'work', label: 'Work' },
      resumed: true,
      switched: true,
      proposed: false
    })
    expect(restarted).toEqual([
      ['caller', { claudeProfileId: 'work', claudeProfileLabel: 'Work' }, false]
    ])
  }, 15_000)

  it('clave_switch_account: "any" leaves a connection spent for the tab’s model; the current one is no switch', async () => {
    const { client, restarted } = await switchFixture()
    expect(
      payload(await call(client, 'clave_switch_account', { sessionId: 'caller', account: 'any' }))
    ).toMatchObject({ account: { id: 'work' }, switched: true })
    expect(
      payload(await call(client, 'clave_switch_account', { sessionId: 'mine', account: 'default' }))
    ).toEqual({
      // The Mac's answer for a tab already on the connection named.
      sessionId: 'caller',
      account: { id: 'default', label: 'Romain' },
      resumed: true,
      switched: true,
      proposed: false
    })
    expect(restarted).toHaveLength(1)
  }, 15_000)

  it('clave_switch_account: "any" from a connection with headroom moves the tab to another one', async () => {
    const restarted: unknown[][] = []
    // On Opus the caller's own connection still has headroom (only its
    // Fable week is spent): "any" still leaves it.
    const { client } = await sessionFixture({
      records: [{ ...caller, model: 'claude-opus-5-5' }],
      launch: { switchMode: 'automatic' },
      host: {
        restart: async (...args) => {
          restarted.push(args)
          return { id: String(args[0]), alive: true, resumed: false } as never
        }
      }
    })
    expect(
      payload(await call(client, 'clave_switch_account', { sessionId: 'mine', account: 'any' }))
    ).toEqual({
      sessionId: 'caller',
      account: { id: 'work', label: 'Work' },
      resumed: false,
      switched: true,
      proposed: false
    })
    expect(restarted).toEqual([
      ['caller', { claudeProfileId: 'work', claudeProfileLabel: 'Work' }, false]
    ])
  }, 15_000)

  it('clave_switch_account: in a workspace naming a Claude account, "any" stays on it and an account named explicitly moves the tab (PRDCT-6183)', async () => {
    const restarted: unknown[][] = []
    const launchState: LaunchState = {
      interactionMode: 'chat',
      switchMode: 'automatic',
      detectFails: null
    }
    const { client, sessions } = await sessionFixture({
      records: [
        { ...caller, workspaceId: 'ws-build', claudeProfileId: 'work' },
        { ...caller, id: 'other', workspaceId: 'ws-build', claudeProfileId: 'default' }
      ],
      options: {
        launch: launchFake(launchState, {
          'ws-build': { name: 'Build', claudeAccount: 'Work' }
        })
      },
      host: {
        restart: async (...args) => {
          restarted.push(args)
          return { id: String(args[0]), alive: true, resumed: true } as never
        }
      }
    })
    expect(
      payload(await call(client, 'clave_switch_account', { sessionId: 'mine', account: 'any' }))
    ).toEqual({
      sessionId: 'caller',
      account: { id: 'work', label: 'Work' },
      resumed: false,
      switched: false,
      proposed: false,
      reason:
        'The workspace "Build" names the Claude account "Work": "any" stays on it. Name another account to move this tab.'
    })
    expect(restarted).toHaveLength(0)
    // A tab of the workspace on another account: "any" brings it back.
    sessions.set('other', { ...sessions.get('caller')!, id: 'other' })
    expect(
      payload(await call(client, 'clave_switch_account', { sessionId: 'other', account: 'any' }))
    ).toMatchObject({ account: { id: 'work' }, switched: true })
    // An account named explicitly still wins.
    expect(
      payload(await call(client, 'clave_switch_account', { sessionId: 'mine', account: 'default' }))
    ).toMatchObject({ account: { id: 'default' }, switched: true })
    expect(restarted).toEqual([
      ['other', { claudeProfileId: 'work', claudeProfileLabel: 'Work' }, false],
      ['caller', expect.objectContaining({ claudeProfileId: 'default' }), false]
    ])
  }, 15_000)

  it('clave_switch_account says resumed: false when the restart gives no word of it', async () => {
    const { client } = await sessionFixture({
      records: [caller],
      launch: { switchMode: 'automatic' },
      host: { restart: async () => undefined as never }
    })
    expect(
      payload(await call(client, 'clave_switch_account', { sessionId: 'mine', account: 'Work' }))
    ).toEqual({
      sessionId: 'caller',
      account: { id: 'work', label: 'Work' },
      resumed: false,
      switched: true,
      proposed: false
    })
  }, 15_000)

  it('clave_switch_account refuses under propose, an unknown connection and a tab with no pool', async () => {
    const { client, restarted, directory } = await switchFixture('propose')
    expect(
      errorText(await call(client, 'clave_switch_account', { sessionId: 'mine', account: 'Work' }))
    ).toBe(
      'This server\'s switch mode is "propose", and a server has no window to propose to: move the tab from the Mac window, or set accountSwitchMode to "automatic" in the server\'s preferences.json, read when the server starts (a setting for it from the Mac\'s server pages is PRDCT-3318).'
    )
    // The mode is read before the switch-to-current answer, as on the Mac: a
    // switch to the connection the tab already runs on is refused too.
    expect(
      errorText(
        await call(client, 'clave_switch_account', { sessionId: 'mine', account: 'default' })
      )
    ).toBe(SWITCH_PROPOSE_REFUSAL)
    expect(
      errorText(
        await call(client, 'clave_switch_account', { sessionId: 'mine', account: 'Nobody' })
      )
    ).toContain('Unknown Claude account "Nobody". Available: "Romain" (default), "Work" (work)')
    const { sessionId } = payload(
      await call(client, 'clave_open_session', { cwd: directory, mode: 'terminal' })
    )
    expect(
      errorText(await call(client, 'clave_switch_account', { sessionId, account: 'any' }))
    ).toBe(
      'Only a tab on a harness with a connection pool (Claude Code, Codex) runs on a connection'
    )
    expect(restarted).toHaveLength(0)
  }, 15_000)

  it('keeps its instructions under the host’s cut, naming clave_launch_options', async () => {
    const { client } = await sessionFixture()
    const instructions = client.getInstructions() ?? ''
    expect(instructions).toContain('clave_launch_options')
    expect(instructions.length).toBeLessThan(2000)
  }, 15_000)

  it('registers the launcher’s tools only when the server states its launch facts', async () => {
    const without = await sessionFixture({ options: { launch: undefined } })
    const names = (await without.client.listTools()).tools.map((t) => t.name)
    expect(names).not.toContain('clave_launch_options')
    expect(names).not.toContain('clave_switch_account')
    const withLaunch = await sessionFixture()
    const all = (await withLaunch.client.listTools()).tools.map((t) => t.name)
    expect(all).toEqual(expect.arrayContaining(['clave_launch_options', 'clave_switch_account']))
  }, 15_000)
})

// ── Lane B (harness wave): provider connections ──
describe('clave_switch_account on a harness whose first pool is a provider pool (PRDCT-4426)', () => {
  it('resolves no account and refuses with the sentence of a tab on no pool', async () => {
    const claude = HARNESS_BY_ID.claude as { connectionPools: readonly ConnectionPoolId[] }
    const pools = claude.connectionPools
    claude.connectionPools = ['moonshot']
    try {
      const restarted: unknown[][] = []
      const record: SessionRecord = {
        id: 'caller',
        cwd: '/srv/repo',
        folderName: 'repo',
        claudeMode: true,
        antigravityMode: false,
        codexMode: false,
        piMode: false,
        claudeAgentsMode: false,
        dangerousMode: false,
        claudeProfileId: 'default'
      }
      const { client } = await sessionFixture({
        records: [record],
        launch: { switchMode: 'automatic' },
        host: {
          restart: async (...args) => {
            restarted.push(args)
            return { id: String(args[0]), alive: true, resumed: true } as never
          }
        }
      })
      for (const account of ['any', 'Work']) {
        expect(
          errorText(
            await client.callTool({
              name: 'clave_switch_account',
              arguments: { sessionId: 'mine', account }
            })
          )
        ).toBe(
          'Only a tab on a harness with a connection pool (Claude Code, Codex) runs on a connection'
        )
      }
      expect(restarted).toHaveLength(0)
    } finally {
      claude.connectionPools = pools
    }
  }, 15_000)
})

describe('clave_attach_session on the server (PRDCT-4997)', () => {
  /** Three tabs beside the caller, the helper nested under the old tab, and
   *  a tab in another window; the host keeps the links on its records and
   *  applies the real rule. */
  async function nestFixture(): Promise<{
    client: Client
    links: Map<string, string>
    published: unknown[]
    sidebar: SidebarLayouts
    directory: string
  }> {
    const links = new Map<string, string>([['helper', 'old']])
    const published: unknown[] = []
    let all: () => Session[] = () => []
    const recordsNow = (): SessionRecord[] =>
      all().map((s) => record(s.id, links.has(s.id) ? { spawnedBy: links.get(s.id) } : {}))
    const f = await sessionFixture({
      options: { publish: (event) => published.push(event) },
      host: {
        listAdoptableRecords: (ids?: ReadonlyArray<string>) =>
          recordsNow().filter((r) => !ids || ids.includes(r.id)),
        nest: (id, under) => {
          const result = applyNest(
            all().map((s) => ({
              id: s.id,
              under: links.get(s.id) ?? null,
              windowKey: s.windowKey
            })),
            id,
            under
          )
          if (result.changed) {
            if (result.under) links.set(id, result.under)
            else links.delete(id)
          }
          return result
        }
      }
    })
    all = () => [...f.sessions.values()]
    for (const id of ['lead', 'old', 'helper']) {
      f.sessions.set(id, tab(id))
      f.sidebar.placeSession(SERVER_LAYOUT_KEY, id, null)
    }
    f.sessions.set('far', tab('far', { windowKey: 'elsewhere' }))
    return { client: f.client, links, published, sidebar: f.sidebar, directory: f.directory }
  }

  it('nests a tab, tells the windows, and places it with its nested tabs after the parent', async () => {
    const { client, links, published, sidebar } = await nestFixture()
    expect(
      payload(
        await client.callTool({
          name: 'clave_attach_session',
          arguments: { sessionId: 'old', to: 'lead' }
        })
      )
    ).toEqual({ sessionId: 'old', nestedUnder: 'lead', changed: true })
    expect(links.get('old')).toBe('lead')
    expect(published).toEqual([{ _tag: 'session.nested', id: 'old', under: 'lead' }])
    const order = sidebar.get(SERVER_LAYOUT_KEY).displayOrder
    expect(order.indexOf('old')).toBe(order.indexOf('lead') + 1)
    expect(order.indexOf('helper')).toBe(order.indexOf('lead') + 2)
    // The same nesting again changes nothing and tells nothing.
    expect(
      payload(
        await client.callTool({
          name: 'clave_attach_session',
          arguments: { sessionId: 'old', to: 'lead' }
        })
      ).changed
    ).toBe(false)
    expect(published).toHaveLength(1)
  })

  it('takes a tab out with detach, tells the windows, and moves nothing', async () => {
    const { client, links, published, sidebar } = await nestFixture()
    const before = [...sidebar.get(SERVER_LAYOUT_KEY).displayOrder]
    expect(
      payload(
        await client.callTool({
          name: 'clave_attach_session',
          arguments: { sessionId: 'helper', detach: true }
        })
      )
    ).toEqual({ sessionId: 'helper', nestedUnder: null, changed: true })
    expect(links.has('helper')).toBe(false)
    expect(published).toEqual([{ _tag: 'session.nested', id: 'helper', under: null }])
    expect(sidebar.get(SERVER_LAYOUT_KEY).displayOrder).toEqual(before)
  })

  it('answers the rule’s refusal and a bad pair of arguments as the tool’s error', async () => {
    const { client, links, published } = await nestFixture()
    expect(
      errorText(
        await client.callTool({
          name: 'clave_attach_session',
          arguments: { sessionId: 'old', to: 'far' }
        })
      )
    ).toContain('The two tabs are in different windows')
    expect(
      errorText(
        await client.callTool({
          name: 'clave_attach_session',
          arguments: { to: 'lead', detach: true }
        })
      )
    ).toContain('Pass exactly one of: to (the tab it goes under) or detach: true (take it out)')
    expect(
      errorText(await client.callTool({ name: 'clave_attach_session', arguments: { to: 'ghost' } }))
    ).toContain('Unknown session "ghost".')
    expect(links.has('old')).toBe(false)
    expect(published).toEqual([])
  })

  it('moves a tab into a group with the tabs nested under it (PRDCT-5484)', async () => {
    // Left at the top level, the helper would come out of the group as a row
    // of its own each time the group folds.
    const { client, sidebar } = await nestFixture()
    const { groupId } = payload(
      await client.callTool({ name: 'clave_create_group', arguments: { name: 'Lane' } })
    ) as { groupId: string }
    payload(
      await client.callTool({
        name: 'clave_move_session',
        arguments: { sessionId: 'old', groupId }
      })
    )
    const layout = sidebar.get(SERVER_LAYOUT_KEY)
    expect(layout.groups.find((g) => g.id === groupId)?.sessionIds).toEqual(['old', 'helper'])
    expect(layout.displayOrder).not.toContain('helper')
  })

  it('opens a nested tab right after its caller, in the caller’s group (PRDCT-5484)', async () => {
    const { client, sidebar, directory } = await nestFixture()
    const { groupId } = payload(
      await client.callTool({ name: 'clave_create_group', arguments: { name: 'Wave' } })
    ) as { groupId: string }
    sidebar.placeSession(SERVER_LAYOUT_KEY, 'caller', null)
    payload(
      await client.callTool({
        name: 'clave_move_session',
        arguments: { sessionId: 'mine', groupId }
      })
    )
    const nested = payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, mode: 'codex', attachToParent: true }
      })
    ) as { sessionId: string; groupId: string | null }
    expect(nested.groupId).toBe(groupId)
    const apart = payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, mode: 'codex' }
      })
    ) as { sessionId: string; groupId: string | null }
    // Opened apart, a tab keeps the first row of the sidebar.
    expect(apart.groupId).toBeNull()
    const layout = sidebar.get(SERVER_LAYOUT_KEY)
    expect(layout.groups.find((g) => g.id === groupId)?.sessionIds).toEqual([
      'caller',
      nested.sessionId
    ])
    expect(layout.displayOrder[0]).toBe(apart.sessionId)
  })

  it('lists where each tab is nested, apart from who opened it', async () => {
    const { client } = await nestFixture()
    const { sessions } = payload(await client.callTool({ name: 'clave_list', arguments: {} })) as {
      sessions: Array<{ id: string; nestedUnder: string | null }>
    }
    expect(sessions.find((s) => s.id === 'helper')?.nestedUnder).toBe('old')
    expect(sessions.find((s) => s.id === 'old')?.nestedUnder).toBeNull()
  })

  it('lists which projects a tab works on as its record keeps the reading, nothing when never read (PRDCT-5179)', async () => {
    const reading = {
      status: 'decided' as const,
      picks: [{ file: '/w/quill/.clave/workspaces/default.clave', name: 'Quill', p: 0.94 }],
      fits: 0.9,
      readAt: 1,
      model: 'jev-1.14.0',
      basis: 'b'
    }
    let all: () => Session[] = () => []
    const f = await sessionFixture({
      host: {
        listAdoptableRecords: (ids?: ReadonlyArray<string>) =>
          all()
            .map((t) => record(t.id, t.id === 'read' ? { projects: reading } : {}))
            .filter((r) => !ids || ids.includes(r.id))
      }
    })
    all = () => [...f.sessions.values()]
    f.sessions.set('read', tab('read'))
    f.sessions.set('unread', tab('unread'))
    const { sessions } = payload(
      await f.client.callTool({ name: 'clave_list', arguments: {} })
    ) as {
      sessions: Array<Record<string, unknown>>
    }
    expect(sessions.find((s) => s.id === 'read')?.projects).toEqual({
      status: 'decided',
      names: [{ name: 'Quill', share: 0.94 }]
    })
    expect(sessions.find((s) => s.id === 'unread')).not.toHaveProperty('projects')
  })

  it('lists the limit a tab’s CLI reported while no turn has served since, null for none (PRDCT-5399)', async () => {
    let all: () => Session[] = () => []
    const f = await sessionFixture({
      host: {
        listAdoptableRecords: (ids?: ReadonlyArray<string>) =>
          all()
            .map((t) =>
              record(t.id, { limitReported: t.id === 'out' ? { scope: 'credits' } : null })
            )
            .filter((r) => !ids || ids.includes(r.id))
      }
    })
    all = () => [...f.sessions.values()]
    f.sessions.set('out', tab('out'))
    f.sessions.set('fine', tab('fine'))
    const { sessions } = payload(
      await f.client.callTool({ name: 'clave_list', arguments: {} })
    ) as {
      sessions: Array<Record<string, unknown>>
    }
    expect(sessions.find((s) => s.id === 'out')?.limit).toEqual({ scope: 'credits' })
    expect(sessions.find((s) => s.id === 'fine')?.limit).toBeNull()
  })
})

// PRDCT-5166: an open names the writing style its tab starts with; the
// server's spawn resolves it, and a tab says the style it was opened with.
describe('standalone MCP: writing styles on the open and the listing', () => {
  it('hands the style to the start untouched, and nothing when none is named', async () => {
    const { client, started, directory } = await sessionFixture()
    payload(
      await client.callTool({
        name: 'clave_open_session',
        arguments: { cwd: directory, mode: 'codex', style: 'quiet' }
      })
    )
    payload(await client.callTool({ name: 'clave_open_session', arguments: { cwd: directory } }))
    expect(started[0].options?.writingStyle).toBe('quiet')
    expect(started[1].options).not.toHaveProperty('writingStyle')
  }, 15_000)

  it('refuses a style on a terminal before anything starts', async () => {
    const { client, started, directory } = await sessionFixture()
    const answer = await client.callTool({
      name: 'clave_open_session',
      arguments: { cwd: directory, mode: 'terminal', style: 'brief' }
    })
    expect(errorText(answer)).toContain(
      'The style argument applies to agent modes only (got mode "terminal")'
    )
    expect(started).toEqual([])
  }, 15_000)

  it("says the spawn's refusal of an unknown style in its own words", async () => {
    const reason = 'Unknown writing style "loud". This machine has: none, brief, quiet.'
    const { client, directory } = await sessionFixture({
      host: {
        start: async () => {
          throw new Error(reason)
        }
      }
    })
    const answer = await client.callTool({
      name: 'clave_open_session',
      arguments: { cwd: directory, style: 'loud' }
    })
    expect(errorText(answer)).toContain(reason)
  }, 15_000)

  it('lists the style each tab was opened with, and no style key for a tab on none', async () => {
    const { client } = await sessionFixture({
      records: [record('caller', { writingStyle: 'brief' })]
    })
    const listed = payload(await client.callTool({ name: 'clave_list', arguments: {} }))
    const rows = listed.sessions as Array<Record<string, unknown>>
    expect(rows.find((s) => s.id === 'caller')?.style).toBe('brief')
    const plain = payload(
      await (
        await sessionFixture({ records: [record('caller', {})] })
      ).client.callTool({
        name: 'clave_list',
        arguments: {}
      })
    )
    expect((plain.sessions as Array<Record<string, unknown>>)[0]).not.toHaveProperty('style')
  }, 15_000)
})

describe('a handover on the server’s own tools (PRDCT-5678)', () => {
  // Work handovers name successors by their session ids, which the work rules
  // read as UUIDs; the fold reads any id.
  const LEAD = '11111111-1111-4111-8111-111111111111'
  const NEXT = '22222222-2222-4222-8222-222222222222'
  /**
   * The caller is a plain Codex chat named "Lane · Invoice export", opened by
   * a coordinator, in a group with a helper nested under it and another tab;
   * the host keeps the names, links, openers and assignments on its records
   * and applies the real rules.
   */
  async function handoverFixture(facts: { launch?: undefined } = {}): Promise<{
    f: Awaited<ReturnType<typeof sessionFixture>>
    links: Map<string, string>
    openers: Map<string, string>
    works: Map<string, WorkAssignment>
    published: unknown[]
    groupId: string
  }> {
    const links = new Map<string, string>([['helper', 'caller']])
    const openers = new Map<string, string>([
      ['caller', 'coord'],
      ['helper', 'caller']
    ])
    const works = new Map<string, WorkAssignment>()
    const published: unknown[] = []
    // The fake host reads the fixture once it exists.
    const box: { f?: Awaited<ReturnType<typeof sessionFixture>> } = {}
    // A started tab's links are the ones its start carried, as a record's.
    const seen = new Set<string>()
    const sync = (): void => {
      box.f?.started.forEach((call, i) => {
        const id = `started-${i + 1}`
        if (seen.has(id)) return
        seen.add(id)
        const o = call.options ?? {}
        if (typeof o.spawnedBy === 'string') links.set(id, o.spawnedBy)
        if (typeof o.openedBy === 'string') openers.set(id, o.openedBy)
      })
    }
    const all = (): Session[] => (box.f ? [...box.f.sessions.values()] : [])
    const records = (): SessionRecord[] => {
      sync()
      return all().map((s) =>
        record(s.id, {
          cwd: s.cwd,
          displayName: s.title,
          workspaceId: 'ws',
          ...(s.id === 'caller'
            ? {
                model: 'gpt-6.1-sol',
                launchProfileId: 'chat:codex:yolo',
                effort: 'high',
                writingStyle: 'quiet',
                codexAccountId: 'spent'
              }
            : {}),
          ...(links.has(s.id) ? { spawnedBy: links.get(s.id) } : {}),
          ...(openers.has(s.id) ? { openedBy: openers.get(s.id) } : {}),
          ...(works.has(s.id) ? { work: works.get(s.id) } : {})
        })
      )
    }
    const rules = (): HandoverRecord[] => {
      sync()
      return all().map((s) => ({
        id: s.id,
        name: s.title,
        under: links.get(s.id) ?? null,
        openedBy: openers.get(s.id) ?? null,
        workspaceId: 'ws',
        windowKey: s.windowKey,
        work: works.get(s.id) ?? null
      }))
    }
    const rename = (id: string, name: string): void => {
      const session = box.f!.sessions.get(id)
      if (session) box.f!.sessions.set(id, { ...session, title: name })
    }
    const f = await sessionFixture({
      options: { publish: (event) => published.push(event), ...facts },
      host: {
        listAdoptableRecords: (ids?: ReadonlyArray<string>) =>
          records().filter((r) => !ids || ids.includes(r.id)),
        // A rename carries the chain, as the app's host carries it.
        rename: (id, name) => {
          const session = box.f!.sessions.get(id)
          if (!session) throw new Error('Unknown session.')
          const chain = chainRenames(rules(), id, session.title, name)
          rename(id, name)
          for (const r of chain) rename(r.id, r.name)
          return { session: box.f!.sessions.get(id)!, chain }
        },
        // The launch as the app's host reads it, off the same record.
        previewHandOver: (from) => ({
          ...handoverPreview(rules(), from),
          launch: handoverLaunch(
            records().find((r) => r.id === from) as Parameters<typeof handoverLaunch>[0],
            box.f?.sessions.get(from)
          )
        }),
        handOver: (from, to, options) => {
          const plan = handoverPlan(rules(), from, to, options, 1_000)
          if (!plan.changed) return plan
          for (const u of plan.work)
            if (u.work) works.set(u.id, u.work)
            else works.delete(u.id)
          for (const r of plan.renamed) rename(r.id, r.name)
          for (const n of plan.nested)
            if (n.under) links.set(n.id, n.under)
            else links.delete(n.id)
          for (const o of plan.openers)
            if (o.openedBy) openers.set(o.id, o.openedBy)
            else openers.delete(o.id)
          return plan
        },
        changeWork: (id, change) => {
          const before = all().map((s) => ({ id: s.id, work: works.get(s.id) }))
          const changed = applyWorkChange(before, id, change, 1_000)
          for (const u of changed)
            if (u.work) works.set(u.id, u.work)
            else works.delete(u.id)
          const renamed = takeoverRenames(
            before,
            changed,
            id,
            change,
            (sid) => box.f!.sessions.get(sid)?.title,
            new Set(all().map((s) => s.title))
          )
          for (const r of renamed) rename(r.id, r.name)
          const takeover = takeoverOf(changed, id, change)
          const opened = takeover ? handoverOpeners(rules(), takeover.predecessor, id) : []
          for (const o of opened)
            if (o.openedBy) openers.set(o.id, o.openedBy)
            else openers.delete(o.id)
          return { changed, renamed, openers: opened }
        }
      }
    })
    box.f = f
    f.sessions.set('caller', { ...f.sessions.get('caller')!, title: 'Lane · Invoice export' })
    for (const id of ['coord', 'helper', 'other', LEAD, NEXT])
      f.sessions.set(id, tab(id, { cwd: f.directory }))
    const { group } = f.sidebar.createGroup(SERVER_LAYOUT_KEY, { name: 'Billing' })
    // A tab placed in a group lands at its top: placed last, the caller is first.
    for (const id of ['other', 'helper', 'caller'])
      f.sidebar.placeSession(SERVER_LAYOUT_KEY, id, group.id)
    f.sidebar.placeSession(SERVER_LAYOUT_KEY, 'coord', null)
    expect(
      f.sidebar.get(SERVER_LAYOUT_KEY).groups.find((g) => g.id === group.id)?.sessionIds
    ).toEqual(['caller', 'helper', 'other'])
    return { f, links, openers, works, published, groupId: group.id }
  }
  const open = async (
    client: Client,
    args: Record<string, unknown>
  ): Promise<Awaited<ReturnType<Client['callTool']>>> =>
    client.callTool({ name: 'clave_open_session', arguments: args })
  const groupOf = (sidebar: SidebarLayouts, groupId: string): readonly string[] =>
    sidebar.get(SERVER_LAYOUT_KEY).groups.find((g) => g.id === groupId)?.sessionIds ?? []
  const NAME = 'Lane · Invoice export'

  it('opens the successor in the place of the tab, folds that tab under it and re-points the openers', async () => {
    const { f, links, openers, published, groupId } = await handoverFixture()
    const opened = payload(await open(f.client, { handover: 'mine' }))
    expect(opened).toEqual({
      sessionId: 'started-1',
      groupId,
      workspaceId: 'ws',
      handover: {
        from: 'caller',
        name: NAME,
        kind: 'fold',
        changed: true,
        renamed: [
          { sessionId: 'caller', name: `(1/2) ${NAME}` },
          { sessionId: 'started-1', name: NAME }
        ],
        nested: ['helper', 'caller'],
        parentId: 'coord'
      }
    })
    // It started where the tab sat, answering that tab's opener, never the caller.
    expect(f.started[0].options).not.toHaveProperty('spawnedBy')
    expect(f.started[0].options?.openedBy).toBe('coord')
    expect(f.started[0].options?.workspaceId).toBe('ws')
    expect(f.sessions.get('started-1')?.title).toBe(NAME)
    expect(f.sessions.get('caller')?.title).toBe(`(1/2) ${NAME}`)
    expect(links.get('caller')).toBe('started-1')
    expect(links.get('helper')).toBe('started-1')
    expect(openers.get('helper')).toBe('started-1')
    expect(groupOf(f.sidebar, groupId)).toEqual(['started-1', 'caller', 'helper', 'other'])
    // Told as the server's HandOverSession tells it, in its order.
    expect(published).toEqual([
      { _tag: 'session.renamed', id: 'caller', name: `(1/2) ${NAME}` },
      { _tag: 'session.renamed', id: 'started-1', name: NAME },
      { _tag: 'session.nested', id: 'helper', under: 'started-1' },
      { _tag: 'session.nested', id: 'caller', under: 'started-1' },
      { _tag: 'session.opener_changed', id: 'helper', openedBy: 'started-1' }
    ])
    const { sessions } = payload(
      await f.client.callTool({ name: 'clave_list', arguments: {} })
    ) as { sessions: Array<{ id: string; parentId?: string; nestedUnder: string | null }> }
    expect(sessions.find((s) => s.id === 'started-1')?.parentId).toBe('coord')
    expect(sessions.find((s) => s.id === 'helper')?.parentId).toBe('started-1')
    expect(sessions.find((s) => s.id === 'caller')?.nestedUnder).toBe('started-1')
  }, 15_000)

  it('clave_rename tells the tab’s new name, then the session folded under it', async () => {
    const { f, published } = await handoverFixture()
    payload(await open(f.client, { handover: 'mine' }))
    published.length = 0
    payload(
      await f.client.callTool({
        name: 'clave_rename',
        arguments: { target: 'session', id: 'started-1', name: 'Lane · Ledger' }
      })
    )
    expect(f.sessions.get('caller')?.title).toBe('(1/2) Lane · Ledger')
    expect(published).toEqual([
      { _tag: 'session.renamed', id: 'started-1', name: 'Lane · Ledger' },
      { _tag: 'session.renamed', id: 'caller', name: '(1/2) Lane · Ledger' }
    ])
  }, 15_000)

  it('reads to: "mine" as the caller’s own tab, a successor making sure of its fold', async () => {
    const { f, links } = await handoverFixture()
    const answer = payload(
      await f.client.callTool({
        name: 'clave_hand_over',
        arguments: { sessionId: 'other', to: 'mine' }
      })
    ) as { to: string; handover: { from: string } }
    expect(answer.to).toBe('caller')
    expect(answer.handover.from).toBe('other')
    expect(links.get('other')).toBe('caller')
  }, 15_000)

  it('places a successor that existed before with the tabs nested under it', async () => {
    const { f, links, groupId } = await handoverFixture()
    f.sessions.set('aide', tab('aide', { cwd: f.directory }))
    links.set('aide', 'other')
    f.sidebar.placeSession(SERVER_LAYOUT_KEY, 'aide', groupId)
    expect(groupOf(f.sidebar, groupId)).toEqual(['aide', 'caller', 'helper', 'other'])
    payload(
      await f.client.callTool({
        name: 'clave_hand_over',
        arguments: { sessionId: 'helper', to: 'other' }
      })
    )
    expect(groupOf(f.sidebar, groupId)).toEqual(['caller', 'other', 'helper', 'aide'])
  }, 15_000)

  it('answers "parent" from its own memory of the openers once the tab handed over', async () => {
    const { f, openers } = await handoverFixture()
    // A tab this listener keeps no record of: what clave_list answers for it
    // is the listener's own memory, which the handover must keep in line (the
    // record speaks for every other tab, PRDCT-5678).
    const host = f.host as { listAdoptableRecords: SessionHostService['listAdoptableRecords'] }
    const listed = host.listAdoptableRecords.bind(f.host)
    host.listAdoptableRecords = (ids) => listed(ids).filter((r) => r.id !== 'started-1')
    // A tab the caller opened, whose record is not there: only the memory
    // says the caller opened it.
    payload(await open(f.client, { cwd: f.directory }))
    const parents = async (): Promise<Map<string, string | undefined>> => {
      const { sessions } = payload(
        await f.client.callTool({ name: 'clave_list', arguments: {} })
      ) as { sessions: Array<{ id: string; parentId?: string }> }
      return new Map(sessions.map((s) => [s.id, s.parentId]))
    }
    expect((await parents()).get('started-1')).toBe('caller')
    openers.delete('started-1')
    payload(await open(f.client, { handover: 'mine' }))
    const after = await parents()
    expect(after.get('started-2')).toBe('coord')
    expect(after.get('helper')).toBe('started-2')
    expect(after.get('started-1')).toBe('started-2')
  }, 15_000)

  it('gives a successor its predecessor’s opener when only the memory linked them, and follows the server’s word', async () => {
    const { f, openers } = await handoverFixture()
    const host = f.host as { listAdoptableRecords: SessionHostService['listAdoptableRecords'] }
    const listed = host.listAdoptableRecords.bind(f.host)
    host.listAdoptableRecords = (ids) =>
      listed(ids).filter((r) => r.id !== 'started-1' && r.id !== 'started-2')
    const parents = async (): Promise<Map<string, string | undefined>> => {
      const { sessions } = payload(
        await f.client.callTool({ name: 'clave_list', arguments: {} })
      ) as { sessions: Array<{ id: string; parentId?: string }> }
      return new Map(sessions.map((s) => [s.id, s.parentId]))
    }
    // The caller opens a tab, which opens another; this listener keeps no
    // record of either, so only its memory links them (PRDCT-5678: the memory
    // speaks for a tab no record names).
    payload(await open(f.client, { cwd: f.directory }))
    const first = await f.connectAs('started-1')
    payload(await open(first, { cwd: f.directory }))
    expect((await parents()).get('started-2')).toBe('started-1')
    openers.delete('started-1')
    openers.delete('started-2')
    payload(
      await f.client.callTool({
        name: 'clave_hand_over',
        arguments: { sessionId: 'started-1', to: 'started-2' }
      })
    )
    expect((await parents()).get('started-2')).toBe('caller')
    // The server's word of an opener, from any caller: the memory follows.
    f.followOpener('started-2', 'coord')
    expect((await parents()).get('started-2')).toBe('coord')
    f.followOpener('started-2', null)
    expect((await parents()).get('started-2')).toBeUndefined()
    f.followOpener('started-2', 'started-2')
    expect((await parents()).get('started-2')).toBeUndefined()
  }, 15_000)

  it('numbers the chain again at a second handover', async () => {
    const { f, links, groupId } = await handoverFixture()
    payload(await open(f.client, { handover: 'mine' }))
    const second = payload(await open(f.client, { handover: 'started-1' }))
    expect(second.sessionId).toBe('started-2')
    expect(f.sessions.get('caller')?.title).toBe(`(1/3) ${NAME}`)
    expect(f.sessions.get('started-1')?.title).toBe(`(2/3) ${NAME}`)
    expect(f.sessions.get('started-2')?.title).toBe(NAME)
    expect(links.get('caller')).toBe('started-2')
    expect(links.get('started-1')).toBe('started-2')
    expect(groupOf(f.sidebar, groupId)).toEqual([
      'started-2',
      'caller',
      'started-1',
      'helper',
      'other'
    ])
  }, 15_000)

  it('refuses attachToParent, groupId, resume and a tab that handed over already, starting nothing', async () => {
    const { f, groupId } = await handoverFixture()
    expect(errorText(await open(f.client, { handover: 'mine', attachToParent: true }))).toContain(
      'handover and attachToParent: true do not go together'
    )
    expect(errorText(await open(f.client, { handover: 'mine', groupId }))).toContain(
      'handover and groupId do not go together'
    )
    expect(errorText(await open(f.client, { handover: 'mine', resume: 'abc' }))).toContain(
      'handover and resume do not go together'
    )
    // The successor's words, before this server's « not available » of a workspace.
    expect(errorText(await open(f.client, { handover: 'mine', workspace: 'Other' }))).toContain(
      'handover and workspace do not go together: the successor starts in the workspace of the tab it takes over from'
    )
    expect(errorText(await open(f.client, { handover: 'ghost' }))).toContain(
      'No tab of this server has the id "ghost": a tab hands over to a tab of its own machine'
    )
    expect(f.started).toHaveLength(0)
  }, 15_000)

  it('refuses the open when the rule refuses on the tab’s side, starting nothing', async () => {
    const { f, links } = await handoverFixture()
    payload(await open(f.client, { handover: 'mine' }))
    links.delete('helper')
    expect(errorText(await open(f.client, { handover: 'caller' }))).toContain(
      `That tab already handed over: "${NAME}" (started-1) holds its role now. Hand over from that tab`
    )
    expect(f.started).toHaveLength(1)
  }, 15_000)

  it('inherits the tab’s launch where the call says nothing, never its connection', async () => {
    const { f } = await handoverFixture()
    payload(await open(f.client, { handover: 'mine' }))
    expect(f.started[0].cwd).toBe(f.directory)
    expect(f.started[0].options).toMatchObject({
      codexMode: true,
      model: 'gpt-6.1-sol',
      launchProfileId: 'chat:codex:yolo',
      effort: 'high',
      writingStyle: 'quiet'
    })
    // The connection is the pool's, never the predecessor's (which ran out).
    expect(f.started[0].options?.codexAccountId).not.toBe('spent')
    // The call's own win; on another harness the Codex values stay behind,
    // the folder and the style come along.
    const other = (await handoverFixture()).f
    payload(await open(other.client, { handover: 'mine', mode: 'claude', effort: 'low' }))
    expect(other.started[0].cwd).toBe(other.directory)
    expect(other.started[0].options).toMatchObject({
      claudeMode: true,
      codexMode: false,
      effort: 'low',
      writingStyle: 'quiet'
    })
    expect(other.started[0].options?.model).not.toBe('gpt-6.1-sol')
    expect(other.started[0].options?.launchProfileId).not.toBe('chat:codex:yolo')
  }, 15_000)

  it('starts the successor on the launch the preview read, the one the tab was RUNNING on', async () => {
    // The host read it off the record: a Claude chat launched with the skip
    // flag, which the person then left for plan, at an effort. The road
    // reads no launch of its own.
    const planned = async (
      facts: { launch?: undefined } = {}
    ): Promise<Awaited<ReturnType<typeof handoverFixture>>['f']> => {
      const { f } = await handoverFixture(facts)
      const host = f.host as { previewHandOver: SessionHostService['previewHandOver'] }
      const preview = host.previewHandOver.bind(f.host)
      host.previewHandOver = (from) => ({
        ...preview(from),
        launch: {
          cwd: f.directory,
          mode: 'claude',
          model: 'claude-opus-5-5',
          dangerous: false,
          permissionMode: 'plan',
          allowDangerous: true,
          effort: 'high'
        }
      })
      return f
    }
    const f = await planned()
    payload(await open(f.client, { handover: 'mine' }))
    // The mode the person chose, and the way back a Resume would keep open.
    expect(f.started[0].options).toMatchObject({
      claudeMode: true,
      codexMode: false,
      model: 'claude-opus-5-5',
      dangerousMode: false,
      permissionMode: 'plan',
      allowDangerous: true,
      effort: 'high'
    })
    // A call naming its own mode takes neither the tab's mode nor its way back.
    const own = await planned()
    payload(await open(own.client, { handover: 'mine', permissionMode: 'acceptEdits' }))
    expect(own.started[0].options).toMatchObject({ permissionMode: 'acceptEdits' })
    expect(own.started[0].options).not.toHaveProperty('allowDangerous')
    // A server with no launch facts resolves the spawn the older way: the
    // same mode and the same way back.
    const bare = await planned({ launch: undefined })
    payload(await open(bare.client, { handover: 'mine' }))
    expect(bare.started[0].options).toMatchObject({
      claudeMode: true,
      dangerousMode: false,
      permissionMode: 'plan',
      allowDangerous: true
    })
  }, 15_000)

  it('starts the successor in the workspace the rule reads for the tab, none for none', async () => {
    // The rule reads a record with no workspace as its folder's; one under
    // no root as none, and the successor then starts in none, never the
    // caller's.
    for (const workspaceId of ['ws-folder', null]) {
      const { f } = await handoverFixture()
      const host = f.host as { previewHandOver: SessionHostService['previewHandOver'] }
      const preview = host.previewHandOver.bind(f.host)
      host.previewHandOver = (from) => ({ ...preview(from), workspaceId })
      payload(await open(f.client, { handover: 'mine' }))
      if (workspaceId) expect(f.started[0].options?.workspaceId).toBe(workspaceId)
      else expect(f.started[0].options).not.toHaveProperty('workspaceId')
    }
  }, 15_000)

  it('names the open tab when the handover itself fails after the start', async () => {
    const { f } = await handoverFixture()
    ;(f.host as { handOver: SessionHostService['handOver'] }).handOver = () => {
      throw new Error('The session started-1 keeps no record, so the handover cannot be kept')
    }
    const opened = payload(await open(f.client, { handover: 'mine' }))
    expect(opened.sessionId).toBe('started-1')
    expect(opened).not.toHaveProperty('handover')
    expect(opened.warnings).toEqual([
      'The tab is open but the handover was not made: The session started-1 keeps no record, so the handover cannot be kept. Make it with clave_hand_over.'
    ])
  }, 15_000)

  it('moves no row when the handover was already made, and still says the group', async () => {
    const { f, groupId } = await handoverFixture()
    payload(await open(f.client, { handover: 'mine' }))
    const rows = groupOf(f.sidebar, groupId)
    const moved: unknown[] = []
    const moveItems = f.sidebar.moveItems.bind(f.sidebar)
    f.sidebar.moveItems = (...call: Parameters<typeof moveItems>) => {
      moved.push(call)
      return moveItems(...call)
    }
    const again = payload(
      await f.client.callTool({
        name: 'clave_hand_over',
        arguments: { sessionId: 'caller', to: 'started-1' }
      })
    )
    expect(again).toMatchObject({ groupId, handover: { changed: false } })
    expect(moved).toEqual([])
    expect(groupOf(f.sidebar, groupId)).toEqual(rows)
  }, 15_000)

  it('says a handover goes to a tab of this machine when it names an id the server does not hold', async () => {
    const { f, links, published } = await handoverFixture()
    const linksBefore = new Map(links)
    const notHere = (id: string): string =>
      `No tab of this server has the id "${id}": a tab hands over to a tab of its own machine`
    expect(errorText(await open(f.client, { handover: 'elsewhere-1' }))).toContain(
      notHere('elsewhere-1')
    )
    expect(
      errorText(
        await f.client.callTool({ name: 'clave_hand_over', arguments: { to: 'elsewhere-2' } })
      )
    ).toContain(notHere('elsewhere-2'))
    expect(
      errorText(
        await f.client.callTool({
          name: 'clave_hand_over',
          arguments: { sessionId: 'elsewhere-3', to: 'other' }
        })
      )
    ).toContain(notHere('elsewhere-3'))
    expect(f.started).toHaveLength(0)
    expect(links).toEqual(linksBefore)
    expect(published).toEqual([])
  }, 15_000)

  it('clave_hand_over folds a plain tab at once, the subject named by sessionId', async () => {
    const { f, links, openers, published, groupId } = await handoverFixture()
    const answer = payload(
      await f.client.callTool({
        name: 'clave_hand_over',
        arguments: { sessionId: 'helper', to: 'other' }
      })
    )
    expect(answer).toEqual({
      sessionId: 'helper',
      to: 'other',
      groupId,
      handover: {
        from: 'helper',
        name: 'helper',
        kind: 'fold',
        changed: true,
        renamed: [
          { sessionId: 'helper', name: '(1/2) helper' },
          { sessionId: 'other', name: 'helper' }
        ],
        nested: ['other', 'helper'],
        parentId: 'caller'
      }
    })
    expect(links.get('other')).toBe('caller')
    expect(links.get('helper')).toBe('other')
    expect(openers.get('other')).toBe('caller')
    expect(published).toHaveLength(5)
    expect(groupOf(f.sidebar, groupId)).toEqual(['caller', 'other', 'helper'])
  }, 15_000)

  it('the work tools assign, offer and accept on the server, the chain numbered', async () => {
    const { f, works, openers, published } = await handoverFixture()
    const assigned = payload(
      await f.client.callTool({
        name: 'clave_set_work',
        arguments: {
          sessionId: LEAD,
          unit: 'lane-invoice',
          kind: 'lane',
          label: 'Invoice export',
          role: 'lead'
        }
      })
    )
    expect(assigned).toMatchObject({ sessionId: LEAD, work: { role: 'lead', standing: 'current' } })
    f.sessions.set(LEAD, { ...f.sessions.get(LEAD)!, title: NAME })
    const lead = await f.connectAs(LEAD)
    const offered = payload(
      await lead.callTool({ name: 'clave_hand_over', arguments: { to: NEXT } })
    )
    expect(offered).toMatchObject({ sessionId: LEAD, changed: [{ sessionId: NEXT }] })
    expect(works.get(NEXT)?.standing).toBe('pending')
    // The lead was opened by the coordinator and opened its successor: the
    // accept re-points the successor to the coordinator (PRDCT-5678).
    openers.set(LEAD, 'coord')
    openers.set(NEXT, LEAD)
    const next = await f.connectAs(NEXT)
    const accepted = payload(
      await next.callTool({ name: 'clave_hand_over', arguments: { accept: true } })
    )
    expect(accepted.renamed).toEqual([
      { sessionId: LEAD, name: `(1/2) ${NAME}` },
      { sessionId: NEXT, name: NAME }
    ])
    expect(works.get(LEAD)?.standing).toBe('superseded')
    expect(
      published.filter((e) => (e as { _tag: string })._tag === 'session.work_changed')
    ).toHaveLength(4)
    expect(published.slice(-3)).toEqual([
      { _tag: 'session.renamed', id: LEAD, name: `(1/2) ${NAME}` },
      { _tag: 'session.renamed', id: NEXT, name: NAME },
      { _tag: 'session.opener_changed', id: NEXT, openedBy: 'coord' }
    ])
    const { sessions } = payload(
      await f.client.callTool({ name: 'clave_list', arguments: {} })
    ) as { sessions: Array<{ id: string; work?: { standing: string } }> }
    expect(sessions.find((s) => s.id === NEXT)?.work?.standing).toBe('current')
    expect(sessions.find((s) => s.id === 'other')).not.toHaveProperty('work')
  }, 15_000)
})

// ── PRDCT-4513: the page tools on a server's own tools ──
describe('the page tools on the server (PRDCT-4513)', () => {
  async function pageFixture(over: Parameters<typeof sessionFixture>[0] = {}): Promise<
    Awaited<ReturnType<typeof sessionFixture>> & {
      pages: Array<[string, unknown]>
      published: Array<Record<string, unknown>>
      layoutEvents: Array<{ _tag: string; layout: { groups: ReadonlyArray<unknown> } }>
      records: SessionRecord[]
      /** The records the host keeps of the sessions started so far, links included. */
      keepRecords: () => void
    }
  > {
    const pages: Array<[string, unknown]> = []
    const published: Array<Record<string, unknown>> = []
    const records: SessionRecord[] = []
    const f = await sessionFixture({
      records,
      ...over,
      options: {
        publish: (event) => published.push(event as unknown as Record<string, unknown>),
        ...over.options
      },
      host: {
        setPage: (id, page) => {
          pages.push([id, page])
        },
        ...over.host
      }
    })
    const layoutEvents: Array<{ _tag: string; layout: { groups: ReadonlyArray<unknown> } }> = []
    f.sidebar.onChange((event) => layoutEvents.push(event as (typeof layoutEvents)[number]))
    const keepRecords = (): void => {
      f.started.forEach((call, i) => {
        const id = `started-${i + 1}`
        if (records.some((r) => r.id === id)) return
        const link = call.options?.link as SessionRecord['link']
        records.push(record(id, { cwd: call.cwd, codexMode: false, ...(link ? { link } : {}) }))
      })
    }
    return { ...f, pages, published, layoutEvents, records, keepRecords }
  }
  const call = (
    client: Client,
    name: string,
    args: Record<string, unknown>
  ): ReturnType<Client['callTool']> => client.callTool({ name, arguments: args })

  it('attaches a localhost page with its ports and a serving terminal, tells the windows, and says where it shows', async () => {
    const { client, started, resized, pages, published, directory } = await pageFixture()
    const answer = payload(
      await call(client, 'clave_set_session_view', {
        sessionId: 'mine',
        url: ' http://localhost:3000 ',
        title: 'App',
        command: 'npm run dev',
        ports: [4000, 3000, 4000]
      })
    )
    expect(answer).toEqual({
      sessionId: 'caller',
      view: { url: 'http://localhost:3000', title: 'App' },
      shown:
        "In the person's window, through this server, beside the tab's chat or terminal; the page icon on the tab's row brings it back when hidden."
    })
    expect(started).toHaveLength(1)
    expect(started[0]).toMatchObject({
      cwd: directory,
      options: {
        claudeMode: false,
        initialCommand: 'npm run dev',
        autoExecute: true,
        link: { kind: 'session-view', ownerId: 'caller' }
      }
    })
    expect(resized).toContainEqual(['started-1', 120, 30])
    const page = {
      url: 'http://localhost:3000',
      title: 'App',
      command: 'npm run dev',
      ports: [4000]
    }
    expect(pages).toEqual([['caller', page]])
    expect(published).toContainEqual({
      _tag: 'session.page_changed',
      id: 'caller',
      page,
      servingSessionId: 'started-1'
    })
  }, 15_000)

  it('stops the serving terminal of a previous attach, and a detach stops it and takes the page off', async () => {
    const { client, started, stopped, pages, published, keepRecords, records, sessions } =
      await pageFixture()
    // Another tab's serving terminal is that tab's alone.
    sessions.set('other-serving', { ...sessions.get('caller')!, id: 'other-serving' })
    records.push(record('other-serving', { link: { kind: 'session-view', ownerId: 'other-tab' } }))
    payload(
      await call(client, 'clave_set_session_view', {
        sessionId: 'caller',
        url: 'http://localhost:3000',
        command: 'npm run dev'
      })
    )
    keepRecords()
    payload(
      await call(client, 'clave_set_session_view', {
        sessionId: 'caller',
        url: 'http://localhost:3001',
        command: 'npm run dev -- --port 3001'
      })
    )
    expect(stopped).toEqual(['started-1'])
    expect(started).toHaveLength(2)
    keepRecords()
    expect(
      payload(await call(client, 'clave_set_session_view', { sessionId: 'mine', url: null }))
    ).toEqual({ sessionId: 'caller', view: null })
    expect(stopped).toEqual(['started-1', 'started-2'])
    expect(pages.at(-1)).toEqual(['caller', null])
    expect(published.at(-1)).toEqual({
      _tag: 'session.page_changed',
      id: 'caller',
      page: null,
      servingSessionId: null
    })
  }, 15_000)

  it('refuses a page on a tab that keeps no record before anything stops or starts, and tells no window', async () => {
    // The tab already has a page with a live serving terminal: a refusal
    // that came after the stop would take that terminal with it.
    let refuse = false
    const { client, started, stopped, published, keepRecords } = await pageFixture({
      host: {
        setPage: () => {
          if (refuse)
            throw new Error('This tab keeps no record, so a page cannot be attached to it')
        }
      }
    })
    await call(client, 'clave_set_session_view', {
      sessionId: 'mine',
      url: 'http://localhost:3000',
      command: 'npm run dev'
    })
    keepRecords()
    expect(started).toHaveLength(1)
    const told = published.length
    refuse = true
    const refused = errorText(
      await call(client, 'clave_set_session_view', {
        sessionId: 'mine',
        url: 'http://localhost:4000',
        command: 'npm run other'
      })
    )
    expect(refused).toContain('This tab keeps no record, so a page cannot be attached to it')
    expect(started).toHaveLength(1)
    expect(stopped).toEqual([])
    expect(published).toHaveLength(told)
  }, 15_000)

  it('keeps the page and tells the windows of it when its serving terminal does not start', async () => {
    const { client, pages, published } = await pageFixture({
      host: {
        start: async () => {
          throw new Error('no shell on this machine')
        }
      }
    })
    const failed = errorText(
      await call(client, 'clave_set_session_view', {
        sessionId: 'mine',
        url: 'http://localhost:3000',
        command: 'npm run dev'
      })
    )
    expect(failed).toContain('no shell on this machine')
    expect(failed).toContain('The page is attached to the tab')
    const page = { url: 'http://localhost:3000', command: 'npm run dev' }
    expect(pages).toEqual([['caller', page]])
    expect(published).toEqual([
      { _tag: 'session.page_changed', id: 'caller', page, servingSessionId: null }
    ])
  }, 15_000)

  it('says a page on another machine shows from the person’s own machine, and starts nothing without a command', async () => {
    const { client, started, pages } = await pageFixture()
    const answer = payload(
      await call(client, 'clave_set_session_view', {
        sessionId: 'mine',
        url: 'https://docs.example.test/guide'
      })
    )
    expect(answer.shown).toBe(
      "In the person's window, from their own machine, beside the tab's chat or terminal; the page icon on the tab's row brings it back when hidden."
    )
    expect(started).toEqual([])
    expect(pages).toEqual([['caller', { url: 'https://docs.example.test/guide' }]])
  }, 15_000)

  it.each([
    [{ url: '/srv/app/index.html' }, 'A file is not a web page on a server'],
    [{ url: 'https://localhost:3000' }, 'A server-local https address is not carried'],
    [{ url: 'ftp://example.test' }, 'url must be an http(s) address.'],
    [
      { url: 'https://docs.example.test', ports: [4000] },
      "ports applies to a page on this server's own localhost."
    ]
  ])(
    'refuses %o with its words and changes nothing',
    async (args, words) => {
      const { client, started, stopped, pages, published, keepRecords } = await pageFixture()
      payload(
        await call(client, 'clave_set_session_view', {
          sessionId: 'mine',
          url: 'http://localhost:3000',
          command: 'npm run dev'
        })
      )
      keepRecords()
      const before = { pages: pages.length, published: published.length }
      expect(
        errorText(
          await call(client, 'clave_set_session_view', {
            sessionId: 'mine',
            command: 'npm run other',
            ...args
          })
        )
      ).toContain(words)
      // The serving terminal of the page in place still runs.
      expect(stopped).toEqual([])
      expect(started).toHaveLength(1)
      expect(pages).toHaveLength(before.pages)
      expect(published).toHaveLength(before.published)
    },
    15_000
  )

  it('refuses a tab this server does not hold', async () => {
    const { client, pages } = await pageFixture()
    expect(
      errorText(await call(client, 'clave_set_session_view', { sessionId: 'elsewhere', url: null }))
    ).toContain('Unknown session "elsewhere"')
    expect(pages).toEqual([])
  }, 15_000)

  it('attaches a group’s page by name and by "mine", with its ports, and the windows are told', async () => {
    const { client, sidebar, layoutEvents } = await pageFixture()
    const { groupId } = payload(
      await call(client, 'clave_create_group', { name: 'Board lane' })
    ) as { groupId: string }
    expect(
      payload(
        await call(client, 'clave_set_group_view', {
          groupId: 'Board lane',
          url: 'http://localhost:4740',
          title: 'Board',
          ports: [4741]
        })
      )
    ).toEqual({
      groupId,
      view: { url: 'http://localhost:4740', title: 'Board', terminalId: null, ports: [4741] }
    })
    const view = sidebar.get(SERVER_LAYOUT_KEY).groups.find((g) => g.id === groupId)?.view
    expect(view).toEqual({
      url: 'http://localhost:4740',
      title: 'Board',
      terminalId: null,
      ports: [4741]
    })
    // The layouts publish their own change, as clave_create_group's reaches the windows.
    const last = layoutEvents.at(-1)!
    expect(last._tag).toBe('sidebar.layout_changed')
    expect(last.layout.groups).toContainEqual(expect.objectContaining({ id: groupId, view }))

    // "mine": the group the calling tab sits in.
    payload(await call(client, 'clave_move_session', { sessionId: 'mine', groupId }))
    payload(
      await call(client, 'clave_set_group_view', { groupId: 'mine', url: 'http://localhost:5000' })
    )
    expect(sidebar.get(SERVER_LAYOUT_KEY).groups.find((g) => g.id === groupId)?.view?.url).toBe(
      'http://localhost:5000'
    )
    expect(
      payload(await call(client, 'clave_set_group_view', { groupId: 'mine', url: null }))
    ).toEqual({ groupId, view: null })
    expect(sidebar.get(SERVER_LAYOUT_KEY).groups.find((g) => g.id === groupId)?.view).toBeNull()
  }, 15_000)

  it('links a group terminal that serves the page, and refuses an unknown terminal, a file, https on localhost and ports elsewhere', async () => {
    const { client, sidebar, directory } = await pageFixture()
    const { groupId } = payload(await call(client, 'clave_create_group', { name: 'Docs' })) as {
      groupId: string
    }
    const { terminalId } = payload(
      await call(client, 'clave_add_group_terminal', {
        groupId,
        command: 'npm run docs',
        cwd: directory,
        serverUrl: 'http://localhost:4000',
        launch: false
      })
    ) as { terminalId: string }
    payload(
      await call(client, 'clave_set_group_view', {
        groupId,
        url: 'http://localhost:4000',
        terminalId
      })
    )
    const group = (): SidebarGroup | undefined =>
      sidebar.get(SERVER_LAYOUT_KEY).groups.find((g) => g.id === groupId)
    expect(group()?.view?.terminalId).toBe(terminalId)
    expect(group()?.terminals.find((t) => t.id === terminalId)?.groupView).toBe(true)
    const before = JSON.stringify(group())
    for (const [args, words] of [
      [{ url: 'http://localhost:4000', terminalId: 'term-none' }, 'Group has no terminal'],
      [{ url: '/srv/docs/index.html' }, 'A file is not a web page on a server'],
      [{ url: 'https://127.0.0.1:4000' }, 'A server-local https address is not carried'],
      [{ url: 'https://docs.example.test', ports: [4001] }, 'ports applies to a page']
    ] as const)
      expect(errorText(await call(client, 'clave_set_group_view', { groupId, ...args }))).toContain(
        words
      )
    expect(JSON.stringify(group())).toBe(before)
    expect(
      errorText(await call(client, 'clave_set_group_view', { groupId: 'No such', url: null }))
    ).toContain('Unknown group "No such"')
  }, 15_000)

  it('adds a group terminal that launches, linked to it, and one that does not', async () => {
    const { client, sidebar, started, resized, directory } = await pageFixture()
    const { groupId } = payload(await call(client, 'clave_create_group', { name: 'Dev' })) as {
      groupId: string
    }
    payload(await call(client, 'clave_move_session', { sessionId: 'mine', groupId: 'Dev' }))
    const launched = payload(
      await call(client, 'clave_add_group_terminal', {
        groupId: 'mine',
        command: 'npm run dev',
        icon: 'bolt',
        color: 'blue',
        serverUrl: 'http://localhost:3000',
        groupView: true,
        ports: [3001]
      })
    ) as { terminalId: string; groupId: string; sessionId: string }
    expect(launched).toEqual({
      terminalId: expect.stringMatching(/^term-/),
      groupId,
      sessionId: 'started-1'
    })
    expect(started[0]).toMatchObject({
      // The group has no folder of its own: its members' folder.
      cwd: directory,
      options: {
        claudeMode: false,
        initialCommand: 'npm run dev',
        autoExecute: true,
        link: { kind: 'group-terminal', groupId, terminalId: launched.terminalId }
      }
    })
    expect(resized).toContainEqual(['started-1', 120, 30])
    const group = sidebar.get(SERVER_LAYOUT_KEY).groups.find((g) => g.id === groupId)!
    expect(group.terminals.find((t) => t.id === launched.terminalId)).toMatchObject({
      command: 'npm run dev',
      icon: 'bolt',
      color: 'blue',
      serverUrl: 'http://localhost:3000',
      groupView: true,
      sessionId: 'started-1'
    })
    expect(group.view).toEqual({
      url: 'http://localhost:3000',
      title: 'npm run dev',
      terminalId: launched.terminalId,
      ports: [3001]
    })

    const saved = payload(
      await call(client, 'clave_add_group_terminal', {
        groupId,
        command: 'npm test',
        launch: false
      })
    )
    expect(saved).toMatchObject({ groupId, sessionId: null })
    expect(started).toHaveLength(1)
  }, 15_000)

  it('refuses a group terminal’s file address, https on localhost and ports without groupView, adding nothing', async () => {
    const { client, sidebar, started, directory } = await pageFixture()
    const { groupId } = payload(await call(client, 'clave_create_group', { name: 'Dev' })) as {
      groupId: string
    }
    for (const [args, words] of [
      [{ serverUrl: '/srv/app/index.html' }, 'A file is not a web page on a server'],
      [{ serverUrl: 'https://localhost:3000' }, 'A server-local https address is not carried'],
      [{ serverUrl: 'http://localhost:3000', ports: [3001] }, 'ports goes with groupView'],
      [
        { serverUrl: 'https://docs.example.test', groupView: true, ports: [3001] },
        'ports applies to a page'
      ],
      [{ groupView: true }, 'groupView requires a serverUrl']
    ] as const)
      expect(
        errorText(
          await call(client, 'clave_add_group_terminal', {
            groupId,
            command: 'npm run dev',
            cwd: directory,
            ...args
          })
        )
      ).toContain(words)
    expect(sidebar.get(SERVER_LAYOUT_KEY).groups.find((g) => g.id === groupId)?.terminals).toEqual(
      []
    )
    expect(started).toEqual([])
  }, 15_000)

  it('names a group by "mine" or by its name on clave_open_session and clave_move_session', async () => {
    const { client, sidebar, directory } = await pageFixture()
    expect(
      errorText(
        await call(client, 'clave_open_session', { cwd: directory, mode: 'codex', groupId: 'mine' })
      )
    ).toContain('groupId "mine" is the group your tab sits in, and it sits in none.')
    const { groupId } = payload(await call(client, 'clave_create_group', { name: 'Wave' })) as {
      groupId: string
    }
    payload(await call(client, 'clave_move_session', { sessionId: 'mine', groupId: 'Wave' }))
    const opened = payload(
      await call(client, 'clave_open_session', { cwd: directory, mode: 'codex', groupId: 'mine' })
    )
    expect(opened.groupId).toBe(groupId)
    expect(sidebar.get(SERVER_LAYOUT_KEY).groups.find((g) => g.id === groupId)?.sessionIds).toEqual(
      expect.arrayContaining(['caller', opened.sessionId])
    )
    // Two groups of one name: the answer asks for an id, naming both.
    const twin = payload(await call(client, 'clave_create_group', { name: 'Wave' })) as {
      groupId: string
    }
    const words = errorText(
      await call(client, 'clave_move_session', { sessionId: opened.sessionId, groupId: 'Wave' })
    )
    expect(words).toContain(groupId)
    expect(words).toContain(twin.groupId)
  }, 15_000)

  it('registers the group page tools only when this server keeps a sidebar', async () => {
    const { client } = await pageFixture()
    const names = (await client.listTools()).tools.map((t) => t.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'clave_set_session_view',
        'clave_set_group_view',
        'clave_add_group_terminal'
      ])
    )
    const bare = await pageFixture({ options: { sidebar: undefined } })
    const bareNames = (await bare.client.listTools()).tools.map((t) => t.name)
    expect(bareNames).toContain('clave_set_session_view')
    expect(bareNames).not.toContain('clave_set_group_view')
    expect(bareNames).not.toContain('clave_add_group_terminal')
  }, 15_000)
})
