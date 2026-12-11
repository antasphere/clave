import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '../store/session-types'

/**
 * The move of a tab to another provider (PRDCT-4300), from the renderer's
 * side: which overrides reach the host's restart on each road, what the
 * store is told the tab is now, and how the handoff note is collected from
 * the current agent's own stream.
 */
const h = vi.hoisted(() => ({
  session: {
    id: 's1',
    sessionType: 'local',
    claudeMode: true,
    codexMode: false,
    claudeProfileId: 'work',
    alive: true,
    model: 'claude-opus-5-5',
    launchProfileId: 'claude-chat'
  } as unknown as Session,
  state: {} as Record<string, unknown>,
  api: {} as Record<string, unknown>,
  restart: vi.fn()
}))
vi.mock('../store/session-store', () => ({
  useSessionStore: {
    getState: () => h.state,
    setState: (update: (state: typeof h.state) => Partial<typeof h.state>) =>
      Object.assign(h.state, update(h.state))
  }
}))
vi.mock('../store/usage-store', () => ({
  accountsUsageFor: () => ({}),
  claudeUsageForModel: () => undefined,
  headroomLabel: () => '72% left · Overall'
}))
vi.mock('./account-policy', () => ({
  registerProviderSwitchRoad: vi.fn(),
  isChatSession: (session: { launchProfileId?: string }) =>
    session.launchProfileId === 'claude-chat' || session.launchProfileId === 'codex-chat'
}))
vi.mock('./switch-account', () => ({
  // The owner-aware landing (PRDCT-4328): this Mac's pool for this Mac's
  // tab, the server's for a server tab (`Studio`), null while unread.
  landingForSession: (session: { id: string } | undefined, provider: string) => {
    // A workspace whose Claude account no longer resolves (PRDCT-6183).
    if (session?.id === 'gone' && provider === 'claude')
      throw new Error(
        'The workspace "Client A" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
      )
    if (session?.id === 'broken') throw new Error('Something else broke')
    return session?.id === 'clave-owner:session:srv-b:unread'
      ? null
      : session?.id.startsWith('clave-owner:')
        ? { account: { id: 'srv-one', label: 'Studio' }, summary: undefined }
        : {
            account:
              provider === 'codex' ? { id: 'c1', label: 'Codex 1' } : { id: 'work', label: 'Work' },
            summary: undefined
          }
  },
  accountProviderOf: () => 'claude',
  sessionAccountExhausted: () => false,
  restartSessionProcess: h.restart
}))

let mod: typeof import('./switch-provider')
beforeEach(async () => {
  vi.resetModules()
  h.state = { sessions: [h.session] }
  h.restart.mockReset()
  h.restart.mockResolvedValue({ ok: true, resumed: true })
  h.api = {
    providerSwitchConvert: vi.fn(async () => ({ ok: true, threadId: 'thread-7' })),
    providerSwitchPlan: vi.fn(),
    sessionsWrite: vi.fn(async () => undefined),
    onSessionStream: vi.fn(() => () => undefined),
    adaptersList: vi.fn(async () => [
      { adapterId: 'claude-chat', provider: 'claude', label: 'Claude' },
      { adapterId: 'codex-chat', provider: 'codex', label: 'Codex' }
    ]),
    adaptersModels: vi.fn(async () => [{ id: 'gpt-5.5', label: 'GPT-5.5' }]),
    sessionsHistory: vi.fn(async () => ({ items: [], before: null })),
    providerSwitchHandoff: vi.fn(async () => ({ path: '/tape.md', diffStat: null }))
  }
  Object.defineProperty(globalThis, 'window', {
    value: { electronAPI: h.api },
    configurable: true,
    writable: true
  })
  mod = await import('./switch-provider')
})
afterEach(() => {
  vi.useRealTimers()
})

const target = {
  adapterId: 'codex-chat',
  provider: 'codex',
  label: 'Codex',
  model: { id: 'gpt-5.5', label: 'GPT-5.5' }
}

describe('switchSessionProvider', () => {
  it('converts, then restarts the same tab on the Codex adapter resuming the thread, the store told it is a Codex chat', async () => {
    const handoff = vi.fn(async () => 'never')
    const result = await mod.switchSessionProvider('s1', {
      from: 'claude',
      target,
      road: 'convert',
      handoff
    })
    expect(result).toEqual({ ok: true, resumed: true, road: 'converted' })
    expect(h.api.providerSwitchConvert).toHaveBeenCalledWith('s1', {
      codexAccountId: 'c1',
      codexAccountLabel: 'Codex 1',
      model: 'gpt-5.5'
    })
    expect(handoff).not.toHaveBeenCalled()
    expect(h.restart).toHaveBeenCalledWith('s1', {
      resendRejected: false,
      overrides: {
        codexAccountId: 'c1',
        codexAccountLabel: 'Codex 1',
        adapterId: 'codex-chat',
        model: 'gpt-5.5',
        resume: 'thread-7',
        continuedFrom: { provider: 'claude', road: 'converted' }
      },
      patch: expect.objectContaining({
        codexMode: true,
        claudeMode: false,
        claudeAgentsMode: false,
        launchProfileId: 'codex-chat',
        model: 'gpt-5.5',
        codexAccountId: 'c1',
        codexAccountLabel: 'Codex 1',
        claudeProfileId: undefined,
        claudeProfileLabel: undefined,
        claudeConfigDir: undefined,
        continuedFrom: { provider: 'claude', road: 'converted' }
      })
    })
  })
  it('falls back to the handoff when Codex refuses the conversion, and says why', async () => {
    ;(h.api.providerSwitchConvert as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      reason: 'Codex read the converted thread back with no turn in it.'
    })
    const handoff = vi.fn(async () => '# Continued from Claude · handoff')
    const result = await mod.switchSessionProvider('s1', {
      from: 'claude',
      target,
      road: 'convert',
      handoff
    })
    expect(result).toEqual({
      ok: true,
      resumed: true,
      road: 'handoff',
      fallback: 'Codex read the converted thread back with no turn in it.'
    })
    expect(handoff).toHaveBeenCalledOnce()
    const overrides = h.restart.mock.calls[0][1].overrides
    expect(overrides.resume).toBeUndefined()
    expect(overrides.firstMessage).toBe('# Continued from Claude · handoff')
    expect(overrides.continuedFrom).toEqual({ provider: 'claude', road: 'handoff' })
  })
  it('on the handoff road nothing is converted', async () => {
    await mod.switchSessionProvider('s1', {
      from: 'claude',
      target: {
        adapterId: 'echo',
        provider: 'echo',
        label: 'Echo',
        model: { id: 'echo-1', label: 'Echo 1' }
      },
      road: 'handoff',
      handoff: async () => 'handoff text'
    })
    expect(h.api.providerSwitchConvert).not.toHaveBeenCalled()
    const call = h.restart.mock.calls[0][1]
    expect(call.overrides).toEqual({
      adapterId: 'echo',
      model: 'echo-1',
      firstMessage: 'handoff text',
      continuedFrom: { provider: 'claude', road: 'handoff' }
    })
    expect(call.patch).toMatchObject({
      launchProfileId: 'dev-echo-adapter',
      claudeMode: true,
      codexMode: false
    })
  })
  it('reports a restart the host refused', async () => {
    h.restart.mockResolvedValue({
      ok: false,
      resumed: false,
      error: 'This session cannot be restarted from here.'
    })
    const result = await mod.switchSessionProvider('s1', {
      from: 'claude',
      target,
      road: 'handoff',
      handoff: async () => 'x'
    })
    expect(result).toMatchObject({
      ok: false,
      error: 'This session cannot be restarted from here.'
    })
  })
})

describe('providerSwitchLanding', () => {
  it("names the pool's account for the target's model with its headroom, and nothing for a provider without a pool", () => {
    expect(mod.providerSwitchLanding(target)).toEqual({
      account: { id: 'c1', label: 'Codex 1' },
      headroom: '72% left · Overall',
      overrides: { codexAccountId: 'c1', codexAccountLabel: 'Codex 1' }
    })
    expect(
      mod.providerSwitchLanding({
        provider: 'claude',
        model: { id: 'claude-opus-5-5', label: 'Opus 5.5' }
      })
    ).toEqual({
      account: { id: 'work', label: 'Work' },
      headroom: '72% left · Overall',
      overrides: { claudeProfileId: 'work', claudeProfileLabel: 'Work' }
    })
    expect(
      mod.providerSwitchLanding({ provider: 'echo', model: { id: 'echo-1', label: 'Echo 1' } })
    ).toEqual({
      account: null,
      headroom: null,
      overrides: {}
    })
  })
})

describe('providerSwitchLanding on a server tab (PRDCT-4328)', () => {
  it("lands on the server's account, never this Mac's, and refuses while the server is unread", () => {
    const remote = { ...h.session, id: 'clave-owner:session:srv-b:abc' } as Session
    const unread = { ...h.session, id: 'clave-owner:session:srv-b:unread' } as Session
    h.state = { sessions: [h.session, remote, unread] }
    expect(
      mod.providerSwitchLanding(
        { provider: 'codex', model: { id: 'gpt-5.5', label: 'GPT' } },
        remote.id
      )
    ).toMatchObject({
      account: { id: 'srv-one', label: 'Studio' },
      overrides: { codexAccountId: 'srv-one', codexAccountLabel: 'Studio' }
    })
    const refused = mod.providerSwitchLanding(
      { provider: 'codex', model: { id: 'gpt-5.5', label: 'GPT' } },
      unread.id
    )
    expect(refused.account).toBeNull()
    expect(refused.refused).toMatch(/not read yet/)
  })

  it('a move refused for an unread server restarts nothing', async () => {
    const unread = { ...h.session, id: 'clave-owner:session:srv-b:unread' } as Session
    h.state = { sessions: [unread] }
    const result = await mod.switchSessionProvider(unread.id, {
      from: 'claude',
      target: {
        adapterId: 'codex-chat',
        provider: 'codex',
        label: 'Codex',
        model: { id: 'gpt-5.5', label: 'GPT' }
      },
      road: 'handoff',
      handoff: async () => 'note'
    })
    expect(result.ok).toBe(false)
    expect(h.restart).not.toHaveBeenCalled()
  })
})

describe('providerSwitchLanding in a workspace whose Claude account is gone (PRDCT-6183)', () => {
  it("refuses the move in the workspace's sentence and restarts nothing; another error is thrown as before", async () => {
    const gone = { ...h.session, id: 'gone' } as Session
    const broken = { ...h.session, id: 'broken' } as Session
    h.state = { sessions: [gone, broken] }
    const claude = { provider: 'claude', model: { id: 'claude-opus-5-5', label: 'Opus 5.5' } }
    const landing = mod.providerSwitchLanding(claude, gone.id)
    expect(landing).toEqual({
      account: null,
      headroom: null,
      overrides: {},
      refused:
        'The workspace "Client A" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
    })
    const result = await mod.switchSessionProvider(gone.id, {
      from: 'codex',
      target: { adapterId: 'claude-chat', label: 'Claude', ...claude },
      road: 'handoff',
      handoff: async () => 'note'
    })
    expect(result).toMatchObject({ ok: false, error: landing.refused })
    expect(h.restart).not.toHaveBeenCalled()
    expect(() => mod.providerSwitchLanding(claude, broken.id)).toThrow('Something else broke')
  })
})

describe('requestHandoffNote', () => {
  it('asks the current agent for the note and resolves with its answer once the turn ends', async () => {
    let listener: ((stream: unknown) => void) | null = null
    h.api.onSessionStream = vi.fn((_id: string, cb: (stream: unknown) => void) => {
      listener = cb
      return () => {
        listener = null
      }
    })
    const note = mod.requestHandoffNote('s1', 5000)
    await Promise.resolve()
    expect(h.api.sessionsWrite).toHaveBeenCalledWith('s1', {
      type: 'user_message',
      text: mod.HANDOFF_NOTE_REQUEST
    })
    const emit = (event: unknown): void => listener?.({ kind: 'event', event })
    // Words before the request are the previous turn's and never the note.
    emit({ type: 'assistant_text', delta: 'earlier answer', final: true })
    emit({ type: 'user_message', text: mod.HANDOFF_NOTE_REQUEST })
    emit({ type: 'assistant_text', delta: 'We are ', final: false })
    emit({ type: 'assistant_text', delta: 'moving the chip.', final: false })
    // A subagent's words are its own.
    emit({ type: 'assistant_text', delta: 'subagent noise', final: true, parent: 'tool-1' })
    emit({ type: 'state_change', state: 'done' })
    await expect(note).resolves.toBe('We are moving the chip.')
    expect(listener).toBeNull()
  })
  it('hands over the words of the reply, never the status card it ended on (PRDCT-5166)', async () => {
    let listener: ((stream: unknown) => void) | null = null
    h.api.onSessionStream = vi.fn((_id: string, cb: (stream: unknown) => void) => {
      listener = cb
      return () => {
        listener = null
      }
    })
    const note = mod.requestHandoffNote('s1', 5000)
    await Promise.resolve()
    const emit = (event: unknown): void => listener?.({ kind: 'event', event })
    emit({ type: 'user_message', text: mod.HANDOFF_NOTE_REQUEST })
    emit({ type: 'assistant_text', delta: 'Reading the files.', final: false })
    emit({ type: 'assistant_text', delta: '', final: true })
    emit({ type: 'assistant_text', delta: 'We are moving the chip.', final: false })
    emit({
      type: 'assistant_text',
      delta: '\n\n```clave-status\ndoing: the chip\nnext: nothing\n```',
      final: true
    })
    emit({ type: 'state_change', state: 'idle' })
    await expect(note).resolves.toBe('Reading the files.\n\nWe are moving the chip.')
  })
  it('gives up with nothing when the turn yields no text in time', async () => {
    vi.useFakeTimers()
    h.api.onSessionStream = vi.fn(() => () => undefined)
    const note = mod.requestHandoffNote('s1', 1000)
    await vi.advanceTimersByTimeAsync(1001)
    await expect(note).resolves.toBeNull()
  })
})

describe("lane E's third rung: the road the limit policy takes (PRDCT-4300)", () => {
  it('names Codex for a Claude chat once the host has said what it runs, nothing for a terminal tab', async () => {
    const { registerProviderSwitchRoad } = await import('./account-policy')
    mod.installProviderSwitchRoad()
    expect(registerProviderSwitchRoad).toHaveBeenCalledWith({
      targetFor: mod.providerSwitchTargetFor,
      switchTo: mod.switchToProvider
    })
    await vi.waitFor(() =>
      expect(mod.providerSwitchTargetFor(h.session)).toEqual({
        adapterId: 'codex-chat',
        label: 'Codex'
      })
    )
    expect(
      mod.providerSwitchTargetFor({ ...h.session, launchProfileId: 'claude-terminal' } as Session)
    ).toBeNull()
  })
  it("asks the tab's view to open the popover on the target's first model, and settles with the popover's word (F11)", async () => {
    mod.installProviderSwitchRoad()
    await vi.waitFor(() => expect(mod.providerSwitchTargetFor(h.session)).not.toBeNull())
    const pending = mod.switchToProvider('s1', 'codex-chat')
    await vi.waitFor(() =>
      expect((h.state.sessions as Session[])[0].providerSwitchAsk).toEqual({
        adapterId: 'codex-chat',
        provider: 'codex',
        label: 'Codex',
        model: { id: 'gpt-5.5', label: 'GPT-5.5' },
        resendRejected: false
      })
    )
    // Nothing moved on the card's click alone.
    expect(h.restart).not.toHaveBeenCalled()
    // The view takes the ask, once.
    expect(mod.takeProviderSwitchAsk('s1')).toMatchObject({ adapterId: 'codex-chat' })
    expect((h.state.sessions as Session[])[0].providerSwitchAsk).toBeNull()
    expect(mod.takeProviderSwitchAsk('s1')).toBeNull()
    mod.settleProviderSwitchAsk('s1', { ok: true, resumed: true, road: 'converted' })
    await expect(pending).resolves.toEqual({ ok: true, resumed: true, road: 'converted' })
  })
  it('a cancelled popover settles the card as cancelled; an ask nobody takes is withdrawn with a word', async () => {
    const cancelled = mod.switchToProvider('s1', 'codex-chat')
    await vi.waitFor(() =>
      expect((h.state.sessions as Session[])[0].providerSwitchAsk).not.toBeNull()
    )
    mod.settleProviderSwitchAsk('s1', { cancelled: true })
    await expect(cancelled).resolves.toEqual({ cancelled: true })
    vi.useFakeTimers()
    const orphan = mod.switchToProvider('s1', 'codex-chat')
    await vi.advanceTimersByTimeAsync(10)
    await vi.advanceTimersByTimeAsync(mod.ASK_TIMEOUT_MS + 1)
    await expect(orphan).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('No chat view')
    })
    expect((h.state.sessions as Session[])[0].providerSwitchAsk).toBeNull()
  })
  it('a taken ask is never withdrawn: the popover holds the move past fifteen seconds (round 3, R2-2)', async () => {
    vi.useFakeTimers()
    const pending = mod.switchToProvider('s1', 'codex-chat')
    await vi.advanceTimersByTimeAsync(10)
    expect(mod.takeProviderSwitchAsk('s1')).toMatchObject({ adapterId: 'codex-chat' })
    let settledWith: unknown = 'still pending'
    void pending.then((r) => {
      settledWith = r
    })
    await vi.advanceTimersByTimeAsync(mod.ASK_TIMEOUT_MS * 3)
    expect(settledWith).toBe('still pending')
    mod.settleProviderSwitchAsk('s1', { ok: true, resumed: true, road: 'converted' })
    await vi.advanceTimersByTimeAsync(1)
    expect(settledWith).toEqual({ ok: true, resumed: true, road: 'converted' })
  })
  it('refuses when the provider lists no model', async () => {
    ;(h.api.adaptersModels as ReturnType<typeof vi.fn>).mockResolvedValue([])
    expect(await mod.switchToProvider('s1', 'codex-chat')).toMatchObject({ ok: false })
    expect(h.restart).not.toHaveBeenCalled()
  })
  it('the move the limit caused carries the rejected message across (G7)', async () => {
    await mod.switchSessionProvider('s1', {
      from: 'claude',
      target,
      road: 'handoff',
      resendRejected: true,
      handoff: async () => 'handoff'
    })
    expect(h.restart.mock.calls[0][1]).toMatchObject({ resendRejected: true })
  })
})

describe('the handoff budget (one rule for the popover and the card)', () => {
  it('sizes the handoff to half the target’s window, a 200k window when the id names none', () => {
    expect(mod.handoffBudgetChars('claude-opus-5-5')).toBe(2_000_000)
    expect(mod.handoffBudgetChars('gpt-5.5')).toBe(400_000)
  })
})
