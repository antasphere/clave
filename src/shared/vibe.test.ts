import { describe, expect, it } from 'vitest'
import {
  VIBE_LADDER,
  VIBE_MODES,
  VIBE_SIGN_IN_HINT,
  isVibeMode,
  stricterVibeMode,
  vibeMode,
  vibeModeArgv,
  vibeProfileFlags,
  vibeAcpProgram,
  vibeChatMode,
  vibeChatPick,
  vibeGoal,
  VIBE_OWN_COMMANDS,
  vibeLaunchModels,
  vibeSessionDir,
  vibeTrustNotice
} from './vibe'

describe("Vibe's approval policies", () => {
  it('lists them the strictest first', () => {
    expect(VIBE_MODES).toEqual(['ask', 'accept-edits', 'smart-approve', 'auto-approve'])
  })

  it('reads its own words, and the two Claude spells differently', () => {
    for (const mode of VIBE_MODES) expect(vibeMode(mode)).toBe(mode)
    expect(vibeMode('acceptEdits')).toBe('accept-edits')
    expect(vibeMode('default')).toBe('ask')
  })

  it('asks on a word it does not know, and never on nothing', () => {
    for (const word of ['plan', 'auto', 'bypassPermissions', 'dontAsk', 'workspace-write', ''])
      expect(vibeMode(word)).toBe('ask')
    expect(vibeMode(undefined)).toBeUndefined()
    expect(vibeMode(null)).toBeUndefined()
    expect(isVibeMode('auto')).toBe(false)
  })

  it('keeps the strictest of several', () => {
    expect(stricterVibeMode('auto-approve', 'accept-edits')).toBe('accept-edits')
    expect(stricterVibeMode('smart-approve', 'accept-edits', 'ask')).toBe('ask')
    expect(stricterVibeMode('smart-approve', undefined)).toBe('smart-approve')
    expect(stricterVibeMode('auto-approve', 'nonsense')).toBe('ask')
    expect(stricterVibeMode(undefined, null)).toBeUndefined()
  })
})

describe('the policy flags of a Vibe profile', () => {
  it('reads every spelling, the last one winning', () => {
    expect(vibeProfileFlags(['--approval-policy', 'ask'])).toEqual({ policy: 'ask', rest: [] })
    expect(vibeProfileFlags(['--approval-policy=smart-approve'])).toEqual({
      policy: 'smart-approve',
      rest: []
    })
    expect(vibeProfileFlags(['--auto-approve']).policy).toBe('auto-approve')
    expect(vibeProfileFlags(['--yolo']).policy).toBe('auto-approve')
    expect(vibeProfileFlags(['--smart-approve']).policy).toBe('smart-approve')
    expect(vibeProfileFlags(['--yolo', '--approval-policy', 'ask']).policy).toBe('ask')
    expect(vibeProfileFlags(['--approval-policy', 'ask', '--yolo']).policy).toBe('auto-approve')
  })

  it('takes an agent flag for a policy only when it names one', () => {
    expect(vibeProfileFlags(['--agent', 'accept-edits'])).toEqual({
      policy: 'accept-edits',
      rest: []
    })
    expect(vibeProfileFlags(['--agent=auto-approve']).policy).toBe('auto-approve')
    expect(vibeProfileFlags(['--agent', 'reviewer', '--add-dir', '/tmp'])).toEqual({
      rest: ['--agent', 'reviewer', '--add-dir', '/tmp']
    })
    expect(vibeProfileFlags(['--agent=reviewer'])).toEqual({ rest: ['--agent=reviewer'] })
  })

  it('keeps every other token in order, and a policy with no value as written', () => {
    expect(vibeProfileFlags(['--trust', '--approval-policy', 'ask', '--add-dir', '/x'])).toEqual({
      policy: 'ask',
      rest: ['--trust', '--add-dir', '/x']
    })
    expect(vibeProfileFlags(['--approval-policy'])).toEqual({ policy: '', rest: [] })
    expect(vibeProfileFlags([])).toEqual({ rest: [] })
  })
})

describe('the policy a Vibe terminal tab runs on', () => {
  it('passes nothing when nothing was said: the profile, else the CLI, decides', () => {
    expect(vibeModeArgv([], {})).toEqual([])
    expect(vibeModeArgv(['--yolo', '--trust'], {})).toEqual(['--yolo', '--trust'])
    expect(vibeModeArgv(['--agent', 'reviewer'], { mode: undefined })).toEqual([
      '--agent',
      'reviewer'
    ])
  })

  it('passes the mode that was named', () => {
    for (const mode of VIBE_MODES)
      expect(vibeModeArgv([], { mode })).toEqual(['--approval-policy', mode])
    expect(vibeModeArgv(['--trust'], { mode: 'acceptEdits' })).toEqual([
      '--trust',
      '--approval-policy',
      'accept-edits'
    ])
  })

  it('asks when the mode named is not one of its own', () => {
    for (const mode of ['plan', 'auto', 'bypassPermissions', 'nonsense'])
      expect(vibeModeArgv([], { mode })).toEqual(['--approval-policy', 'ask'])
  })

  it('never runs a named mode looser than the profile, nor the profile looser than it', () => {
    // A pick that asks more than the profile wins, and the profile's own
    // flag goes: two flags would leave the choice to the CLI's parsing.
    expect(vibeModeArgv(['--yolo', '--trust'], { mode: 'ask' })).toEqual([
      '--trust',
      '--approval-policy',
      'ask'
    ])
    expect(vibeModeArgv(['--approval-policy=auto-approve'], { mode: 'accept-edits' })).toEqual([
      '--approval-policy',
      'accept-edits'
    ])
    // A pick that asks less than the profile does not loosen it.
    expect(vibeModeArgv(['--approval-policy', 'ask'], { mode: 'auto-approve' })).toEqual([
      '--approval-policy',
      'ask'
    ])
    expect(vibeModeArgv(['--agent', 'accept-edits'], { mode: 'smart-approve' })).toEqual([
      '--approval-policy',
      'accept-edits'
    ])
    // A profile policy that is no policy counts as Ask.
    expect(vibeModeArgv(['--approval-policy', 'nonsense'], { mode: 'smart-approve' })).toEqual([
      '--approval-policy',
      'ask'
    ])
  })

  it('runs on auto-approve when the launch is dangerous, whatever else is said', () => {
    expect(vibeModeArgv([], { dangerous: true })).toEqual(['--approval-policy', 'auto-approve'])
    expect(vibeModeArgv(['--approval-policy', 'ask', '--trust'], { dangerous: true })).toEqual([
      '--trust',
      '--approval-policy',
      'auto-approve'
    ])
    expect(vibeModeArgv([], { dangerous: true, mode: 'ask' })).toEqual([
      '--approval-policy',
      'auto-approve'
    ])
    expect(vibeModeArgv([], { dangerous: false, mode: 'ask' })).toEqual([
      '--approval-policy',
      'ask'
    ])
  })
})

describe("where Vibe keeps a session's folder", () => {
  it('is under its home, by the session id', () => {
    expect(vibeSessionDir('/home/a/.vibe', '0000330c-58c6-42d1-b4f8-03bb5d19466a')).toBe(
      '/home/a/.vibe/logs/session/unified/0000330c-58c6-42d1-b4f8-03bb5d19466a'
    )
    expect(vibeSessionDir('/home/a/.vibe/', 'x')).toBe('/home/a/.vibe/logs/session/unified/x')
  })
})

describe('the ladder a Vibe chat runs on', () => {
  it('is the four policies, Ask for an unknown word, auto-approve for no option at all', () => {
    expect(VIBE_LADDER.rungs).toBe(VIBE_MODES)
    expect(VIBE_LADDER.ask).toBe('ask')
    expect(VIBE_LADDER.unsaid).toBe('auto-approve')
  })
})

describe('the policy a Vibe chat starts on', () => {
  it('is auto-approve when the launch is dangerous, over the profile and a named mode', () => {
    expect(vibeChatMode(['--approval-policy', 'ask'], { dangerous: true })).toBe('auto-approve')
    expect(vibeChatMode([], { dangerous: true, mode: 'ask' })).toBe('auto-approve')
  })

  it('is the mode that was named', () => {
    expect(vibeChatMode([], { mode: 'smart-approve' })).toBe('smart-approve')
    expect(vibeChatMode([], { mode: 'auto-approve', dangerous: false })).toBe('auto-approve')
  })

  it("is the profile's own policy when that one asks more than the mode named", () => {
    expect(vibeChatMode(['--approval-policy', 'ask'], { mode: 'auto-approve' })).toBe('ask')
    expect(vibeChatMode(['--approval-policy', 'smart-approve'], { mode: 'accept-edits' })).toBe(
      'accept-edits'
    )
  })

  it("reads Claude's words and an unknown word in Vibe's", () => {
    expect(vibeChatMode([], { mode: 'default' })).toBe('ask')
    expect(vibeChatMode([], { mode: 'bypassPermissions' })).toBe('ask')
    expect(vibeChatMode([], { mode: 'acceptEdits' })).toBe('accept-edits')
  })

  it("is the profile's own policy when nothing was named, Ask for a word that is none", () => {
    expect(vibeChatMode(['--approval-policy', 'smart-approve'], {})).toBe('smart-approve')
    expect(vibeChatMode(['--auto-approve'], {})).toBe('auto-approve')
    expect(vibeChatMode(['--approval-policy', 'nonsense'], {})).toBe('ask')
  })

  it('is nothing at all when nothing was named and the profile names no policy: Vibe decides', () => {
    expect(vibeChatMode([], {})).toBeUndefined()
    expect(vibeChatMode(['--trust'], { mode: null })).toBeUndefined()
    expect(vibeChatMode(['--trust'], { mode: null, dangerous: false })).toBeUndefined()
  })
})

describe('the policy a Vibe chat records as picked', () => {
  it('is the start policy when the launch is dangerous', () => {
    const input = { dangerous: true }
    expect(vibeChatPick(vibeChatMode(['--approval-policy', 'ask'], input), input)).toBe(
      'auto-approve'
    )
  })

  it('is the start policy when a mode was named, the stricter one when the profile asked more', () => {
    expect(vibeChatPick('smart-approve', { mode: 'smart-approve' })).toBe('smart-approve')
    const input = { mode: 'auto-approve' }
    expect(vibeChatPick(vibeChatMode(['--approval-policy', 'ask'], input), input)).toBe('ask')
  })

  it('is nothing when the policy came from the profile alone, or nothing was said', () => {
    expect(
      vibeChatPick(vibeChatMode(['--approval-policy', 'smart-approve'], {}), {})
    ).toBeUndefined()
    expect(vibeChatPick(undefined, {})).toBeUndefined()
    expect(vibeChatPick(undefined, { mode: null, dangerous: false })).toBeUndefined()
  })
})

describe('the program a Vibe chat runs', () => {
  it('is vibe-acp, beside a vibe named by its path', () => {
    expect(vibeAcpProgram(undefined)).toBe('vibe-acp')
    expect(vibeAcpProgram('vibe')).toBe('vibe-acp')
    expect(vibeAcpProgram('/opt/tools/bin/vibe')).toBe('/opt/tools/bin/vibe-acp')
    expect(vibeAcpProgram('./vibe')).toBe('./vibe-acp')
  })

  it('is the vibe-acp on the PATH for a wrapper', () => {
    expect(vibeAcpProgram('/opt/tools/bin/my-vibe')).toBe('vibe-acp')
    expect(vibeAcpProgram('vibe-wrapper')).toBe('vibe-acp')
  })
})

describe('what a Vibe chat says of a folder Vibe does not trust', () => {
  const untrusted = (details: Record<string, unknown>): unknown => ({
    workspace_trust: { status: 'untrusted', details }
  })

  it('says nothing of a trusted folder, an untrusted one with no details, or one with no file', () => {
    expect(vibeTrustNotice(undefined)).toBeNull()
    expect(vibeTrustNotice(null)).toBeNull()
    expect(vibeTrustNotice('untrusted')).toBeNull()
    expect(vibeTrustNotice({ workspace_trust: { status: 'trusted', details: null } })).toBeNull()
    expect(vibeTrustNotice({ workspace_trust: { status: 'session', details: null } })).toBeNull()
    expect(vibeTrustNotice({ workspace_trust: { status: 'untrusted', details: null } })).toBeNull()
    expect(
      vibeTrustNotice(
        untrusted({ detectedFiles: [], repoDetectedFiles: [], settingsPath: '/s/t.toml' })
      )
    ).toBeNull()
  })

  it('says nothing of a folder Vibe trusts, even with details naming files', () => {
    for (const status of ['trusted', 'session'])
      expect(
        vibeTrustNotice({
          workspace_trust: {
            status,
            details: { detectedFiles: ['AGENTS.md'], settingsPath: '/home/a/.vibe/trusted.toml' }
          }
        })
      ).toBeNull()
  })

  it('names the files and where the choice is kept, as vibe-acp 3.2.7 writes them', () => {
    expect(
      vibeTrustNotice(
        untrusted({
          cwd: '/work/project',
          repoRoot: null,
          detectedFiles: ['AGENTS.md'],
          repoDetectedFiles: [],
          repoExplicitlyUntrusted: false,
          settingsPath: '/home/a/.vibe/trusted_folders.toml',
          availableDecisions: ['trust_cwd', 'decline']
        })
      )
    ).toBe(
      "Vibe does not trust this folder, so it runs without the folder's own files (AGENTS.md). To trust it, run vibe in this folder in a terminal and accept its question, then open the chat again. A folder declined earlier is not asked about again: that choice is kept in /home/a/.vibe/trusted_folders.toml."
    )
  })

  it('names a file by its base name, never the folder it sits in', () => {
    const notice = vibeTrustNotice(
      untrusted({ detectedFiles: ['/work/project/.vibe/config.toml'] })
    )
    expect(notice).toContain('(config.toml)')
    expect(notice).not.toContain('/work/project')
  })

  it('names three files at most, then how many more, and a file in both lists once', () => {
    expect(
      vibeTrustNotice(
        untrusted({
          detectedFiles: ['AGENTS.md', '.vibe/config.toml'],
          repoDetectedFiles: ['AGENTS.md', 'VIBE.md', 'tools/a.md', 'tools/b.md']
        })
      )
    ).toContain('(AGENTS.md, config.toml, VIBE.md and 2 more)')
    expect(
      vibeTrustNotice(untrusted({ detectedFiles: ['AGENTS.md'], repoDetectedFiles: ['AGENTS.md'] }))
    ).toContain('(AGENTS.md)')
  })

  it('names where the choice is kept only when Vibe says where', () => {
    for (const settingsPath of [undefined, '', 42, null]) {
      const notice = vibeTrustNotice(untrusted({ detectedFiles: ['AGENTS.md'], settingsPath }))
      expect(notice).toContain('run vibe in this folder in a terminal')
      expect(notice).not.toContain('declined earlier')
    }
  })

  it('reads the wire names alone: the snake_case spelling says nothing', () => {
    expect(
      vibeTrustNotice(
        untrusted({
          detected_files: ['AGENTS.md'],
          repo_detected_files: ['VIBE.md'],
          settings_path: '/home/a/.vibe/trusted_folders.toml'
        })
      )
    ).toBeNull()
  })
})

describe('the way a signed-out Vibe chat says to sign in', () => {
  it('names vibe --setup', () => {
    expect(VIBE_SIGN_IN_HINT).toContain('vibe --setup')
  })
})

describe('the rows a Vibe launch offers', () => {
  it("puts Vibe's own default first, with no id, then each model by its alias and its name", () => {
    expect(
      vibeLaunchModels([
        { id: 'model-a', label: 'Model A' },
        { id: 'model-b', label: 'Model B' }
      ])
    ).toEqual([
      { id: null, label: 'Default', family: 'Default' },
      { id: 'model-a', label: 'Model A', family: 'Model A' },
      { id: 'model-b', label: 'Model B', family: 'Model B' }
    ])
  })

  it('offers the default alone when Vibe lists no model', () => {
    expect(vibeLaunchModels([])).toEqual([{ id: null, label: 'Default', family: 'Default' }])
  })
})

describe("Vibe's goal, as a goal tool's result says it (PRDCT-6853)", () => {
  // The frames as vibe-acp 3.2.7 sent them on 21 December 2026, the paths cut.
  const goal = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    goal_id: 'goal-1455876bbd23875d',
    revision: 1,
    objective_revision: 1,
    objective: 'The four files exist',
    status: 'active',
    status_reason: null,
    token_budget: null,
    tokens_used: 0,
    time_used_seconds: 0,
    created_at: 1797849423043,
    updated_at: 1797849423043,
    ...over
  })
  const result = (tool: string, said: unknown, over: Record<string, unknown> = {}): unknown => ({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'effect-fc14ee4f-44e8-50b9-83ae-5e1f6123ddc5',
    kind: 'other',
    status: 'completed',
    rawOutput: {
      type: 'success',
      content: [{ type: 'text', text: JSON.stringify({ goal: said }) }],
      structured_content: { goal: said, instructions: null, remaining_tokens: null }
    },
    _meta: { tool_name: tool, effect_kind: 'tool' },
    ...over
  })

  it('reads the goal each of the three tools answers with', () => {
    for (const tool of ['vibe.create_goal', 'vibe.update_goal', 'vibe.get_goal'])
      expect(vibeGoal(result(tool, goal()))).toEqual({
        objective: 'The four files exist',
        status: 'active'
      })
  })

  it('reads every status Vibe has: its own four, a budget and an allowance as limited', () => {
    const read = (status: string): string | undefined =>
      vibeGoal(result('vibe.get_goal', goal({ status })))?.status
    expect(['active', 'paused', 'blocked', 'complete'].map(read)).toEqual([
      'active',
      'paused',
      'blocked',
      'complete'
    ])
    expect(read('budget_limited')).toBe('limited')
    expect(read('usage_limited')).toBe('limited')
  })

  it('never reads a word it does not know as active', () => {
    expect(vibeGoal(result('vibe.get_goal', goal({ status: 'archived' })))?.status).toBe('stopped')
    expect(vibeGoal(result('vibe.get_goal', goal({ status: undefined })))?.status).toBe('stopped')
  })

  it('reads null when the tool says the session has no goal', () => {
    expect(vibeGoal(result('vibe.get_goal', null))).toBeNull()
  })

  it('reads nothing off a call that is not a finished goal call', () => {
    // Another tool, whatever its result looks like.
    expect(vibeGoal(result('write_file', goal()))).toBeUndefined()
    expect(vibeGoal(result('mcp.vibe.create_goal', goal()))).toBeUndefined()
    // The call still running, and the call Vibe refused.
    expect(vibeGoal(result('vibe.create_goal', goal(), { status: 'in_progress' }))).toBeUndefined()
    expect(
      vibeGoal(
        result('vibe.create_goal', goal(), {
          status: 'failed',
          rawOutput: 'An unfinished goal already exists.'
        })
      )
    ).toBeUndefined()
    // A result with no goal in it, or a goal with no objective.
    expect(
      vibeGoal(result('vibe.get_goal', goal(), { rawOutput: { type: 'success' } }))
    ).toBeUndefined()
    expect(vibeGoal(result('vibe.get_goal', goal({ objective: '' })))).toBeUndefined()
    expect(vibeGoal(result('vibe.get_goal', 'active'))).toBeUndefined()
    for (const nothing of [undefined, null, 'text', 7, []])
      expect(vibeGoal(nothing)).toBeUndefined()
  })

  it('offers /goal, inserted as the text Vibe takes', () => {
    expect(VIBE_OWN_COMMANDS).toEqual([
      {
        name: 'goal',
        description: 'Set a goal Vibe keeps working on, turn after turn, until it is met',
        insert: '/goal '
      }
    ])
  })
})
