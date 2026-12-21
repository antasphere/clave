import { describe, expect, it } from 'vitest'
import { Either, Schema } from 'effect'
import { z } from 'zod'
import {
  ClientMessageIdSchema as ZodClientMessageId,
  SessionControlSchema as ZodSessionControl,
  SessionSchema as ZodSession,
  SessionEventSchema as ZodSessionEvent,
  SessionInputSchema as ZodSessionInput,
  flattenAnswers,
  userMessageEvent
} from '../../../src/shared/session-model'
import {
  Attachments,
  ChangeSessionWork,
  ClientMessageId,
  RestartSession,
  RestartRequestId,
  GetSessionHistory,
  GetSessionWriteStatus,
  HandOverSession,
  HandoverPlan,
  PreviewHandOver,
  Session,
  SessionControl,
  SessionEvent,
  SessionInfo,
  SessionRecord,
  SessionInput,
  SessionStream,
  SessionWireInput,
  SessionWrite,
  SpawnOptions
} from './sessions'
import { CapabilityUnavailable } from './errors'
import { ServerEvent } from './events'
import { handoverPlan, handoverPreview } from './handover-rules'
import type { WorkAssignment } from './work-rules'

/** A whole valid work assignment (PRDCT-4123), as a record keeps it. */
const work = {
  unit: 'stable-wave/lane-a',
  kind: 'lane',
  label: 'Stable wave lanes',
  wave: 'stable-wave',
  waveLabel: 'Stable waves',
  role: 'lead',
  task: 'the plumbing',
  standing: 'current',
  joinedAt: 1,
  since: 2,
  from: '6f1c2c8e-1b9a-4d6e-9b1a-2f3c4d5e6f70'
}

const decode = <A, I>(schema: Schema.Schema<A, I>, input: unknown): Either.Either<A, string> =>
  Either.mapLeft(Schema.decodeUnknownEither(schema)(input), (e) => e.message)

const session = {
  id: 's1',
  provider: 'claude',
  transport: 'events',
  cwd: '/work',
  windowKey: 'w1',
  state: 'idle',
  createdAt: 1,
  adapterId: 'claude-chat',
  title: 'A tab'
}

/** Every zod example the renderer accepts, this contract accepts too, and the
 *  other way round: the two copies of the model are one wire. */
const inputs: unknown[] = [
  { type: 'user_message', text: 'hello' },
  { type: 'permission_draft', id: 'clave:f', answers: { login: 'luca-b', projects: ['reb'] } },
  {
    type: 'user_message',
    text: 'see',
    attachments: [
      {
        id: 'a',
        path: '/tmp/x.png',
        name: 'x.png',
        mimeType: 'image/png',
        size: 3,
        delivery: 'image'
      }
    ]
  },
  {
    type: 'user_message',
    text: 'list [Folder #1]',
    attachments: [
      {
        id: 'f',
        label: 'Folder #1',
        path: '/work/src',
        name: 'src',
        mimeType: 'inode/directory',
        size: 0,
        entries: 12,
        delivery: 'folder'
      }
    ]
  },
  {
    type: 'user_message',
    text: 'finish when [Session #1] is done',
    attachments: [
      {
        id: 'b',
        label: 'Session #1',
        delivery: 'session',
        sessionId: 'sess-1',
        name: 'Lane A',
        agent: 'Claude Code',
        cwd: '/work/a'
      }
    ]
  },
  {
    type: 'user_message',
    text: 'check every tab of [Group #1]',
    attachments: [
      {
        id: 'g',
        label: 'Group #1',
        delivery: 'group',
        groupId: 'group-1732460000000-3',
        name: 'Release',
        sessions: [{ sessionId: 'sess-1', name: 'Lane A', agent: 'Claude Code' }]
      }
    ]
  },
  { type: 'user_message', text: 'once', clientMessageId: 'phone-7f3a9c2e' },
  { type: 'permission_response', id: 'p1', optionId: 'allow-once' },
  { type: 'permission_response', id: 'p1', optionId: 'answer', answers: { q: 'yes' } },
  { type: 'user_message', text: '[The form "Four things" was approved]', form: 'clave:1' },
  { type: 'interrupt' },
  { type: 'set_model', model: null },
  { type: 'set_model', model: 'opus' },
  { type: 'set_effort', effort: 'xhigh' },
  { type: 'set_permission_mode', mode: 'plan' },
  { type: 'stop_task', taskId: 't1' },
  { type: 'withdraw_message', id: 'waiting-2' }
]
const rejectedInputs: unknown[] = [
  { type: 'user_message', text: 'x', clientMessageId: 'short' },
  { type: 'user_message', text: 'x', clientMessageId: 'x'.repeat(65) },
  { type: 'user_message', text: 'x', clientMessageId: 'has a space' },
  { type: 'set_effort', effort: '--dangerously' },
  { type: 'stop_task', taskId: '' },
  { type: 'withdraw_message', id: '' },
  { type: 'permission_draft', id: 'clave:f', answers: { login: 7 } },
  { type: 'user_message' },
  { type: 'nope' }
]
const events: unknown[] = [
  // PRDCT-5397: the calls the turn waits on, told at a subscribe.
  {
    type: 'open_calls',
    now: 5,
    calls: [
      {
        id: 'call-1',
        name: 'Agent',
        input: { subagent_type: 'Explore', description: 'Read the tests' },
        startedAt: 1,
        lastActiveAt: 2,
        toolCount: 3,
        contextUsed: null,
        model: null
      }
    ]
  },
  { type: 'open_calls', now: 5, calls: [] },
  { type: 'user_message', text: 'once', clientMessageId: 'phone-7f3a9c2e' },
  { type: 'assistant_text', delta: 'hi', final: false },
  { type: 'tool_call', id: 't', name: 'Read', input: { path: 'x' }, parent: 'p' },
  { type: 'tool_result', id: 't', output: 'ok', error: false },
  {
    type: 'permission_request',
    id: 'p',
    description: 'Run it?',
    options: [{ id: 'allow-once', label: 'Allow once' }],
    questions: [{ question: 'Which?', options: [{ label: 'A' }], multiSelect: true }]
  },
  { type: 'state_change', state: 'working' },
  { type: 'session_meta', model: 'opus', providerSessionId: null },
  { type: 'effort', effort: null },
  { type: 'error', message: 'boom', fatal: false },
  { type: 'error', message: 'A message from Lane B was not sent.', fatal: false, quiet: true },
  { type: 'turn_interrupted' },
  { type: 'permission_withdrawn', id: 'p' },
  { type: 'permission_updated', id: 'p', answers: { login: 'luca-a', projects: ['reb'] } },
  { type: 'permission_updated', id: 'p', answers: { login: 'luca-a' }, sent: true },
  { type: 'permission_updated', id: 'p', answers: { login: 'luca-b' }, typed: true },
  { type: 'permission_explained', id: 'p', level: 'reads' },
  { type: 'permission_explained', id: 'p', sentence: 'Runs the tests.', asked: 'yes' },
  {
    type: 'permission_explained',
    id: 'p',
    level: 'irreversible',
    sentence: 'Deletes the build folder.',
    asked: 'no'
  },
  { type: 'permission_explained', id: 'p', level: 'outside', failed: 'timeout' },
  { type: 'context_usage', used: 10, window: 200, parent: 'p' },
  { type: 'goal', goal: { objective: 'Every test passes', status: 'active' } },
  { type: 'goal', goal: null },
  { type: 'subagent_model', parent: 'p', model: 'sonnet' },
  { type: 'permission_mode', mode: 'default', modes: [{ id: 'default', label: 'Default' }] },
  {
    type: 'background_tasks',
    tasks: [{ id: 'b', kind: 'shell', description: 'build', startedAt: 1 }]
  },
  { type: 'provider_event', provider: 'claude', payload: { any: 1 } },
  {
    type: 'waiting_messages',
    messages: [{ id: 'waiting-1', text: 'and the tests too' }],
    takes: 'turn'
  },
  {
    type: 'waiting_messages',
    messages: [],
    takes: 'step',
    returned: { why: 'refused', messages: [{ id: 'waiting-3', text: '/not-a-steer' }] }
  },
  {
    type: 'waiting_messages',
    messages: [],
    takes: 'step',
    returned: {
      why: 'stopped',
      messages: [
        {
          id: 'waiting-2',
          text: 'look',
          attachments: [
            {
              id: 'a',
              path: '/tmp/x.md',
              name: 'x.md',
              mimeType: 'text/markdown',
              size: 3,
              delivery: 'reference'
            }
          ]
        }
      ]
    }
  }
]

describe('the ported session model agrees with the zod one', () => {
  it('accepts the same session record', () => {
    expect(ZodSession.safeParse(session).success).toBe(true)
    expect(Either.isRight(decode(Session, session))).toBe(true)
    expect(Either.isRight(decode(Session, { ...session, id: '' }))).toBe(false)
    expect(ZodSession.safeParse({ ...session, id: '' }).success).toBe(false)
  })
  // PRDCT-5397: a field one copy does not name is dropped there in silence,
  // the zod one at every `SessionSchema.parse` of the manager.
  it('both keep every field of the calls a turn waits on', () => {
    const told = events.find(
      (event) => (event as { type: string; calls?: unknown[] }).type === 'open_calls'
    )
    expect(ZodSessionEvent.parse(told)).toEqual(told)
    expect(decode(SessionEvent, told)).toEqual(Either.right(told))
  })
  // PRDCT-6853: the goal a session works on by itself, whole in both copies,
  // and a status neither knows refused by both.
  it('both keep a goal, and refuse a status they do not know', () => {
    for (const status of ['active', 'paused', 'blocked', 'complete', 'limited', 'stopped']) {
      const told = { type: 'goal', goal: { objective: 'Every test passes', status } }
      expect(ZodSessionEvent.parse(told)).toEqual(told)
      expect(decode(SessionEvent, told)).toEqual(Either.right(told))
    }
    const none = { type: 'goal', goal: null }
    expect(ZodSessionEvent.parse(none)).toEqual(none)
    expect(decode(SessionEvent, none)).toEqual(Either.right(none))
    const unknown = { type: 'goal', goal: { objective: 'x', status: 'budget_limited' } }
    expect(ZodSessionEvent.safeParse(unknown).success).toBe(false)
    expect(Either.isRight(decode(SessionEvent, unknown))).toBe(false)
  })
  it('both keep when a turn last ended', () => {
    const ended = { ...session, turnEndedAt: 1_764_400_000_000 }
    expect(ZodSession.parse(ended).turnEndedAt).toBe(1_764_400_000_000)
    expect(decode(Session, ended)).toEqual(Either.right(ended))
  })
  it.each(inputs.map((input) => [JSON.stringify(input), input]))('accepts input %s', (_, input) => {
    expect(ZodSessionInput.safeParse(input).success).toBe(true)
    expect(decode(SessionInput, input)).toEqual(Either.right(input))
  })
  it.each(rejectedInputs.map((input) => [JSON.stringify(input), input]))(
    'rejects input %s on both sides',
    (_, input) => {
      expect(ZodSessionInput.safeParse(input).success).toBe(false)
      expect(Either.isLeft(decode(SessionInput, input))).toBe(true)
    }
  )
  it.each(events.map((event) => [JSON.stringify(event), event]))('accepts event %s', (_, event) => {
    expect(ZodSessionEvent.safeParse(event).success).toBe(true)
    expect(decode(SessionEvent, event)).toEqual(Either.right(event))
  })
  it('covers every event type the zod union names, and no other', () => {
    const zodTypes = ZodSessionEvent.options.map(
      (o) => (o.shape.type as z.ZodLiteral<string>).value
    )
    const ours = SessionEvent.members.map(
      (m) => (m.fields.type as Schema.Literal<[string]>).literals[0]
    )
    expect([...ours].sort()).toEqual([...zodTypes].sort())
  })
  // Verifier 3, finding 14 (M34): each union keeps its order on both sides,
  // what PRDCT-4566 added coming last, nothing before it moved.
  it('keeps every session union in its order, the withdraw and the waiting list last', () => {
    const inputOrder = [
      'user_message',
      'permission_response',
      'permission_draft',
      'interrupt',
      'set_model',
      'set_effort',
      'set_permission_mode',
      'stop_task',
      'withdraw_message'
    ]
    const eventOrder = [
      'user_message',
      'assistant_text',
      'tool_call',
      'tool_result',
      'permission_request',
      'state_change',
      'session_meta',
      'effort',
      'error',
      'turn_interrupted',
      'permission_withdrawn',
      'permission_updated',
      'permission_explained',
      'context_usage',
      'subagent_model',
      'permission_mode',
      'background_tasks',
      'provider_event',
      'waiting_messages',
      'open_calls',
      'goal'
    ]
    const literals = (union: { members: readonly unknown[] }): string[] =>
      union.members.map(
        (m) => (m as { fields: { type: Schema.Literal<[string]> } }).fields.type.literals[0]
      )
    const zodLiterals = (union: { options: readonly { shape: { type: unknown } }[] }): string[] =>
      union.options.map((o) => (o.shape.type as z.ZodLiteral<string>).value)
    expect(literals(SessionInput)).toEqual(inputOrder)
    expect(literals(SessionWireInput)).toEqual(inputOrder)
    expect(literals(SessionEvent)).toEqual(eventOrder)
    expect(zodLiterals(ZodSessionInput)).toEqual(inputOrder)
    expect(zodLiterals(ZodSessionEvent)).toEqual(eventOrder)
  })
  it.each(
    [
      { type: 'mcp_status' },
      { type: 'mcp_toggle', server: 'github', enabled: false },
      { type: 'mcp_reconnect', server: 'github' },
      { type: 'mcp_authenticate', server: 'github' },
      { type: 'mcp_clear_auth', server: 'github' },
      { type: 'reload_plugins' }
    ].map((request) => [JSON.stringify(request), request])
  )('accepts control request %s', (_, request) => {
    expect(ZodSessionControl.safeParse(request).success).toBe(true)
    expect(decode(SessionControl, request)).toEqual(Either.right(request))
  })
  it.each(
    [
      { type: 'set_permission_mode', mode: 'x' },
      { type: 'mcp_reconnect', server: '' },
      { type: 'mcp_toggle', server: '', enabled: true },
      { type: 'mcp_toggle', server: 'github' }
    ].map((request) => [JSON.stringify(request), request])
  )('refuses control request %s on both sides', (_, request) => {
    expect(ZodSessionControl.safeParse(request).success).toBe(false)
    expect(Either.isLeft(decode(SessionControl, request))).toBe(true)
  })
  it('refuses more than ten attachments, as the renderer does', () => {
    const one = {
      id: 'a',
      path: '/p',
      name: 'n',
      mimeType: 'text/plain',
      size: 0,
      delivery: 'reference'
    }
    expect(Either.isRight(decode(Attachments, Array(10).fill(one)))).toBe(true)
    expect(Either.isLeft(decode(Attachments, Array(11).fill(one)))).toBe(true)
  })
})

describe('the session stream on the wire', () => {
  it('preserves stable question IDs and identical display text through both event schemas', () => {
    const event = {
      type: 'permission_request',
      id: 'native',
      description: 'Two questions',
      options: [{ id: 'answer', label: 'Submit' }],
      questions: [
        { id: 'first-id', question: 'Value?', header: 'Public', options: [] },
        { id: 'second-id', question: 'Value?', header: 'Private', options: [] }
      ]
    }
    expect(ZodSessionEvent.parse(event)).toEqual(event)
    expect(Schema.decodeUnknownSync(SessionEvent)(event)).toEqual(event)
    expect(
      Schema.encodeSync(SessionStream)(
        Schema.decodeUnknownSync(SessionStream)({ kind: 'event', event })
      )
    ).toEqual({ kind: 'event', event })
  })
  it('carries a hosted input request and its typed answers through both schemas (PRDCT-4157)', () => {
    const event = {
      type: 'permission_request',
      id: 'clave:7c1e',
      description: 'Before we set up your machine.',
      toolName: 'clave_request_input',
      input: { tool: 'clave_request_input', layout: 'form' },
      options: [
        { id: 'answer', label: 'Send' },
        { id: 'deny', label: 'Skip' }
      ],
      questions: [
        {
          id: 'email',
          question: 'Your team e-mail',
          kind: 'email',
          hint: 'The one on the hub',
          placeholder: 'you@antasphere.com',
          optional: false,
          options: []
        },
        {
          id: 'projects',
          question: 'Projects you join',
          kind: 'choice',
          multiSelect: true,
          optional: true,
          options: [{ label: 'reb' }, { label: 'wat' }]
        },
        {
          id: 'sign',
          question: 'Sign in',
          kind: 'link',
          url: 'https://github.com/login',
          confirm: "I'm signed in",
          options: []
        },
        { id: 'seats', question: 'Seats', kind: 'number', min: 1, max: 10, options: [] }
      ]
    }
    expect(ZodSessionEvent.parse(event)).toEqual(event)
    expect(Schema.decodeUnknownSync(SessionEvent)(event)).toEqual(event)
    const reply = {
      type: 'permission_response',
      id: 'clave:7c1e',
      optionId: 'answer',
      answers: { email: 'luca@antasphere.com', projects: ['reb', 'wat'], sign: 'done', seats: '3' }
    }
    expect(ZodSessionInput.parse(reply)).toEqual(reply)
    expect(Schema.decodeUnknownSync(SessionInput)(reply)).toEqual(reply)
    expect(() =>
      ZodSessionEvent.parse({ ...event, questions: [{ ...event.questions[0], kind: 'secret' }] })
    ).toThrow()
    expect(() =>
      Schema.decodeUnknownSync(SessionEvent)({
        ...event,
        questions: [{ ...event.questions[0], kind: 'secret' }]
      })
    ).toThrow()
  })
  it('carries terminal bytes as base64 and gives them back as bytes', () => {
    const bytes = new Uint8Array([0x1b, 0x5b, 0x48, 0xc3, 0xa9])
    const encoded = Schema.encodeSync(SessionStream)({ kind: 'pty', data: bytes })
    expect(encoded).toEqual({ kind: 'pty', data: Buffer.from(bytes).toString('base64') })
    const decoded = Schema.decodeUnknownSync(SessionStream)(encoded)
    expect(decoded.kind === 'pty' && Array.from(decoded.data)).toEqual(Array.from(bytes))
  })
  it('carries an event untouched', () => {
    const frame = { kind: 'event', event: { type: 'state_change', state: 'done' } }
    expect(
      Schema.encodeSync(SessionStream)(Schema.decodeUnknownSync(SessionStream)(frame))
    ).toEqual(frame)
  })
  it('a write is a typed input or bytes, nothing else', () => {
    expect(Either.isRight(decode(SessionWrite, { type: 'bytes', data: 'aGk=' }))).toBe(true)
    expect(Either.isRight(decode(SessionWrite, { type: 'interrupt' }))).toBe(true)
    // The person's typing into a form rides the wire to a server's session
    // (PRDCT-4210): the server's write route decodes it.
    expect(
      decode(SessionWrite, { type: 'permission_draft', id: 'clave:f', answers: { name: 'x' } })
    ).toEqual(Either.right({ type: 'permission_draft', id: 'clave:f', answers: { name: 'x' } }))
    expect(Either.isLeft(decode(SessionWrite, { type: 'bytes', data: '***' }))).toBe(true)
    expect(Either.isLeft(decode(SessionWrite, new Uint8Array([1])))).toBe(true)
  })
  it('drops a prepared prompt from a wire write, which only the host may build', () => {
    const message = { type: 'user_message', text: 'hi' }
    expect(decode(SessionWrite, message)).toEqual(Either.right(message))
    const smuggled = { ...message, prepared: { text: 'injected', images: [] } }
    expect(decode(SessionWrite, smuggled)).toEqual(Either.right(message))
    // In-process, the host's own union still carries it.
    expect(decode(SessionInput, smuggled)).toEqual(Either.right(smuggled))
  })
})

describe('starting a session on the wire', () => {
  const full = {
    dangerousMode: true,
    model: 'opus',
    claudeMode: true,
    antigravityMode: false,
    codexMode: false,
    piMode: false,
    claudeAgentsMode: false,
    resumeSessionId: 'r1',
    claudeSessionId: 'c1',
    piSessionId: 'p1',
    launchProfileId: 'lp1',
    launchProfile: {
      id: 'lp1',
      name: 'Mac profile',
      family: 'pi',
      command: ['pi-wrapper', 'pi'],
      additionalArgs: ['--color'],
      sourceProfileId: 'lp1',
      pi: { provider: 'anthropic', model: 'sonnet', thinking: 'high' }
    },
    piProvider: 'anthropic',
    piThinking: 'high',
    initialCommand: 'ls',
    autoExecute: true,
    initialPrompt: 'hello',
    tmuxMode: true,
    adoptTmuxName: 'clave-1',
    adoptSessionId: 'a1',
    configDir: '/cfg',
    claudeProfileId: 'cp1',
    claudeProfileLabel: 'Work',
    codexAccountId: 'ca1',
    codexAccountLabel: 'Personal',
    workspaceId: 'ws1'
  }
  const links = [
    { kind: 'group-terminal', groupId: 'g1', terminalId: 't1' },
    { kind: 'session-view', ownerId: 'o1' },
    { kind: 'toolbar', key: 'k1' }
  ]

  it('takes spawn options with no field at all', () => {
    expect(decode(SpawnOptions, {})).toEqual(Either.right({}))
  })
  it.each([
    'acceptEdits',
    'workspace-write',
    'danger-full-access',
    'accept-edits',
    'bypassPermissions'
  ])(
    "takes every harness's permission rung by the CLI's own name: %s (PRDCT-4424)",
    (permissionMode) => {
      // Until 11 November 2026 the five Claude names were the whole list and a
      // Codex or Antigravity rung was refused on the wire: no tab, no message.
      expect(decode(SpawnOptions, { permissionMode })).toEqual(Either.right({ permissionMode }))
    }
  )
  it.each(links.map((link) => [link.kind, link]))(
    'takes the full option set with a link of kind %s',
    (_, link) => {
      const options = { ...full, link }
      expect(decode(SpawnOptions, options)).toEqual(Either.right(options))
    }
  )
  it('refuses a link of a kind it does not know', () => {
    expect(Either.isLeft(decode(SpawnOptions, { link: { kind: 'sidebar', key: 'k' } }))).toBe(true)
  })
  it('refuses a carried launch profile with an unknown family', () => {
    expect(
      Either.isLeft(
        decode(SpawnOptions, { launchProfile: { ...full.launchProfile, family: 'other' } })
      )
    ).toBe(true)
  })
  it('round-trips a stopped record with and without a carried launch profile, and with its work', () => {
    const bare = {
      id: 'stopped-1',
      cwd: '/work/app',
      folderName: 'app',
      claudeMode: false,
      antigravityMode: false,
      codexMode: false,
      piMode: true,
      claudeAgentsMode: false,
      dangerousMode: false
    }
    for (const record of [
      bare,
      { ...bare, launchProfile: full.launchProfile },
      { ...bare, work }
    ]) {
      expect(decode(SessionRecord, record)).toEqual(Either.right(record))
      const decoded = Schema.decodeUnknownSync(SessionRecord)(record)
      expect(Schema.encodeSync(SessionRecord)(decoded)).toEqual(record)
    }
  })
  it('round-trips the started session’s record, with and without its optional fields', () => {
    const bare = {
      id: 'started-1',
      cwd: '/work/app',
      folderName: 'app',
      alive: true,
      claudeSessionId: null,
      piSessionId: null
    }
    const rich = {
      ...bare,
      claudeSessionId: 'c1',
      piSessionId: 'p1',
      launchProfileId: 'lp1',
      model: 'opus',
      piProvider: 'anthropic',
      piThinking: 'high',
      // PRDCT-5166: a field the schema did not name would be dropped here.
      writingStyle: 'quiet'
    }
    for (const info of [bare, rich]) {
      const decoded = Schema.decodeUnknownSync(SessionInfo)(info)
      expect(decoded).toEqual(info)
      expect(Schema.encodeSync(SessionInfo)(decoded)).toEqual(info)
    }
    expect(Either.isLeft(decode(SessionInfo, { ...bare, id: '' }))).toBe(true)
  })
  it('decodes a history page’s numbers from the strings a GET carries', () => {
    const payload = Schema.decodeUnknownEither(GetSessionHistory.payload)
    expect(payload({ id: 'x', before: '12', limit: '40' })).toEqual(
      Either.right({ id: 'x', before: 12, limit: 40 })
    )
    expect(payload({ id: 'x' })).toEqual(Either.right({ id: 'x' }))
    expect(Either.isLeft(payload({ id: 'x', before: '-1' }))).toBe(true)
    expect(Either.isLeft(payload({ id: 'x', limit: '1.5' }))).toBe(true)
    expect(Either.isLeft(payload({ id: 'x', limit: 'many' }))).toBe(true)
  })
  it('encodes a missing capability with its tag, its capability and its message', () => {
    const error = new CapabilityUnavailable({ capability: 'sessions', message: 'no sessions here' })
    expect(Schema.encodeSync(CapabilityUnavailable)(error)).toEqual({
      _tag: 'CapabilityUnavailable',
      capability: 'sessions',
      message: 'no sessions here'
    })
  })
})

describe('the sessions’ server events', () => {
  const events: unknown[] = [
    { _tag: 'session.title_changed', id: 's1', title: 'Fix the build' },
    { _tag: 'session.plan_detected', id: 's1', path: '/plans/plan.md' },
    { _tag: 'session.cleared', id: 's1', providerSessionId: null },
    { _tag: 'session.cleared', id: 's1', providerSessionId: 'c2' },
    { _tag: 'session.work_changed', id: 's1', work },
    { _tag: 'session.work_changed', id: 's1', work: null },
    { _tag: 'session.nested', id: 's1', under: 's2' },
    { _tag: 'session.nested', id: 's1', under: null },
    { _tag: 'session.opener_changed', id: 's1', openedBy: 's2' },
    { _tag: 'session.opener_changed', id: 's1', openedBy: null }
  ]
  it.each(events.map((event) => [JSON.stringify(event), event]))('decodes %s', (_, event) => {
    expect(decode(ServerEvent, event)).toEqual(Either.right(event))
  })
  it('refuses a cleared session without its provider session id', () => {
    expect(Either.isLeft(decode(ServerEvent, { _tag: 'session.cleared', id: 's1' }))).toBe(true)
  })
  it('carries a session’s model change with the model named (PRDCT-4256)', () => {
    const event = { _tag: 'session.model_changed', id: 's1', model: 'claude-opus-5-5' }
    expect(Schema.decodeUnknownSync(ServerEvent)(event)).toEqual(event)
    expect(Either.isLeft(decode(ServerEvent, { _tag: 'session.model_changed', id: 's1' }))).toBe(
      true
    )
    expect(
      Either.isLeft(decode(ServerEvent, { _tag: 'session.model_changed', id: 's1', model: null }))
    ).toBe(true)
  })
  it('carries a session’s limit report closing with its id alone (PRDCT-4415)', () => {
    const event = { _tag: 'session.limit_cleared', id: 's1' }
    expect(Schema.decodeUnknownSync(ServerEvent)(event)).toEqual(event)
    expect(Either.isLeft(decode(ServerEvent, { _tag: 'session.limit_cleared' }))).toBe(true)
  })
})

describe('a handover on the wire (PRDCT-5678)', () => {
  const a = '00000000-0000-4000-8000-000000000001'
  const b = '00000000-0000-4000-8000-000000000002'
  it('carries the rule’s plan whole, a fold and a role alike', () => {
    const fold = handoverPlan(
      [
        { id: a, name: 'Lane · Invoice export', openedBy: b },
        { id: b, name: 'New tab' }
      ],
      a,
      b,
      {},
      5
    )
    const role = handoverPlan(
      [
        {
          id: a,
          name: 'Lane · Invoice export',
          work: { ...work, standing: 'current' } as WorkAssignment
        },
        { id: b, name: 'New tab' }
      ],
      a,
      b,
      { name: 'Lane · CSV export' },
      5
    )
    for (const plan of [fold, role]) {
      expect(plan.changed).toBe(true)
      const decoded = Schema.decodeUnknownSync(HandoverPlan)(plan)
      expect(decoded).toEqual(plan)
      expect(Schema.encodeSync(HandoverPlan)(decoded)).toEqual(plan)
      expect(Schema.decodeUnknownSync(HandOverSession.success)(plan)).toEqual(plan)
    }
  })
  it('takes a name or none, and refuses a payload without both tabs', () => {
    const payload = Schema.decodeUnknownEither(HandOverSession.payload)
    expect(payload({ from: a, to: b })).toEqual(Either.right({ from: a, to: b }))
    expect(payload({ from: a, to: b, name: 'Lane' })).toEqual(
      Either.right({ from: a, to: b, name: 'Lane' })
    )
    expect(Either.isLeft(payload({ from: a }))).toBe(true)
    expect(Schema.decodeUnknownSync(PreviewHandOver.payload)({ from: a })).toEqual({ from: a })
    expect(
      Schema.decodeUnknownSync(PreviewHandOver.success)(
        handoverPreview(
          [
            { id: a, name: 'Lane', under: b },
            { id: b, name: 'x' }
          ],
          a
        )
      )
    ).toEqual({ name: 'Lane', under: b, openedBy: null, workspaceId: null, kind: 'fold' })
  })
  it('reads the openers of a change of work, none from a server that sends none', () => {
    const success = Schema.decodeUnknownSync(ChangeSessionWork.success)
    expect(success({ changed: [], renamed: [] })).toEqual({
      changed: [],
      renamed: [],
      openers: []
    })
    const openers = [
      { id: a, openedBy: b },
      { id: b, openedBy: null }
    ]
    expect(success({ changed: [], renamed: [], openers })).toEqual({
      changed: [],
      renamed: [],
      openers
    })
  })
})

describe('restart correlation contract', () => {
  it('accepts legacy and correlated requests, and bounds correlation identifiers', () => {
    const payload = { id: 's1', account: {} }
    expect(Schema.decodeUnknownSync(RestartSession.payload)(payload)).toEqual(payload)
    expect(
      Schema.decodeUnknownSync(RestartSession.payload)({ ...payload, requestId: 'request-123' })
    ).toEqual({ ...payload, requestId: 'request-123' })
    for (const invalid of ['', 'x'.repeat(129), 'with whitespace', '../path'])
      expect(Either.isLeft(Schema.decodeUnknownEither(RestartRequestId)(invalid))).toBe(true)
    for (const requestId of [undefined, 'request-123']) {
      const event = {
        _tag: 'session.restarted',
        id: 's1',
        resumed: true,
        account: {},
        ...(requestId && { requestId })
      }
      expect(Schema.decodeUnknownSync(ServerEvent)(event)).toEqual(event)
    }
  })

  it("flattens a hosted multi-select for a provider's wire, one string per question", () => {
    expect(flattenAnswers({ a: 'x', b: ['y', 'z'], c: [] })).toEqual({ a: 'x', b: 'y, z', c: '' })
    expect(flattenAnswers(undefined)).toBeUndefined()
  })
})

describe("a set_model's remember flag crosses both decoders (PRDCT-4302)", () => {
  const input = { type: 'set_model', model: 'claude-opus-5-5', remember: false }
  it('the Effect schema keeps remember: false, and an absent flag stays absent', () => {
    const decode = Schema.decodeUnknownSync(SessionInput)
    expect(decode(input)).toEqual(input)
    expect('remember' in decode({ type: 'set_model', model: null })).toBe(false)
  })
  it('the zod schema keeps remember: false too', () => {
    expect(ZodSessionInput.parse(input)).toEqual(input)
    expect('remember' in ZodSessionInput.parse({ type: 'set_model', model: null })).toBe(false)
  })
})

describe('a message the client minted an id for (decision 10 of the mobile spec)', () => {
  it('takes an id of 8 to 64 of the allowed characters, and refuses the rest, in both copies', () => {
    for (const id of ['phone-7f3a9c2e', 'a'.repeat(8), 'b'.repeat(64), 'ios:1.2_3-4']) {
      expect(Either.isRight(decode(ClientMessageId, id)), id).toBe(true)
      expect(ZodClientMessageId.safeParse(id).success, id).toBe(true)
    }
    for (const id of ['', 'seven77', 'c'.repeat(65), 'with space', 'slash/ed', 'ünïcödé-1']) {
      expect(Either.isLeft(decode(ClientMessageId, id)), id).toBe(true)
      expect(ZodClientMessageId.safeParse(id).success, id).toBe(false)
    }
  })
  it('decodes the status query from a GET and refuses a bad id before any host sees it', () => {
    const payload = Schema.decodeUnknownEither(GetSessionWriteStatus.payload)
    expect(payload({ id: 's1', clientMessageId: 'phone-7f3a9c2e' })).toEqual(
      Either.right({ id: 's1', clientMessageId: 'phone-7f3a9c2e' })
    )
    expect(Either.isLeft(payload({ id: 's1', clientMessageId: 'short' }))).toBe(true)
    expect(Either.isLeft(payload({ id: 's1' }))).toBe(true)
  })
  it('keeps the id on the event the zod side builds, and drops nothing else', () => {
    expect(
      userMessageEvent({ type: 'user_message', text: 'once', clientMessageId: 'phone-7f3a9c2e' })
    ).toEqual({ type: 'user_message', text: 'once', clientMessageId: 'phone-7f3a9c2e' })
    expect(userMessageEvent({ type: 'user_message', text: 'plain' })).toEqual({
      type: 'user_message',
      text: 'plain'
    })
  })
})
