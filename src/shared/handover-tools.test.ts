import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { LauncherFamily } from './agent-launch'
import {
  HAND_OVER_DESCRIPTION,
  HANDOVER_ARG_DESCRIPTION,
  HANDOVER_SERVER_TOO_OLD,
  HANDOVER_TAB_GONE,
  HANDOVER_WITH_ATTACH,
  HANDOVER_WITH_GROUP,
  HANDOVER_WITH_RESUME,
  HANDOVER_WITH_WORKSPACE,
  SET_WORK_DESCRIPTION,
  answeredBy,
  handoverAnswer,
  handoverAnswerError,
  handoverNotMade,
  handoverRefusalIn,
  handoverRefusalMessage,
  handoverOpenRefusal,
  handoverSource,
  inheritedOpenArgs,
  successorRows,
  type HandoverSource,
  type InheritableOpenArgs
} from './handover-tools'

const families: Record<string, LauncherFamily> = {
  'claude-chat': 'claude',
  'claude-fable': 'claude',
  'codex-chat': 'codex'
}
const profileFamily = (id: string): LauncherFamily | undefined => families[id]
/** The open's arguments as a road passes them, the connection among them. */
type Args = InheritableOpenArgs & { account?: string }
const inherit = (args: Args, from: HandoverSource, family: typeof profileFamily): Args =>
  inheritedOpenArgs(args, from, family)

const claude: HandoverSource = {
  cwd: '/work/invoices',
  mode: 'claude',
  model: 'claude-opus-5-5',
  profile: 'claude-chat',
  dangerous: true,
  permissionMode: 'acceptEdits',
  effort: 'high',
  style: 'quiet'
}

describe('the refusals of an open with handover', () => {
  it('refuses attachToParent, then groupId, then resume, in that order', () => {
    expect(handoverOpenRefusal({ attachToParent: true, groupId: 'g', resume: 'r' })).toBe(
      HANDOVER_WITH_ATTACH
    )
    expect(handoverOpenRefusal({ groupId: 'g', resume: 'r' })).toBe(HANDOVER_WITH_GROUP)
    expect(handoverOpenRefusal({ resume: 'r', workspace: 'w' })).toBe(HANDOVER_WITH_RESUME)
    expect(handoverOpenRefusal({ workspace: 'w' })).toBe(HANDOVER_WITH_WORKSPACE)
    expect(HANDOVER_WITH_WORKSPACE).toBe(
      'handover and workspace do not go together: the successor starts in the workspace of the tab it takes over from'
    )
    expect(handoverOpenRefusal({ attachToParent: false })).toBeNull()
    expect(handoverOpenRefusal({})).toBeNull()
  })

  it('says each in its own words', () => {
    expect(HANDOVER_WITH_ATTACH).toBe(
      'handover and attachToParent: true do not go together: a successor is never nested under the tab it takes over from'
    )
    expect(HANDOVER_WITH_GROUP).toBe(
      'handover and groupId do not go together: the successor takes the place of the tab it takes over from'
    )
    expect(HANDOVER_WITH_RESUME).toBe(
      'handover and resume do not go together: a successor starts a new conversation'
    )
  })
})

describe('the arguments a successor inherits', () => {
  it('takes every launch field the call omits from the predecessor of its own harness', () => {
    expect(inherit({}, claude, profileFamily)).toEqual({
      cwd: '/work/invoices',
      mode: 'claude',
      model: 'claude-opus-5-5',
      profile: 'claude-chat',
      dangerous: true,
      permissionMode: 'acceptEdits',
      effort: 'high',
      style: 'quiet'
    })
  })

  it('keeps every field the call passes', () => {
    const args = {
      cwd: '/work/other',
      mode: 'claude',
      model: 'claude-sonnet-5',
      profile: 'claude-fable',
      dangerous: false,
      permissionMode: 'plan',
      effort: 'low',
      style: 'brief'
    }
    expect(inherit(args, claude, profileFamily)).toEqual(args)
  })

  it('never takes the connection', () => {
    const args = inherit({ account: 'any' }, claude, profileFamily)
    expect(args.account).toBe('any')
    expect(inherit({}, claude, profileFamily)).not.toHaveProperty('account')
  })

  it('takes the folder and the style, never the harness’s values, on another harness', () => {
    expect(inherit({ mode: 'codex' }, claude, profileFamily)).toEqual({
      cwd: '/work/invoices',
      mode: 'codex',
      style: 'quiet'
    })
  })

  it('reads the agents’ view of Claude as Claude, and gemini as antigravity', () => {
    expect(inherit({}, { ...claude, mode: 'claude-agents' }, profileFamily)).toEqual({
      cwd: '/work/invoices',
      mode: 'claude',
      model: 'claude-opus-5-5',
      profile: 'claude-chat',
      dangerous: true,
      permissionMode: 'acceptEdits',
      effort: 'high',
      style: 'quiet'
    })
    const antigravity: HandoverSource = { cwd: '/w', mode: 'antigravity', model: 'gemini-3' }
    expect(inherit({ mode: 'gemini' }, antigravity, profileFamily)).toEqual({
      cwd: '/w',
      mode: 'gemini',
      model: 'gemini-3'
    })
  })

  it('takes the profile only when the call names neither a profile nor chat, and of the harness', () => {
    expect(inherit({ chat: true }, claude, profileFamily).profile).toBeUndefined()
    expect(inherit({ chat: false }, claude, profileFamily).profile).toBeUndefined()
    expect(inherit({ profile: 'claude-fable' }, claude, profileFamily).profile).toBe('claude-fable')
    expect(inherit({}, { ...claude, profile: 'codex-chat' }, profileFamily).profile).toBeUndefined()
    expect(
      inherit({}, { ...claude, profile: 'gone-profile' }, profileFamily).profile
    ).toBeUndefined()
  })

  it('gives a terminal its folder and its mode, and no style', () => {
    const terminal: HandoverSource = { cwd: '/w', mode: 'terminal', style: 'quiet' }
    expect(inherit({}, terminal, profileFamily)).toEqual({ cwd: '/w', mode: 'terminal' })
    expect(inherit({ mode: 'terminal' }, claude, profileFamily)).toEqual({
      cwd: '/work/invoices',
      mode: 'terminal'
    })
  })

  it('takes nothing the predecessor’s record does not say', () => {
    expect(inherit({}, { cwd: '/w', mode: 'codex' }, profileFamily)).toEqual({
      cwd: '/w',
      mode: 'codex'
    })
  })
})

describe('the predecessor’s launch, read off its record', () => {
  it('reads what the tab was running on, its profile and its style', () => {
    expect(
      handoverSource(
        {
          cwd: '/w',
          model: 'claude-opus-5-5',
          dangerousMode: true,
          permissionMode: 'acceptEdits',
          effort: 'high',
          launchProfileId: 'claude-chat',
          writingStyle: 'quiet'
        },
        'claude'
      )
    ).toEqual({
      cwd: '/w',
      mode: 'claude',
      model: 'claude-opus-5-5',
      profile: 'claude-chat',
      dangerous: false,
      permissionMode: 'acceptEdits',
      // Launched with the skip flag, left for this mode: the way back open.
      allowDangerous: true,
      effort: 'high',
      style: 'quiet'
    })
    // A reported bypass is the skip flag; nothing else said, nothing taken.
    expect(
      handoverSource({ cwd: '/w', permissionMode: 'bypassPermissions' }, 'claude-agents')
    ).toEqual({ cwd: '/w', mode: 'claude-agents', dangerous: true })
    // Never launched with the skip flag: no way back to keep open.
    expect(handoverSource({ cwd: '/w', permissionMode: 'plan' }, 'claude')).toEqual({
      cwd: '/w',
      mode: 'claude',
      dangerous: false,
      permissionMode: 'plan'
    })
  })
})

describe('the way back to the skip mode, as a Resume keeps it (PRDCT-5678)', () => {
  /** Launched with the skip flag, then left for plan by the person. */
  const planned: HandoverSource = {
    cwd: '/w',
    mode: 'claude',
    dangerous: false,
    permissionMode: 'plan',
    allowDangerous: true
  }

  it('goes with the mode when the call names neither a mode nor the skip flag', () => {
    expect(inherit({}, planned, profileFamily)).toEqual({
      cwd: '/w',
      mode: 'claude',
      dangerous: false,
      permissionMode: 'plan',
      allowDangerous: true
    })
  })

  it('is not inherited, nor the mode, by a call that names its own mode or skip flag', () => {
    expect(inherit({ permissionMode: 'acceptEdits' }, planned, profileFamily)).toEqual({
      cwd: '/w',
      mode: 'claude',
      permissionMode: 'acceptEdits'
    })
    expect(inherit({ dangerous: true }, planned, profileFamily)).toEqual({
      cwd: '/w',
      mode: 'claude',
      dangerous: true
    })
    expect(inherit({ dangerous: false }, planned, profileFamily)).toEqual({
      cwd: '/w',
      mode: 'claude',
      dangerous: false
    })
  })

  it('stays with the predecessor’s harness', () => {
    expect(inherit({ mode: 'codex' }, planned, profileFamily)).toEqual({ cwd: '/w', mode: 'codex' })
  })
})

describe('the answer about the handover', () => {
  it('names what was renamed and nested, and the successor’s parent', () => {
    expect(
      handoverAnswer(
        {
          from: 'f',
          name: 'Lane · Invoice export',
          kind: 'fold',
          changed: true,
          renamed: [
            { id: 'f', name: '(1/2) Lane · Invoice export' },
            { id: 't', name: 'Lane · Invoice export' }
          ],
          nested: [
            { id: 't', under: 'w' },
            { id: 'f', under: 't' }
          ]
        },
        'o'
      )
    ).toEqual({
      from: 'f',
      name: 'Lane · Invoice export',
      kind: 'fold',
      changed: true,
      renamed: [
        { sessionId: 'f', name: '(1/2) Lane · Invoice export' },
        { sessionId: 't', name: 'Lane · Invoice export' }
      ],
      nested: ['t', 'f'],
      parentId: 'o'
    })
  })
})

describe('a handover the server answered with a no, across the bridge', () => {
  const tagged = (tag: string, message: string, more: Record<string, unknown> = {}): Error =>
    Object.assign(new Error(message), { _tag: tag, ...more })

  it('is the server’s sentence, marked, and read back as it was', () => {
    const sentence = 'The tab "Lane · Import/export" holds a role: offer it instead'
    expect(handoverRefusalIn(handoverRefusalMessage(sentence))).toBe(sentence)
    expect(handoverRefusalIn(sentence)).toBeNull()
  })

  it('marks the rule’s refusal and a tab that is gone, and nothing else', () => {
    const read = (error: unknown): string | null =>
      handoverRefusalIn((handoverAnswerError(error) as Error).message)
    expect(read(tagged('HandoverRefused', 'A tab cannot hand over to itself'))).toBe(
      'A tab cannot hand over to itself'
    )
    expect(read(tagged('SessionNotFound', '{}', { id: 'x' }))).toBe(HANDOVER_TAB_GONE)
    const older = Object.assign(new Error('no route'), { _tag: 'HandoverMissing' })
    expect(read(older)).toBe(HANDOVER_SERVER_TOO_OLD)
    const busy = tagged('CapabilityUnavailable', 'EBUSY', { capability: 'sessions' })
    expect(handoverAnswerError(busy)).toBe(busy)
    const silent = new Error('socket hang up')
    expect(handoverAnswerError(silent)).toBe(silent)
  })

  it('says clave_set_work reaches any tab the caller can reach, true on every road', () => {
    expect(SET_WORK_DESCRIPTION).toContain('any other tab you can reach')
    expect(SET_WORK_DESCRIPTION).not.toContain('of this Mac or of a connected Clave server')
  })
})

describe('the rows a successor takes along (PRDCT-5678)', () => {
  it('the successor and the tabs nested under it, never a folded row, before or after the fold', () => {
    const before = [
      { id: 'lead', under: null },
      { id: 'next', under: null },
      { id: 'next-helper', under: 'next' },
      { id: 'lead-helper', under: 'lead' }
    ]
    expect(successorRows(before, 'next', 'lead', ['lead'])).toEqual(['next', 'next-helper'])
    const after = before.map((r) => (r.id === 'lead' ? { ...r, under: 'next' } : r))
    expect(successorRows(after, 'next', 'lead', ['lead'])).toEqual(['next', 'next-helper'])
  })

  it('never the tab taken over from, nor its rows, whatever the fold says', () => {
    // Its rows are what the successor is placed against: moved along, the
    // tab would be moved against itself. A fold already made names none.
    const after = [
      { id: 'next', under: null },
      { id: 'next-helper', under: 'next' },
      { id: 'lead', under: 'next' },
      { id: 'lead-helper', under: 'lead' }
    ]
    expect(successorRows(after, 'next', 'lead', [])).toEqual(['next', 'next-helper'])
    // A role: the tab taken over from is nested nowhere near its successor.
    const role = [
      { id: 'lead', under: null },
      { id: 'next', under: null }
    ]
    expect(successorRows(role, 'next', 'lead', [])).toEqual(['next'])
  })
})

describe('the handover that was not made, in one wording on the three roads', () => {
  // Each road answers a tab open and a handover not made with this one
  // function's sentence: a copy of its words in a road would drift.
  const roads = [
    '../main/mcp/standalone-mcp.ts',
    '../main/mcp/served-session-tools.ts',
    '../renderer/src/lib/mcp-dispatcher.ts'
  ]
  it('is handoverNotMade on every road, and no road holds its words', () => {
    for (const road of roads) {
      const source = readFileSync(path.join(__dirname, road), 'utf8')
      expect(source, road).toMatch(/handoverNotMade\(/)
      expect(source, road).not.toContain('the handover was not made')
    }
    expect(handoverNotMade(new Error('The session keeps no record'))).toBe(
      'The tab is open but the handover was not made: The session keeps no record. Make it with clave_hand_over.'
    )
  })
})

describe('the words of the handover', () => {
  it('the open says what happens to a role, and clave_hand_over that a role is only offered', () => {
    expect(HANDOVER_ARG_DESCRIPTION).toContain(
      'For a tab that holds a role in a wave or a lane, the role is handed over instead, offered and accepted in this one call: the new tab holds the role, the old one is renamed (k/N) <name>, nothing is nested.'
    )
    expect(HANDOVER_ARG_DESCRIPTION).toContain(
      'Not with attachToParent: true, groupId, workspace or resume.'
    )
    expect(HAND_OVER_DESCRIPTION).toContain(
      'A tab that holds a role in a wave or lane offers it: the successor shows as taking over and the holder keeps the role until the successor passes accept: true'
    )
  })
})

describe('who a tab answers: the record first (PRDCT-5678)', () => {
  it('a record that names an opener beats a memory that names another', () => {
    expect(answeredBy({ openedBy: 'B' }, 'A')).toBe('B')
    expect(answeredBy({ openedBy: 'B', spawnedBy: 'N' }, 'A')).toBe('B')
  })
  it('a record with no opener answers the tab it is nested under', () => {
    expect(answeredBy({ spawnedBy: 'N' }, 'A')).toBe('N')
  })
  it('a record that names nobody beats a memory that names somebody', () => {
    expect(answeredBy({}, 'R')).toBeNull()
    expect(answeredBy({ openedBy: null, spawnedBy: null }, 'R')).toBeNull()
  })
  it('no record reads the memory', () => {
    expect(answeredBy(undefined, 'A')).toBe('A')
    expect(answeredBy(null, 'A')).toBe('A')
    expect(answeredBy(undefined, null)).toBeNull()
  })
})
