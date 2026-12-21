import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AcpAdapter,
  acpModelOptions,
  blockToMarkdown,
  permissionCall,
  retryNotice,
  toolOutput,
  withThrowawaySession,
  type AcpAgentSpec,
  type AcpLaunch,
  type AcpSpawnOptions
} from './acp-adapter'
import { AcpRpcError } from './acp-client'
import { ANTIGRAVITY_LADDER } from '../../../shared/antigravity-mode'
import {
  VIBE_GOAL_BUSY_NOTICE,
  VIBE_GOAL_PAUSED_NOTICE,
  VIBE_GOAL_STOPPED_NOTICE,
  VIBE_LADDER,
  VIBE_OWN_COMMANDS,
  VIBE_SIGN_IN_HINT,
  vibeGoal,
  vibeTrustNotice
} from '../../../shared/vibe'
import type { SessionAdapter, SessionHandle } from '../adapter'
import { SessionManager } from '../session-manager'
import type { SessionEvent } from '../../../shared/session-model'
import { styleAsFirstMessage } from '../../../shared/writing-styles'
import { installTerminalPorts, resetTerminalPorts } from '../../ports/terminals'

const STAND_IN = resolve(__dirname, '../../../../tests/e2e/fixtures/acp-agent.mjs')

const dirs: string[] = []
const live: { adapter: AcpAdapter; handle: SessionHandle }[] = []
afterEach(async () => {
  for (const { adapter, handle } of live.splice(0)) {
    const pid = childPid(adapter, handle)
    await adapter.kill(handle).catch(() => {})
    if (pid && alive(pid)) process.kill(pid, 'SIGKILL')
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function childPid(adapter: AcpAdapter, handle: SessionHandle): number | undefined {
  const state = (
    adapter as unknown as { handles: Map<string, { connection?: unknown }> }
  ).handles.get(handle.id)
  const connection = state?.connection as { child?: { pid?: number } } | undefined
  return connection?.child?.pid
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'acp-adapter-'))
  dirs.push(dir)
  return dir
}

let sequence = 0
interface Session {
  adapter: AcpAdapter
  handle: SessionHandle
  events: SessionEvent[]
  exits: number[]
  state: string
  pid: number
}
async function open(
  options: AcpSpawnOptions = {},
  {
    state = tmp(),
    env = {},
    initialPrompt,
    styleText,
    ready = true,
    agent = { id: 'opencode-chat', provider: 'opencode', label: 'OpenCode' }
  }: {
    state?: string
    env?: Record<string, string>
    initialPrompt?: string
    styleText?: string
    ready?: boolean
    agent?: AcpAgentSpec
  } = {}
): Promise<Session> {
  const adapter = new AcpAdapter(agent)
  const id = `acp-${++sequence}`
  adapter.configure(id, {
    command: [process.execPath, STAND_IN, 'acp'],
    env: { ...process.env, ACP_STAND_IN_STATE: state, ...env },
    ...(initialPrompt ? { initialPrompt } : {}),
    ...(styleText ? { styleText } : {})
  })
  const handle = await adapter.spawn({
    id,
    provider: 'opencode',
    transport: 'events',
    cwd: state,
    windowKey: 'w',
    state: 'idle',
    createdAt: 0,
    adapterId: 'opencode-chat',
    title: 'OpenCode',
    options
  })
  live.push({ adapter, handle })
  const events: SessionEvent[] = []
  const exits: number[] = []
  const pid = childPid(adapter, handle)!
  adapter.on(handle, 'stream', (stream) => {
    if (stream.kind === 'event') events.push(stream.event)
  })
  adapter.on(handle, 'exit', (code) => exits.push(code))
  if (ready) adapter.ready(handle)
  return { adapter, handle, events, exits, state, pid }
}
const frames = (state: string): { method?: string; params?: Record<string, unknown> }[] =>
  existsSync(join(state, 'frames.jsonl'))
    ? readFileSync(join(state, 'frames.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line).frame)
    : []
const done = (events: SessionEvent[], from = 0): boolean =>
  events.slice(from).some((e) => e.type === 'state_change' && e.state === 'done')
const states = (events: SessionEvent[]): string[] =>
  events.flatMap((e) => (e.type === 'state_change' ? [e.state] : []))

describe('acpModelOptions (PRDCT-4427)', () => {
  it('reads the configOptions of a real opencode acp 2.3.0 session/new on a connection', () => {
    // As `opencode acp` 2.3.0 answered it, under `enabled_providers` naming
    // the connection's provider alone (a made-up key).
    const configOptions = [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'kimi-code-plan-global/k3',
        options: [
          {
            value: 'kimi-code-plan-global/kimi-for-coding-highspeed',
            name: 'kimi-code-plan-global/Kimi For Coding HighSpeed'
          },
          { value: 'kimi-code-plan-global/k3', name: 'kimi-code-plan-global/Kimi K3' },
          { value: 'kimi-code-plan-global/k3-256k', name: 'kimi-code-plan-global/Kimi K3-256K' },
          { value: 'kimi-code-plan-global/k3.1-pro', name: 'kimi-code-plan-global/Kimi K3.1 Pro' },
          {
            value: 'kimi-code-plan-global/k3.1-pro-highspeed',
            name: 'kimi-code-plan-global/Kimi K3.1 Pro Highspeed'
          },
          {
            value: 'kimi-code-plan-global/kimi-for-coding',
            name: 'kimi-code-plan-global/kimi-for-coding'
          }
        ]
      },
      {
        id: 'effort',
        name: 'Effort',
        description: 'Available effort levels for this model',
        category: 'thought_level',
        type: 'select',
        currentValue: 'default',
        options: [
          { value: 'none', name: 'None' },
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' },
          { value: 'max', name: 'Max' },
          { value: 'default', name: 'Default' }
        ]
      },
      {
        id: 'mode',
        name: 'Session Mode',
        category: 'mode',
        type: 'select',
        currentValue: 'build',
        options: [
          { value: 'build', name: 'Build', description: 'The default agent.' },
          { value: 'plan', name: 'Plan', description: 'Read-only agent.' }
        ]
      }
    ]
    expect(acpModelOptions(configOptions)).toEqual([
      { id: 'kimi-code-plan-global/kimi-for-coding-highspeed', label: 'Kimi For Coding HighSpeed' },
      { id: 'kimi-code-plan-global/k3', label: 'Kimi K3' },
      { id: 'kimi-code-plan-global/k3-256k', label: 'Kimi K3-256K' },
      { id: 'kimi-code-plan-global/k3.1-pro', label: 'Kimi K3.1 Pro' },
      { id: 'kimi-code-plan-global/k3.1-pro-highspeed', label: 'Kimi K3.1 Pro Highspeed' },
      { id: 'kimi-code-plan-global/kimi-for-coding', label: 'kimi-for-coding' }
    ])
  })

  it('reads grouped options, keeps a gloss as the hint, and lists nothing without a model option', () => {
    expect(
      acpModelOptions([
        {
          id: 'model',
          category: 'model',
          currentValue: 'a/x',
          options: [
            { group: 'a', options: [{ value: 'a/x', name: 'X', description: 'Fast' }] },
            { value: 'b/y', name: 'b/Y' }
          ]
        }
      ])
    ).toEqual([
      { id: 'a/x', label: 'X', hint: 'Fast' },
      { id: 'b/y', label: 'Y' }
    ])
    expect(
      acpModelOptions([{ id: 'mode', category: 'mode', options: [{ value: 'build' }] }])
    ).toEqual([])
    expect(acpModelOptions(undefined)).toEqual([])
  })

  it("answers each model's own levels where the agent says them, as vibe-acp 3.2.7 does", () => {
    // The shape of vibe-acp's session/new, the aliases made up.
    const configOptions = [
      { id: 'mode', category: 'mode', currentValue: 'ask', options: [{ value: 'ask' }] },
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'model-a',
        options: [
          {
            value: 'model-a',
            name: 'Model A',
            description: 'model-a',
            _meta: { thinking_levels: ['low', 'high', 'max'] }
          },
          {
            value: 'model-b',
            name: 'Model B',
            description: 'model-b',
            _meta: { thinking_levels: ['off', 'low'] }
          }
        ]
      },
      {
        id: 'thinking',
        name: 'Thinking',
        category: 'thought_level',
        type: 'select',
        currentValue: 'high',
        options: [{ value: 'low', name: 'Low' }]
      }
    ]
    expect(acpModelOptions(configOptions)).toEqual([
      {
        id: 'model-a',
        label: 'Model A',
        hint: 'model-a',
        efforts: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High' },
          { id: 'max', label: 'Max' }
        ]
      },
      {
        id: 'model-b',
        label: 'Model B',
        hint: 'model-b',
        efforts: [
          { id: 'off', label: 'Off' },
          { id: 'low', label: 'Low' }
        ]
      }
    ])
  })

  it('keeps only the words of a level list, and no levels where none are left', () => {
    const model = (meta: unknown): unknown[] => [
      {
        id: 'model',
        category: 'model',
        currentValue: 'm',
        options: [{ value: 'm', name: 'M', ...(meta === undefined ? {} : { _meta: meta }) }]
      }
    ]
    expect(acpModelOptions(model({ thinking_levels: ['low', '', 3, null, 'high'] }))).toEqual([
      {
        id: 'm',
        label: 'M',
        efforts: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High' }
        ]
      }
    ])
    for (const meta of [
      undefined,
      null,
      {},
      { thinking_levels: [] },
      { thinking_levels: ['', 0, false] },
      { thinking_levels: 'high' }
    ])
      expect(acpModelOptions(model(meta))).toEqual([{ id: 'm', label: 'M' }])
  })
})

describe('retryNotice (PRDCT-4427)', () => {
  // As `opencode acp` 2.3.0 sent it against a provider refusing with 429.
  const real = {
    attempt: 2,
    nextRetryAt: '2026-11-13T23:45:15.028Z',
    error: {
      type: 'provider.rate-limit',
      message: 'stand-in: rate limited',
      status: 429,
      response: { body: '{"error":{"message":"stand-in: rate limited"}}' },
      retryAfterMs: 3000
    }
  }
  it('says when, which attempt and the provider’s words', () => {
    expect(retryNotice('OpenCode', real)).toBe(
      'OpenCode retries in 3 s (attempt 2): stand-in: rate limited'
    )
  })
  it('reads the wait off nextRetryAt when no retryAfterMs is given', () => {
    const now = Date.parse('2026-11-13T23:45:10.028Z')
    expect(
      retryNotice('OpenCode', { ...real, error: { message: 'slow down' } }, undefined, now)
    ).toBe('OpenCode retries in 5 s (attempt 2): slow down')
  })
  it('says nothing for null, the end of a retry, or a value that is no retry', () => {
    expect(retryNotice('OpenCode', null)).toBeNull()
    expect(retryNotice('OpenCode', 'retry')).toBeNull()
    expect(retryNotice('OpenCode', [])).toBeNull()
  })
  it('never carries a credential value of the environment', () => {
    const value = 'e2e-made-up-key-0001'
    const said = retryNotice(
      'OpenCode',
      { attempt: 2, error: { message: `rate limited for ${value}` } },
      { DEEPSEEK_API_KEY: value }
    )
    expect(said).toBe('OpenCode retries (attempt 2): rate limited for ‹hidden›')
  })
})

describe('AcpAdapter against the stand-in agent', () => {
  it('opens a session and names its id and model', async () => {
    const { events } = await open()
    const meta = events.find((e) => e.type === 'session_meta')
    expect(meta).toEqual({
      type: 'session_meta',
      model: 'stand-in/one',
      providerSessionId: expect.stringMatching(/^ses_[0-9a-f]{16}$/)
    })
  })

  // Antigravity's ladder is its `mode` config option (`agy acp` 1.5): the
  // launch's rung is set on it once the session is open.
  describe("the rung a launch starts on, through the agent's mode option", () => {
    const modeSets = (state: string): unknown[] =>
      frames(state)
        .filter((f) => f.method === 'session/set_config_option' && f.params?.configId === 'mode')
        .map((f) => f.params?.value)

    it('sets the rung asked for, before the first message goes', async () => {
      const s = await open({ mode: 'plan' }, { env: { ACP_STAND_IN_MODES: '1' } })
      expect(modeSets(s.state)).toEqual(['plan'])
      s.adapter.write(s.handle, { type: 'user_message', text: 'hello' })
      await expect.poll(() => done(s.events)).toBe(true)
      const methods = frames(s.state).map((f) => f.method)
      expect(methods.indexOf('session/set_config_option')).toBeLessThan(
        methods.indexOf('session/prompt')
      )
      expect(s.events.some((e) => e.type === 'error')).toBe(false)
    })

    it('sets the rung again on a resumed session', async () => {
      const state = tmp()
      const first = await open({}, { state, env: { ACP_STAND_IN_MODES: '1' } })
      const sessionId = (
        first.events.find((e) => e.type === 'session_meta') as { providerSessionId: string }
      ).providerSessionId
      await first.adapter.kill(first.handle)
      await open(
        { resume: sessionId, mode: 'accept-edits' },
        { state, env: { ACP_STAND_IN_MODES: '1' } }
      )
      expect(modeSets(state)).toEqual(['accept-edits'])
    })

    it('sends nothing for the rung the session is already on, or for none', async () => {
      const on = await open({ mode: 'default' }, { env: { ACP_STAND_IN_MODES: '1' } })
      const none = await open({}, { env: { ACP_STAND_IN_MODES: '1' } })
      expect(modeSets(on.state)).toEqual([])
      expect(modeSets(none.state)).toEqual([])
    })

    it('says once that a rung is not offered, and the session opens on its own', async () => {
      const unknown = await open({ mode: 'yolo' }, { env: { ACP_STAND_IN_MODES: '1' } })
      const noLadder = await open({ mode: 'plan' })
      for (const s of [unknown, noLadder]) {
        expect(modeSets(s.state)).toEqual([])
        expect(s.events.filter((e) => e.type === 'error')).toHaveLength(1)
        expect(s.events.find((e) => e.type === 'session_meta')).toBeDefined()
      }
      expect(unknown.events.find((e) => e.type === 'error')).toMatchObject({
        message: 'OpenCode has no mode yolo; the session starts in its own',
        fatal: false
      })
    })
  })

  it('turns a message into the stream Codex speaks, in order', async () => {
    const s = await open()
    s.events.length = 0
    s.adapter.write(s.handle, { type: 'user_message', text: 'hello' })
    await expect.poll(() => done(s.events)).toBe(true)
    const callId = (s.events.find((e) => e.type === 'tool_call') as { id: string }).id
    expect(s.events).toEqual([
      { type: 'user_message', text: 'hello' },
      { type: 'state_change', state: 'working' },
      { type: 'assistant_text', delta: 'You said: ', final: false },
      { type: 'assistant_text', delta: 'hel', final: false },
      { type: 'assistant_text', delta: 'lo', final: false },
      { type: 'assistant_text', delta: '', final: true },
      { type: 'tool_call', id: callId, name: 'Read README.md', input: { path: 'README.md' } },
      { type: 'tool_result', id: callId, output: '# Stand-in' },
      { type: 'state_change', state: 'done' }
    ])
    const prompt = frames(s.state).find((f) => f.method === 'session/prompt')
    expect(prompt?.params?.prompt).toEqual([{ type: 'text', text: 'hello' }])
  })

  // PRDCT-4507: OpenCode 2.3.0's code mode, as the real `opencode acp` sent it
  // (the stand-in copies the frames): the `execute` call opens with
  // `rawInput: {}` and its script arrives with the `in_progress` update.
  it('shows an execute call again when its script arrives, once, live and replayed', async () => {
    const SCRIPT =
      'const found = await search({ query: "list tabs" }); const r = await tools.clave.clave_list({}); return r'
    const state = tmp()
    const s = await open({}, { state })
    const sessionId = (
      s.events.find((e) => e.type === 'session_meta') as { providerSessionId: string }
    ).providerSessionId
    s.events.length = 0
    s.adapter.write(s.handle, { type: 'user_message', text: 'run code' })
    await expect.poll(() => done(s.events)).toBe(true)
    const calls = s.events.filter((e) => e.type === 'tool_call') as {
      id: string
      name: string
      input: unknown
    }[]
    expect(calls.map((c) => [c.name, c.input])).toEqual([
      ['execute', {}],
      // The two identical updates show it once.
      ['execute', { code: SCRIPT }]
    ])
    expect(new Set(calls.map((c) => c.id)).size).toBe(1)
    expect(s.events.find((e) => e.type === 'tool_result')).toMatchObject({
      id: calls[0].id,
      output: 'stand-in answer'
    })
    await s.adapter.kill(s.handle)
    const resumed = await open({ resume: sessionId }, { state })
    const replayed = resumed.adapter
      .history(resumed.handle)
      .map((item) => item.event)
      .filter((e) => e.type === 'tool_call')
    expect(replayed).toEqual([
      { type: 'tool_call', id: expect.any(String), name: 'execute', input: { code: SCRIPT } }
    ])
  })

  it('sends a file attachment as a resource link', async () => {
    const s = await open()
    s.adapter.write(s.handle, {
      type: 'user_message',
      text: 'look',
      attachments: [
        {
          id: 'a1',
          label: 'notes.md',
          path: '/tmp/notes.md',
          name: 'notes.md',
          mimeType: 'text/markdown',
          size: 3,
          delivery: 'reference'
        }
      ]
    })
    await expect.poll(() => done(s.events)).toBe(true)
    const prompt = frames(s.state).find((f) => f.method === 'session/prompt')
    expect(prompt?.params?.prompt).toEqual([
      { type: 'text', text: 'look' },
      { type: 'resource_link', uri: 'file:///tmp/notes.md', name: 'notes.md' }
    ])
  })

  it('answers the permission itself under autoApprove, with allow_always', async () => {
    const s = await open({ autoApprove: true })
    s.adapter.write(s.handle, { type: 'user_message', text: 'ask permission' })
    await expect.poll(() => done(s.events)).toBe(true)
    expect(s.events.some((e) => e.type === 'permission_request')).toBe(false)
    expect(
      s.events.some((e) => e.type === 'assistant_text' && e.delta === 'permission: allow_always')
    ).toBe(true)
  })

  it('without autoApprove, asks the reader (blocked) and answers with the chosen option', async () => {
    const s = await open()
    s.adapter.write(s.handle, { type: 'user_message', text: 'ask permission' })
    await expect.poll(() => s.events.some((e) => e.type === 'permission_request')).toBe(true)
    const request = s.events.find((e) => e.type === 'permission_request')!
    expect(request).toEqual({
      type: 'permission_request',
      id: expect.any(String),
      description: 'Write notes.md',
      options: [
        { id: 'allow_once', label: 'Allow once' },
        { id: 'allow_always', label: 'Always allow' },
        { id: 'reject_once', label: 'Reject' }
      ],
      toolName: 'edit',
      input: { path: 'notes.md' }
    })
    expect(states(s.events)).toEqual(['working', 'blocked'])
    // A response to no pending request is ignored.
    s.adapter.write(s.handle, { type: 'permission_response', id: 'nope', optionId: 'deny' })
    s.adapter.write(s.handle, {
      type: 'permission_response',
      id: (request as { id: string }).id,
      optionId: 'deny'
    })
    await expect.poll(() => done(s.events)).toBe(true)
    expect(
      s.events.some((e) => e.type === 'assistant_text' && e.delta === 'permission: reject_once')
    ).toBe(true)
    expect(states(s.events)).toEqual(['working', 'blocked', 'working', 'done'])
  })

  it('interrupt ends a slow turn cancelled and the chat idle', async () => {
    const s = await open()
    s.adapter.write(s.handle, { type: 'user_message', text: 'be slow' })
    await expect.poll(() => frames(s.state).some((f) => f.method === 'session/prompt')).toBe(true)
    const started = Date.now()
    s.adapter.write(s.handle, { type: 'interrupt' })
    await expect.poll(() => done(s.events)).toBe(true)
    expect(Date.now() - started).toBeLessThan(3000)
    expect(frames(s.state).some((f) => f.method === 'session/cancel')).toBe(true)
    expect(s.events.slice(-2)).toEqual([
      { type: 'turn_interrupted' },
      { type: 'state_change', state: 'done' }
    ])
  })

  // Verifier round 1, gap (mutation 22): the protocol asks a client that
  // cancels a turn to settle its open permission requests as cancelled.
  it('an interrupt while a permission is asked answers it cancelled and withdraws the card', async () => {
    const s = await open()
    s.adapter.write(s.handle, { type: 'user_message', text: 'ask permission' })
    await expect.poll(() => s.events.some((e) => e.type === 'permission_request')).toBe(true)
    const request = s.events.find((e) => e.type === 'permission_request') as { id: string }
    s.adapter.write(s.handle, { type: 'interrupt' })
    await expect
      .poll(() =>
        frames(s.state).find(
          (f) => (f as { id?: unknown }).id === JSON.parse(request.id) && !f.method
        )
      )
      .toMatchObject({ result: { outcome: { outcome: 'cancelled' } } })
    expect(s.events).toContainEqual({ type: 'permission_withdrawn', id: request.id })
    // The stand-in records the cancel after its cancelled answer: polled
    // (verifier round 2, Minor 2).
    await expect.poll(() => frames(s.state).some((f) => f.method === 'session/cancel')).toBe(true)
    await expect.poll(() => done(s.events)).toBe(true)
  })

  // Verifier round 1, gap (mutation 25): OpenCode streams its subagents'
  // child sessions beside the parent's; only the tab's own session is shown.
  it("ignores a session/update of another session, a subagent's text never in the chat", async () => {
    const s = await open({}, { env: { ACP_STAND_IN_STRAY_UPDATE: '1' } })
    s.events.length = 0
    s.adapter.write(s.handle, { type: 'user_message', text: 'hello' })
    await expect.poll(() => done(s.events)).toBe(true)
    expect(frames(s.state).some((f) => f.method === 'session/prompt')).toBe(true)
    expect(
      s.events.filter((e) => e.type === 'assistant_text').map((e) => (e as { delta: string }).delta)
    ).toEqual(['You said: ', 'hel', 'lo', ''])
  })

  it('set_model sends set_config_option and names the new model', async () => {
    const s = await open()
    s.events.length = 0
    s.adapter.write(s.handle, { type: 'set_model', model: 'stand-in/two' })
    await expect
      .poll(() => s.events.find((e) => e.type === 'session_meta'))
      .toMatchObject({
        model: 'stand-in/two'
      })
    expect(
      frames(s.state).find((f) => f.method === 'session/set_config_option')?.params
    ).toMatchObject({ configId: 'model', value: 'stand-in/two' })
  })

  it('models() lists what the model option offers, the provider prefix off each name (PRDCT-4427)', async () => {
    const s = await open()
    expect(await s.adapter.models(s.handle)).toEqual([
      { id: 'stand-in/one', label: 'One' },
      { id: 'stand-in/two', label: 'Two' },
      { id: 'stand-in/three', label: 'Three' }
    ])
    // A pick from that list switches, as the menu's pick does.
    s.adapter.write(s.handle, { type: 'set_model', model: 'stand-in/two' })
    await expect
      .poll(() => s.events.filter((e) => e.type === 'session_meta').map((e) => e.model))
      .toEqual(['stand-in/one', 'stand-in/two'])
  })

  it('a spawn with a listed model sets it after session/new', async () => {
    const s = await open({ model: 'stand-in/three' })
    const metas = s.events.filter((e) => e.type === 'session_meta').map((e) => e.model)
    expect(metas).toEqual(['stand-in/one', 'stand-in/three'])
    const methods = frames(s.state).map((f) => f.method)
    expect(methods.indexOf('session/set_config_option')).toBeGreaterThan(
      methods.indexOf('session/new')
    )
  })

  it('a model the agent does not list is a notice, and the current one stays', async () => {
    const s = await open({ model: 'other/unknown' })
    expect(s.events.filter((e) => e.type === 'session_meta').map((e) => e.model)).toEqual([
      'stand-in/one'
    ])
    const said = {
      type: 'error',
      message: 'OpenCode does not have the model other/unknown: this chat runs on stand-in/one.',
      fatal: false
    }
    expect(s.events.filter((e) => e.type === 'error')).toEqual([said])
    expect(frames(s.state).some((f) => f.method === 'session/set_config_option')).toBe(false)
  })

  // PRDCT-4427: OpenCode 2.3.0 opens on a model of its own when its
  // configuration names one it does not have, and says nothing.
  it('a configured model the agent opened another in place of: said once, naming both, and live alone', async () => {
    const s = await open(
      { model: 'deepseek/no-such-model-zz' },
      {
        env: {
          OPENCODE_CONFIG_CONTENT: JSON.stringify({
            enabled_providers: ['deepseek'],
            model: 'deepseek/no-such-model-zz'
          })
        }
      }
    )
    const said = {
      type: 'error',
      message:
        'OpenCode does not have the model deepseek/no-such-model-zz: this chat runs on deepseek/stand-in-default.',
      fatal: false
    }
    expect(s.events.filter((e) => e.type === 'error')).toEqual([said])
    // Said live alone: the session's timeline keeps it for a pane that binds
    // after it was said, and a copy in the past stood twice (PRDCT-4664).
    expect(s.adapter.history(s.handle)).toEqual([])
    expect(frames(s.state).some((f) => f.method === 'session/set_config_option')).toBe(false)
    // The model it was asked for, when it is the one it opened on: nothing said.
    const asked = await open(
      { model: 'deepseek/deepseek-chat' },
      {
        env: {
          OPENCODE_CONFIG_CONTENT: JSON.stringify({
            enabled_providers: ['deepseek'],
            model: 'deepseek/deepseek-chat'
          })
        }
      }
    )
    expect(asked.events.some((e) => e.type === 'error')).toBe(false)
  })

  it("says OpenCode's rate-limit retries as one notice, the latest in place of the one before", async () => {
    const s = await open()
    s.events.length = 0
    s.adapter.write(s.handle, { type: 'user_message', text: 'rate limited please' })
    await expect.poll(() => done(s.events), { timeout: 10_000 }).toBe(true)
    const notices = s.events.filter((e) => e.type === 'error')
    expect(notices).toEqual([
      {
        type: 'error',
        message: 'OpenCode retries in 3 s (attempt 2): stand-in: rate limited',
        fatal: false,
        notice: 'retry'
      },
      {
        type: 'error',
        message: 'OpenCode retries in 3 s (attempt 3): stand-in: rate limited',
        fatal: false,
        notice: 'retry'
      }
    ])
    // The answer still comes, after the notices.
    expect(
      s.events.findIndex((e) => e.type === 'assistant_text' && e.delta === 'You said: ')
    ).toBeGreaterThan(s.events.indexOf(notices[1]))
  })

  it('resumes a known session through session/load, its past in history, with no session/new', async () => {
    const state = tmp()
    const first = await open({}, { state })
    first.adapter.write(first.handle, { type: 'user_message', text: 'remember me' })
    await expect.poll(() => done(first.events)).toBe(true)
    const sessionId = (
      first.events.find((e) => e.type === 'session_meta') as {
        providerSessionId: string
      }
    ).providerSessionId
    await first.adapter.kill(first.handle)
    rmSync(join(state, 'frames.jsonl'))

    const second = await open({ resume: sessionId }, { state })
    const methods = frames(state).map((f) => f.method)
    expect(methods).toContain('session/load')
    expect(methods).not.toContain('session/new')
    const history = second.adapter.history(second.handle).map((item) => item.event)
    expect(history).toEqual([
      { type: 'user_message', text: 'remember me' },
      { type: 'assistant_text', delta: 'You said: remember me', final: true },
      {
        type: 'tool_call',
        id: expect.any(String),
        name: 'Read README.md',
        input: { path: 'README.md' }
      },
      { type: 'tool_result', id: expect.any(String), output: '# Stand-in' }
    ])
    expect(second.events.find((e) => e.type === 'session_meta')).toMatchObject({
      providerSessionId: sessionId
    })
    // The replay never reaches the live stream.
    expect(second.events.some((e) => e.type === 'user_message')).toBe(false)
  })

  it('a resume of an unknown id falls back to a new session, with a notice', async () => {
    const s = await open({ resume: 'ses_0000000000000000' })
    expect(s.events[0]).toEqual({
      type: 'error',
      message: expect.stringContaining('Unknown session'),
      fatal: false
    })
    expect(frames(s.state).map((f) => f.method)).toEqual([
      'initialize',
      'session/load',
      'session/new'
    ])
    expect(s.adapter.history(s.handle)).toEqual([])
    expect(s.events.find((e) => e.type === 'session_meta')).toMatchObject({
      providerSessionId: expect.stringMatching(/^ses_/)
    })
  })

  it('sends the launch prompt once, at ready', async () => {
    const s = await open({}, { initialPrompt: 'first words', ready: false })
    expect(frames(s.state).some((f) => f.method === 'session/prompt')).toBe(false)
    s.adapter.ready(s.handle)
    s.adapter.ready(s.handle)
    await expect.poll(() => done(s.events)).toBe(true)
    const prompts = frames(s.state).filter((f) => f.method === 'session/prompt')
    expect(prompts).toHaveLength(1)
    expect(prompts[0].params?.prompt).toEqual([{ type: 'text', text: 'first words' }])
  })

  it('a refused session/new gives the notice with the sign-in, ended and exit 1', async () => {
    const s = await open({}, { env: { ACP_STAND_IN_REFUSE: 'auth' } })
    await expect.poll(() => s.exits).toEqual([1])
    expect(s.events).toEqual([
      {
        type: 'error',
        message: expect.stringMatching(/Not signed in.*Run `stand-in login` in the terminal/),
        fatal: false
      },
      { type: 'state_change', state: 'ended' }
    ])
    expect(alive(s.pid)).toBe(false)
    // Said live alone: the session's timeline keeps it for a pane that binds
    // after it was said, and a copy in the past stood twice (PRDCT-4664).
    expect(s.adapter.history(s.handle)).toEqual([])
  })

  // PRDCT-4664: the notice is said before any pane is bound (the separate
  // server makes a session ready at its start), and the pane that binds after
  // reads the session's timeline. While the adapter also kept the notice in
  // its past, the timeline froze that past as its prefix and then ordered the
  // live copy behind it: every such conversation showed the notice twice.
  it('a refusal stands once in the timeline a pane reads after it was said', async () => {
    const state = tmp()
    const adapter = new AcpAdapter({ id: 'opencode-chat', provider: 'opencode', label: 'OpenCode' })
    const id = `acp-${++sequence}`
    adapter.configure(id, {
      command: [process.execPath, STAND_IN, 'acp'],
      env: { ...process.env, ACP_STAND_IN_STATE: state, ACP_STAND_IN_REFUSE: 'auth' }
    })
    const manager = new SessionManager()
    manager.registerAdapter(adapter as unknown as SessionAdapter)
    await manager.create({
      id,
      provider: 'opencode',
      transport: 'events',
      cwd: state,
      windowKey: 'w',
      state: 'idle',
      createdAt: 0,
      adapterId: 'opencode-chat',
      title: 'OpenCode',
      options: {}
    })
    live.push({ adapter, handle: { id } })
    manager.ready(id)
    await expect.poll(() => manager.get(id)?.state).toBe('ended')
    const notices = manager.timeline(id).items.filter((item) => item.event.type === 'error')
    expect(notices.map((item) => item.event)).toEqual([
      {
        type: 'error',
        message: expect.stringMatching(/Not signed in/),
        fatal: false
      }
    ])
  })

  it('an agent that prints a line and exits 1 before it speaks: that line and the status, never its environment', async () => {
    const secret = 'made-up-key-value-0002'
    const adapter = new AcpAdapter({ id: 'opencode-chat', provider: 'opencode', label: 'OpenCode' })
    const id = `acp-${++sequence}`
    adapter.configure(id, {
      command: [
        process.execPath,
        '-e',
        'process.stderr.write("Error: no provider configured (key " + process.env.DEEPSEEK_API_KEY + ")\\n"); process.exit(1)'
      ],
      env: { ...process.env, DEEPSEEK_API_KEY: secret }
    })
    const handle = await adapter.spawn({
      id,
      provider: 'opencode',
      transport: 'events',
      cwd: tmp(),
      windowKey: 'w',
      state: 'idle',
      createdAt: 0,
      adapterId: 'opencode-chat',
      title: 'OpenCode',
      options: {}
    })
    live.push({ adapter, handle })
    const events: SessionEvent[] = []
    const exits: number[] = []
    adapter.on(handle, 'stream', (stream) => {
      if (stream.kind === 'event') events.push(stream.event)
    })
    adapter.on(handle, 'exit', (code) => exits.push(code))
    adapter.ready(handle)
    await expect.poll(() => exits).toEqual([1])
    const refusal = {
      type: 'error',
      message:
        'OpenCode could not start: Error: no provider configured (key ‹hidden›) (exit status 1)',
      fatal: false
    }
    expect(events).toEqual([refusal, { type: 'state_change', state: 'ended' }])
    expect(JSON.stringify(events)).not.toContain(secret)
    expect(adapter.history(handle)).toEqual([])
  })

  it('kill ends the child', async () => {
    const s = await open()
    expect(alive(s.pid)).toBe(true)
    await s.adapter.kill(s.handle)
    expect(alive(s.pid)).toBe(false)
    expect(() => s.adapter.history(s.handle)).toThrow('Unknown OpenCode session')
  })

  it('the child dying mid-turn ends the chat with exit and ended', async () => {
    const s = await open()
    s.adapter.write(s.handle, { type: 'user_message', text: 'be slow' })
    await expect.poll(() => frames(s.state).some((f) => f.method === 'session/prompt')).toBe(true)
    process.kill(s.pid, 'SIGKILL')
    await expect.poll(() => s.exits.length).toBe(1)
    expect(s.exits[0]).not.toBe(0)
    expect(s.events.slice(-2)).toEqual([
      { type: 'error', message: expect.stringContaining('stopped during the turn'), fatal: false },
      { type: 'state_change', state: 'ended' }
    ])
  })

  it('ignores raw bytes', async () => {
    const s = await open()
    const before = s.events.length
    s.adapter.write(s.handle, new TextEncoder().encode('hello\r'))
    await new Promise((r) => setTimeout(r, 100))
    expect(s.events.length).toBe(before)
    expect(frames(s.state).some((f) => f.method === 'session/prompt')).toBe(false)
  })

  it('offers the agent commands under "/"', async () => {
    const s = await open()
    await expect
      .poll(() => s.adapter.commands(s.handle))
      .toEqual([
        { name: 'init', description: expect.any(String), insert: '/init ' },
        { name: 'compact', description: expect.any(String), insert: '/compact ' }
      ])
  })

  it('listSessions returns the agent sessions for a folder', async () => {
    const state = tmp()
    const a = await open({}, { state })
    const b = await open({}, { state })
    const id = (s: Session): string =>
      (s.events.find((e) => e.type === 'session_meta') as { providerSessionId: string })
        .providerSessionId
    const listed = await a.adapter.listSessions(state, {
      command: [process.execPath, STAND_IN, 'acp'],
      env: { ...process.env, ACP_STAND_IN_STATE: state }
    })
    expect(listed.map((s) => s.sessionId).sort()).toEqual([id(a), id(b)].sort())
    expect(listed[0]).toMatchObject({ cwd: state, updatedAt: expect.any(String) })
  })

  it('listSessions stops on a cursor that brings nothing new (OpenCode answers one on every page)', async () => {
    const state = tmp()
    const a = await open({}, { state })
    const listed = await a.adapter.listSessions(state, {
      command: [process.execPath, STAND_IN, 'acp'],
      env: { ...process.env, ACP_STAND_IN_STATE: state, ACP_STAND_IN_LIST_CURSOR: 'always' }
    })
    expect(listed).toHaveLength(1)
    expect(frames(state).filter((f) => f.method === 'session/list')).toHaveLength(2)
  })
})

describe('a message written while a turn runs waits for its own turn (PRDCT-4566)', () => {
  /** The conversation as it reads, in order: each message, then what answers it. */
  const transcript = (events: SessionEvent[]): string[] =>
    events.flatMap((e) =>
      e.type === 'user_message'
        ? [`> ${e.text}`]
        : e.type === 'assistant_text' && e.delta
          ? [e.delta]
          : []
    )
  type Waiting = Extract<SessionEvent, { type: 'waiting_messages' }>
  const lists = (events: SessionEvent[]): Waiting[] =>
    events.flatMap((e) => (e.type === 'waiting_messages' ? [e] : []))
  const texts = (list: Waiting | undefined): string[] => (list?.messages ?? []).map((m) => m.text)
  const prompted = (state: string): string[] =>
    frames(state)
      .filter((f) => f.method === 'session/prompt')
      .map((f) => (f.params?.prompt as { text: string }[])[0].text)
  const dones = (events: SessionEvent[]): number =>
    events.filter((e) => e.type === 'state_change' && e.state === 'done').length
  const file = {
    id: 'a1',
    path: '/tmp/notes.md',
    name: 'notes.md',
    mimeType: 'text/markdown',
    size: 3,
    delivery: 'reference' as const
  }

  it('three messages written during one turn: each enters the conversation as its turn starts, its answer under it', async () => {
    const s = await open({}, { env: { ACP_STAND_IN_DELAY_MS: '300' } })
    s.events.length = 0
    s.adapter.write(s.handle, { type: 'user_message', text: 'one' })
    s.adapter.write(s.handle, { type: 'user_message', text: 'two' })
    s.adapter.write(s.handle, { type: 'user_message', text: 'three' })
    // At once: the first is the conversation's; the two others wait outside it.
    expect(transcript(s.events)).toEqual(['> one'])
    expect(texts(lists(s.events).at(-1))).toEqual(['two', 'three'])
    expect(lists(s.events).at(-1)?.takes).toBe('turn')
    await expect.poll(() => dones(s.events), { timeout: 10_000 }).toBe(3)
    expect(transcript(s.events)).toEqual([
      '> one',
      'You said: ',
      'on',
      'e',
      '> two',
      'You said: ',
      'tw',
      'o',
      '> three',
      'You said: ',
      'thr',
      'ee'
    ])
    // The list shrinks by one as each turn starts, the message drawn right after.
    expect(lists(s.events).map(texts)).toEqual([['two'], ['two', 'three'], ['three'], []])
    const takenTwo = s.events.findIndex((e) => e.type === 'waiting_messages' && !texts(e).length)
    expect(s.events[takenTwo + 1]).toEqual({ type: 'user_message', text: 'three' })
    expect(s.events[takenTwo + 2]).toEqual({ type: 'state_change', state: 'working' })
    expect(prompted(s.state)).toEqual(['one', 'two', 'three'])
  })

  it('a withdrawn message leaves the list for the composer and is never sent', async () => {
    const s = await open({}, { env: { ACP_STAND_IN_DELAY_MS: '300' } })
    s.adapter.write(s.handle, { type: 'user_message', text: 'one' })
    s.adapter.write(s.handle, { type: 'user_message', text: 'two', attachments: [file] })
    s.adapter.write(s.handle, { type: 'user_message', text: 'three' })
    const two = lists(s.events).at(-1)!.messages[0]
    expect(two).toEqual({ id: expect.any(String), text: 'two', attachments: [file] })
    s.events.length = 0
    s.adapter.write(s.handle, { type: 'withdraw_message', id: two.id })
    expect(s.events).toEqual([
      {
        type: 'waiting_messages',
        messages: [{ id: expect.any(String), text: 'three' }],
        takes: 'turn',
        returned: { why: 'withdrawn', messages: [two] }
      }
    ])
    await expect.poll(() => dones(s.events), { timeout: 10_000 }).toBe(2)
    expect(prompted(s.state)).toEqual(['one', 'three'])
    expect(transcript(s.events)).not.toContain('> two')
    // Taken or gone: nothing more to take back.
    const before = s.events.length
    s.adapter.write(s.handle, { type: 'withdraw_message', id: two.id })
    expect(s.events.length).toBe(before)
  })

  it('an identified message that waits carries its client message id, in the list and when handed back, for the write ledger', async () => {
    const s = await open()
    s.adapter.write(s.handle, { type: 'user_message', text: 'be slow' })
    await expect.poll(() => prompted(s.state)).toEqual(['be slow'])
    s.adapter.write(s.handle, {
      type: 'user_message',
      text: 'from the phone',
      clientMessageId: 'phone-00000042'
    })
    expect(lists(s.events).at(-1)?.messages).toEqual([
      { id: expect.any(String), text: 'from the phone', clientMessageId: 'phone-00000042' }
    ])
    s.events.length = 0
    s.adapter.write(s.handle, { type: 'interrupt' })
    await expect.poll(() => dones(s.events)).toBe(1)
    expect(s.events[0]).toMatchObject({
      type: 'waiting_messages',
      returned: {
        why: 'stopped',
        messages: [{ text: 'from the phone', clientMessageId: 'phone-00000042' }]
      }
    })
  })

  it('a stop with two messages waiting ends the turn and hands both back, none sent, nothing started', async () => {
    const s = await open()
    s.adapter.write(s.handle, { type: 'user_message', text: 'be slow' })
    await expect.poll(() => prompted(s.state)).toEqual(['be slow'])
    s.adapter.write(s.handle, { type: 'user_message', text: 'two' })
    s.adapter.write(s.handle, { type: 'user_message', text: 'three' })
    s.events.length = 0
    s.adapter.write(s.handle, { type: 'interrupt' })
    await expect.poll(() => dones(s.events)).toBe(1)
    expect(s.events[0]).toEqual({
      type: 'waiting_messages',
      messages: [],
      takes: 'turn',
      returned: {
        why: 'stopped',
        messages: [
          { id: expect.any(String), text: 'two' },
          { id: expect.any(String), text: 'three' }
        ]
      }
    })
    expect(s.events.slice(-2)).toEqual([
      { type: 'turn_interrupted' },
      { type: 'state_change', state: 'done' }
    ])
    await new Promise((r) => setTimeout(r, 500))
    expect(prompted(s.state)).toEqual(['be slow'])
    expect(transcript(s.events)).toEqual([])
  })

  // Verifier 3, finding 3, as ruled: another tab's message never goes into
  // the person's composer; dropped, it leaves one line naming its tab.
  it('another tab’s message that leaves unsent is dropped with one line naming its tab, never handed back', async () => {
    const lane = (body: string): string =>
      `[Message from Clave tab "Lane B" — reply with clave_send_to_session sessionId="tab-b"]\n${body}`
    const s = await open()
    s.adapter.write(s.handle, { type: 'user_message', text: 'be slow' })
    await expect.poll(() => prompted(s.state)).toEqual(['be slow'])
    s.adapter.write(s.handle, { type: 'user_message', text: lane('first word') })
    s.adapter.write(s.handle, { type: 'user_message', text: 'mine' })
    s.adapter.write(s.handle, {
      type: 'user_message',
      text: '[Message from a Clave agent]\nunnamed word'
    })
    const first = lists(s.events).at(-1)!.messages[0]
    s.events.length = 0
    // Its ×: dropped, never sent, nothing for the composer.
    s.adapter.write(s.handle, { type: 'withdraw_message', id: first.id })
    expect(s.events).toEqual([
      {
        type: 'waiting_messages',
        messages: [
          { id: expect.any(String), text: 'mine' },
          { id: expect.any(String), text: '[Message from a Clave agent]\nunnamed word' }
        ],
        takes: 'turn'
      },
      // Nothing failed: the line is quiet (PRDCT-4566).
      { type: 'error', message: 'A message from Lane B was not sent.', fatal: false, quiet: true }
    ])
    // A stop: the person's own back, the other tab's dropped and said.
    s.events.length = 0
    s.adapter.write(s.handle, { type: 'interrupt' })
    expect(s.events.slice(0, 2)).toEqual([
      {
        type: 'waiting_messages',
        messages: [],
        takes: 'turn',
        returned: { why: 'stopped', messages: [{ id: expect.any(String), text: 'mine' }] }
      },
      {
        type: 'error',
        message: 'A message from another agent was not sent.',
        fatal: false,
        quiet: true
      }
    ])
    await expect.poll(() => dones(s.events)).toBe(1)
    await new Promise((r) => setTimeout(r, 300))
    expect(prompted(s.state)).toEqual(['be slow'])
    // The end: the same.
    s.adapter.write(s.handle, { type: 'user_message', text: 'be slow again' })
    await expect.poll(() => prompted(s.state).length).toBe(2)
    s.adapter.write(s.handle, { type: 'user_message', text: lane('last word') })
    process.kill(s.pid, 'SIGKILL')
    await expect.poll(() => s.exits.length).toBe(1)
    expect(s.events.slice(-3)).toEqual([
      { type: 'waiting_messages', messages: [], takes: 'turn' },
      { type: 'error', message: 'A message from Lane B was not sent.', fatal: false, quiet: true },
      { type: 'state_change', state: 'ended' }
    ])
  })

  it('a session that ends with a message waiting hands it back before it ends', async () => {
    const s = await open()
    s.adapter.write(s.handle, { type: 'user_message', text: 'be slow' })
    await expect.poll(() => prompted(s.state)).toEqual(['be slow'])
    s.adapter.write(s.handle, { type: 'user_message', text: 'two' })
    process.kill(s.pid, 'SIGKILL')
    await expect.poll(() => s.exits.length).toBe(1)
    expect(s.events.slice(-3)).toEqual([
      { type: 'error', message: expect.stringContaining('stopped during the turn'), fatal: false },
      {
        type: 'waiting_messages',
        messages: [],
        takes: 'turn',
        returned: { why: 'ended', messages: [{ id: expect.any(String), text: 'two' }] }
      },
      { type: 'state_change', state: 'ended' }
    ])
  })
})

describe("Antigravity's session options: its ladder, its models and their levels", () => {
  const agent: AcpAgentSpec = {
    id: 'antigravity-chat',
    provider: 'antigravity',
    label: 'Antigravity',
    sessionOptions: true,
    ladder: ANTIGRAVITY_LADDER
  }
  const agy = (
    options: AcpSpawnOptions = {},
    extra: { state?: string; env?: Record<string, string>; ready?: boolean } = {}
  ): Promise<Session> =>
    open(options, { ...extra, agent, env: { ACP_STAND_IN_AGY: '1', ...extra.env } })
  const modes = (events: SessionEvent[]): string[] =>
    events.flatMap((e) => (e.type === 'permission_mode' ? [e.mode] : []))
  const efforts = (events: SessionEvent[]): (string | null)[] =>
    events.flatMap((e) => (e.type === 'effort' ? [e.effort] : []))
  const errors = (events: SessionEvent[]): string[] =>
    events.flatMap((e) => (e.type === 'error' ? [e.message] : []))
  const sets = (state: string): string[] =>
    frames(state)
      .filter((f) => f.method === 'session/set_config_option')
      .map((f) => `${f.params?.configId}=${f.params?.value}`)

  it('starts on the default mode before the first prompt and says the ladder once', async () => {
    const s = await agy({ defaultMode: 'auto' })
    expect(sets(s.state)).toEqual(['mode=auto'])
    // Said once, settled: a first word of "default" would read as a switch.
    expect(modes(s.events)).toEqual(['auto'])
    expect(s.events.find((e) => e.type === 'permission_mode')).toEqual({
      type: 'permission_mode',
      mode: 'auto',
      modes: ['default', 'accept-edits', 'auto', 'plan'].map((id) => ({ id, label: id }))
    })
    s.adapter.write(s.handle, { type: 'user_message', text: 'hello' })
    await expect.poll(() => done(s.events)).toBe(true)
    const methods = frames(s.state).map((f) => f.method)
    expect(methods.indexOf('session/set_config_option')).toBeLessThan(
      methods.indexOf('session/prompt')
    )
    expect(errors(s.events)).toEqual([])
  })

  it('keeps the mode asked for over the default', async () => {
    for (const mode of ['default', 'plan', 'accept-edits']) {
      const s = await agy({ mode, defaultMode: 'auto' })
      expect(modes(s.events)).toEqual([mode])
    }
  })

  it('stays on asking, saying nothing, where the account has no auto', async () => {
    const s = await agy({ defaultMode: 'auto' }, { env: { ACP_STAND_IN_NO_AUTO: '1' } })
    expect(sets(s.state)).toEqual([])
    expect(modes(s.events)).toEqual(['default'])
    expect(errors(s.events)).toEqual([])
  })

  it('puts a resumed conversation back in its mode, which agy resets on load', async () => {
    const state = tmp()
    const first = await agy({ mode: 'accept-edits' }, { state })
    const { providerSessionId } = first.events.find((e) => e.type === 'session_meta') as {
      providerSessionId: string
    }
    await first.adapter.kill(first.handle)
    const again = await agy({ resume: providerSessionId, mode: 'accept-edits' }, { state })
    expect(modes(again.events)).toEqual(['accept-edits'])
    expect(sets(state)).toEqual(['mode=accept-edits', 'mode=accept-edits'])
  })

  it('sets the model and the level on a resumed conversation too, since agy opens it on its defaults', async () => {
    const state = tmp()
    const first = await agy({}, { state })
    const { providerSessionId } = first.events.find((e) => e.type === 'session_meta') as {
      providerSessionId: string
    }
    await first.adapter.kill(first.handle)
    const again = await agy(
      { resume: providerSessionId, model: 'stand-in/two', effort: 'low' },
      { state }
    )
    expect(frames(state).map((f) => f.method)).toContain('session/load')
    expect(sets(state)).toEqual(['model=stand-in/two', 'thought_level=low'])
    expect(efforts(again.events)).toEqual(['low'])
  })

  it('switches the mode from the chip, each change said once', async () => {
    const s = await agy({ defaultMode: 'auto' })
    for (const mode of ['plan', 'default', 'accept-edits', 'auto']) {
      s.adapter.write(s.handle, { type: 'set_permission_mode', mode })
      await expect.poll(() => modes(s.events).at(-1)).toBe(mode)
    }
    expect(modes(s.events)).toEqual(['auto', 'plan', 'default', 'accept-edits', 'auto'])
  })

  it('switches the mode while a turn runs', async () => {
    const s = await agy({ mode: 'default' })
    s.adapter.write(s.handle, { type: 'user_message', text: 'slow' })
    s.adapter.write(s.handle, { type: 'set_permission_mode', mode: 'auto' })
    await expect.poll(() => modes(s.events).at(-1)).toBe('auto')
  })

  it('refuses a mode it does not offer and says the one it is still on', async () => {
    const s = await agy({ mode: 'plan' })
    s.adapter.write(s.handle, { type: 'set_permission_mode', mode: 'bypassPermissions' })
    await expect.poll(() => modes(s.events)).toEqual(['plan', 'plan'])
    expect(errors(s.events)).toEqual([
      'Antigravity has no mode bypassPermissions; the session stays on plan'
    ])
    expect(sets(s.state)).toEqual(['mode=plan'])
  })

  it("follows a mode change of the agent's own", async () => {
    const s = await agy({ defaultMode: 'auto' })
    s.adapter.write(s.handle, { type: 'user_message', text: 'go to plan mode' })
    await expect.poll(() => modes(s.events)).toEqual(['auto', 'plan'])
  })

  it("lists the current model's levels and follows a level or model change", async () => {
    const s = await agy()
    expect(efforts(s.events)).toEqual(['high'])
    const levels = async (): Promise<(string[] | undefined)[]> =>
      (await s.adapter.models(s.handle)).map((m) => m.efforts?.map((e) => e.id))
    expect(await levels()).toEqual([['high', 'low', 'medium'], undefined, undefined])
    s.adapter.write(s.handle, { type: 'set_effort', effort: 'low' })
    await expect.poll(() => efforts(s.events)).toEqual(['high', 'low'])
    s.adapter.write(s.handle, { type: 'set_model', model: 'stand-in/two' })
    await expect.poll(() => efforts(s.events)).toEqual(['high', 'low', 'medium'])
    expect(await levels()).toEqual([undefined, ['medium', 'low', 'high', 'xhigh'], undefined])
    s.adapter.write(s.handle, { type: 'set_model', model: 'stand-in/three' })
    await expect.poll(() => efforts(s.events)).toEqual(['high', 'low', 'medium', null])
    expect(await levels()).toEqual([undefined, undefined, undefined])
  })

  it('starts on the model, then its level, then the mode', async () => {
    const s = await agy({ model: 'stand-in/two', effort: 'xhigh', mode: 'auto' })
    expect(sets(s.state)).toEqual(['model=stand-in/two', 'thought_level=xhigh', 'mode=auto'])
    expect(efforts(s.events)).toEqual(['xhigh'])
  })

  it('reads a model id that names its level, as `agy models` prints them', async () => {
    const s = await agy({ model: 'stand-in/two-low', effort: 'high' })
    expect(sets(s.state)).toEqual(['model=stand-in/two', 'thought_level=low'])
    expect(errors(s.events)).toEqual([])
  })

  it('drops a remembered level the model does not take, saying nothing', async () => {
    const s = await agy({ effort: 'xhigh' })
    expect(sets(s.state)).toEqual([])
    expect(errors(s.events)).toEqual([])
  })

  it('holds a switch written during the handshake until the session is open', async () => {
    const adapter = new AcpAdapter(agent)
    const state = tmp()
    adapter.configure('early', {
      command: [process.execPath, STAND_IN, 'acp'],
      env: { ...process.env, ACP_STAND_IN_STATE: state, ACP_STAND_IN_AGY: '1' }
    })
    const spawning = adapter.spawn({
      id: 'early',
      provider: 'antigravity',
      transport: 'events',
      cwd: state,
      windowKey: 'w',
      state: 'idle',
      createdAt: 0,
      adapterId: 'antigravity-chat',
      title: 'Antigravity',
      options: { defaultMode: 'auto' }
    })
    adapter.write({ id: 'early' }, { type: 'set_permission_mode', mode: 'plan' })
    const handle = await spawning
    live.push({ adapter, handle })
    await expect.poll(() => sets(state)).toEqual(['mode=auto', 'mode=plan'])
  })

  it("leaves OpenCode's chat as it was: no ladder, no levels", async () => {
    const s = await open({}, { env: { ACP_STAND_IN_AGY: '1' } })
    s.adapter.write(s.handle, { type: 'set_permission_mode', mode: 'plan' })
    s.adapter.write(s.handle, { type: 'user_message', text: 'hello' })
    await expect.poll(() => done(s.events)).toBe(true)
    expect(modes(s.events)).toEqual([])
    expect(efforts(s.events)).toEqual([])
    expect(sets(s.state)).toEqual([])
  })
})

describe("Antigravity's mode, fail closed", () => {
  const agent: AcpAgentSpec = {
    id: 'antigravity-chat',
    provider: 'antigravity',
    label: 'Antigravity',
    sessionOptions: true,
    ladder: ANTIGRAVITY_LADDER
  }
  const agy = (options: AcpSpawnOptions, env: Record<string, string> = {}): Promise<Session> =>
    open(options, { agent, env: { ACP_STAND_IN_AGY: '1', ...env } })
  const modes = (events: SessionEvent[]): string[] =>
    events.flatMap((e) => (e.type === 'permission_mode' ? [e.mode] : []))

  it('picks nothing by starting on the default', async () => {
    const s = await agy({ defaultMode: 'auto' })
    expect(s.adapter.chosenMode(s.handle.id)).toBeUndefined()
  })
  it('keeps what the launch picked, then what the chip picks', async () => {
    const s = await agy({ mode: 'plan', pickedMode: 'plan' })
    expect(s.adapter.chosenMode(s.handle.id)).toBe('plan')
    s.adapter.write(s.handle, { type: 'set_permission_mode', mode: 'auto' })
    await expect.poll(() => s.adapter.chosenMode(s.handle.id)).toBe('auto')
  })
  it("keeps the agent's own move to a stricter mode", async () => {
    const s = await agy({ defaultMode: 'auto' })
    s.adapter.write(s.handle, { type: 'user_message', text: 'go to plan mode' })
    await expect.poll(() => s.adapter.chosenMode(s.handle.id)).toBe('plan')
  })
  it('keeps a response from overwriting the mode change that followed it', async () => {
    const s = await agy({ mode: 'default' }, { ACP_STAND_IN_MODE_RACE: 'auto' })
    s.adapter.write(s.handle, { type: 'set_permission_mode', mode: 'auto' })
    await expect.poll(() => modes(s.events).at(-1)).toBe('plan')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(modes(s.events).at(-1)).toBe('plan')
    expect(s.adapter.chosenMode(s.handle.id)).toBe('plan')
  })
  it('opens on no looser mode when the stricter one asked cannot be set', async () => {
    const refusals: Record<string, string>[] = [
      { ACP_STAND_IN_REFUSE_MODE: 'plan' },
      { ACP_STAND_IN_NO_PLAN: '1' }
    ]
    for (const env of refusals) {
      const s = await open(
        { mode: 'plan', pickedMode: 'plan' },
        { agent, env: { ACP_STAND_IN_AGY: '1', ...env }, initialPrompt: 'do it' }
      )
      await expect.poll(() => s.exits).toEqual([1])
      expect(frames(s.state).some((f) => f.method === 'session/prompt')).toBe(false)
      expect(
        s.events.some((e) => e.type === 'error' && /could not start in plan/i.test(e.message))
      ).toBe(true)
    }
  })
  it("never takes the agent's own move to a looser mode as the pick", async () => {
    const s = await agy({ mode: 'plan', pickedMode: 'plan' })
    s.adapter.write(s.handle, { type: 'user_message', text: 'plan then auto' })
    await expect.poll(() => done(s.events)).toBe(true)
    expect(modes(s.events).at(-1)).toBe('auto')
    expect(s.adapter.chosenMode(s.handle.id)).toBe('plan')
  })

  describe('an agy that offers no mode option at all', () => {
    const errors = (events: SessionEvent[]): string[] =>
      events.flatMap((e) => (e.type === 'error' ? [e.message] : []))
    const bare = { ACP_STAND_IN_NO_MODE_OPTION: '1' }

    it('says nothing of a mode that asks no more than its Ask, and sends the message', async () => {
      const s = await open(
        { mode: 'accept-edits' },
        { agent, env: { ACP_STAND_IN_AGY: '1', ...bare }, initialPrompt: 'go' }
      )
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      expect(errors(s.events)).toEqual([])
      expect(frames(s.state).some((f) => f.method === 'session/prompt')).toBe(true)
      expect(s.exits).toEqual([])
    })

    it('says it has no plan, then ends before any prompt', async () => {
      const s = await open(
        { mode: 'plan' },
        { agent, env: { ACP_STAND_IN_AGY: '1', ...bare }, initialPrompt: 'go' }
      )
      await expect.poll(() => s.exits).toEqual([1])
      expect(errors(s.events)).toEqual([
        'Antigravity has no mode plan; the session starts in its own',
        'Antigravity could not start in plan, so nothing was sent: the chat will not run in a mode that asks less'
      ])
      expect(frames(s.state).some((f) => f.method === 'session/prompt')).toBe(false)
    })
  })
})

describe("Antigravity's switches, one after another", () => {
  const agent: AcpAgentSpec = {
    id: 'antigravity-chat',
    provider: 'antigravity',
    label: 'Antigravity',
    sessionOptions: true,
    ladder: ANTIGRAVITY_LADDER
  }
  const agy = (options: AcpSpawnOptions, env: Record<string, string> = {}): Promise<Session> =>
    open(options, { agent, env: { ACP_STAND_IN_AGY: '1', ...env } })
  const last = (s: Session): string | undefined =>
    s.events.flatMap((e) => (e.type === 'permission_mode' ? [e.mode] : [])).at(-1)
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 700))
  const pick = (s: Session, ...modes: string[]): void => {
    for (const mode of modes) s.adapter.write(s.handle, { type: 'set_permission_mode', mode })
  }

  it.each([
    ['plan', ['auto', 'plan']],
    ['default', ['auto', 'default']],
    ['auto', ['plan', 'auto']],
    ['auto', ['plan', 'auto', 'plan']],
    ['plan', ['auto', 'plan', 'default', 'auto', 'accept-edits', 'auto', 'plan', 'auto', 'default']]
  ])('from %s, the last of %j wins, shown and recorded', async (mode, picks) => {
    const s = await agy(
      { mode, pickedMode: mode },
      { ACP_STAND_IN_SET_DELAY: '{"auto":60,"accept-edits":30}' }
    )
    pick(s, ...picks)
    await settle()
    expect(last(s)).toBe(picks.at(-1))
    expect(s.adapter.chosenMode(s.handle.id)).toBe(picks.at(-1))
  })
  it('keeps the pick that landed when the next one is refused', async () => {
    const s = await agy({ defaultMode: 'accept-edits' }, { ACP_STAND_IN_REFUSE_MODE: 'auto' })
    pick(s, 'plan', 'auto')
    await settle()
    expect(last(s)).toBe('plan')
    expect(s.adapter.chosenMode(s.handle.id)).toBe('plan')
  })
  it('sends no message before the switch written ahead of it has landed', async () => {
    const s = await agy({ mode: 'auto' }, { ACP_STAND_IN_SET_DELAY: '{"plan":300}' })
    pick(s, 'plan')
    s.adapter.write(s.handle, { type: 'user_message', text: 'hello' })
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(frames(s.state).some((f) => f.method === 'session/prompt')).toBe(false)
    await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
    expect(last(s)).toBe('plan')
  })
  it('sends nothing that followed a stricter switch the agent refused', async () => {
    const s = await agy({ mode: 'auto' }, { ACP_STAND_IN_REFUSE_MODE: 'plan' })
    pick(s, 'plan')
    s.adapter.write(s.handle, { type: 'user_message', text: 'hello' })
    await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
    expect(frames(s.state).some((f) => f.method === 'session/prompt')).toBe(false)
    s.events.length = 0
    s.adapter.write(s.handle, { type: 'user_message', text: 'again' })
    await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
    expect(frames(s.state).some((f) => f.method === 'session/prompt')).toBe(true)
  })
  it("lets go of the agent's own step when it leaves it", async () => {
    const s = await agy({ defaultMode: 'auto' })
    s.adapter.write(s.handle, { type: 'user_message', text: 'plan then auto' })
    await expect.poll(() => done(s.events)).toBe(true)
    expect(last(s)).toBe('auto')
    expect(s.adapter.chosenMode(s.handle.id)).toBeUndefined()
  })
  it('says nothing of a mode an agy without the option could only honour anyway', async () => {
    const s = await open({ mode: 'default' }, { agent })
    expect(s.events.filter((e) => e.type === 'error')).toEqual([])
  })
})

describe('what the write-back records, at the moment it writes', () => {
  const agent: AcpAgentSpec = {
    id: 'antigravity-chat',
    provider: 'antigravity',
    label: 'Antigravity',
    sessionOptions: true,
    ladder: ANTIGRAVITY_LADDER
  }
  /** pty-manager reads `chosenMode` as each `permission_mode` reaches it. */
  async function recording(
    options: AcpSpawnOptions,
    env: Record<string, string>
  ): Promise<{ s: Session; record: () => string | undefined }> {
    const s = await open(options, { agent, env: { ACP_STAND_IN_AGY: '1', ...env } })
    let written = options.pickedMode
    s.adapter.on(s.handle, 'stream', (stream) => {
      if (stream.kind === 'event' && stream.event.type === 'permission_mode')
        written = s.adapter.chosenMode(s.handle.id)
    })
    return { s, record: () => written }
  }

  it.each([
    ['plan', ['auto', 'plan']],
    ['default', ['auto', 'default']],
    ['auto', ['plan']],
    ['auto', ['default']]
  ])('from %s, %j is recorded when the update crosses the answer', async (mode, picks) => {
    const { s, record } = await recording(
      { mode, pickedMode: mode },
      { ACP_STAND_IN_OPTIONS_FIRST: '1' }
    )
    for (const pick of picks) s.adapter.write(s.handle, { type: 'set_permission_mode', mode: pick })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(record()).toBe(picks.at(-1))
  })
  it('sends nothing a Stop took back while a switch was on its way', async () => {
    const { s } = await recording({ mode: 'plan' }, { ACP_STAND_IN_SET_DELAY: '{"auto":250}' })
    s.adapter.write(s.handle, { type: 'set_permission_mode', mode: 'auto' })
    s.adapter.write(s.handle, { type: 'user_message', text: 'hello' })
    s.adapter.write(s.handle, { type: 'interrupt' })
    await expect.poll(() => done(s.events), { timeout: 3000 }).toBe(true)
    expect(frames(s.state).some((f) => f.method === 'session/prompt')).toBe(false)
  })
})

describe('a writing style on the first message (PRDCT-5166)', () => {
  const STYLE = 'Answer first.\nSay "done" when `npm test` passes.'
  const agent: AcpAgentSpec = {
    id: 'antigravity-chat',
    provider: 'antigravity',
    label: 'Antigravity',
    sessionOptions: true,
    ladder: ANTIGRAVITY_LADDER
  }
  const agy = (options: AcpSpawnOptions, extra: { state?: string } = {}): Promise<Session> =>
    open(options, { ...extra, agent, styleText: STYLE, env: { ACP_STAND_IN_AGY: '1' } })
  /** The text of each `session/prompt` the agent received. */
  const sent = (state: string): string[] =>
    frames(state)
      .filter((f) => f.method === 'session/prompt')
      .map((f) => {
        const blocks = f.params?.prompt as { type: string; text?: string }[]
        return blocks.find((block) => block.type === 'text')?.text ?? ''
      })
  const shown = (events: SessionEvent[]): string[] =>
    events.flatMap((e) => (e.type === 'user_message' ? [e.text] : []))
  const turn = async (s: Session, text: string): Promise<void> => {
    const from = s.events.length
    s.adapter.write(s.handle, { type: 'user_message', text })
    await expect.poll(() => done(s.events, from)).toBe(true)
  }

  it("goes with an Antigravity chat's first prompt, once, and the views see the message as written", async () => {
    const s = await agy({})
    await turn(s, 'hello')
    await turn(s, 'again')
    expect(sent(s.state)).toEqual([styleAsFirstMessage(STYLE, 'hello'), 'again'])
    expect(shown(s.events)).toEqual(['hello', 'again'])
  })

  it('stays owed when the first prompt is refused: the next carries it, once', async () => {
    const s = await agy({})
    const { providerSessionId } = s.events.find((e) => e.type === 'session_meta') as {
      providerSessionId: string
    }
    // The stand-in refuses a prompt for a session it does not know: its
    // record set aside, the first prompt is answered with an error.
    const meta = join(s.state, 'sessions', `${providerSessionId}.json`)
    renameSync(meta, `${meta}.aside`)
    await turn(s, 'first')
    expect(s.events.some((e) => e.type === 'error' && /turn failed/.test(e.message))).toBe(true)
    renameSync(`${meta}.aside`, meta)
    await turn(s, 'second')
    await turn(s, 'third')
    expect(sent(s.state)).toEqual([
      styleAsFirstMessage(STYLE, 'first'),
      styleAsFirstMessage(STYLE, 'second'),
      'third'
    ])
  })

  it('never goes to a conversation loaded back', async () => {
    const state = tmp()
    const first = await agy({}, { state })
    const { providerSessionId } = first.events.find((e) => e.type === 'session_meta') as {
      providerSessionId: string
    }
    await first.adapter.kill(first.handle)
    const again = await agy({ resume: providerSessionId }, { state })
    await turn(again, 'back')
    expect(sent(state)).toEqual(['back'])
  })

  /** The person's messages of a conversation loaded back. */
  const replayed = (s: Session): string[] =>
    s.adapter
      .history(s.handle)
      .flatMap((item) => (item.event.type === 'user_message' ? [item.event.text] : []))
  const conversationOf = (s: Session): string =>
    (s.events.find((e) => e.type === 'session_meta') as { providerSessionId: string })
      .providerSessionId

  it('a conversation loaded back shows the message the person wrote, not the style sent with it', async () => {
    const state = tmp()
    const first = await agy({}, { state })
    await turn(first, 'hello')
    await turn(first, 'again')
    await first.adapter.kill(first.handle)
    // The agent kept the style with the first message, as it was sent.
    expect(sent(state)[0]).toBe(styleAsFirstMessage(STYLE, 'hello'))
    const again = await agy({ resume: conversationOf(first) }, { state })
    expect(replayed(again)).toEqual(['hello', 'again'])
  })

  it("leaves an OpenCode chat's past as it was sent, even when it opens the same way", async () => {
    const state = tmp()
    const typed = styleAsFirstMessage(STYLE, 'hello')
    const first = await open({}, { state })
    await turn(first, typed)
    await first.adapter.kill(first.handle)
    const again = await open({ resume: conversationOf(first) }, { state })
    expect(replayed(again)).toEqual([typed])
  })

  it('never goes to an OpenCode chat, which reads its style from a file', async () => {
    const s = await open({}, { styleText: STYLE })
    await turn(s, 'hello')
    expect(sent(s.state)).toEqual(['hello'])
  })
})

describe('ACP elicitation (ask_question & form confirmations)', () => {
  const agyAgent: AcpAgentSpec = {
    id: 'antigravity-chat',
    provider: 'antigravity',
    label: 'Antigravity',
    sessionOptions: true,
    ladder: ANTIGRAVITY_LADDER
  }

  it('advertises clientCapabilities.elicitation.form in initialize', async () => {
    const s = await open({}, { agent: agyAgent, env: { ACP_STAND_IN_AGY: '1' } })
    const init = frames(s.state).find((f) => f.method === 'initialize')
    expect(init?.params).toMatchObject({
      clientCapabilities: { elicitation: { form: {} } }
    })
  })

  it('emits a question card for single-select elicitation/create and responds with option.const', async () => {
    const s = await open({}, { agent: agyAgent, env: { ACP_STAND_IN_AGY: '1' } })
    s.adapter.write(s.handle, { type: 'user_message', text: 'ask question' })
    await expect.poll(() => s.events.some((e) => e.type === 'permission_request')).toBe(true)
    const req = s.events.find((e) => e.type === 'permission_request')!
    expect(req).toMatchObject({
      type: 'permission_request',
      description: 'Which language?',
      toolName: 'elicitation/create',
      questions: [
        {
          id: 'q1',
          question: 'Which language?',
          options: [{ label: 'TypeScript' }, { label: 'Rust' }]
        }
      ],
      options: [
        { id: 'answer', label: 'Submit' },
        { id: 'deny', label: 'Skip' }
      ]
    })
    expect(states(s.events)).toEqual(['working', 'blocked'])

    s.adapter.write(s.handle, {
      type: 'permission_response',
      id: (req as { id: string }).id,
      optionId: 'answer',
      answers: { q1: 'Rust' }
    })
    await expect.poll(() => done(s.events)).toBe(true)
    expect(
      s.events.some(
        (e) =>
          e.type === 'assistant_text' &&
          e.delta.includes('question: {"action":"accept","content":{"q1":"opt_rs"}}')
      )
    ).toBe(true)
    expect(states(s.events)).toEqual(['working', 'blocked', 'working', 'done'])
  })

  it('sends write-in text in q1_other when the answer is not one of the options', async () => {
    const s = await open({}, { agent: agyAgent, env: { ACP_STAND_IN_AGY: '1' } })
    s.adapter.write(s.handle, { type: 'user_message', text: 'ask question' })
    await expect.poll(() => s.events.some((e) => e.type === 'permission_request')).toBe(true)
    const req = s.events.find((e) => e.type === 'permission_request') as { id: string }

    s.adapter.write(s.handle, {
      type: 'permission_response',
      id: req.id,
      optionId: 'answer',
      answers: { q1: 'Zig please' }
    })
    await expect.poll(() => done(s.events)).toBe(true)
    expect(
      s.events.some(
        (e) =>
          e.type === 'assistant_text' &&
          e.delta.includes('question: {"action":"accept","content":{"q1_other":"Zig please"}}')
      )
    ).toBe(true)
  })

  it('handles multi-question elicitations with multi-select commas, write-in, and free-form questions', async () => {
    const s = await open({}, { agent: agyAgent, env: { ACP_STAND_IN_AGY: '1' } })
    s.adapter.write(s.handle, { type: 'user_message', text: 'ask multi question' })
    await expect.poll(() => s.events.some((e) => e.type === 'permission_request')).toBe(true)
    const req = s.events.find((e) => e.type === 'permission_request')!
    expect(req).toMatchObject({
      description: 'Antigravity asks 3 questions',
      toolName: 'elicitation/create',
      questions: [
        {
          id: 'q1',
          question: 'Which language?',
          options: [{ label: 'TypeScript' }, { label: 'Rust' }]
        },
        {
          id: 'q2',
          question: 'Which checks to run?',
          options: [{ label: 'Lint, format' }, { label: 'Unit tests' }, { label: 'E2E' }],
          multiSelect: true
        },
        { id: 'q3_other', question: 'Release notes?', options: [] }
      ]
    })

    s.adapter.write(s.handle, {
      type: 'permission_response',
      id: (req as { id: string }).id,
      optionId: 'answer',
      answers: {
        q1: 'TypeScript',
        q2: 'Lint, format, E2E, also smoke test',
        q3_other: 'Ready to ship'
      }
    })
    await expect.poll(() => done(s.events)).toBe(true)
    expect(
      s.events.some(
        (e) =>
          e.type === 'assistant_text' &&
          e.delta.includes(
            'questions: {"action":"accept","content":{"q1":"opt_ts","q2":["chk_lint","chk_e2e"],"q2_other":"also smoke test","q3_other":"Ready to ship"}}'
          )
      )
    ).toBe(true)
  })

  it('responds decline on Skip (deny) and cancel + permission_withdrawn on interrupt', async () => {
    const s = await open({}, { agent: agyAgent, env: { ACP_STAND_IN_AGY: '1' } })
    s.adapter.write(s.handle, { type: 'user_message', text: 'ask question' })
    await expect.poll(() => s.events.some((e) => e.type === 'permission_request')).toBe(true)
    const req1 = s.events.find((e) => e.type === 'permission_request') as { id: string }

    s.adapter.write(s.handle, { type: 'permission_response', id: req1.id, optionId: 'deny' })
    await expect.poll(() => done(s.events)).toBe(true)
    expect(
      s.events.some(
        (e) => e.type === 'assistant_text' && e.delta.includes('question: {"action":"decline"}')
      )
    ).toBe(true)

    s.events.length = 0
    s.adapter.write(s.handle, { type: 'user_message', text: 'ask question' })
    await expect.poll(() => s.events.some((e) => e.type === 'permission_request')).toBe(true)
    const req2 = s.events.find((e) => e.type === 'permission_request') as { id: string }

    s.adapter.write(s.handle, { type: 'interrupt' })
    await expect
      .poll(() =>
        frames(s.state).find((f) => (f as { id?: unknown }).id === JSON.parse(req2.id) && !f.method)
      )
      .toMatchObject({ result: { action: 'cancel' } })
    expect(s.events).toContainEqual({ type: 'permission_withdrawn', id: req2.id })
    await expect.poll(() => done(s.events)).toBe(true)
  })

  it('never auto-approves elicitation/create even when autoApprove is true, and handles confirm elicitations', async () => {
    const s = await open({ autoApprove: true }, { agent: agyAgent, env: { ACP_STAND_IN_AGY: '1' } })
    s.adapter.write(s.handle, { type: 'user_message', text: 'ask confirm' })
    await expect.poll(() => s.events.some((e) => e.type === 'permission_request')).toBe(true)
    const req = s.events.find((e) => e.type === 'permission_request')!
    expect(req).toMatchObject({
      description: 'Proceed with deploy?',
      toolName: 'elicitation/create',
      options: [
        { id: 'accept', label: 'Accept' },
        { id: 'decline', label: 'Decline' }
      ]
    })
    s.adapter.write(s.handle, {
      type: 'permission_response',
      id: (req as { id: string }).id,
      optionId: 'accept'
    })
    await expect.poll(() => done(s.events)).toBe(true)
    expect(
      s.events.some(
        (e) => e.type === 'assistant_text' && e.delta.includes('confirm: {"action":"accept"}')
      )
    ).toBe(true)
  })

  it('rejects blank/whitespace answers, unknown keys, and missing required fields without dropping the pending elicitation', async () => {
    const s = await open({}, { agent: agyAgent, env: { ACP_STAND_IN_AGY: '1' } })
    s.adapter.write(s.handle, { type: 'user_message', text: 'ask required' })
    await expect.poll(() => s.events.some((e) => e.type === 'permission_request')).toBe(true)
    const req = s.events.find((e) => e.type === 'permission_request') as { id: string }

    // Blank/whitespace answer throws and leaves the elicitation open.
    expect(() =>
      s.adapter.write(s.handle, {
        type: 'permission_response',
        id: req.id,
        optionId: 'answer',
        answers: { env: '   ' }
      })
    ).toThrow(/answer is required/i)

    // Unknown key throws and leaves the elicitation open.
    expect(() =>
      s.adapter.write(s.handle, {
        type: 'permission_response',
        id: req.id,
        optionId: 'answer',
        answers: { bogus: 'value' }
      })
    ).toThrow(/answer is required/i)

    // Missing required field (`note`) throws and leaves the elicitation open.
    expect(() =>
      s.adapter.write(s.handle, {
        type: 'permission_response',
        id: req.id,
        optionId: 'answer',
        answers: { env: 'prod' }
      })
    ).toThrow(/required/i)

    // A valid retry still succeeds because the pending request was not dropped.
    s.adapter.write(s.handle, {
      type: 'permission_response',
      id: req.id,
      optionId: 'answer',
      answers: { env: 'prod', note: 'v1.0' }
    })
    await expect.poll(() => done(s.events)).toBe(true)
    expect(
      s.events.some(
        (e) =>
          e.type === 'assistant_text' &&
          e.delta.includes('required: {"action":"accept","content":{"env":"prod","note":"v1.0"}}')
      )
    ).toBe(true)
  })
})

describe('ACP images, media blocks, tool output, and HTTP MCP tools', () => {
  const TINY_PNG =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

  it('reflects promptCapabilities.image in capabilities()', async () => {
    const noImg = await open()
    expect(noImg.adapter.capabilities(noImg.handle)).toEqual({ images: false })
    const withImg = await open({}, { env: { ACP_STAND_IN_AGY: '1' } })
    expect(withImg.adapter.capabilities(withImg.handle)).toEqual({ images: true })
  })

  it('sends prepared.images as ACP image blocks, uses prepared.text, and encodes resource_link paths without duplicating images', async () => {
    const s = await open({}, { env: { ACP_STAND_IN_AGY: '1' } })
    s.adapter.write(s.handle, {
      type: 'user_message',
      text: 'check [Image #1] and [File #1]',
      attachments: [
        {
          id: 'img1',
          label: 'Image #1',
          path: '/tmp/my shot.png',
          name: 'my shot.png',
          mimeType: 'image/png',
          size: 68,
          delivery: 'image'
        },
        {
          id: 'f1',
          label: 'File #1',
          path: '/tmp/a b#1.md',
          name: 'a b#1.md',
          mimeType: 'text/markdown',
          size: 12,
          delivery: 'reference'
        }
      ],
      prepared: {
        text: 'check [Image #1] and [File #1]\n\nAttachments:\n- [File #1] /tmp/a b#1.md',
        images: [{ name: 'my shot.png', mimeType: 'image/png', data: TINY_PNG }]
      }
    })
    await expect.poll(() => done(s.events)).toBe(true)
    const prompt = frames(s.state).find((f) => f.method === 'session/prompt')
    expect(prompt?.params?.prompt).toEqual([
      {
        type: 'text',
        text: 'check [Image #1] and [File #1]\n\nAttachments:\n- [File #1] /tmp/a b#1.md'
      },
      { type: 'image', data: TINY_PNG, mimeType: 'image/png' },
      { type: 'resource_link', uri: 'file:///tmp/a%20b%231.md', name: 'a b#1.md' }
    ])
  })

  it('converts inbound ACP image, resource_link, and HTML resource blocks in live stream and replay', async () => {
    const state = tmp()
    const s = await open({}, { state, env: { ACP_STAND_IN_AGY: '1' } })
    s.adapter.write(s.handle, { type: 'user_message', text: 'send media' })
    await expect.poll(() => done(s.events)).toBe(true)

    const assistant = s.events
      .filter(
        (e): e is Extract<SessionEvent, { type: 'assistant_text' }> => e.type === 'assistant_text'
      )
      .map((e) => e.delta)
      .join('')
    expect(assistant).toContain(`![image](data:image/png;base64,${TINY_PNG})`)
    expect(assistant).toContain('![shot.png](file:///tmp/stand-in-shot.png)')
    expect(assistant).toContain('```html\n<p>Embedded HTML</p>\n```')

    const toolRes = s.events.find((e) => e.type === 'tool_result')
    expect(toolRes).toMatchObject({
      type: 'tool_result',
      output: [
        { type: 'text', text: 'Captured 1x1 preview' },
        { type: 'image', mimeType: 'image/png', data: TINY_PNG }
      ]
    })

    const sid = (s.events.find((e) => e.type === 'session_meta') as { providerSessionId: string })
      .providerSessionId
    await s.adapter.kill(s.handle)

    const resumed = await open({ resume: sid }, { state, env: { ACP_STAND_IN_AGY: '1' } })
    const replayedAssistant = resumed.adapter
      .history(resumed.handle)
      .filter((item) => item.event.type === 'assistant_text')
      .map((item) => (item.event.type === 'assistant_text' ? item.event.delta : ''))
      .join('')
    expect(replayedAssistant).toContain(`![image](data:image/png;base64,${TINY_PNG})`)
    const replayedTool = resumed.adapter
      .history(resumed.handle)
      .find((item) => item.event.type === 'tool_result')
    expect(replayedTool?.event).toMatchObject({
      type: 'tool_result',
      output: [
        { type: 'text', text: 'Captured 1x1 preview' },
        { type: 'image', mimeType: 'image/png', data: TINY_PNG }
      ]
    })
  })

  it('preserves image-only user messages as [Image] on session/load replay', async () => {
    const state = tmp()
    const first = await open({}, { state, env: { ACP_STAND_IN_AGY: '1' } })
    first.adapter.write(first.handle, {
      type: 'user_message',
      text: '',
      prepared: { text: '', images: [{ name: 'shot.png', mimeType: 'image/png', data: TINY_PNG }] }
    })
    await expect.poll(() => done(first.events)).toBe(true)
    const sid = (
      first.events.find((e) => e.type === 'session_meta') as { providerSessionId: string }
    ).providerSessionId
    await first.adapter.kill(first.handle)

    const resumed = await open({ resume: sid }, { state, env: { ACP_STAND_IN_AGY: '1' } })
    const userItems = resumed.adapter
      .history(resumed.handle)
      .filter((item) => item.event.type === 'user_message')
    expect(userItems).toEqual([{ event: { type: 'user_message', text: '[Image]' } }])
  })

  it('blockToMarkdown and toolOutput handle image, HTML, non-image links, and rawOutput fallback', () => {
    expect(blockToMarkdown({ type: 'image', uri: 'file:///tmp/a b.png', alt: 'chart [1]' })).toBe(
      '![chart \\[1\\]](<file:///tmp/a b.png>)'
    )
    expect(blockToMarkdown({ type: 'image', data: 'abc', mimeType: 'text/html' })).toBe('')
    expect(
      blockToMarkdown({ type: 'resource_link', uri: 'file:///tmp/doc.md', name: 'doc.md' })
    ).toBe('[doc.md](file:///tmp/doc.md)')
    expect(
      blockToMarkdown({
        type: 'resource',
        resource: { mimeType: 'image/webp', blob: 'AQID', name: 'pic' }
      })
    ).toBe('![pic](data:image/webp;base64,AQID)')
    expect(toolOutput([], { status: 'ok' })).toEqual({ status: 'ok' })
    expect(toolOutput([], 'plain raw')).toBe('plain raw')
    expect(toolOutput([], {})).toBe('')
    expect(
      toolOutput([{ type: 'content', content: { type: 'text', text: 'just text' } }], {
        ignored: true
      })
    ).toBe('just text')
  })

  it('passes Clave HTTP mcpServers in session/new and session/load for claveTools: acp-http and cleans up on exit', async () => {
    const mcpDir = tmp()
    const remove = vi.fn()
    const write = vi.fn((id: string) => {
      const file = join(mcpDir, `${id}.json`)
      writeFileSync(
        file,
        JSON.stringify({
          mcpServers: {
            clave: {
              type: 'http',
              url: 'http://127.0.0.1:41999/mcp',
              headers: { Authorization: 'Bearer secret-tab-token' }
            }
          }
        }),
        { mode: 0o600 }
      )
      return file
    })
    installTerminalPorts({ mcpConfig: { write, remove }, resourcesDir: mcpDir })
    try {
      const state = tmp()
      const agent: AcpAgentSpec = {
        id: 'antigravity-chat',
        provider: 'antigravity',
        label: 'Antigravity',
        claveTools: 'acp-http',
        sessionOptions: true,
        ladder: ANTIGRAVITY_LADDER
      }
      const first = await open({}, { state, agent, env: { ACP_STAND_IN_AGY: '1' } })
      const sessionNew = frames(state).find((f) => f.method === 'session/new')
      expect(sessionNew?.params?.mcpServers).toEqual([
        {
          type: 'http',
          name: 'clave',
          url: 'http://127.0.0.1:41999/mcp',
          headers: [{ name: 'Authorization', value: 'Bearer secret-tab-token' }]
        }
      ])
      const sid = (
        first.events.find((e) => e.type === 'session_meta') as { providerSessionId: string }
      ).providerSessionId
      await first.adapter.kill(first.handle)
      expect(remove).toHaveBeenCalledWith(first.handle.id)

      const second = await open({ resume: sid }, { state, agent, env: { ACP_STAND_IN_AGY: '1' } })
      const sessionLoad = frames(state).find((f) => f.method === 'session/load')
      expect(sessionLoad?.params?.mcpServers).toEqual([
        {
          type: 'http',
          name: 'clave',
          url: 'http://127.0.0.1:41999/mcp',
          headers: [{ name: 'Authorization', value: 'Bearer secret-tab-token' }]
        }
      ])
      await second.adapter.kill(second.handle)
      expect(remove).toHaveBeenCalledWith(second.handle.id)
    } finally {
      resetTerminalPorts()
    }
  })
})

describe("Mistral Vibe's chat over vibe-acp (PRDCT-6765)", () => {
  const agent: AcpAgentSpec = {
    id: 'vibe-chat',
    provider: 'vibe',
    label: 'Vibe',
    sessionOptions: true,
    ladder: VIBE_LADDER,
    openNotice: vibeTrustNotice,
    signInHint: VIBE_SIGN_IN_HINT,
    // As `pty-manager.ts` registers it: a session loaded back keeps its own.
    keepsOnLoad: true
  }
  /** Every state a Vibe session of this suite wrote its frames to. */
  const opened: string[] = []
  const vibe = (
    options: AcpSpawnOptions = {},
    extra: {
      state?: string
      env?: Record<string, string>
      initialPrompt?: string
      styleText?: string
      agent?: AcpAgentSpec
    } = {}
  ): Promise<Session> => {
    const state = extra.state ?? tmp()
    if (!opened.includes(state)) opened.push(state)
    return open(options, {
      agent,
      ...extra,
      state,
      env: { ACP_STAND_IN_VIBE: '1', ...extra.env }
    })
  }
  // Vibe answers success to a session/set_mode it does not know and changes
  // nothing: the mode goes through its `mode` option, never that method.
  afterEach(() => {
    for (const state of opened.splice(0))
      expect(frames(state).filter((f) => f.method === 'session/set_mode')).toEqual([])
  })
  const modes = (events: SessionEvent[]): string[] =>
    events.flatMap((e) => (e.type === 'permission_mode' ? [e.mode] : []))
  const errors = (events: SessionEvent[]): string[] =>
    events.flatMap((e) => (e.type === 'error' ? [e.message] : []))
  const sets = (state: string): string[] =>
    frames(state)
      .filter((f) => f.method === 'session/set_config_option' && f.params?.configId === 'mode')
      .map((f) => `mode=${f.params?.value}`)
  const methods = (state: string): (string | undefined)[] => frames(state).map((f) => f.method)
  const sent = (state: string): boolean => frames(state).some((f) => f.method === 'session/prompt')
  const conversationOf = (s: Session): string =>
    (s.events.find((e) => e.type === 'session_meta') as { providerSessionId: string })
      .providerSessionId
  const turn = async (s: Session, text: string): Promise<void> => {
    const from = s.events.length
    s.adapter.write(s.handle, { type: 'user_message', text })
    await expect.poll(() => done(s.events, from), { timeout: 4000 }).toBe(true)
  }
  const said = (events: SessionEvent[], text: string): boolean =>
    events.some((e) => e.type === 'assistant_text' && e.delta === text)

  describe('the mode it starts on', () => {
    it('sets a named mode through its mode option before any prompt, and says the ladder by its names', async () => {
      const s = await vibe({ mode: 'ask', pickedMode: 'ask' })
      expect(sets(s.state)).toEqual(['mode=ask'])
      expect(s.events.filter((e) => e.type === 'permission_mode')).toEqual([
        {
          type: 'permission_mode',
          mode: 'ask',
          modes: [
            { id: 'ask', label: 'Ask' },
            { id: 'accept-edits', label: 'Accept Edits' },
            { id: 'smart-approve', label: 'Smart Approve' },
            { id: 'auto-approve', label: 'Auto Approve' }
          ]
        }
      ])
      expect(s.adapter.chosenMode(s.handle.id)).toBe('ask')
      await turn(s, 'hello')
      const order = methods(s.state)
      expect(order.indexOf('session/set_config_option')).toBeLessThan(
        order.indexOf('session/prompt')
      )
      expect(errors(s.events)).toEqual([])
    })

    it("sets nothing when nothing was named: Vibe's own default runs, and nothing is picked", async () => {
      const s = await vibe({}, { env: { ACP_STAND_IN_VIBE_DEFAULT: 'auto-approve' } })
      expect(sets(s.state)).toEqual([])
      expect(modes(s.events)).toEqual(['auto-approve'])
      expect(s.adapter.chosenMode(s.handle.id)).toBeUndefined()
    })

    it('sets nothing when the session already runs on the mode named', async () => {
      const s = await vibe({ mode: 'accept-edits' })
      expect(sets(s.state)).toEqual([])
      expect(modes(s.events)).toEqual(['accept-edits'])
    })

    it('ends before any prompt when the mode named cannot be set and the session asks less', async () => {
      const s = await vibe(
        { mode: 'ask', pickedMode: 'ask' },
        {
          env: { ACP_STAND_IN_REFUSE_MODE: 'ask', ACP_STAND_IN_VIBE_DEFAULT: 'auto-approve' },
          initialPrompt: 'do it'
        }
      )
      await expect.poll(() => s.exits).toEqual([1])
      expect(errors(s.events)).toContain(
        'Vibe could not start in ask, so nothing was sent: the chat will not run in a mode that asks less'
      )
      expect(sent(s.state)).toBe(false)
    })

    it('goes on when the mode named cannot be set but the session asks more', async () => {
      const s = await vibe(
        { mode: 'auto-approve' },
        {
          env: { ACP_STAND_IN_REFUSE_MODE: 'auto-approve', ACP_STAND_IN_VIBE_DEFAULT: 'ask' },
          initialPrompt: 'go'
        }
      )
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      expect(sent(s.state)).toBe(true)
      expect(s.exits).toEqual([])
      expect(modes(s.events)).toEqual(['ask'])
    })

    it('says a mode Vibe does not offer once, and the chat goes on in its own', async () => {
      const s = await vibe({ mode: 'auto-approve' }, { env: { ACP_STAND_IN_VIBE_NO_AUTO: '1' } })
      expect(errors(s.events)).toEqual([
        'Vibe has no mode auto-approve; the session starts in its own'
      ])
      await turn(s, 'hello')
      expect(sent(s.state)).toBe(true)
      expect(modes(s.events)).toEqual(['accept-edits'])
    })
  })

  describe('a Vibe that offers no mode option at all, counted as its loosest', () => {
    const bare = { ACP_STAND_IN_NO_MODE_OPTION: '1' }

    it('says it has no ask, then ends before any prompt', async () => {
      const s = await vibe({ mode: 'ask' }, { env: bare, initialPrompt: 'go' })
      await expect.poll(() => s.exits).toEqual([1])
      expect(errors(s.events)).toEqual([
        'Vibe has no mode ask; the session starts in its own',
        'Vibe could not start in ask, so nothing was sent: the chat will not run in a mode that asks less'
      ])
      expect(sent(s.state)).toBe(false)
    })

    it('says nothing of auto-approve, and sends the message', async () => {
      const s = await vibe({ mode: 'auto-approve' }, { env: bare, initialPrompt: 'go' })
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      expect(errors(s.events)).toEqual([])
      expect(sent(s.state)).toBe(true)
      expect(s.exits).toEqual([])
    })

    it('says nothing when nothing was named, and sends the message', async () => {
      const s = await vibe({}, { env: bare, initialPrompt: 'go' })
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      expect(errors(s.events)).toEqual([])
      expect(sent(s.state)).toBe(true)
    })
  })

  describe('a conversation loaded back', () => {
    it('is loaded on the mode Vibe kept, with its history, and needs no set', async () => {
      const state = tmp()
      const first = await vibe({ mode: 'ask' }, { state })
      await turn(first, 'hello')
      await first.adapter.kill(first.handle)
      const again = await vibe({ resume: conversationOf(first), mode: 'ask' }, { state })
      expect(methods(state)).toContain('session/load')
      expect(sets(state)).toEqual(['mode=ask'])
      expect(modes(again.events)).toEqual(['ask'])
      expect(
        again.adapter
          .history(again.handle)
          .flatMap((item) => (item.event.type === 'user_message' ? [item.event.text] : []))
      ).toEqual(['hello'])
    })

    it('left on auto-approve: says it when nothing is named, and sets the mode named before any prompt', async () => {
      const state = tmp()
      const first = await vibe({ mode: 'auto-approve' }, { state })
      const id = conversationOf(first)
      await first.adapter.kill(first.handle)
      expect(sets(state)).toEqual(['mode=auto-approve'])

      const unnamed = await vibe({ resume: id }, { state })
      expect(sets(state)).toEqual(['mode=auto-approve'])
      expect(modes(unnamed.events)).toEqual(['auto-approve'])
      expect(unnamed.adapter.chosenMode(unnamed.handle.id)).toBeUndefined()
      await unnamed.adapter.kill(unnamed.handle)

      const named = await vibe({ resume: id, mode: 'ask' }, { state })
      expect(sets(state)).toEqual(['mode=auto-approve', 'mode=ask'])
      expect(modes(named.events)).toEqual(['ask'])
      await turn(named, 'hello')
      const order = methods(state)
      expect(order.lastIndexOf('session/set_config_option')).toBeLessThan(
        order.indexOf('session/prompt')
      )
    })
  })

  describe("the chat's own control", () => {
    it('switches through the mode option, says it and keeps it as the pick', async () => {
      const s = await vibe({ mode: 'ask', pickedMode: 'ask' })
      s.adapter.write(s.handle, { type: 'set_permission_mode', mode: 'accept-edits' })
      await expect.poll(() => modes(s.events).at(-1)).toBe('accept-edits')
      expect(sets(s.state)).toEqual(['mode=ask', 'mode=accept-edits'])
      expect(s.adapter.chosenMode(s.handle.id)).toBe('accept-edits')
    })

    it('holds the message written behind a stricter switch Vibe refused', async () => {
      const s = await vibe({ mode: 'auto-approve' }, { env: { ACP_STAND_IN_REFUSE_MODE: 'ask' } })
      s.adapter.write(s.handle, { type: 'set_permission_mode', mode: 'ask' })
      s.adapter.write(s.handle, { type: 'user_message', text: 'hello' })
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      expect(sent(s.state)).toBe(false)
      expect(errors(s.events)).toContain(
        'Vibe could not take the stricter mode picked before this message, so it was not sent'
      )
    })

    it('sends the message written behind a looser switch Vibe refused', async () => {
      const s = await vibe({ mode: 'ask' }, { env: { ACP_STAND_IN_REFUSE_MODE: 'auto-approve' } })
      s.adapter.write(s.handle, { type: 'set_permission_mode', mode: 'auto-approve' })
      s.adapter.write(s.handle, { type: 'user_message', text: 'hello' })
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      expect(sent(s.state)).toBe(true)
      expect(modes(s.events).at(-1)).toBe('ask')
    })

    it('says a mode the options do not have, and the one the session stays on', async () => {
      const s = await vibe({ mode: 'ask' }, { env: { ACP_STAND_IN_VIBE_NO_AUTO: '1' } })
      s.adapter.write(s.handle, { type: 'set_permission_mode', mode: 'auto-approve' })
      await expect.poll(() => modes(s.events)).toEqual(['ask', 'ask'])
      expect(errors(s.events)).toEqual(['Vibe has no mode auto-approve; the session stays on ask'])
    })
  })

  describe("Vibe's own step", () => {
    it('is the pick while a stricter one lasts, and gives the pick back when it leaves', async () => {
      const s = await vibe({ mode: 'accept-edits', pickedMode: 'accept-edits' })
      await turn(s, 'own mode ask')
      expect(modes(s.events).at(-1)).toBe('ask')
      expect(s.adapter.chosenMode(s.handle.id)).toBe('ask')
      await turn(s, 'own mode accept-edits')
      expect(modes(s.events).at(-1)).toBe('accept-edits')
      expect(s.adapter.chosenMode(s.handle.id)).toBe('accept-edits')
    })

    it('never becomes the pick when it asks less', async () => {
      const s = await vibe({ mode: 'ask', pickedMode: 'ask' })
      await turn(s, 'own mode auto-approve')
      expect(modes(s.events).at(-1)).toBe('auto-approve')
      expect(s.adapter.chosenMode(s.handle.id)).toBe('ask')
    })
  })

  describe('an approval named by its call id alone', () => {
    const request = async (s: Session): Promise<{ id: string }> => {
      s.adapter.write(s.handle, { type: 'user_message', text: 'ask permission' })
      await expect.poll(() => s.events.some((e) => e.type === 'permission_request')).toBe(true)
      return s.events.find((e) => e.type === 'permission_request') as { id: string }
    }

    it('draws its card from the call shown before it, and allow_once goes on with the turn', async () => {
      const s = await vibe({ mode: 'ask' })
      const asked = await request(s)
      expect(s.events.filter((e) => e.type === 'permission_request')).toEqual([
        {
          type: 'permission_request',
          id: expect.any(String),
          description: 'Write notes.md',
          options: [
            { id: 'allow_once', label: 'Allow once' },
            {
              id: 'allow_always',
              label: 'Allow for remainder of this session (edits inside this workspace)'
            },
            { id: 'reject_once', label: 'Deny' }
          ],
          toolName: 'edit',
          input: { path: 'notes.md' }
        }
      ])
      s.adapter.write(s.handle, {
        type: 'permission_response',
        id: asked.id,
        optionId: 'allow_once'
      })
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      expect(said(s.events, 'permission: allow_once')).toBe(true)
    })

    it('answers deny with reject_once', async () => {
      const s = await vibe({ mode: 'ask' })
      const asked = await request(s)
      s.adapter.write(s.handle, { type: 'permission_response', id: asked.id, optionId: 'deny' })
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      expect(said(s.events, 'permission: reject_once')).toBe(true)
    })

    it('keeps the kind of a call whose input came in an update naming none', async () => {
      const s = await vibe({ mode: 'ask' })
      s.adapter.write(s.handle, { type: 'user_message', text: 'ask late input' })
      await expect.poll(() => s.events.some((e) => e.type === 'permission_request')).toBe(true)
      expect(s.events.find((e) => e.type === 'permission_request')).toMatchObject({
        description: 'Write notes.md',
        toolName: 'edit',
        input: { path: 'notes.md', content: 'hi' }
      })
    })

    it('never comes on auto-approve', async () => {
      const s = await vibe({ mode: 'auto-approve' })
      await turn(s, 'ask permission')
      expect(s.events.some((e) => e.type === 'permission_request')).toBe(false)
      expect(said(s.events, 'permission: auto')).toBe(true)
    })
  })

  describe('a folder Vibe does not trust', () => {
    const trustOf = (state: string): unknown => ({
      workspace_trust: {
        status: 'untrusted',
        details: {
          cwd: state,
          repoRoot: null,
          detectedFiles: ['AGENTS.md'],
          repoDetectedFiles: [],
          repoExplicitlyUntrusted: false,
          settingsPath: join(state, 'trusted_folders.toml'),
          availableDecisions: ['trust_cwd', 'decline']
        }
      }
    })
    const untrusted = { ACP_STAND_IN_VIBE_TRUST: 'untrusted' }

    it('is said once, before the first prompt, on a new session and on a load', async () => {
      const state = tmp()
      const notice = vibeTrustNotice(trustOf(state))
      expect(notice).toEqual(expect.stringContaining('AGENTS.md'))
      const first = await vibe({}, { state, env: untrusted })
      await turn(first, 'hello')
      expect(errors(first.events)).toEqual([notice])
      const at = (s: Session, type: string): number => s.events.findIndex((e) => e.type === type)
      expect(at(first, 'error')).toBeLessThan(at(first, 'user_message'))
      await first.adapter.kill(first.handle)
      const again = await vibe({ resume: conversationOf(first) }, { state, env: untrusted })
      expect(methods(state)).toContain('session/load')
      expect(errors(again.events)).toEqual([notice])
      expect(frames(state).filter((f) => f.method?.includes('trust'))).toEqual([])
    })

    it('is not said of a trusted folder, nor of an untrusted one that names no file', async () => {
      const envs: Record<string, string>[] = [{}, { ACP_STAND_IN_VIBE_TRUST: 'bare' }]
      for (const env of envs) {
        const s = await vibe({}, { env })
        await turn(s, 'hello')
        expect(errors(s.events)).toEqual([])
        expect(frames(s.state).filter((f) => f.method?.includes('trust'))).toEqual([])
      }
    })
  })

  describe('signed out', () => {
    it("says Vibe's words and the way to sign in, one full stop between, and ends with code 1", async () => {
      const s = await vibe({}, { env: { ACP_STAND_IN_REFUSE: 'auth' } })
      await expect.poll(() => s.exits).toEqual([1])
      expect(errors(s.events)).toEqual([
        'Vibe could not start a session: Sign in to Mistral to continue. Run vibe --setup in a terminal to sign in, then open the chat again.'
      ])
    })

    it('says the hint of a sign-in refusal even when Vibe lists no sign-in method', async () => {
      const s = await vibe(
        {},
        { env: { ACP_STAND_IN_REFUSE: 'auth', ACP_STAND_IN_NO_AUTH_METHODS: '1' } }
      )
      await expect.poll(() => s.exits).toEqual([1])
      expect(errors(s.events)).toEqual([
        'Vibe could not start a session: Sign in to Mistral to continue. Run vibe --setup in a terminal to sign in, then open the chat again.'
      ])
    })

    it('says a refusal that is no sign-in alone, with no hint', async () => {
      const s = await vibe({}, { env: { ACP_STAND_IN_REFUSE: 'config' } })
      await expect.poll(() => s.exits).toEqual([1])
      expect(errors(s.events)).toEqual(['Vibe could not start a session: Configuration error'])
    })

    it("says the agent's own method beside any refusal where the agent gives no hint, and the error alone when it lists none", async () => {
      const config = await open({}, { env: { ACP_STAND_IN_REFUSE: 'config' } })
      await expect.poll(() => config.exits).toEqual([1])
      expect(errors(config.events)).toEqual([
        'OpenCode could not start a session: Configuration error. Run `stand-in login` in the terminal'
      ])
      const none = await open(
        {},
        { env: { ACP_STAND_IN_REFUSE: 'auth', ACP_STAND_IN_NO_AUTH_METHODS: '1' } }
      )
      await expect.poll(() => none.exits).toEqual([1])
      expect(errors(none.events)).toEqual(['OpenCode could not start a session: Not signed in'])
    })

    it("says the agent's own sign-in method where the agent gives no hint", async () => {
      const opencode = await open({}, { env: { ACP_STAND_IN_REFUSE: 'auth' } })
      await expect.poll(() => opencode.exits).toEqual([1])
      expect(errors(opencode.events)).toEqual([
        'OpenCode could not start a session: Not signed in. Run `stand-in login` in the terminal'
      ])
      // The error's own full stop dropped before the method's sentence.
      const unhinted = await vibe(
        {},
        {
          agent: { id: 'opencode-chat', provider: 'opencode', label: 'OpenCode' },
          env: { ACP_STAND_IN_REFUSE: 'auth' }
        }
      )
      await expect.poll(() => unhinted.exits).toEqual([1])
      expect(errors(unhinted.events)).toEqual([
        'OpenCode could not start a session: Sign in to Mistral to continue. Sign into Mistral Vibe through your Mistral AI Studio account.'
      ])
    })
  })

  it("hands Clave's own tools as an HTTP server in session/new and session/load", async () => {
    const mcpDir = tmp()
    const write = vi.fn((id: string) => {
      const file = join(mcpDir, `${id}.json`)
      writeFileSync(
        file,
        JSON.stringify({
          mcpServers: {
            clave: {
              type: 'http',
              url: 'http://127.0.0.1:41999/mcp',
              headers: { Authorization: 'Bearer secret-tab-token' }
            }
          }
        }),
        { mode: 0o600 }
      )
      return file
    })
    installTerminalPorts({ mcpConfig: { write, remove: vi.fn() }, resourcesDir: mcpDir })
    try {
      const state = tmp()
      const tools: AcpAgentSpec = { ...agent, claveTools: 'acp-http' }
      const clave = [
        {
          type: 'http',
          name: 'clave',
          url: 'http://127.0.0.1:41999/mcp',
          headers: [{ name: 'Authorization', value: 'Bearer secret-tab-token' }]
        }
      ]
      const first = await vibe({}, { state, agent: tools })
      expect(frames(state).find((f) => f.method === 'session/new')?.params?.mcpServers).toEqual(
        clave
      )
      await first.adapter.kill(first.handle)
      await vibe({ resume: conversationOf(first) }, { state, agent: tools })
      expect(frames(state).find((f) => f.method === 'session/load')?.params?.mcpServers).toEqual(
        clave
      )
    } finally {
      resetTerminalPorts()
    }
  })

  describe('a writing style', () => {
    const STYLE = 'Answer first.\nNo filler.'
    const prompts = (state: string): string[] =>
      frames(state)
        .filter((f) => f.method === 'session/prompt')
        .map((f) => {
          const blocks = f.params?.prompt as { type: string; text?: string }[]
          return blocks.find((block) => block.type === 'text')?.text ?? ''
        })

    it('goes with the first prompt of a new conversation, never with one loaded back, and is never shown', async () => {
      const state = tmp()
      const first = await vibe({}, { state, styleText: STYLE })
      await turn(first, 'hello')
      await turn(first, 'again')
      expect(prompts(state)).toEqual([styleAsFirstMessage(STYLE, 'hello'), 'again'])
      await first.adapter.kill(first.handle)
      const again = await vibe({ resume: conversationOf(first) }, { state, styleText: STYLE })
      expect(
        again.adapter
          .history(again.handle)
          .flatMap((item) => (item.event.type === 'user_message' ? [item.event.text] : []))
      ).toEqual(['hello', 'again'])
      await turn(again, 'back')
      expect(prompts(state)).toEqual([styleAsFirstMessage(STYLE, 'hello'), 'again', 'back'])
    })
  })

  it("lists the models, each with its own thinking levels, and sets a level through 'thinking'", async () => {
    const s = await vibe({})
    expect(await s.adapter.models(s.handle)).toEqual([
      {
        id: 'stand-in-large',
        label: 'Stand-in Large',
        efforts: [
          { id: 'medium', label: 'Medium' },
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High' }
        ]
      },
      // A model the session is not on, by the levels Vibe says of it
      // (`_meta.thinking_levels`): what the chat offers before a switch.
      {
        id: 'stand-in-small',
        label: 'Stand-in Small',
        efforts: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High' }
        ]
      }
    ])
    s.adapter.write(s.handle, { type: 'set_effort', effort: 'high' })
    await expect
      .poll(() => s.events.flatMap((e) => (e.type === 'effort' ? [e.effort] : [])))
      .toEqual(['medium', 'high'])
    expect(
      frames(s.state)
        .filter((f) => f.method === 'session/set_config_option')
        .map((f) => [f.params?.configId, f.params?.value])
    ).toEqual([['thinking', 'high']])
  })

  it('after a model change, lists the current model with its level option and the other with its own levels', async () => {
    const s = await vibe({})
    s.adapter.write(s.handle, { type: 'set_model', model: 'stand-in-small' })
    await expect
      .poll(() => s.events.flatMap((e) => (e.type === 'session_meta' ? [e.model] : [])).at(-1))
      .toBe('stand-in-small')
    expect(await s.adapter.models(s.handle)).toEqual([
      {
        id: 'stand-in-large',
        label: 'Stand-in Large',
        efforts: [
          { id: 'medium', label: 'Medium' },
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High' }
        ]
      },
      {
        id: 'stand-in-small',
        label: 'Stand-in Small',
        efforts: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High' }
        ]
      }
    ])
    // Vibe put the level back on the new model's first, and said so.
    await expect
      .poll(() => s.events.flatMap((e) => (e.type === 'effort' ? [e.effort] : [])).at(-1))
      .toBe('low')
  })

  describe('the model and the level a session runs on', () => {
    const optionSets = (state: string): string[] =>
      frames(state)
        .filter(
          (f) =>
            f.method === 'session/set_config_option' &&
            (f.params?.configId === 'model' || f.params?.configId === 'thinking')
        )
        .map((f) => `${f.params?.configId}=${f.params?.value}`)
    const metaModels = (events: SessionEvent[]): (string | null)[] =>
      events.flatMap((e) => (e.type === 'session_meta' ? [e.model] : []))
    const efforts = (events: SessionEvent[]): (string | null)[] =>
      events.flatMap((e) => (e.type === 'effort' ? [e.effort] : []))

    it('a new session is set to the model and the level named', async () => {
      const s = await vibe({ model: 'stand-in-small', effort: 'high' })
      expect(optionSets(s.state)).toEqual(['model=stand-in-small', 'thinking=high'])
      expect(metaModels(s.events).at(-1)).toBe('stand-in-small')
      expect(efforts(s.events)).toEqual(['high'])
    })

    it('a session loaded back keeps its own model and level, whatever the launch names', async () => {
      const state = tmp()
      const first = await vibe({ model: 'stand-in-small', effort: 'high' }, { state })
      const id = conversationOf(first)
      await first.adapter.kill(first.handle)
      const before = optionSets(state)
      const again = await vibe({ resume: id, model: 'stand-in-large', effort: 'low' }, { state })
      expect(methods(state)).toContain('session/load')
      expect(optionSets(state)).toEqual(before)
      expect(metaModels(again.events)).toEqual(['stand-in-small'])
      expect(efforts(again.events)).toEqual(['high'])
      expect(errors(again.events)).toEqual([])
    })

    it('a resume Vibe refuses opens a new session, set to the model and the level named', async () => {
      const state = tmp()
      const s = await vibe(
        { resume: '7d0c3f4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f', model: 'stand-in-small', effort: 'high' },
        { state }
      )
      expect(methods(state)).toEqual(expect.arrayContaining(['session/load', 'session/new']))
      expect(optionSets(state)).toEqual(['model=stand-in-small', 'thinking=high'])
      expect(metaModels(s.events).at(-1)).toBe('stand-in-small')
      expect(efforts(s.events)).toEqual(['high'])
    })

    it('a level last picked that the model does not list is dropped, saying nothing', async () => {
      const s = await vibe({ model: 'stand-in-small', effort: 'medium' })
      expect(optionSets(s.state)).toEqual(['model=stand-in-small'])
      expect(efforts(s.events)).toEqual(['low'])
      expect(errors(s.events)).toEqual([])
    })
  })

  describe('the context meter', () => {
    const usage = (events: SessionEvent[]): unknown[] =>
      events.filter((e) => e.type === 'context_usage')

    it("says the session's figure at its start, and the new one after each turn", async () => {
      const s = await vibe({})
      expect(usage(s.events)).toEqual([{ type: 'context_usage', used: 0, window: 400000 }])
      await turn(s, 'hello')
      await turn(s, 'again')
      expect(usage(s.events)).toEqual([
        { type: 'context_usage', used: 0, window: 400000 },
        { type: 'context_usage', used: 1200, window: 400000 },
        { type: 'context_usage', used: 2400, window: 400000 }
      ])
      // Said before the turn ended, as Vibe says it ahead of the answer.
      const at = s.events.findIndex(
        (e) => e.type === 'context_usage' && (e as { used: number }).used === 2400
      )
      expect(s.events.slice(at).some((e) => e.type === 'state_change' && e.state === 'done')).toBe(
        true
      )
    })

    it('a session loaded back says the figure it was left on', async () => {
      // Vibe says it while the load replays: the session's figure, not a
      // line of its conversation.
      const state = tmp()
      const first = await vibe({}, { state })
      await turn(first, 'hello')
      const id = conversationOf(first)
      await first.adapter.kill(first.handle)
      const again = await vibe({ resume: id }, { state })
      expect(usage(again.events)).toEqual([{ type: 'context_usage', used: 1200, window: 400000 }])
    })
  })

  describe('a goal Vibe works on by itself (PRDCT-6853)', () => {
    // As `pty-manager.ts` registers it, the waits shortened to the stand-in's
    // pace: its turns start 150 ms apart and its shell call runs 100 ms.
    const goals: AcpAgentSpec = {
      ...agent,
      ownCommands: VIBE_OWN_COMMANDS,
      goals: {
        read: vibeGoal,
        pausedNotice: VIBE_GOAL_PAUSED_NOTICE,
        stoppedNotice: VIBE_GOAL_STOPPED_NOTICE,
        quietMs: 250,
        goalQuietMs: 900,
        settleMs: 100,
        stopWaitMs: 1500,
        busyNotice: VIBE_GOAL_BUSY_NOTICE
      }
    }
    const goalChat = (
      env: Record<string, string> = {},
      options: AcpSpawnOptions = {},
      state?: string
    ): Promise<Session> => vibe(options, { agent: goals, env, ...(state ? { state } : {}) })
    const goalsSaid = (events: SessionEvent[]): (string | null)[] =>
      events.flatMap((e) => (e.type === 'goal' ? [e.goal?.status ?? null] : []))
    const quiet = (events: SessionEvent[]): string[] =>
      events.flatMap((e) => (e.type === 'error' && e.quiet ? [e.message] : []))
    const calls = (events: SessionEvent[]): string[] =>
      events.flatMap((e) => (e.type === 'tool_call' ? [e.name] : []))
    const at = (events: SessionEvent[], match: (e: SessionEvent) => boolean): number =>
      events.findIndex(match)
    const textAt = (events: SessionEvent[], delta: string): number =>
      at(events, (e) => e.type === 'assistant_text' && e.delta === delta)
    const cancels = (state: string): number =>
      frames(state).filter((f) => f.method === 'session/cancel').length
    const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
    const lastState = (events: SessionEvent[]): string | undefined => states(events).at(-1)

    it('offers /goal, which Vibe takes without listing it, before the commands it lists', async () => {
      const s = await goalChat()
      // Offered from the start, before Vibe has said its own list.
      expect((await s.adapter.commands(s.handle))[0]).toEqual({
        name: 'goal',
        description: 'Set a goal Vibe keeps working on, turn after turn, until it is met',
        insert: '/goal '
      })
      await expect
        .poll(async () => (await s.adapter.commands(s.handle)).map((c) => c.name), {
          timeout: 2000
        })
        .toEqual(['goal', 'init', 'compact'])
      // An agent without the field offers its own list and nothing else.
      const plain = await vibe()
      expect((await plain.adapter.commands(plain.handle)).some((c) => c.name === 'goal')).toBe(
        false
      )
    })

    it('offers it once when Vibe comes to list it itself', async () => {
      const s = await goalChat()
      const state = (
        s.adapter as unknown as { handles: Map<string, { commands: unknown[] }> }
      ).handles.get(s.handle.id)!
      state.commands = [{ name: 'goal', description: "Vibe's own", insert: '/goal ' }]
      expect(await s.adapter.commands(s.handle)).toEqual([
        { name: 'goal', description: "Vibe's own", insert: '/goal ' }
      ])
    })

    it('sends /goal as the plain text Vibe takes it as', async () => {
      const s = await goalChat()
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it in one turn' })
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      const prompt = frames(s.state).find((f) => f.method === 'session/prompt')
      expect(prompt?.params?.prompt).toEqual([{ type: 'text', text: '/goal ship it in one turn' }])
    })

    it('a goal met inside the prompt turn: said active then complete, the tab done once', async () => {
      const s = await goalChat()
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it in one turn' })
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      expect(s.events.filter((e) => e.type === 'goal')).toEqual([
        { type: 'goal', goal: { objective: 'ship it in one turn', status: 'active' } },
        { type: 'goal', goal: { objective: 'ship it in one turn', status: 'complete' } }
      ])
      await wait(400)
      expect(states(s.events)).toEqual(['working', 'done'])
      expect(quiet(s.events)).toEqual([])
    })

    it('stays working through the turns Vibe starts by itself, and is done once the goal is complete', async () => {
      const s = await goalChat()
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect.poll(() => done(s.events), { timeout: 6000 }).toBe(true)
      // One prompt, answered at the end of the first turn: the two that
      // followed were Vibe's own.
      expect(frames(s.state).filter((f) => f.method === 'session/prompt')).toHaveLength(1)
      expect(calls(s.events)).toEqual([
        'Setting goal: ship it',
        'bash: sleep 6',
        'Completing the goal'
      ])
      expect(goalsSaid(s.events)).toEqual(['active', 'complete'])
      // Working from the message to the end of the last turn, never done between.
      expect(states(s.events)).toEqual(['working', 'done'])
      expect(at(s.events, (e) => e.type === 'state_change' && e.state === 'done')).toBeGreaterThan(
        textAt(s.events, ' Goal complete.')
      )
      expect(s.events.some((e) => e.type === 'turn_interrupted')).toBe(false)
      expect(quiet(s.events)).toEqual([])
      await wait(500)
      expect(states(s.events)).toEqual(['working', 'done'])
    })

    it("closes the text of one turn before the next one, at the prompt end and at Vibe's reasoning", async () => {
      const s = await goalChat()
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect.poll(() => done(s.events), { timeout: 6000 }).toBe(true)
      const closedBetween = (before: string, after: string): boolean =>
        s.events
          .slice(textAt(s.events, before), textAt(s.events, after))
          .some((e) => e.type === 'assistant_text' && e.final)
      expect(textAt(s.events, 'Turn 2: ')).toBeGreaterThan(-1)
      expect(closedBetween('Turn 1: the first step.', 'Turn 2: ')).toBe(true)
      expect(closedBetween('one step done, the goal stays active.', 'Turn 3: ')).toBe(true)
    })

    it('follows a goal whose model sends no reasoning, and still closes each answer by the message Vibe names', async () => {
      const s = await goalChat()
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it, no reasoning' })
      await expect.poll(() => done(s.events), { timeout: 6000 }).toBe(true)
      expect(goalsSaid(s.events)).toEqual(['active', 'complete'])
      expect(states(s.events)).toEqual(['working', 'done'])
      // No reasoning frame separates the turns: the `messageId` of each chunk does.
      const closed = s.events
        .slice(
          textAt(s.events, 'one step done, the goal stays active.'),
          textAt(s.events, 'Turn 3: ')
        )
        .some((e) => e.type === 'assistant_text' && e.final)
      expect(textAt(s.events, 'Turn 3: ')).toBeGreaterThan(-1)
      expect(closed).toBe(true)
    })

    it('a call that runs longer than every wait keeps the tab working', async () => {
      const s = await goalChat({ ACP_STAND_IN_GOAL_TOOL_MS: '1600' })
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect
        .poll(() => calls(s.events).includes('bash: sleep 6'), { timeout: 4000 })
        .toBe(true)
      await wait(1300)
      expect(states(s.events)).toEqual(['working'])
      expect(goalsSaid(s.events)).toEqual(['active'])
      await expect.poll(() => done(s.events), { timeout: 6000 }).toBe(true)
      expect(goalsSaid(s.events)).toEqual(['active', 'complete'])
      expect(quiet(s.events)).toEqual([])
    })

    it('Stop reaches a turn Vibe started: the cancel is sent, the goal reads paused, the turn interrupted', async () => {
      const s = await goalChat({ ACP_STAND_IN_GOAL_TOOL_MS: '3000' })
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect
        .poll(() => calls(s.events).includes('bash: sleep 6'), { timeout: 4000 })
        .toBe(true)
      // The prompt was answered long before: no turn of ours is in flight.
      expect(cancels(s.state)).toBe(0)
      s.adapter.write(s.handle, { type: 'interrupt' })
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      expect(cancels(s.state)).toBe(1)
      expect(goalsSaid(s.events)).toEqual(['active', 'paused'])
      expect(quiet(s.events)).toEqual([VIBE_GOAL_PAUSED_NOTICE])
      expect(s.events.filter((e) => e.type === 'turn_interrupted')).toHaveLength(1)
      // The call the stop cut short ended as failed, before the tab said done.
      const failed = at(s.events, (e) => e.type === 'tool_result' && e.error === true)
      expect(failed).toBeGreaterThan(-1)
      expect(failed).toBeLessThan(
        at(s.events, (e) => e.type === 'state_change' && e.state === 'done')
      )
      expect(states(s.events)).toEqual(['working', 'done'])
      // Paused: Vibe starts nothing more.
      await wait(600)
      expect(states(s.events)).toEqual(['working', 'done'])
      expect(textAt(s.events, 'Turn 3: ')).toBe(-1)
    })

    it('Stop during the prompt turn that set the goal pauses it too', async () => {
      const s = await goalChat()
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it, held open' })
      await expect.poll(() => goalsSaid(s.events), { timeout: 4000 }).toEqual(['active'])
      s.adapter.write(s.handle, { type: 'interrupt' })
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      expect(goalsSaid(s.events)).toEqual(['active', 'paused'])
      expect(quiet(s.events)).toEqual([VIBE_GOAL_PAUSED_NOTICE])
      expect(s.events.filter((e) => e.type === 'turn_interrupted')).toHaveLength(1)
      await wait(500)
      expect(states(s.events)).toEqual(['working', 'done'])
    })

    it('a stop between two turns, where Vibe has nothing to stop, waits for the turn Vibe then starts and stops that one', async () => {
      const s = await goalChat({
        ACP_STAND_IN_GOAL_GAP_MS: '700',
        ACP_STAND_IN_GOAL_TOOL_MS: '3000'
      })
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      // The prompt's turn is over once its text is closed; Vibe's next is 700 ms away.
      await expect
        .poll(() => textAt(s.events, 'Turn 1: the first step.'), { timeout: 4000 })
        .toBeGreaterThan(-1)
      await expect.poll(() => sent(s.state), { timeout: 2000 }).toBe(true)
      await wait(250)
      expect(textAt(s.events, 'Turn 2: ')).toBe(-1)
      s.adapter.write(s.handle, { type: 'interrupt' })
      // Nothing answered that stop: the tab is not said done, nor the goal paused.
      await wait(350)
      expect(cancels(s.state)).toBe(1)
      expect(states(s.events)).toEqual(['working'])
      expect(goalsSaid(s.events)).toEqual(['active'])
      // Vibe starts its turn all the same, and that one is stopped.
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      expect(textAt(s.events, 'Turn 2: ')).toBeGreaterThan(-1)
      expect(cancels(s.state)).toBe(2)
      expect(goalsSaid(s.events)).toEqual(['active', 'paused'])
      expect(quiet(s.events)).toEqual([VIBE_GOAL_PAUSED_NOTICE])
      expect(s.events.filter((e) => e.type === 'turn_interrupted')).toHaveLength(1)
      expect(states(s.events)).toEqual(['working', 'done'])
      // Paused for good: nothing more comes.
      await wait(1200)
      expect(states(s.events)).toEqual(['working', 'done'])
      expect(textAt(s.events, 'Turn 3: ')).toBe(-1)
    })

    it("a stop that nothing answers and no turn follows ends the tab's turn, the goal read stopped", async () => {
      const s = await goalChat({ ACP_STAND_IN_GOAL_GAP_MS: '400' })
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it, then stall' })
      // Vibe's one turn is over; it starts no other, and says nothing of it.
      await expect
        .poll(() => textAt(s.events, 'one step done, the goal stays active.'), { timeout: 4000 })
        .toBeGreaterThan(-1)
      await wait(150)
      s.adapter.write(s.handle, { type: 'interrupt' })
      await wait(500)
      expect(states(s.events)).toEqual(['working'])
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      expect(cancels(s.state)).toBe(1)
      expect(goalsSaid(s.events)).toEqual(['active', 'stopped'])
      // The person stopped it: no line says Vibe went quiet for no reason.
      expect(quiet(s.events)).toEqual([])
      expect(s.events.filter((e) => e.type === 'turn_interrupted')).toHaveLength(1)
    })

    it('a stop still stands for a turn Vibe starts long after it: stopped as it starts, the goal then paused', async () => {
      const s = await vibe(
        {},
        {
          agent: { ...goals, goals: { ...goals.goals!, stopWaitMs: 300 } },
          env: { ACP_STAND_IN_GOAL_GAP_MS: '1500', ACP_STAND_IN_GOAL_TOOL_MS: '3000' }
        }
      )
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect
        .poll(() => textAt(s.events, 'Turn 1: the first step.'), { timeout: 4000 })
        .toBeGreaterThan(-1)
      await wait(200)
      s.adapter.write(s.handle, { type: 'interrupt' })
      // The wait for a turn to stop ran out before Vibe started one.
      await expect.poll(() => done(s.events), { timeout: 2000 }).toBe(true)
      expect(goalsSaid(s.events)).toEqual(['active', 'stopped'])
      expect(textAt(s.events, 'Turn 2: ')).toBe(-1)
      // Vibe starts it later: working again, stopped at its first frame.
      await expect
        .poll(() => states(s.events), { timeout: 5000 })
        .toEqual(['working', 'done', 'working', 'done'])
      expect(cancels(s.state)).toBe(2)
      expect(goalsSaid(s.events)).toEqual(['active', 'stopped', 'paused'])
      expect(quiet(s.events)).toEqual([VIBE_GOAL_PAUSED_NOTICE])
      expect(s.events.filter((e) => e.type === 'turn_interrupted')).toHaveLength(2)
      await wait(1000)
      expect(textAt(s.events, 'Turn 3: ')).toBe(-1)
    })

    it('a message written after a stop lifts it: Vibe goes on with the goal after its answer', async () => {
      const s = await vibe(
        {},
        {
          agent: { ...goals, goals: { ...goals.goals!, stopWaitMs: 300, goalQuietMs: 3000 } },
          env: { ACP_STAND_IN_GOAL_GAP_MS: '1200' }
        }
      )
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect
        .poll(() => textAt(s.events, 'Turn 1: the first step.'), { timeout: 4000 })
        .toBeGreaterThan(-1)
      await wait(200)
      // A stop in the gap, which nothing answers; then the person writes again.
      s.adapter.write(s.handle, { type: 'interrupt' })
      await expect.poll(() => done(s.events), { timeout: 2000 }).toBe(true)
      s.adapter.write(s.handle, { type: 'user_message', text: 'go on' })
      await expect.poll(() => goalsSaid(s.events).at(-1), { timeout: 8000 }).toBe('complete')
      await expect.poll(() => lastState(s.events), { timeout: 4000 }).toBe('done')
      expect(cancels(s.state)).toBe(1)
      expect(goalsSaid(s.events)).toEqual(['active', 'stopped', 'active', 'complete'])
    })

    it('a message written just after a stop Vibe answered: the goal is said paused, and the tab is done at the answer', async () => {
      const s = await vibe(
        {},
        {
          agent: { ...goals, goals: { ...goals.goals!, settleMs: 1500 } },
          env: { ACP_STAND_IN_GOAL_TOOL_MS: '3000' }
        }
      )
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect
        .poll(() => calls(s.events).includes('bash: sleep 6'), { timeout: 4000 })
        .toBe(true)
      s.adapter.write(s.handle, { type: 'interrupt' })
      // Vibe's last frames are in (its call failed); the stop has not settled yet.
      await expect
        .poll(() => s.events.some((e) => e.type === 'tool_result' && e.error === true), {
          timeout: 2000
        })
        .toBe(true)
      expect(states(s.events)).toEqual(['working'])
      const from = s.events.length
      s.adapter.write(s.handle, { type: 'user_message', text: 'hello there' })
      await expect.poll(() => done(s.events, from), { timeout: 4000 }).toBe(true)
      expect(goalsSaid(s.events)).toEqual(['active', 'paused'])
      expect(quiet(s.events)).toEqual([VIBE_GOAL_PAUSED_NOTICE])
      // Done at the answer: no minute of working on a goal Vibe had paused.
      await wait(1200)
      expect(lastState(s.events)).toBe('done')
      expect(goalsSaid(s.events)).toEqual(['active', 'paused'])
    })

    it('Vibe going quiet on a goal it never ended: the goal reads stopped, with why, and the tab is done', async () => {
      const s = await goalChat()
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it, then stall' })
      await expect
        .poll(() => textAt(s.events, 'one step done, the goal stays active.'), { timeout: 4000 })
        .toBeGreaterThan(-1)
      // Quiet, and the goal active: not over before the long wait has passed.
      await wait(450)
      expect(states(s.events)).toEqual(['working'])
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      expect(goalsSaid(s.events)).toEqual(['active', 'stopped'])
      expect(quiet(s.events)).toEqual([VIBE_GOAL_STOPPED_NOTICE])
      expect(s.events.some((e) => e.type === 'turn_interrupted')).toBe(false)
      expect(cancels(s.state)).toBe(0)
    })

    it('a turn that waits on an approval is not over, however long, and works again once answered', async () => {
      const s = await goalChat()
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it, ask first' })
      await expect
        .poll(() => s.events.some((e) => e.type === 'permission_request'), { timeout: 4000 })
        .toBe(true)
      expect(lastState(s.events)).toBe('blocked')
      await wait(1300)
      expect(lastState(s.events)).toBe('blocked')
      expect(goalsSaid(s.events)).toEqual(['active'])
      const card = s.events.find((e) => e.type === 'permission_request') as { id: string }
      s.adapter.write(s.handle, {
        type: 'permission_response',
        id: card.id,
        optionId: 'allow_once'
      })
      await expect.poll(() => lastState(s.events), { timeout: 2000 }).toBe('working')
      await expect.poll(() => done(s.events), { timeout: 6000 }).toBe(true)
      expect(goalsSaid(s.events)).toEqual(['active', 'complete'])
      expect(states(s.events)).toEqual(['working', 'blocked', 'working', 'done'])
    })

    it("a message written while Vibe works on the goal is drawn at once, sent at once, and answered after Vibe's turn", async () => {
      const s = await goalChat({ ACP_STAND_IN_GOAL_TOOL_MS: '500' })
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect
        .poll(() => calls(s.events).includes('bash: sleep 6'), { timeout: 4000 })
        .toBe(true)
      s.adapter.write(s.handle, { type: 'user_message', text: 'hello there' })
      const drawn = at(s.events, (e) => e.type === 'user_message' && e.text === 'hello there')
      expect(drawn).toBeGreaterThan(-1)
      expect(s.events.some((e) => e.type === 'waiting_messages')).toBe(false)
      // Right under it, the chat says that what follows is not its answer yet.
      expect(s.events[drawn + 1]).toEqual({
        type: 'error',
        message: VIBE_GOAL_BUSY_NOTICE,
        fatal: false,
        quiet: true
      })
      expect(quiet(s.events)).toEqual([VIBE_GOAL_BUSY_NOTICE])
      await expect
        .poll(() => frames(s.state).filter((f) => f.method === 'session/prompt').length, {
          timeout: 2000
        })
        .toBe(2)
      await expect.poll(() => goalsSaid(s.events).at(-1), { timeout: 8000 }).toBe('complete')
      await expect.poll(() => lastState(s.events), { timeout: 4000 }).toBe('done')
      // Vibe finished its own turn, then answered, then went on with the goal.
      const answered = textAt(s.events, 'You said: ')
      expect(answered).toBeGreaterThan(textAt(s.events, 'one step done, the goal stays active.'))
      expect(textAt(s.events, ' Goal complete.')).toBeGreaterThan(answered)
      // Never done before the goal was: the answer's end left the tab working.
      expect(states(s.events).filter((state) => state === 'done')).toHaveLength(1)
      expect(cancels(s.state)).toBe(0)
    })

    it('a second goal Vibe refuses changes nothing of the one shown', async () => {
      const s = await goalChat({ ACP_STAND_IN_GOAL_TOOL_MS: '3000' })
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect
        .poll(() => calls(s.events).includes('bash: sleep 6'), { timeout: 4000 })
        .toBe(true)
      s.adapter.write(s.handle, { type: 'interrupt' })
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      await turn(s, '/goal another one')
      expect(s.events.filter((e) => e.type === 'goal').at(-1)).toEqual({
        type: 'goal',
        goal: { objective: 'ship it', status: 'paused' }
      })
      // And what Vibe itself says of it, read with its tool, agrees.
      await turn(s, 'goal status')
      expect(goalsSaid(s.events)).toEqual(['active', 'paused'])
    })

    it('a conversation loaded back says the goal it ended on', async () => {
      const state = tmp()
      const first = await goalChat({}, {}, state)
      first.adapter.write(first.handle, { type: 'user_message', text: '/goal ship it in one turn' })
      await expect.poll(() => done(first.events), { timeout: 4000 }).toBe(true)
      const id = conversationOf(first)
      await first.adapter.kill(first.handle)
      const again = await goalChat({}, { resume: id }, state)
      expect(again.events.filter((e) => e.type === 'goal')).toEqual([
        { type: 'goal', goal: { objective: 'ship it in one turn', status: 'complete' } }
      ])
      await wait(400)
      expect(states(again.events)).toEqual([])
    })

    it('a conversation closed with its goal active comes back with it paused, and the turn Vibe carries on leaves it so', async () => {
      const state = tmp()
      const first = await goalChat({ ACP_STAND_IN_GOAL_TOOL_MS: '3000' }, {}, state)
      first.adapter.write(first.handle, { type: 'user_message', text: '/goal ship it' })
      await expect
        .poll(() => calls(first.events).includes('bash: sleep 6'), { timeout: 4000 })
        .toBe(true)
      const id = conversationOf(first)
      // The process gone with no word to it (a crash, a quit): a tab that is
      // closed stops the turn first, which pauses the goal as any stop does.
      process.kill(first.pid, 'SIGKILL')
      await expect.poll(() => first.exits.length, { timeout: 4000 }).toBe(1)
      const again = await goalChat({ ACP_STAND_IN_GOAL_RESUME: '1' }, { resume: id }, state)
      expect(again.events.filter((e) => e.type === 'goal')).toEqual([
        { type: 'goal', goal: { objective: 'ship it', status: 'paused' } }
      ])
      // The turn the close cut short, carried on by Vibe itself.
      await expect.poll(() => states(again.events), { timeout: 3000 }).toEqual(['working', 'done'])
      expect(said(again.events, 'Resuming after the restart.')).toBe(true)
      expect(goalsSaid(again.events)).toEqual(['paused'])
      expect(quiet(again.events)).toEqual([])
    })

    it('a message written in the quiet between two turns has no such line: Vibe is on no turn then', async () => {
      // After the prompt's turn, and after a turn Vibe started: both quiets.
      const s = await vibe(
        {},
        {
          agent: { ...goals, goals: { ...goals.goals!, goalQuietMs: 8000 } },
          env: { ACP_STAND_IN_GOAL_GAP_MS: '2600' }
        }
      )
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect
        .poll(() => textAt(s.events, 'Turn 1: the first step.'), { timeout: 4000 })
        .toBeGreaterThan(-1)
      await wait(1300)
      expect(textAt(s.events, 'Turn 2: ')).toBe(-1)
      s.adapter.write(s.handle, { type: 'user_message', text: 'hello there' })
      await expect
        .poll(() => textAt(s.events, 'one step done, the goal stays active.'), { timeout: 8000 })
        .toBeGreaterThan(-1)
      expect(quiet(s.events)).toEqual([])
      // The text of that turn is still open, and nothing more has come for over a second.
      await wait(1300)
      expect(textAt(s.events, 'Turn 3: ')).toBe(-1)
      s.adapter.write(s.handle, { type: 'user_message', text: 'hello again' })
      await expect.poll(() => goalsSaid(s.events).at(-1), { timeout: 12000 }).toBe('complete')
      expect(quiet(s.events)).toEqual([])
    }, 20_000)

    it('Stop pressed twice on the same turn is one stop: paused once, said once', async () => {
      const s = await vibe(
        {},
        {
          agent: { ...goals, goals: { ...goals.goals!, settleMs: 700 } },
          env: { ACP_STAND_IN_GOAL_TOOL_MS: '3000' }
        }
      )
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect
        .poll(() => calls(s.events).includes('bash: sleep 6'), { timeout: 4000 })
        .toBe(true)
      s.adapter.write(s.handle, { type: 'interrupt' })
      // Vibe answered the first stop (its call failed); the second comes before it has settled.
      await expect
        .poll(() => s.events.some((e) => e.type === 'tool_result' && e.error === true), {
          timeout: 2000
        })
        .toBe(true)
      s.adapter.write(s.handle, { type: 'interrupt' })
      // Settled on the first stop's answer, not after a new wait for a turn to stop.
      await expect.poll(() => done(s.events), { timeout: 1300 }).toBe(true)
      expect(cancels(s.state)).toBe(2)
      expect(goalsSaid(s.events)).toEqual(['active', 'paused'])
      expect(quiet(s.events)).toEqual([VIBE_GOAL_PAUSED_NOTICE])
      expect(s.events.filter((e) => e.type === 'turn_interrupted')).toHaveLength(1)
    })

    it("a message written before any work of Vibe's own has no such line under it", async () => {
      const s = await goalChat()
      await turn(s, 'hello')
      expect(quiet(s.events)).toEqual([])
    })

    it("a stop while a message waits behind Vibe's own turn stops both: the message is never answered, the goal paused", async () => {
      const s = await goalChat({ ACP_STAND_IN_GOAL_TOOL_MS: '3000' })
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect
        .poll(() => calls(s.events).includes('bash: sleep 6'), { timeout: 4000 })
        .toBe(true)
      s.adapter.write(s.handle, { type: 'user_message', text: 'hello there' })
      await expect
        .poll(() => frames(s.state).filter((f) => f.method === 'session/prompt').length, {
          timeout: 2000
        })
        .toBe(2)
      const from = s.events.length
      s.adapter.write(s.handle, { type: 'interrupt' })
      await expect.poll(() => done(s.events, from), { timeout: 4000 }).toBe(true)
      expect(cancels(s.state)).toBe(1)
      expect(textAt(s.events, 'You said: ')).toBe(-1)
      expect(goalsSaid(s.events)).toEqual(['active', 'paused'])
      expect(s.events.filter((e) => e.type === 'turn_interrupted')).toHaveLength(1)
      await wait(600)
      expect(lastState(s.events)).toBe('done')
      expect(textAt(s.events, 'Turn 3: ')).toBe(-1)
    })

    it('a message that waits behind the prompt that sets the goal has its own turn first: done between the two, then Vibe goes on', async () => {
      const s = await goalChat({ ACP_STAND_IN_DELAY_MS: '300' })
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      s.adapter.write(s.handle, { type: 'user_message', text: 'hello there' })
      await expect.poll(() => goalsSaid(s.events).at(-1), { timeout: 8000 }).toBe('complete')
      await expect.poll(() => lastState(s.events), { timeout: 4000 }).toBe('done')
      // The goal's prompt ended with a message waiting: its turn is said
      // done, the message's turn starts, and only then the tab follows Vibe.
      expect(states(s.events)).toEqual(['working', 'done', 'working', 'done'])
      expect(textAt(s.events, 'You said: ')).toBeGreaterThan(
        textAt(s.events, 'Turn 1: the first step.')
      )
      expect(textAt(s.events, 'Turn 2: ')).toBeGreaterThan(textAt(s.events, 'You said: '))
    })

    it('an approval for a call no frame showed holds the turn all the same', async () => {
      // Vibe asks for a sub-agent's call without ever streaming the call:
      // nothing is open but the question.
      const s = await goalChat()
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it, ask unseen' })
      await expect
        .poll(() => s.events.some((e) => e.type === 'permission_request'), { timeout: 4000 })
        .toBe(true)
      expect(calls(s.events)).toEqual(['Setting goal: ship it, ask unseen'])
      await wait(1300)
      expect(lastState(s.events)).toBe('blocked')
      expect(goalsSaid(s.events)).toEqual(['active'])
      expect(quiet(s.events)).toEqual([])
      const card = s.events.find((e) => e.type === 'permission_request') as { id: string }
      s.adapter.write(s.handle, {
        type: 'permission_response',
        id: card.id,
        optionId: 'allow_once'
      })
      await expect.poll(() => done(s.events), { timeout: 6000 }).toBe(true)
      expect(goalsSaid(s.events)).toEqual(['active', 'complete'])
    })

    it('a goal that was met stays shown when Vibe, asked, reads none', async () => {
      const s = await goalChat()
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it in one turn' })
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      await turn(s, 'goal status')
      // Vibe read no goal: the result is in the conversation, the chip unchanged.
      expect(
        s.events.some((e) => e.type === 'tool_result' && JSON.stringify(e.output).includes('null'))
      ).toBe(true)
      expect(s.events.filter((e) => e.type === 'goal')).toEqual([
        { type: 'goal', goal: { objective: 'ship it in one turn', status: 'active' } },
        { type: 'goal', goal: { objective: 'ship it in one turn', status: 'complete' } }
      ])
    })

    it('a goal that was met and then read as none comes back met in a conversation loaded back', async () => {
      const state = tmp()
      const first = await goalChat({}, {}, state)
      first.adapter.write(first.handle, { type: 'user_message', text: '/goal ship it in one turn' })
      await expect.poll(() => done(first.events), { timeout: 4000 }).toBe(true)
      await turn(first, 'goal status')
      const id = conversationOf(first)
      await first.adapter.kill(first.handle)
      const again = await goalChat({}, { resume: id }, state)
      expect(again.events.filter((e) => e.type === 'goal')).toEqual([
        { type: 'goal', goal: { objective: 'ship it in one turn', status: 'complete' } }
      ])
    })

    it("a goal cleared in Vibe's own terminal is shown no more once Vibe reads none", async () => {
      const s = await goalChat({ ACP_STAND_IN_GOAL_TOOL_MS: '3000' })
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect
        .poll(() => calls(s.events).includes('bash: sleep 6'), { timeout: 4000 })
        .toBe(true)
      s.adapter.write(s.handle, { type: 'interrupt' })
      await expect.poll(() => done(s.events), { timeout: 4000 }).toBe(true)
      await turn(s, 'goal cleared')
      expect(s.events.filter((e) => e.type === 'goal').at(-1)).toEqual({ type: 'goal', goal: null })
      expect(goalsSaid(s.events)).toEqual(['active', 'paused', null])
    })

    it('Vibe dying during a turn it started is said, the chat ended and the goal shown paused', async () => {
      const s = await goalChat({ ACP_STAND_IN_GOAL_TOOL_MS: '3000' })
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect
        .poll(() => calls(s.events).includes('bash: sleep 6'), { timeout: 4000 })
        .toBe(true)
      process.kill(s.pid, 'SIGKILL')
      await expect.poll(() => s.exits.length, { timeout: 4000 }).toBe(1)
      expect(
        errors(s.events).some((m) => /^Vibe stopped during the turn \(exit code /.test(m))
      ).toBe(true)
      expect(goalsSaid(s.events)).toEqual(['active', 'paused'])
      expect(lastState(s.events)).toBe('ended')
    })

    it("closing the tab stops the turn Vibe had started, as it stops a prompt's", async () => {
      const s = await goalChat({ ACP_STAND_IN_GOAL_TOOL_MS: '3000' })
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect
        .poll(() => calls(s.events).includes('bash: sleep 6'), { timeout: 4000 })
        .toBe(true)
      await s.adapter.kill(s.handle)
      expect(cancels(s.state)).toBe(1)
    })

    it("an agent that names no goals keeps every frame outside a prompt out of the tab's state", async () => {
      // The same run on the adapter as it was: the tab done at the prompt's
      // end, and nothing after it. What the goal handling must not change
      // for an agent that has none (OpenCode, Antigravity).
      const s = await vibe()
      s.adapter.write(s.handle, { type: 'user_message', text: '/goal ship it' })
      await expect
        .poll(() => textAt(s.events, ' Goal complete.'), { timeout: 6000 })
        .toBeGreaterThan(-1)
      expect(states(s.events)).toEqual(['working', 'done'])
      expect(s.events.some((e) => e.type === 'goal')).toBe(false)
    })
  })
})

describe('usage_update, as the context meter reads it', () => {
  /** An agent that opens one session and then says four figures. */
  const AGENT = `
const send = (f) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...f }) + '\\n')
const usage = (u) => send({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'usage_update', ...u } } })
let pending = ''
process.stdin.on('data', (chunk) => {
  pending += chunk
  let end
  while ((end = pending.indexOf('\\n')) !== -1) {
    const f = JSON.parse(pending.slice(0, end))
    pending = pending.slice(end + 1)
    if (f.method === 'initialize') send({ id: f.id, result: { protocolVersion: 1, agentCapabilities: {} } })
    else if (f.method === 'session/new') {
      send({ id: f.id, result: { sessionId: 's1' } })
      setTimeout(() => {
        usage({ used: 10, size: 0 })
        usage({ used: 20 })
        usage({ used: '30', size: 100 })
        usage({ used: 40, size: 100 })
      }, 50)
    } else if (f.id !== undefined) send({ id: f.id, result: {} })
  }
})
process.stdin.on('end', () => process.exit(0))
`

  it('gives the window its size, none for a size of 0 or none, and nothing for a figure that is no number', async () => {
    const adapter = new AcpAdapter({ id: 'vibe-chat', provider: 'vibe', label: 'Vibe' })
    const id = `acp-${++sequence}`
    adapter.configure(id, { command: [process.execPath, '-e', AGENT], env: { ...process.env } })
    const handle = await adapter.spawn({
      id,
      provider: 'vibe',
      transport: 'events',
      cwd: tmp(),
      windowKey: 'w',
      state: 'idle',
      createdAt: 0,
      adapterId: 'vibe-chat',
      title: 'Vibe',
      options: {}
    })
    live.push({ adapter, handle })
    const events: SessionEvent[] = []
    adapter.on(handle, 'stream', (stream) => {
      if (stream.kind === 'event') events.push(stream.event)
    })
    adapter.ready(handle)
    const usage = (): unknown[] => events.filter((e) => e.type === 'context_usage')
    await expect.poll(() => usage().length).toBe(3)
    expect(usage()).toEqual([
      { type: 'context_usage', used: 10, window: null },
      { type: 'context_usage', used: 20, window: null },
      { type: 'context_usage', used: 40, window: 100 }
    ])
  })
})

describe('withThrowawaySession: a session opened to be asked, never run', () => {
  /** The stand-in, started through a shell that writes its pid first. */
  const launch = (
    env: Record<string, string> = {}
  ): { launch: AcpLaunch; state: string; pid: () => number } => {
    const state = tmp()
    const pidFile = join(state, 'pid')
    return {
      state,
      launch: {
        command: [
          '/bin/sh',
          '-c',
          `echo $$ > '${pidFile}'; exec '${process.execPath}' '${STAND_IN}' acp`
        ],
        env: { ...process.env, ACP_STAND_IN_STATE: state, ACP_STAND_IN_VIBE: '1', ...env }
      },
      pid: () => Number(readFileSync(pidFile, 'utf8').trim())
    }
  }

  it('hands the opened session to the read, sends no prompt, and stops the agent once it answered', async () => {
    const s = launch()
    const answer = await withThrowawaySession(s.launch, tmp(), async (session) => {
      expect(acpModelOptions(session.opened.configOptions).map((m) => m.id)).toEqual([
        'stand-in-large',
        'stand-in-small'
      ])
      return session.request('_account/read', { sessionId: session.sessionId })
    })
    expect(answer).toMatchObject({ status: 'ready' })
    const sent = frames(s.state).map((f) => f.method)
    expect(sent).toEqual(['initialize', 'session/new', '_account/read'])
    expect(frames(s.state)[1].params?.mcpServers).toEqual([])
    expect(alive(s.pid())).toBe(false)
  })

  it('stops the agent when the read throws, and rejects with its error', async () => {
    const s = launch()
    await expect(
      withThrowawaySession(s.launch, tmp(), async () => {
        throw new Error('read failed')
      })
    ).rejects.toThrow('read failed')
    expect(alive(s.pid())).toBe(false)
    expect(frames(s.state).some((f) => f.method === 'session/prompt')).toBe(false)
  })

  it("rejects with the agent's own code when it refuses session/new, and stops it", async () => {
    for (const [refuse, code] of [
      ['auth', -32000],
      ['config', -31002]
    ] as const) {
      const s = launch({ ACP_STAND_IN_REFUSE: refuse })
      const read = vi.fn(async () => 'read')
      const error = await withThrowawaySession(s.launch, tmp(), read).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(AcpRpcError)
      expect((error as AcpRpcError).code).toBe(code)
      expect(read).not.toHaveBeenCalled()
      expect(alive(s.pid())).toBe(false)
    }
  })

  it('rejects at its time limit, and stops the agent', async () => {
    const s = launch({ ACP_STAND_IN_SLOW_NEW: '5000' })
    const started = Date.now()
    await expect(withThrowawaySession(s.launch, tmp(), async () => 'read', 300)).rejects.toThrow(
      'The agent did not answer in time'
    )
    expect(Date.now() - started).toBeLessThan(4000)
    expect(alive(s.pid())).toBe(false)
  })
})

describe('permissionCall: the call an approval card reads', () => {
  const shown = { name: 'Write notes.md', json: '{"path":"notes.md"}', kind: 'edit' }

  it("takes the request's own title, kind and input over the call shown", () => {
    expect(
      permissionCall(
        { toolCallId: 'c1', title: 'Run tests', kind: 'execute', rawInput: { command: 'npm t' } },
        shown
      )
    ).toEqual({ title: 'Run tests', kind: 'execute', input: { command: 'npm t' } })
  })

  it('fills what the request leaves out from the call shown before it', () => {
    expect(permissionCall({ toolCallId: 'c1' }, shown)).toEqual({
      title: 'Write notes.md',
      kind: 'edit',
      input: { path: 'notes.md' }
    })
    expect(permissionCall({ toolCallId: 'c1', title: 'Edit it' }, shown)).toEqual({
      title: 'Edit it',
      kind: 'edit',
      input: { path: 'notes.md' }
    })
  })

  it('gives no input for a call shown with none', () => {
    expect(
      permissionCall({ toolCallId: 'c1' }, { name: 'Read', json: '{}', kind: 'read' })
    ).toEqual({ title: 'Read', kind: 'read' })
  })

  it('reads an empty title and kind when nothing was shown and the request says nothing', () => {
    expect(permissionCall({ toolCallId: 'c1' }, undefined)).toEqual({ title: '', kind: '' })
  })
})
