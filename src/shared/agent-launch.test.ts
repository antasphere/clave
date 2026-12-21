import { describe, expect, it } from 'vitest'
import {
  antigravityProfileMode,
  antigravityWindowsArgs,
  BUILT_IN_LAUNCH_PROFILES,
  AGENT_CAPABILITIES,
  buildAgentArgv,
  capturesExchange,
  chatStartEffort,
  exchangeCaptureRefusal,
  chatProfileSource,
  codexProfilePolicy,
  codexRungPolicy,
  profileEffort,
  profileModel,
  profileNamesModel,
  profileSetsPermissions,
  resolveLaunchProfile,
  sanitizeCarriedLaunchProfile,
  sanitizeLaunchProfilePreferences,
  tomlBasicString,
  withStyleText,
  type LaunchProfile,
  type LaunchProfilePreferences
} from './agent-launch'
import { BUILT_IN_STYLES, composeStyleText } from './writing-styles'

const prefs: LaunchProfilePreferences = {
  version: 1,
  customProfiles: [
    {
      id: 'tokenops-claude',
      name: 'Claude through TokenOps',
      family: 'claude',
      command: ['tokenops', 'run', '--', 'env', '-u', 'ANTHROPIC_API_KEY', 'claude'],
      additionalArgs: ['--verbose']
    },
    {
      id: 'work-claude',
      name: 'Work Claude',
      family: 'claude',
      command: ['work-claude'],
      additionalArgs: []
    }
  ],
  globalDefaults: { claude: 'tokenops-claude' },
  workspaceOverrides: { workspace: { claude: 'work-claude' } }
}

describe('a carried launch profile', () => {
  const profile: LaunchProfile = {
    id: 'work',
    name: 'Work',
    family: 'claude',
    command: ['wrapper', 'claude'],
    additionalArgs: ['--verbose']
  }

  it('accepts a custom profile and a chat variant with its source', () => {
    expect(sanitizeCarriedLaunchProfile(profile)).toEqual(profile)
    const chat = { ...profile, id: 'chat:claude:work', sourceProfileId: 'work' }
    expect(sanitizeCarriedLaunchProfile(chat)).toEqual(chat)
    expect(sanitizeCarriedLaunchProfile({ ...profile, id: ' work ', name: ' Work ' })).toEqual(
      profile
    )
  })

  it('requires a carried chat variant id to match its family', () => {
    const codex = {
      id: 'chat:codex:x',
      name: 'X',
      family: 'codex',
      command: ['codex'],
      additionalArgs: []
    }
    expect(sanitizeCarriedLaunchProfile(codex)).toEqual(codex)
    expect(sanitizeCarriedLaunchProfile({ ...codex, id: 'chat:claude:x' })).toBeNull()
  })

  // Lane D (PRDCT-4427): OpenCode's saved profiles have a chat form too.
  it('accepts the chat form of a saved OpenCode profile, for its own family only', () => {
    const opencode = {
      id: 'chat:opencode:x',
      name: 'X (chat)',
      family: 'opencode',
      command: ['opencode'],
      additionalArgs: [],
      sourceProfileId: 'x'
    }
    expect(sanitizeCarriedLaunchProfile(opencode)).toEqual(opencode)
    expect(sanitizeCarriedLaunchProfile({ ...opencode, family: 'codex' })).toBeNull()
    expect(chatProfileSource('chat:opencode:x')).toEqual({ family: 'opencode', id: 'x' })
    expect(chatProfileSource('chat:antigravity:x')).toEqual({ family: 'antigravity', id: 'x' })
    expect(chatProfileSource('chat:terminal:x')).toBeUndefined()
  })

  // Lane D (PRDCT-4427): Pi's saved profiles have a chat form too.
  it('accepts the chat form of a saved Pi profile, its Pi settings kept, for its own family only', () => {
    const pi = {
      id: 'chat:pi:x',
      name: 'X (chat)',
      family: 'pi',
      command: ['pi'],
      additionalArgs: [],
      sourceProfileId: 'x',
      pi: { provider: 'anthropic', model: 'sonnet', thinking: 'high' }
    }
    expect(sanitizeCarriedLaunchProfile(pi)).toEqual(pi)
    expect(sanitizeCarriedLaunchProfile({ ...pi, family: 'opencode' })).toBeNull()
    expect(chatProfileSource('chat:pi:x')).toEqual({ family: 'pi', id: 'x' })
  })

  it.each([
    { command: ['claude', '--model=opus'] },
    { additionalArgs: ['--model', 'opus'] },
    { family: 'other' },
    { command: [] },
    { command: ['claude\u0000'] },
    { name: 'Work\u0001profile' },
    { command: ['x'.repeat(4097)] }
  ])('refuses invalid carried data %j', (changes) => {
    expect(sanitizeCarriedLaunchProfile({ ...profile, ...changes })).toBeNull()
  })

  it('drops builtIn, invalid sources and Pi options on another family', () => {
    expect(
      sanitizeCarriedLaunchProfile({
        ...profile,
        builtIn: true,
        sourceProfileId: '../invalid',
        pi: { provider: 'anthropic', thinking: 'high' }
      })
    ).toEqual(profile)
  })

  it('keeps Pi options only for Pi and leaves stored-profile rules unchanged', () => {
    const pi = { ...profile, family: 'pi', pi: { provider: 'anthropic', thinking: 'high' } }
    expect(sanitizeCarriedLaunchProfile(pi)).toEqual(pi)
    const parsed = sanitizeLaunchProfilePreferences({
      customProfiles: [
        { ...profile, builtIn: true, sourceProfileId: 'work' },
        { ...profile, id: 'chat:claude:work', sourceProfileId: 'work' }
      ]
    })
    expect(parsed.customProfiles).toEqual([profile])
  })
})

describe('launch profile policy', () => {
  it('resolves explicit, workspace, global, then built-in profiles', () => {
    expect(resolveLaunchProfile(prefs, 'claude', 'workspace', 'tokenops-claude').id).toBe(
      'tokenops-claude'
    )
    expect(resolveLaunchProfile(prefs, 'claude', 'workspace').id).toBe('work-claude')
    expect(resolveLaunchProfile(prefs, 'claude', 'other').id).toBe('tokenops-claude')
    expect(resolveLaunchProfile(prefs, 'pi', 'workspace').id).toBe('builtin-pi')
  })

  it('falls back after a selected custom profile is deleted', () => {
    const deleted = { ...prefs, customProfiles: prefs.customProfiles.slice(0, 1) }
    expect(resolveLaunchProfile(deleted, 'claude', 'workspace').id).toBe('tokenops-claude')
  })

  it('drops malformed and conflicting persisted profiles', () => {
    const parsed = sanitizeLaunchProfilePreferences({
      version: 1,
      customProfiles: [
        { id: 'ok', name: 'OK', family: 'pi', command: ['pi'], additionalArgs: ['--color'] },
        { id: 'bad', name: 'Bad', family: 'pi', command: [], additionalArgs: [] },
        {
          id: 'managed',
          name: 'Managed',
          family: 'pi',
          command: ['pi'],
          additionalArgs: ['--session-dir', '/tmp']
        },
        {
          id: 'managed-command',
          name: 'Managed in command',
          family: 'pi',
          command: ['pi', '--session-dir=/tmp'],
          additionalArgs: []
        }
      ],
      globalDefaults: { pi: 'ok' },
      workspaceOverrides: {}
    })
    expect(parsed.customProfiles.map((profile) => profile.id)).toEqual(['ok'])
  })
})

describe('agent argv', () => {
  it('adds the Clave-owned YOLO flag to elevated Codex sessions', () => {
    expect(
      buildAgentArgv({
        kind: 'codex',
        profile: {
          id: 'codex',
          name: 'Codex',
          family: 'codex',
          command: ['codex'],
          additionalArgs: []
        },
        dangerousMode: true,
        model: 'gpt-5.5'
      })
    ).toEqual([
      'codex',
      '--yolo',
      '-m',
      'gpt-5.5',
      '-c',
      'tui.terminal_title=["app-name","status","spinner"]'
    ])
  })

  it('resumes a Codex thread through the resume subcommand, the id last', () => {
    const profile = {
      id: 'codex',
      name: 'Codex',
      family: 'codex' as const,
      command: ['codex'],
      additionalArgs: ['--search']
    }
    expect(
      buildAgentArgv({
        kind: 'codex',
        profile,
        resumeSessionId: 'thread-1',
        dangerousMode: true,
        model: 'gpt-5.5'
      })
    ).toEqual([
      'codex',
      '--search',
      'resume',
      '--dangerously-bypass-approvals-and-sandbox',
      '-m',
      'gpt-5.5',
      '-c',
      'tui.terminal_title=["app-name","status","spinner"]',
      'thread-1'
    ])
    expect(buildAgentArgv({ kind: 'codex', profile, resumeSessionId: 'thread-1' })).toEqual([
      'codex',
      '--search',
      'resume',
      '-c',
      'tui.terminal_title=["app-name","status","spinner"]',
      'thread-1'
    ])
  })

  it('preserves the TokenOps command vector and appends Clave-owned Claude args', () => {
    const profile = prefs.customProfiles[0]
    expect(
      buildAgentArgv({
        kind: 'claude',
        profile,
        sessionId: 'session-1',
        model: 'opus',
        claudeSettings: '{"hooks":{}}',
        mcpConfigPath: '/tmp/clave mcp.json',
        initialPrompt: '-fix this'
      })
    ).toEqual([
      'tokenops',
      'run',
      '--',
      'env',
      '-u',
      'ANTHROPIC_API_KEY',
      'claude',
      '--verbose',
      '--session-id',
      'session-1',
      '--model',
      'opus',
      '--settings',
      '{"hooks":{}}',
      '--mcp-config',
      '/tmp/clave mcp.json',
      '--',
      '-fix this'
    ])
  })

  it('builds new and resumed Pi sessions with managed provider settings', () => {
    const profile = {
      id: 'pi-work',
      name: 'Pi work',
      family: 'pi' as const,
      command: ['pi'],
      additionalArgs: ['--no-skills']
    }
    expect(
      buildAgentArgv({
        kind: 'pi',
        profile,
        sessionId: 'pi-id',
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        thinking: 'high',
        piStateExtensionPath: '/app/pi-state.js',
        initialPrompt: 'hello'
      })
    ).toEqual([
      'pi',
      '--no-skills',
      '--provider',
      'anthropic',
      '--model',
      'claude-sonnet-4',
      '--thinking',
      'high',
      '--session-id',
      'pi-id',
      '--extension',
      '/app/pi-state.js',
      '--',
      'hello'
    ])
    expect(
      buildAgentArgv({
        kind: 'pi',
        profile,
        resumeSessionId: 'pi-id',
        provider: 'openai',
        model: 'gpt-5'
      })
    ).toEqual([
      'pi',
      '--no-skills',
      '--provider',
      'openai',
      '--model',
      'gpt-5',
      '--session',
      'pi-id'
    ])
  })

  it("launches OpenCode's TUI with the flags it has: --session, --auto, --prompt, never a model", () => {
    const profile = BUILT_IN_LAUNCH_PROFILES.find((p) => p.family === 'opencode')!
    expect(profile.command).toEqual(['opencode'])
    expect(buildAgentArgv({ kind: 'opencode', profile, model: 'x/y' })).toEqual(['opencode'])
    // PRDCT-4551: a fresh terminal on the session Clave named, which
    // `--session` creates; a resume wins over it.
    expect(buildAgentArgv({ kind: 'opencode', profile, sessionId: 'ses_fresh' })).toEqual([
      'opencode',
      '--session',
      'ses_fresh'
    ])
    expect(
      buildAgentArgv({
        kind: 'opencode',
        profile,
        sessionId: 'ses_fresh',
        resumeSessionId: 'ses_old'
      })
    ).toEqual(['opencode', '--session', 'ses_old'])
    expect(
      buildAgentArgv({
        kind: 'opencode',
        profile,
        resumeSessionId: 'ses_abc',
        dangerousMode: true,
        initialPrompt: 'hello'
      })
    ).toEqual(['opencode', '--session', 'ses_abc', '--auto', '--prompt', 'hello'])
    const auto = { ...profile, id: 'oc-auto', builtIn: false, additionalArgs: ['--auto'] }
    expect(buildAgentArgv({ kind: 'opencode', profile: auto, dangerousMode: true })).toEqual([
      'opencode',
      '--auto'
    ])
    // A tab's connection and model ride in its environment, read only by a
    // standalone TUI (PRDCT-4496): pushed once, never twice.
    expect(buildAgentArgv({ kind: 'opencode', profile, opencodeStandalone: true })).toEqual([
      'opencode',
      '--standalone'
    ])
    const standalone = {
      ...profile,
      id: 'oc-standalone',
      builtIn: false,
      additionalArgs: ['--standalone']
    }
    expect(
      buildAgentArgv({ kind: 'opencode', profile: standalone, opencodeStandalone: true })
    ).toEqual(['opencode', '--standalone'])
    expect(buildAgentArgv({ kind: 'opencode', profile, opencodeStandalone: false })).toEqual([
      'opencode'
    ])
    const managed = { ...profile, id: 'oc-bad', builtIn: false, additionalArgs: ['--prompt=x'] }
    expect(() => buildAgentArgv({ kind: 'opencode', profile: managed })).toThrow(
      'Clave-managed flag'
    )
    // PRDCT-4507: OpenCode is handed Clave's tools; the rest stays explicit.
    expect(AGENT_CAPABILITIES.opencode).toEqual({
      claveTools: 'supported',
      exchangeCapture: 'unsupported',
      blockedState: 'unsupported'
    })
  })

  it('keeps unsupported Pi capabilities explicit, Clave tools supported (PRDCT-4507)', () => {
    expect(AGENT_CAPABILITIES.antigravity.claveTools).toBe('unsupported')
    expect(AGENT_CAPABILITIES.pi).toEqual({
      claveTools: 'supported',
      exchangeCapture: 'unsupported',
      blockedState: 'unsupported'
    })
  })
})

describe('Codex profile policy', () => {
  const codex = (command: string[], additionalArgs: string[] = []): LaunchProfile => ({
    id: 'p',
    name: 'P',
    family: 'codex',
    command,
    additionalArgs
  })
  it('reads yolo, and its long spelling, as full access without approvals', () => {
    const full = { sandbox: 'danger-full-access', approvalPolicy: 'never' }
    expect(codexProfilePolicy(codex(['codex', '--yolo']))).toEqual(full)
    expect(
      codexProfilePolicy(codex(['codex'], ['--dangerously-bypass-approvals-and-sandbox']))
    ).toEqual(full)
  })
  it('reads the sandbox and approval flags in both spellings, the later winning', () => {
    expect(
      codexProfilePolicy(
        codex(['codex', '-s', 'workspace-write'], ['--ask-for-approval=untrusted'])
      )
    ).toEqual({ sandbox: 'workspace-write', approvalPolicy: 'untrusted' })
    expect(
      codexProfilePolicy(codex(['codex', '--yolo'], ['--sandbox=read-only', '-a', 'on-request']))
    ).toEqual({ sandbox: 'read-only', approvalPolicy: 'on-request' })
  })
  it('routes approvals to the reviewer for approve-for-me', () => {
    expect(codexProfilePolicy(codex(['codex', '--approve-for-me']))).toEqual({
      sandbox: 'workspace-write',
      approvalsReviewer: 'auto_review'
    })
  })
  it('asks for nothing when the profile names no permission, or an unknown value', () => {
    expect(codexProfilePolicy(codex(['env', '-u', 'OPENAI_API_KEY', 'codex']))).toEqual({})
    expect(codexProfilePolicy(codex(['codex', '-s', 'everything', '-a']))).toEqual({})
  })
})

describe('the permission default reaches the argv (PRDCT-4424)', () => {
  const TITLE = 'tui.terminal_title=["app-name","status","spinner"]'
  const profileOf = (family: LaunchProfile['family'], command: string): LaunchProfile => ({
    id: `builtin-${family}`,
    name: family,
    family,
    command: [command],
    additionalArgs: []
  })
  const claude = profileOf('claude', 'claude')
  const codex = profileOf('codex', 'codex')
  const agy = profileOf('antigravity', 'agy')
  const pi = profileOf('pi', 'pi')

  it('claude: a rung is --permission-mode, bypass is the skip flag and never a mode', () => {
    expect(
      buildAgentArgv({ kind: 'claude', profile: claude, permissionMode: 'acceptEdits' })
    ).toEqual(['claude', '--permission-mode', 'acceptEdits'])
    expect(buildAgentArgv({ kind: 'claude', profile: claude, permissionMode: 'default' })).toEqual([
      'claude',
      '--permission-mode',
      'manual'
    ])
    expect(
      buildAgentArgv({ kind: 'claude', profile: claude, permissionMode: 'bypassPermissions' })
    ).toEqual(['claude', '--dangerously-skip-permissions'])
    expect(
      buildAgentArgv({
        kind: 'claude',
        profile: claude,
        permissionMode: 'plan',
        dangerousMode: true
      })
    ).toEqual(['claude', '--dangerously-skip-permissions'])
  })

  it("claude: a profile's own mode wins over the default rung, bypass included; a rung off the ladder is dropped", () => {
    const planned: LaunchProfile = { ...claude, additionalArgs: ['--permission-mode', 'plan'] }
    expect(
      buildAgentArgv({ kind: 'claude', profile: planned, permissionMode: 'acceptEdits' })
    ).toEqual(['claude', '--permission-mode', 'plan'])
    expect(
      buildAgentArgv({ kind: 'claude', profile: planned, permissionMode: 'bypassPermissions' })
    ).toEqual(['claude', '--permission-mode', 'plan'])
    // Cmd+Y is explicit: it still wins over the profile's mode.
    expect(buildAgentArgv({ kind: 'claude', profile: planned, dangerousMode: true })).toEqual([
      'claude',
      '--permission-mode',
      'plan',
      '--dangerously-skip-permissions'
    ])
    // The wire takes any rung name now; Claude is handed its own alone.
    expect(
      buildAgentArgv({ kind: 'claude', profile: claude, permissionMode: 'workspace-write' })
    ).toEqual(['claude'])
    expect(buildAgentArgv({ kind: 'claude', profile: claude, permissionMode: 'dontAsk' })).toEqual([
      'claude',
      '--permission-mode',
      'dontAsk'
    ])
  })

  it("codex: a profile's own sandbox or approval flags win over the default rung", () => {
    const own: LaunchProfile = { ...codex, additionalArgs: ['--sandbox', 'read-only'] }
    expect(
      buildAgentArgv({ kind: 'codex', profile: own, permissionMode: 'workspace-write' })
    ).toEqual(['codex', '--sandbox', 'read-only', '-c', TITLE])
    const yolo: LaunchProfile = { ...codex, additionalArgs: ['--yolo'] }
    expect(buildAgentArgv({ kind: 'codex', profile: yolo, permissionMode: 'read-only' })).toEqual([
      'codex',
      '--yolo',
      '-c',
      TITLE
    ])
  })

  it('codex: a rung is --sandbox, full access turns approvals off too', () => {
    expect(buildAgentArgv({ kind: 'codex', profile: codex, permissionMode: 'read-only' })).toEqual([
      'codex',
      '--sandbox',
      'read-only',
      '-c',
      TITLE
    ])
    expect(
      buildAgentArgv({ kind: 'codex', profile: codex, permissionMode: 'danger-full-access' })
    ).toEqual([
      'codex',
      '--sandbox',
      'danger-full-access',
      '--ask-for-approval',
      'never',
      '-c',
      TITLE
    ])
  })

  it('codex: on a resume the rung goes before the thread id, as the approvals flag does', () => {
    expect(
      buildAgentArgv({
        kind: 'codex',
        profile: codex,
        resumeSessionId: 'thread-1',
        permissionMode: 'workspace-write',
        model: 'gpt-5.5'
      })
    ).toEqual([
      'codex',
      'resume',
      '--sandbox',
      'workspace-write',
      '-m',
      'gpt-5.5',
      '-c',
      TITLE,
      'thread-1'
    ])
  })

  it('codex: dangerous mode keeps its own flag and ignores the rung; a non-rung is dropped', () => {
    expect(
      buildAgentArgv({
        kind: 'codex',
        profile: codex,
        permissionMode: 'read-only',
        dangerousMode: true
      })
    ).toEqual(['codex', '--yolo', '-c', TITLE])
    expect(
      buildAgentArgv({ kind: 'codex', profile: codex, permissionMode: 'acceptEdits' })
    ).toEqual(['codex', '-c', TITLE])
  })

  it("antigravity: a profile's own --mode holds when no mode was resolved", () => {
    const own: LaunchProfile = { ...agy, additionalArgs: ['--mode', 'plan'] }
    expect(buildAgentArgv({ kind: 'antigravity', profile: own })).toEqual(['agy', '--mode', 'plan'])
  })

  it('antigravity: a rung of its ladder is --mode, anything else is dropped', () => {
    expect(
      buildAgentArgv({
        kind: 'antigravity',
        profile: agy,
        permissionMode: 'plan',
        initialPrompt: 'hi'
      })
    ).toEqual(['agy', '--mode', 'plan', '-i', 'hi'])
    // A mode that is no rung was still said: it asks, it never falls to Auto.
    expect(
      buildAgentArgv({ kind: 'antigravity', profile: agy, permissionMode: 'read-only' })
    ).toEqual(['agy', '--settings', '{"agentMode":""}'])
  })

  it('antigravity: Ask is never `--mode default`, the profile’s own included', () => {
    const ask = ['agy', '--settings', '{"agentMode":""}']
    expect(
      buildAgentArgv({ kind: 'antigravity', profile: agy, permissionMode: 'default' })
    ).toEqual(ask)
    const own: LaunchProfile = { ...agy, additionalArgs: ['--mode', 'default'] }
    expect(buildAgentArgv({ kind: 'antigravity', profile: own })).toEqual(ask)
  })

  it('antigravity: Windows follows the same rule', () => {
    expect(antigravityWindowsArgs({ mode: 'plan', model: 'gemini-4-neon', effort: 'low' })).toEqual(
      ['/c', 'agy', '--mode', 'plan', '--model', 'gemini-4-neon', '--effort', 'low']
    )
    expect(antigravityWindowsArgs({ mode: 'default', resumeSessionId: 'c1' })).toEqual([
      '/c',
      'agy',
      '--settings',
      '{"agentMode":""}',
      '--conversation',
      'c1'
    ])
  })

  it('antigravity: the tab’s Plan wins over a profile’s Auto', () => {
    const own: LaunchProfile = { ...agy, additionalArgs: ['--mode', 'auto'] }
    expect(buildAgentArgv({ kind: 'antigravity', profile: own, permissionMode: 'plan' })).toEqual([
      'agy',
      '--mode',
      'plan'
    ])
  })

  it('antigravity: resumes a conversation with --conversation, the id its ACP server opened', () => {
    expect(
      buildAgentArgv({
        kind: 'antigravity',
        profile: agy,
        permissionMode: 'plan',
        resumeSessionId: '70ec1049-f3e9-46a9-bd24-382267964044'
      })
    ).toEqual(['agy', '--mode', 'plan', '--conversation', '70ec1049-f3e9-46a9-bd24-382267964044'])
  })

  it('antigravity: a model is --model and a level --effort, before the conversation', () => {
    expect(
      buildAgentArgv({
        kind: 'antigravity',
        profile: agy,
        model: 'claude-opus-5-5',
        effort: 'low',
        resumeSessionId: 'c1',
        initialPrompt: 'hi'
      })
    ).toEqual([
      'agy',
      '--model',
      'claude-opus-5-5',
      '--effort',
      'low',
      '--conversation',
      'c1',
      '-i',
      'hi'
    ])
    expect(buildAgentArgv({ kind: 'antigravity', profile: agy, effort: '--sandbox' })).toEqual([
      'agy'
    ])
  })

  it("antigravity: a saved profile's own --mode is the rung its chat starts on", () => {
    expect(antigravityProfileMode({ ...agy, additionalArgs: ['--mode', 'plan'] })).toBe('plan')
    expect(antigravityProfileMode({ ...agy, additionalArgs: ['--mode=accept-edits'] })).toBe(
      'accept-edits'
    )
    expect(antigravityProfileMode({ ...agy, additionalArgs: ['--mode', 'yolo'] })).toBeUndefined()
    expect(antigravityProfileMode({ ...agy, additionalArgs: ['--mode'] })).toBeUndefined()
    expect(antigravityProfileMode(agy)).toBeUndefined()
  })

  it('pi: ignores it', () => {
    expect(
      buildAgentArgv({ kind: 'pi', profile: pi, sessionId: 'pi-1', permissionMode: 'acceptEdits' })
    ).toEqual(['pi', '--session-id', 'pi-1'])
  })

  it("codex chat: a rung's thread policy", () => {
    expect(codexRungPolicy('read-only')).toEqual({
      sandbox: 'read-only',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user'
    })
    expect(codexRungPolicy('workspace-write')?.approvalPolicy).toBe('on-request')
    expect(codexRungPolicy('danger-full-access')).toMatchObject({
      sandbox: 'danger-full-access',
      approvalPolicy: 'never'
    })
    expect(codexRungPolicy('never')).toBeUndefined()
    expect(codexRungPolicy(undefined)).toBeUndefined()
  })
})

// PRDCT-4507: every capture road asks the table, never a list of modes.
describe('a writing style reaches each harness its own way (PRDCT-5166)', () => {
  const TITLE = 'tui.terminal_title=["app-name","status","spinner"]'
  const profileOf = (family: LaunchProfile['family'], command: string): LaunchProfile => ({
    id: `builtin-${family}`,
    name: family,
    family,
    command: [command],
    additionalArgs: []
  })
  const STYLE = 'Answer first.\nSay "done" when `npm test` passes.'

  it("claude: the style after the launch's own line, in one --append-system-prompt", () => {
    const own = 'You are a routine run.'
    expect(withStyleText(own, STYLE)).toBe(`${own}\n\n${STYLE}`)
    expect(withStyleText(undefined, STYLE)).toBe(STYLE)
    expect(withStyleText(own, undefined)).toBe(own)
    expect(withStyleText(undefined, undefined)).toBeUndefined()
    const argv = buildAgentArgv({
      kind: 'claude',
      profile: profileOf('claude', 'claude'),
      sessionId: 'sid',
      appendSystemPrompt: withStyleText(own, STYLE)
    })
    expect(argv).toEqual([
      'claude',
      '--session-id',
      'sid',
      '--append-system-prompt',
      `${own}\n\n${STYLE}`
    ])
  })

  it('pi: --append-system-prompt with the text, and nothing without one', () => {
    const pi = profileOf('pi', 'pi')
    expect(
      buildAgentArgv({ kind: 'pi', profile: pi, sessionId: 'sid', appendSystemPrompt: STYLE })
    ).toEqual(['pi', '--session-id', 'sid', '--append-system-prompt', STYLE])
    expect(buildAgentArgv({ kind: 'pi', profile: pi, sessionId: 'sid' })).toEqual([
      'pi',
      '--session-id',
      'sid'
    ])
  })

  it('codex: developer_instructions as a TOML string, its newline escaped, the thread id still last', () => {
    const codex = profileOf('codex', 'codex')
    const config = `developer_instructions=${JSON.stringify(STYLE)}`
    expect(config).not.toContain('\n')
    expect(config).toContain('\\n')
    expect(buildAgentArgv({ kind: 'codex', profile: codex, developerInstructions: STYLE })).toEqual(
      ['codex', '-c', TITLE, '-c', config]
    )
    const resumed = buildAgentArgv({
      kind: 'codex',
      profile: codex,
      resumeSessionId: 'thread-1',
      developerInstructions: STYLE
    })
    expect(resumed).toEqual(['codex', 'resume', '-c', TITLE, '-c', config, 'thread-1'])
    expect(resumed[resumed.length - 1]).toBe('thread-1')
  })

  describe('the TOML string Codex reads the instructions as', () => {
    /** What TOML refuses in a basic string: a raw control character other
     *  than tab, and an escape of a surrogate, no Unicode scalar value. */
    const rawControl = (value: string): boolean =>
      [...value].some((char) => {
        const code = char.codePointAt(0)!
        return (code < 0x20 && code !== 0x09) || code === 0x7f
      })
    const SURROGATE_ESCAPE = /\\u[dD][89a-fA-F][0-9a-fA-F]{2}/
    const tomlSafe = (value: string): void => {
      expect(rawControl(value)).toBe(false)
      expect(value).not.toMatch(SURROGATE_ESCAPE)
      expect(value.startsWith('"') && value.endsWith('"')).toBe(true)
    }

    it('escapes U+007F and puts U+FFFD for a lone surrogate, read back to the text', () => {
      const text = `Delete\u007Fhere, a lone \uD83D and \uDE00, a pair \uD83D\uDE00, a tab\tand a\nline.`
      // JSON alone gives TOML what it refuses: that is the case held.
      expect(rawControl(JSON.stringify(text))).toBe(true)
      expect(JSON.stringify(text)).toMatch(SURROGATE_ESCAPE)
      const value = tomlBasicString(text)
      tomlSafe(value)
      expect(value).toContain('\\u007F')
      expect(JSON.parse(value)).toBe(
        `Delete\u007Fhere, a lone \uFFFD and \uFFFD, a pair \uD83D\uDE00, a tab\tand a\nline.`
      )
    })

    it("holds every built-in style's text, read back exactly", () => {
      for (const style of BUILT_IN_STYLES) {
        const text = composeStyleText(style)
        const value = tomlBasicString(text)
        tomlSafe(value)
        expect(JSON.parse(value)).toBe(text)
      }
    })

    it('is the value on the command line', () => {
      const text = 'Mark\u007F, half \uD800.'
      const argv = buildAgentArgv({
        kind: 'codex',
        profile: profileOf('codex', 'codex'),
        developerInstructions: text
      })
      expect(argv.at(-1)).toBe(`developer_instructions=${tomlBasicString(text)}`)
      tomlSafe(argv.at(-1)!.slice('developer_instructions='.length))
    })
  })

  it('no flag for any harness without a style', () => {
    expect(buildAgentArgv({ kind: 'codex', profile: profileOf('codex', 'codex') })).toEqual([
      'codex',
      '-c',
      TITLE
    ])
    expect(buildAgentArgv({ kind: 'claude', profile: profileOf('claude', 'claude') })).toEqual([
      'claude'
    ])
  })
})

describe('capturesExchange', () => {
  it('answers the harness table, aliases included, and never for a terminal or an unknown mode', () => {
    for (const [mode, capability] of Object.entries(AGENT_CAPABILITIES))
      expect(capturesExchange(mode), mode).toBe(capability.exchangeCapture === 'supported')
    expect(capturesExchange('claude-agents')).toBe(capturesExchange('claude'))
    expect(capturesExchange('gemini')).toBe(capturesExchange('antigravity'))
    expect(capturesExchange('terminal')).toBe(false)
    expect(capturesExchange('nope')).toBe(false)
    expect(exchangeCaptureRefusal('opencode')).toBe(
      'OpenCode exchange capture is not supported yet'
    )
  })
})

describe('the effort and the model a profile names itself (#423, PRDCT-5505)', () => {
  const claude = (command: string[], additionalArgs: string[] = []): LaunchProfile => ({
    id: 'p',
    name: 'P',
    family: 'claude',
    command,
    additionalArgs
  })
  const codex = (additionalArgs: string[]): LaunchProfile => ({
    id: 'p',
    name: 'P',
    family: 'codex',
    command: ['codex'],
    additionalArgs
  })

  it("reads Claude's --effort in both spellings, the later winning, and a variable its wrapper sets over both", () => {
    expect(profileEffort(claude(['claude'], ['--effort', 'low']))).toBe('low')
    expect(profileEffort(claude(['claude'], ['--effort=xhigh']))).toBe('xhigh')
    expect(profileEffort(claude(['claude', '--effort', 'low'], ['--effort', 'max']))).toBe('max')
    expect(
      profileEffort(
        claude(['env', 'CLAUDE_CODE_EFFORT_LEVEL=medium', 'claude'], ['--effort', 'max'])
      )
    ).toBe('medium')
    expect(
      profileEffort(claude(['/usr/bin/env', 'A=1', 'CLAUDE_CODE_EFFORT_LEVEL=low', 'claude']))
    ).toBe('low')
  })

  it('takes no word past the program for a variable, nor a value that is not a level', () => {
    // An argument of the program is the program's, not its environment.
    expect(profileEffort(claude(['claude', 'CLAUDE_CODE_EFFORT_LEVEL=low']))).toBeUndefined()
    expect(profileEffort(claude(['env', 'claude', 'CLAUDE_CODE_EFFORT_LEVEL=low']))).toBeUndefined()
    expect(profileEffort(claude(['claude'], ['--effort', 'Max!']))).toBeUndefined()
    expect(profileEffort(claude(['claude'], ['--verbose']))).toBeUndefined()
    expect(profileEffort(undefined)).toBeUndefined()
  })

  it("reads Codex's model_reasoning_effort in every spelling its CLI takes, quoted or not, the later winning", () => {
    for (const args of [
      ['-c', 'model_reasoning_effort="low"'],
      ['-c', "model_reasoning_effort='low'"],
      ['--config', 'model_reasoning_effort=low'],
      ['--config=model_reasoning_effort = "low"'],
      ['-cmodel_reasoning_effort="low"'],
      ['-c=model_reasoning_effort=low'],
      ['-c', 'model_reasoning_effort="high"', '-c', 'model_reasoning_effort="low"']
    ])
      expect(profileEffort(codex(args)), args.join(' ')).toBe('low')
    // Another key, or a key that only ends the same way, names no effort.
    expect(profileEffort(codex(['-c', 'model="gpt-a"']))).toBeUndefined()
    expect(profileEffort(codex(['-c', 'plan_model_reasoning_effort=low']))).toBeUndefined()
  })

  it("reads the model in Claude's ANTHROPIC_MODEL and Codex's config, and none for another harness", () => {
    expect(profileModel(claude(['env', 'ANTHROPIC_MODEL=claude-haiku-4-5', 'claude']))).toBe(
      'claude-haiku-4-5'
    )
    expect(profileModel(claude(['claude', 'ANTHROPIC_MODEL=claude-haiku-4-5']))).toBeUndefined()
    expect(profileModel(codex(['-c', 'model="gpt-a"']))).toBe('gpt-a')
    expect(profileModel(codex(['-c', 'model="not a model"']))).toBeUndefined()
    // Claude's default alias names no model.
    expect(profileModel(claude(['env', 'ANTHROPIC_MODEL=default', 'claude']))).toBeUndefined()
    expect(
      profileModel({ id: 'p', name: 'P', family: 'pi', command: ['pi'], additionalArgs: [] })
    ).toBeUndefined()
  })

  it('starts a chat on the named effort, else the profile’s, else the last pick, a Claude variable first', () => {
    const flag = claude(['claude'], ['--effort', 'low'])
    const variable = claude(['env', 'CLAUDE_CODE_EFFORT_LEVEL=low', 'claude'])
    expect(chatStartEffort({ named: 'max', profile: flag, remembered: 'high' })).toBe('max')
    expect(chatStartEffort({ profile: flag, remembered: 'high' })).toBe('low')
    expect(chatStartEffort({ profile: claude(['claude']), remembered: 'high' })).toBe('high')
    expect(chatStartEffort({ named: 'max', profile: variable, remembered: 'high' })).toBe('low')
    expect(chatStartEffort({})).toBeUndefined()
  })
})

// The lane's verifier, round 1 (F5, F6): Claude Code 2.1.333 lowercases its
// effort variable, takes its five levels and `med`, lets `auto`, `unset` or a
// number decide at no level, and ignores any other value, `--effort` then in
// charge; a model Clave does not pass on (a Vertex id) is still the profile's.
describe("a Claude profile's effort variable, read as the CLI reads it (PRDCT-5505, round 1)", () => {
  const variable = (value: string, additionalArgs: string[] = []): LaunchProfile => ({
    id: 'p',
    name: 'P',
    family: 'claude',
    command: ['env', `CLAUDE_CODE_EFFORT_LEVEL=${value}`, 'claude'],
    additionalArgs
  })

  it('takes one of its levels whatever the case, and med for medium, over a named effort', () => {
    expect(chatStartEffort({ named: 'max', profile: variable('HIGH') })).toBe('high')
    expect(chatStartEffort({ named: 'max', profile: variable('med') })).toBe('medium')
    expect(profileEffort(variable(' XHigh '))).toBe('xhigh')
  })

  it('starts on no level when the variable decides at one Clave cannot name', () => {
    for (const value of ['auto', 'unset', 'UNSET', '31999']) {
      expect(
        chatStartEffort({ named: 'max', profile: variable(value), remembered: 'low' }),
        value
      ).toBeUndefined()
      expect(profileEffort(variable(value, ['--effort', 'low'])), value).toBeUndefined()
    }
  })

  it('leaves a value the CLI ignores to the flags, the named effort first', () => {
    expect(chatStartEffort({ named: 'max', profile: variable('minimal') })).toBe('max')
    expect(chatStartEffort({ profile: variable('turbo', ['--effort', 'low']) })).toBe('low')
    expect(chatStartEffort({ profile: variable(''), remembered: 'high' })).toBe('high')
    expect(profileEffort(variable('minimal', ['--effort', 'low']))).toBe('low')
  })

  // Every row was measured on Claude Code 2.1.333 itself on 1 December 2026,
  // through its own settings answer with no message sent: the variable set
  // to the value, `--effort` to the flag, and the level it said it applied
  // (null: none). The lane's verifier read the CLI's code as not trimming the
  // variable (round 2); the CLI trims it.
  it('starts every chat on the level the CLI itself applies, value by value (measured)', () => {
    const measured: Array<[value: string, flag: string, applied: string | null]> = [
      ['low', 'high', 'low'],
      ['medium', 'high', 'medium'],
      ['high', 'low', 'high'],
      ['max', 'low', 'max'],
      ['xhigh', 'low', 'xhigh'],
      ['HIGH', 'low', 'high'],
      ['med', 'low', 'medium'],
      [' high', 'max', 'high'],
      ['high ', 'max', 'high'],
      [' XHigh ', 'low', 'xhigh'],
      ['auto', 'high', null],
      ['unset', 'high', null],
      [' auto', 'max', null],
      ['unset ', 'max', null],
      ['5', 'high', null],
      [' 5', 'max', null],
      ['-5', 'max', null],
      ['+5', 'max', null],
      ['12abc', 'max', null],
      ['3.5', 'max', null],
      ['1e3', 'max', null],
      ['minimal', 'max', 'max'],
      ['ultracode', 'max', 'max'],
      ['', 'max', 'max'],
      ['   ', 'max', 'max']
    ]
    for (const [value, flag, applied] of measured)
      expect(
        chatStartEffort({ named: flag, profile: variable(value), remembered: 'medium' }) ?? null,
        JSON.stringify(value)
      ).toBe(applied)
  })

  it('knows a profile names a model even when Clave does not pass it on', () => {
    const named = (value: string): LaunchProfile => ({
      id: 'p',
      name: 'P',
      family: 'claude',
      command: ['env', `ANTHROPIC_MODEL=${value}`, 'claude'],
      additionalArgs: []
    })
    expect(profileNamesModel(named('claude-sonnet-4-5@20250929'))).toBe(true)
    expect(profileModel(named('claude-sonnet-4-5@20250929'))).toBeUndefined()
    expect(profileNamesModel(named('default'))).toBe(true)
    expect(profileNamesModel(named(''))).toBe(false)
    expect(profileNamesModel(named('claude-haiku-4-5'))).toBe(true)
    expect(
      profileNamesModel({
        id: 'p',
        name: 'P',
        family: 'claude',
        command: ['claude'],
        additionalArgs: []
      })
    ).toBe(false)
    expect(
      profileNamesModel({
        id: 'p',
        name: 'P',
        family: 'codex',
        command: ['codex'],
        additionalArgs: ['-c', 'model="gpt-5.1@tier"']
      })
    ).toBe(true)
  })
})

describe('Mistral Vibe argv (`vibe` 3.2.7)', () => {
  const ID = '0b7a3c1e-4d2f-4a8b-9c6d-1e2f3a4b5c6d'
  const vibe = BUILT_IN_LAUNCH_PROFILES.find((p) => p.family === 'vibe')!
  const withArgs = (additionalArgs: string[]): LaunchProfile => ({
    id: 'own-vibe',
    name: 'Own Vibe',
    family: 'vibe',
    command: ['vibe'],
    additionalArgs
  })

  it('a fresh tab starts under the id Clave named, on Vibe’s own default policy', () => {
    expect(buildAgentArgv({ kind: 'vibe', profile: vibe, sessionId: ID })).toEqual([
      'vibe',
      '--session-id',
      ID
    ])
  })

  it('a resumed tab is --resume, with no model, level or new id', () => {
    expect(
      buildAgentArgv({
        kind: 'vibe',
        profile: vibe,
        sessionId: 'not-used',
        resumeSessionId: ID,
        model: 'devstral-2',
        effort: 'high'
      })
    ).toEqual(['vibe', '--resume', ID])
  })

  it('a level that is not an effort word is not passed', () => {
    for (const effort of ['--yolo', 'High', 'high; rm', '']) {
      expect(
        buildAgentArgv({ kind: 'vibe', profile: vibe, sessionId: ID, model: 'devstral-2', effort })
      ).toEqual(['vibe', '--session-id', ID, '--model', 'devstral-2'])
    }
  })

  it('dangerous runs on auto-approve', () => {
    expect(
      buildAgentArgv({ kind: 'vibe', profile: vibe, sessionId: ID, dangerousMode: true })
    ).toEqual(['vibe', '--approval-policy', 'auto-approve', '--session-id', ID])
  })

  it('each named policy is --approval-policy in its own word', () => {
    for (const mode of ['ask', 'accept-edits', 'smart-approve', 'auto-approve']) {
      expect(buildAgentArgv({ kind: 'vibe', profile: vibe, permissionMode: mode })).toEqual([
        'vibe',
        '--approval-policy',
        mode
      ])
    }
    expect(buildAgentArgv({ kind: 'vibe', profile: vibe, permissionMode: 'acceptEdits' })).toEqual([
      'vibe',
      '--approval-policy',
      'accept-edits'
    ])
  })

  it('a word that is no policy asks', () => {
    for (const word of ['default', 'plan', 'read-only', 'bypassPermissions']) {
      expect(buildAgentArgv({ kind: 'vibe', profile: vibe, permissionMode: word })).toEqual([
        'vibe',
        '--approval-policy',
        'ask'
      ])
    }
  })

  it('a profile with --yolo and a named ask asks, and --yolo is gone', () => {
    const argv = buildAgentArgv({
      kind: 'vibe',
      profile: withArgs(['--yolo', '--trust']),
      permissionMode: 'ask'
    })
    expect(argv).toEqual(['vibe', '--trust', '--approval-policy', 'ask'])
    expect(argv).not.toContain('--yolo')
  })

  it('a profile’s own policy holds when nothing is named', () => {
    expect(buildAgentArgv({ kind: 'vibe', profile: withArgs(['--smart-approve']) })).toEqual([
      'vibe',
      '--smart-approve'
    ])
  })

  it('the model and the thinking level reach a new session', () => {
    expect(
      buildAgentArgv({
        kind: 'vibe',
        profile: vibe,
        sessionId: ID,
        model: 'devstral-2',
        effort: 'high'
      })
    ).toEqual(['vibe', '--session-id', ID, '--model', 'devstral-2', '--thinking', 'high'])
  })

  it('the initial prompt comes after --', () => {
    expect(
      buildAgentArgv({ kind: 'vibe', profile: vibe, sessionId: ID, initialPrompt: '--help me' })
    ).toEqual(['vibe', '--session-id', ID, '--', '--help me'])
  })

  it('a profile carrying a Clave-managed flag is refused', () => {
    for (const managed of [
      ['--session-id', ID],
      ['--resume', ID],
      ['-c'],
      ['--continue'],
      ['-p', 'x'],
      ['--prompt', 'x'],
      ['--prompt-file', 'f']
    ]) {
      expect(() => buildAgentArgv({ kind: 'vibe', profile: withArgs(managed) })).toThrow(
        'Launch profile contains a Clave-managed flag'
      )
    }
  })

  it('profileSetsPermissions reads the four spellings of a policy', () => {
    expect(profileSetsPermissions(withArgs(['--approval-policy', 'ask']))).toBe(true)
    expect(profileSetsPermissions(withArgs(['--approval-policy=smart-approve']))).toBe(true)
    expect(profileSetsPermissions(withArgs(['--auto-approve']))).toBe(true)
    expect(profileSetsPermissions(withArgs(['--yolo']))).toBe(true)
    expect(profileSetsPermissions(withArgs(['--smart-approve']))).toBe(true)
    expect(profileSetsPermissions(withArgs(['--agent', 'accept-edits']))).toBe(true)
    expect(profileSetsPermissions(withArgs(['--agent', 'reviewer']))).toBe(false)
    expect(profileSetsPermissions(vibe)).toBe(false)
  })

  it('the built-in profile is sanitised as a carried one, and a managed flag drops it', () => {
    expect(vibe).toMatchObject({ id: 'builtin-vibe', name: 'Mistral Vibe', command: ['vibe'] })
    expect(sanitizeCarriedLaunchProfile(vibe)).toEqual({
      id: 'builtin-vibe',
      name: 'Mistral Vibe',
      family: 'vibe',
      command: ['vibe'],
      additionalArgs: []
    })
    expect(sanitizeCarriedLaunchProfile(withArgs(['--resume', ID]))).toBeNull()
    const parsed = sanitizeLaunchProfilePreferences({
      version: 1,
      customProfiles: [withArgs(['--trust']), { ...withArgs(['-c']), id: 'bad' }],
      globalDefaults: { vibe: 'own-vibe' },
      workspaceOverrides: {}
    })
    expect(parsed.customProfiles.map((profile) => profile.id)).toEqual(['own-vibe'])
    expect(parsed.globalDefaults.vibe).toBe('own-vibe')
  })

  it('takes no Clave tools in a terminal, and its exchanges are not captured', () => {
    // The event contract Exos owns names no `vibe` endpoint, as for Pi and
    // OpenCode: a captured line with that mode would be refused there.
    expect(AGENT_CAPABILITIES.vibe).toEqual({
      claveTools: 'unsupported',
      exchangeCapture: 'unsupported',
      blockedState: 'unsupported'
    })
    expect(capturesExchange('vibe')).toBe(false)
    expect(exchangeCaptureRefusal('vibe')).toBe(
      'Mistral Vibe exchange capture is not supported yet'
    )
  })
})
