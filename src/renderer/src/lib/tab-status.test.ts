import { describe, it, expect } from 'vitest'
import { finishesTurn, hasLifecycleState, tabIndicators, tabStatusPresentation } from './tab-status'

type Fields = Parameters<typeof tabIndicators>[0]

const claude: Fields = {
  alive: true,
  sessionType: 'local',
  claudeMode: true,
  claudeAgentsMode: false,
  antigravityMode: false,
  codexMode: false,
  piMode: false,
  hasUnseenActivity: false,
  injectedFrom: null
}
const codex: Fields = { ...claude, claudeMode: false, codexMode: true }
const pi: Fields = { ...claude, claudeMode: false, piMode: true }
const terminal: Fields = { ...claude, claudeMode: false }
const antigravity: Fields = { ...claude, claudeMode: false, antigravityMode: true }
// The Claude flag left on: the Vibe flag alone must keep it from reading as Claude.
const vibe: Fields = { ...claude, vibeMode: true }

describe('tabIndicators', () => {
  it.each([
    ['a fresh Claude tab', claude, 'idle'],
    ['a working Claude tab', { ...claude, agentState: 'working' }, 'working'],
    ['a Claude tab waiting on a permission', { ...claude, agentState: 'blocked' }, 'needs-you'],
    ['a Claude tab done and seen', { ...claude, agentState: 'done' }, 'idle'],
    [
      'a Claude tab done while away',
      { ...claude, agentState: 'done', hasUnseenActivity: true },
      'unread'
    ],
    ['a dead Claude tab', { ...claude, alive: false, agentState: 'working' }, 'ended'],
    ['a working Codex tab', { ...codex, agentState: 'working' }, 'working'],
    ['a Codex tab needing action', { ...codex, agentState: 'blocked' }, 'needs-you'],
    ['a Pi tab never blocks', { ...pi, agentState: 'blocked' }, 'idle'],
    ['a terminal ignores a stray state', { ...terminal, agentState: 'working' }, 'idle'],
    ['a terminal ignores output noise', { ...terminal, hasUnseenActivity: true }, 'idle'],
    ['a terminal written to by another tab', { ...terminal, injectedFrom: 'Wave' }, 'unread'],
    ['an Antigravity tab stays neutral', { ...antigravity, agentState: 'blocked' }, 'idle'],
    ['a Mistral Vibe tab stays neutral', { ...vibe, agentState: 'blocked' }, 'idle'],
    ['a dead Mistral Vibe tab is not ended as Claude', { ...vibe, alive: false }, 'idle'],
    [
      'a remote Claude tab stays neutral',
      { ...claude, sessionType: 'remote', agentState: 'working' },
      'idle'
    ]
  ] as const)('%s → %s', (_label, session, status) => {
    expect(tabIndicators(session as Fields).status).toBe(status)
  })

  it('ranks needs-you over working over unread', () => {
    expect(tabIndicators({ ...claude, agentState: 'blocked', injectedFrom: 'Wave' }).status).toBe(
      'needs-you'
    )
    expect(
      tabIndicators({ ...claude, agentState: 'working', hasUnseenActivity: true }).status
    ).toBe('working')
  })

  it('never lets background work colour the logo', () => {
    const done = tabIndicators({ ...claude, agentState: 'done', backgroundTasks: 2 })
    expect(done).toEqual({ status: 'idle', background: 2, agents: 0 })
  })

  it('keeps a tab working while its subagents run past the turn', () => {
    const lane = tabIndicators({
      ...claude,
      agentState: 'done',
      backgroundTasks: 3,
      backgroundAgents: 2
    })
    expect(lane).toEqual({ status: 'working', background: 1, agents: 2 })
  })

  it('a question still wins over running subagents', () => {
    const asking = tabIndicators({
      ...claude,
      agentState: 'blocked',
      backgroundTasks: 2,
      backgroundAgents: 2
    })
    expect(asking.status).toBe('needs-you')
  })

  it('shells alone leave a finished tab finished', () => {
    const shells = tabIndicators({ ...claude, agentState: 'done', backgroundTasks: 2 })
    expect(shells).toEqual({ status: 'idle', background: 2, agents: 0 })
  })

  it('never counts more subagents than tasks', () => {
    const odd = tabIndicators({
      ...claude,
      agentState: 'done',
      backgroundTasks: 1,
      backgroundAgents: 4
    })
    expect(odd).toEqual({ status: 'working', background: 0, agents: 1 })
  })

  it('never counts a Mistral Vibe tab as a Claude tab', () => {
    expect(hasLifecycleState(claude)).toBe(true)
    expect(hasLifecycleState(vibe)).toBe(false)
    expect(tabIndicators({ ...vibe, backgroundTasks: 2 }).background).toBe(0)
  })

  it('counts nothing in the background of a dead or neutral tab', () => {
    expect(tabIndicators({ ...claude, alive: false, backgroundTasks: 2 }).background).toBe(0)
    expect(tabIndicators({ ...terminal, backgroundTasks: 2 }).background).toBe(0)
  })
})

describe('tabStatusPresentation', () => {
  it.each([
    ['a fresh Claude tab', claude, null, 'grey', null],
    ['a working Claude tab', { ...claude, agentState: 'working' }, 'spinner', 'grey', 'Working'],
    [
      'a Claude tab waiting on a permission',
      { ...claude, agentState: 'blocked' },
      'question',
      'amber',
      'Waiting on you'
    ],
    [
      'a Claude tab done while away',
      { ...claude, agentState: 'done', hasUnseenActivity: true },
      'check',
      'blue',
      'Finished while you were away'
    ],
    [
      'a Claude tab written to while away',
      { ...claude, agentState: 'done', hasUnseenActivity: true, injectedFrom: 'Wave' },
      'check',
      'blue',
      'Message from Wave'
    ],
    ['a Claude tab done and read', { ...claude, agentState: 'done' }, 'check', 'grey', 'Finished'],
    [
      'a terminal written to by another tab',
      { ...terminal, injectedFrom: 'Wave' },
      'check',
      'blue',
      'Message from Wave'
    ],
    ['a dead Claude tab', { ...claude, alive: false, agentState: 'done' }, 'minus', 'dim', 'Ended'],
    ['a Codex tab at rest', { ...codex, agentState: 'idle' }, null, 'grey', null],
    ['a Pi tab done and read', { ...pi, agentState: 'done' }, 'check', 'grey', 'Finished'],
    ['a terminal with a stray done state', { ...terminal, agentState: 'done' }, null, 'grey', null],
    ['an Antigravity tab stays neutral', { ...antigravity, agentState: 'done' }, null, 'grey', null]
  ] as const)('%s', (_label, session, glyph, tone, label) => {
    expect(tabStatusPresentation(session as Fields)).toMatchObject({ glyph, tone, label })
  })

  it('never draws an envelope: one glyph for one piece of news (PRDCT-4078)', () => {
    const presentations = [
      tabStatusPresentation({
        ...claude,
        agentState: 'done',
        hasUnseenActivity: true,
        injectedFrom: 'Wave'
      }),
      tabStatusPresentation({ ...terminal, injectedFrom: 'Wave' }),
      tabStatusPresentation({ ...codex, agentState: 'idle', injectedFrom: 'Wave' })
    ]
    for (const p of presentations) {
      expect(p.glyph).toBe('check')
      expect(p.tone).toBe('blue')
      expect(p.label).toBe('Message from Wave')
    }
  })

  it('carries the status the row paints', () => {
    expect(tabStatusPresentation({ ...claude, agentState: 'blocked' }).status).toBe('needs-you')
    expect(tabStatusPresentation({ ...claude, alive: false }).status).toBe('ended')
  })
})

describe('finishesTurn', () => {
  it.each([
    ['working', 'done', true],
    ['working', 'idle', true],
    ['blocked', 'done', true],
    [undefined, 'done', false],
    ['idle', 'done', false],
    ['done', 'idle', false],
    ['working', 'blocked', false]
  ] as const)('%s → %s: %s', (previous, next, expected) => {
    expect(finishesTurn(previous, next)).toBe(expected)
  })
})

describe('tabStatusPresentation with subagents', () => {
  it('draws the spinner with the subagents counted, and says so', () => {
    const p = tabStatusPresentation({
      ...claude,
      agentState: 'done',
      backgroundTasks: 2,
      backgroundAgents: 2
    })
    expect(p).toMatchObject({ status: 'working', glyph: 'spinner', agents: 2 })
    expect(p.label).toBe('Working · 2 subagents running')
  })
  it('a plain working turn carries no count', () => {
    const p = tabStatusPresentation({ ...claude, agentState: 'working' })
    expect(p.agents ?? 0).toBe(0)
    expect(p.label).toBe('Working')
  })
})

describe('commands left running', () => {
  it('are named in the tooltip of a finished tab', () => {
    const p = tabStatusPresentation({ ...claude, agentState: 'done', backgroundTasks: 1 })
    expect(p).toMatchObject({ glyph: 'check', label: 'Finished · 1 command still running' })
  })
  it('in the plural too', () => {
    const p = tabStatusPresentation({ ...claude, agentState: 'done', backgroundTasks: 3 })
    expect(p.label).toBe('Finished · 3 commands still running')
  })
})
