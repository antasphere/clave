import { describe, expect, it } from 'vitest'
import {
  CHAT_PROFILE_IDS,
  chatDefaultFor,
  chatOfInteractionMode,
  isChatProfileRef,
  resolveSpawnModes,
  resolveProfileRef
} from './open-session-modes'
import type { LaunchProfilePreferences } from '../../../shared/agent-launch'

describe('clave_open_session spawn modes', () => {
  it('lets the skip-approvals flag through for codex, as the spawn turns it into --yolo', () => {
    const modes = resolveSpawnModes({ mode: 'codex', dangerous: true })
    expect(modes.codexMode).toBe(true)
    expect(modes.claudeMode).toBe(false)
    expect(modes.dangerousMode).toBe(true)
    expect(modes.family).toBe('codex')
  })
  it('opens OpenCode in its own mode, with --auto as its skip-approvals flag and its model', () => {
    const modes = resolveSpawnModes({ mode: 'opencode', dangerous: true, model: 'x/y' })
    expect(modes).toMatchObject({
      opencodeMode: true,
      piMode: false,
      claudeMode: false,
      dangerousMode: true,
      family: 'opencode'
    })
    // PRDCT-4496: the model reaches OpenCode's configuration, which every
    // road builds from it (`providerInjection`); it used to be dropped here.
    expect(modes.model).toBe('x/y')
  })
  it('drops a model only where there is nowhere to put it: a terminal', () => {
    expect(resolveSpawnModes({ mode: 'antigravity', model: 'm' }).model).toBe('m')
    expect(resolveSpawnModes({ mode: 'gemini', model: 'm' }).model).toBe('m')
    expect(resolveSpawnModes({ mode: 'terminal', model: 'm' }).model).toBeUndefined()
    for (const mode of ['claude', 'codex', 'pi', 'opencode'] as const)
      expect(resolveSpawnModes({ mode, model: 'm' }).model).toBe('m')
  })
  it('keeps the flag for claude', () => {
    expect(resolveSpawnModes({ mode: 'claude', dangerous: true }).dangerousMode).toBe(true)
    expect(resolveSpawnModes({ dangerous: true }).dangerousMode).toBe(true)
  })
  it('never sets it without the flag, whatever the mode', () => {
    for (const mode of ['claude', 'codex', 'pi', 'antigravity', 'terminal'] as const) {
      expect(resolveSpawnModes({ mode }).dangerousMode).toBe(false)
      expect(resolveSpawnModes({ mode, dangerous: false }).dangerousMode).toBe(false)
    }
  })
  it('drops it for the agents whose CLI has no such flag, and for a terminal', () => {
    expect(resolveSpawnModes({ mode: 'pi', dangerous: true }).dangerousMode).toBe(false)
    expect(resolveSpawnModes({ mode: 'antigravity', dangerous: true }).dangerousMode).toBe(false)
    expect(resolveSpawnModes({ mode: 'gemini', dangerous: true }).dangerousMode).toBe(false)
    expect(resolveSpawnModes({ mode: 'terminal', dangerous: true }).dangerousMode).toBe(false)
  })
  it('maps the mode to its family, gemini to antigravity and a terminal to none', () => {
    expect(resolveSpawnModes({ mode: 'gemini' })).toMatchObject({
      antigravityMode: true,
      family: 'antigravity'
    })
    expect(resolveSpawnModes({ mode: 'terminal' })).toMatchObject({
      claudeMode: false,
      codexMode: false,
      piMode: false,
      family: null
    })
  })
  it('keeps the model for the agents that take one and drops it otherwise', () => {
    expect(resolveSpawnModes({ mode: 'codex', model: 'gpt-5.5' }).model).toBe('gpt-5.5')
    expect(resolveSpawnModes({ mode: 'pi', model: 'x' }).model).toBe('x')
    expect(resolveSpawnModes({ mode: 'antigravity', model: 'x' }).model).toBe('x')
    expect(resolveSpawnModes({ mode: 'terminal', model: 'x' }).model).toBeUndefined()
  })
})

describe('clave_open_session chat view', () => {
  it('opens claude and codex in their chat profiles', () => {
    expect(resolveProfileRef({ chat: true })).toBe('claude-chat')
    expect(resolveProfileRef({ mode: 'claude', chat: true })).toBe('claude-chat')
    expect(resolveProfileRef({ mode: 'codex', chat: true })).toBe('codex-chat')
  })
  it('leaves the profile alone with chat: false', () => {
    expect(resolveProfileRef({ mode: 'claude', chat: false })).toBeUndefined()
    expect(resolveProfileRef({ mode: 'claude', chat: false, profile: 'mine' })).toBe('mine')
  })
  it('accepts the chat profile named alongside chat', () => {
    expect(resolveProfileRef({ mode: 'codex', chat: true, profile: 'codex-chat' })).toBe(
      'codex-chat'
    )
  })
  it('refuses chat where there is no chat view, rather than opening a terminal', () => {
    // Every harness has a chat view since Antigravity's: a plain terminal is left.
    expect(() => resolveProfileRef({ mode: 'terminal', chat: true })).toThrow(/no chat view/)
  })
  // Lane D (PRDCT-4427): the refusal names the families from the table itself.
  it('names every family with a chat view in its refusal', () => {
    expect(() => resolveProfileRef({ mode: 'terminal', chat: true })).toThrow(
      'chat: true needs mode "claude", "codex", "antigravity", "opencode", "pi", "vibe"; "terminal" has no chat view'
    )
  })
  it("opens Antigravity's chat, under its retired gemini name too", () => {
    expect(resolveProfileRef({ mode: 'antigravity', chat: true })).toBe('antigravity-chat')
    expect(resolveProfileRef({ mode: 'gemini', chat: true })).toBe('antigravity-chat')
    expect(resolveProfileRef({ mode: 'gemini' }, undefined, 'chat')).toBe('antigravity-chat')
    expect(resolveProfileRef({ mode: 'antigravity', chat: true }, 'chat:antigravity:mine')).toBe(
      'chat:antigravity:mine'
    )
    expect(resolveProfileRef({ mode: 'antigravity' }, undefined, 'terminal')).toBeUndefined()
  })
  it('refuses chat beside a different profile', () => {
    expect(() => resolveProfileRef({ chat: true, profile: 'builtin-claude' })).toThrow(
      /drop profile/
    )
  })
})

/* An omitted chat opens the way the person's launcher does (PRDCT-4175,
   PRDCT-4425): until 11 November 2026 it always meant the terminal. */
describe('clave_open_session without chat follows the interaction mode', () => {
  it('claude: a chat mode opens the chat default, terminal its terminal profile, chat: false the terminal', () => {
    expect(resolveProfileRef({ mode: 'claude' }, 'chat:claude:mine', 'enclave')).toBe(
      'chat:claude:mine'
    )
    expect(resolveProfileRef({ mode: 'claude' }, 'builtin-claude', 'chat')).toBe('claude-chat')
    expect(resolveProfileRef({}, undefined, 'folio')).toBe('claude-chat')
    expect(resolveProfileRef({ mode: 'claude' }, 'chat:claude:mine', 'terminal')).toBeUndefined()
    expect(
      resolveProfileRef({ mode: 'claude', chat: false }, 'claude-chat', 'chat')
    ).toBeUndefined()
    expect(resolveProfileRef({ mode: 'claude', chat: true }, undefined, 'terminal')).toBe(
      'claude-chat'
    )
  })
  it('codex: the same three cases', () => {
    expect(resolveProfileRef({ mode: 'codex' }, 'chat:codex:yolo', 'chat')).toBe('chat:codex:yolo')
    expect(resolveProfileRef({ mode: 'codex' }, 'chat:codex:yolo', 'terminal')).toBeUndefined()
    expect(resolveProfileRef({ mode: 'codex', chat: false }, 'chat:codex:yolo', 'chat')).toBe(
      undefined
    )
    expect(resolveProfileRef({ mode: 'codex', chat: true }, undefined, 'terminal')).toBe(
      'codex-chat'
    )
  })
  // Lane D (PRDCT-4427): Pi has a chat view, over its own rpc mode.
  it('pi: the same three cases', () => {
    expect(resolveProfileRef({ mode: 'pi' }, undefined, 'chat')).toBe('pi-chat')
    expect(resolveProfileRef({ mode: 'pi' }, undefined, 'terminal')).toBeUndefined()
    expect(resolveProfileRef({ mode: 'pi', chat: false }, undefined, 'chat')).toBeUndefined()
    expect(resolveProfileRef({ mode: 'pi', chat: true }, undefined, 'terminal')).toBe('pi-chat')
  })
  it('honours an explicit profile as is, whatever the mode', () => {
    expect(resolveProfileRef({ mode: 'codex', profile: 'mine' }, 'codex-chat', 'chat')).toBe('mine')
    expect(
      resolveProfileRef({ mode: 'claude', profile: 'claude-chat' }, undefined, 'terminal')
    ).toBe('claude-chat')
  })
  it('keeps the terminal for a caller that names no mode, as before', () => {
    expect(resolveProfileRef({ mode: 'codex' }, 'chat:codex:yolo')).toBeUndefined()
  })
  it('turns an omitted chat into the explicit one the roads after main receive', () => {
    expect(chatOfInteractionMode({ mode: 'claude' }, 'enclave')).toBe(true)
    expect(chatOfInteractionMode({}, 'terminal')).toBe(false)
    expect(chatOfInteractionMode({ mode: 'codex', chat: false }, 'chat')).toBe(false)
    expect(chatOfInteractionMode({ mode: 'codex', chat: true }, 'terminal')).toBe(true)
    expect(chatOfInteractionMode({ mode: 'codex', profile: 'mine' }, 'chat')).toBeUndefined()
    // Antigravity has a chat view, `gemini` being its retired name.
    expect(chatOfInteractionMode({ mode: 'gemini' }, 'chat')).toBe(true)
    expect(chatOfInteractionMode({ mode: 'antigravity' }, 'terminal')).toBe(false)
    expect(chatOfInteractionMode({ mode: 'terminal' }, 'chat')).toBeUndefined()
  })
})

/* The chat an agent opens is the chat the person would get from the launcher
   in that workspace. On 3 November 2026 a wave's Codex chats, opened with
   chat: true, ran on the built-in profile and its default approval policy
   while the workspace's Codex default was the chat form of the person's own
   profile: every command asked first. */
describe('clave_open_session chat default', () => {
  it('opens the chat profile the workspace is set to, when it is one', () => {
    expect(resolveProfileRef({ mode: 'codex', chat: true }, 'chat:codex:yolo')).toBe(
      'chat:codex:yolo'
    )
    expect(resolveProfileRef({ chat: true }, 'chat:claude:no-key')).toBe('chat:claude:no-key')
    expect(resolveProfileRef({ mode: 'codex', chat: true }, 'codex-chat')).toBe('codex-chat')
  })
  it('falls back to the built-in chat when the default is no chat profile of the family', () => {
    expect(resolveProfileRef({ mode: 'codex', chat: true }, undefined)).toBe('codex-chat')
    expect(resolveProfileRef({ mode: 'codex', chat: true }, 'builtin-codex')).toBe('codex-chat')
    expect(resolveProfileRef({ mode: 'codex', chat: true }, 'chat:claude:no-key')).toBe(
      'codex-chat'
    )
  })
  it('lets an explicit chat profile win over the default, derived forms included', () => {
    expect(
      resolveProfileRef(
        { mode: 'codex', chat: true, profile: 'chat:codex:strict' },
        'chat:codex:yolo'
      )
    ).toBe('chat:codex:strict')
    expect(
      resolveProfileRef({ mode: 'codex', chat: true, profile: 'codex-chat' }, 'chat:codex:yolo')
    ).toBe('codex-chat')
  })
  it('still refuses a terminal profile beside chat, whatever the default', () => {
    expect(() =>
      resolveProfileRef({ mode: 'codex', chat: true, profile: 'builtin-codex' }, 'chat:codex:yolo')
    ).toThrow(/drop profile/)
    expect(() =>
      resolveProfileRef({ mode: 'codex', chat: true, profile: 'chat:claude:no-key' })
    ).toThrow(/drop profile/)
  })
  const prefs = (over: Partial<LaunchProfilePreferences>): LaunchProfilePreferences => ({
    version: 1,
    customProfiles: [
      {
        id: 'yolo',
        name: 'yolo codex',
        family: 'codex',
        command: ['codex', '--yolo'],
        additionalArgs: []
      },
      {
        id: 'chat:codex:yolo',
        name: 'yolo codex (chat)',
        family: 'codex',
        command: ['codex', '--yolo'],
        additionalArgs: [],
        sourceProfileId: 'yolo'
      },
      {
        id: 'plugin-agent',
        name: 'Plugin',
        family: 'claude',
        command: ['plugin'],
        additionalArgs: []
      }
    ],
    globalDefaults: {},
    workspaceOverrides: {},
    ...over
  })
  it("reads the workspace's chat default first, then the global one", () => {
    const p = prefs({
      globalDefaults: { codex: 'codex-chat' },
      workspaceOverrides: { ws1: { codex: 'chat:codex:yolo' } }
    })
    expect(chatDefaultFor(p, 'codex', 'ws1')).toBe('chat:codex:yolo')
    expect(chatDefaultFor(p, 'codex', 'ws2')).toBe('codex-chat')
    expect(chatDefaultFor(p, 'codex', null)).toBe('codex-chat')
  })
  it("answers the chat form of a terminal default: the person's profile, in the chat view", () => {
    expect(chatDefaultFor(prefs({ globalDefaults: { codex: 'yolo' } }), 'codex', null)).toBe(
      'chat:codex:yolo'
    )
    expect(
      chatDefaultFor(prefs({ globalDefaults: { codex: 'builtin-codex' } }), 'codex', null)
    ).toBe('codex-chat')
    expect(chatDefaultFor(prefs({}), 'codex', null)).toBe('codex-chat')
  })
  it('answers nothing for a default without a chat form, and for a family without a chat view', () => {
    expect(
      chatDefaultFor(prefs({ globalDefaults: { claude: 'plugin-agent' } }), 'claude', null)
    ).toBe(undefined)
    // Antigravity has a chat view: its built-in chat.
    expect(chatDefaultFor(prefs({}), 'antigravity', null)).toBe('antigravity-chat')
  })
  it('survives a preferences object missing its default tables', () => {
    expect(
      chatDefaultFor({ customProfiles: [] } as unknown as LaunchProfilePreferences, 'codex', 'ws1')
    ).toBe('codex-chat')
  })
})

// Lane D (PRDCT-4427): OpenCode opens in the chat view, over the ACP adapter.
describe('OpenCode has a chat view (lane D, PRDCT-4427)', () => {
  it('names its built-in chat profile, and the chat form of a saved profile', () => {
    expect(CHAT_PROFILE_IDS.opencode).toBe('opencode-chat')
    expect(isChatProfileRef('opencode', 'opencode-chat')).toBe(true)
    expect(isChatProfileRef('opencode', 'chat:opencode:x')).toBe(true)
    expect(isChatProfileRef('opencode', 'chat:codex:x')).toBe(false)
    expect(isChatProfileRef('codex', 'chat:opencode:x')).toBe(false)
  })
  it('opens an OpenCode chat with chat: true, and follows the interaction mode without it', () => {
    expect(resolveProfileRef({ mode: 'opencode', chat: true })).toBe('opencode-chat')
    expect(resolveProfileRef({ mode: 'opencode', chat: true }, 'chat:opencode:mine')).toBe(
      'chat:opencode:mine'
    )
    expect(resolveProfileRef({ mode: 'opencode' }, undefined, 'chat')).toBe('opencode-chat')
    expect(resolveProfileRef({ mode: 'opencode' }, undefined, 'terminal')).toBeUndefined()
    expect(chatOfInteractionMode({ mode: 'opencode' }, 'chat')).toBe(true)
    expect(chatOfInteractionMode({ mode: 'opencode' }, 'terminal')).toBe(false)
  })
  it('answers the chat form of a saved OpenCode default, the built-in chat for the built-in', () => {
    const p: LaunchProfilePreferences = {
      version: 1,
      customProfiles: [
        {
          id: 'mine',
          name: 'Mine',
          family: 'opencode',
          command: ['opencode'],
          additionalArgs: ['--auto']
        },
        {
          id: 'chat:opencode:mine',
          name: 'Mine (chat)',
          family: 'opencode',
          command: ['opencode'],
          additionalArgs: ['--auto'],
          sourceProfileId: 'mine'
        }
      ],
      globalDefaults: { opencode: 'mine' },
      workspaceOverrides: {}
    }
    expect(chatDefaultFor(p, 'opencode', null)).toBe('chat:opencode:mine')
    expect(chatDefaultFor({ ...p, globalDefaults: {} }, 'opencode', null)).toBe('opencode-chat')
  })
})

// Lane D (PRDCT-4427): Pi opens in the chat view, over its own rpc mode.
describe('Pi has a chat view (lane D, PRDCT-4427)', () => {
  it('names its built-in chat profile, and the chat form of a saved profile', () => {
    expect(CHAT_PROFILE_IDS.pi).toBe('pi-chat')
    expect(isChatProfileRef('pi', 'pi-chat')).toBe(true)
    expect(isChatProfileRef('pi', 'chat:pi:x')).toBe(true)
    expect(isChatProfileRef('pi', 'chat:opencode:x')).toBe(false)
    expect(isChatProfileRef('opencode', 'chat:pi:x')).toBe(false)
  })
  it('opens a Pi chat with chat: true, and follows the interaction mode without it', () => {
    expect(resolveProfileRef({ mode: 'pi', chat: true })).toBe('pi-chat')
    expect(resolveProfileRef({ mode: 'pi', chat: true }, 'chat:pi:mine')).toBe('chat:pi:mine')
    expect(chatOfInteractionMode({ mode: 'pi' }, 'chat')).toBe(true)
    expect(chatOfInteractionMode({ mode: 'pi' }, 'terminal')).toBe(false)
  })
  it('answers the chat form of a saved Pi default, the built-in chat for the built-in', () => {
    const p: LaunchProfilePreferences = {
      version: 1,
      customProfiles: [
        { id: 'mine', name: 'Mine', family: 'pi', command: ['pi'], additionalArgs: [] },
        {
          id: 'chat:pi:mine',
          name: 'Mine (chat)',
          family: 'pi',
          command: ['pi'],
          additionalArgs: [],
          sourceProfileId: 'mine'
        }
      ],
      globalDefaults: { pi: 'mine' },
      workspaceOverrides: {}
    }
    expect(chatDefaultFor(p, 'pi', null)).toBe('chat:pi:mine')
    expect(chatDefaultFor({ ...p, globalDefaults: {} }, 'pi', null)).toBe('pi-chat')
  })
})

// Mistral Vibe opens in the chat view, over the Agent Client Protocol (`vibe-acp`).
describe('Mistral Vibe has a chat view', () => {
  it('opens a Vibe chat with chat: true, on its built-in chat or the chat default', () => {
    expect(resolveProfileRef({ mode: 'vibe', chat: true })).toBe('vibe-chat')
    expect(resolveProfileRef({ mode: 'vibe', chat: true }, 'chat:vibe:own')).toBe('chat:vibe:own')
  })
  it('refuses chat: true beside a Vibe terminal profile', () => {
    expect(() => resolveProfileRef({ mode: 'vibe', chat: true, profile: 'builtin-vibe' })).toThrow(
      'chat: true opens a chat profile ("vibe-chat", or a "chat:vibe:…" one); drop profile "builtin-vibe" or chat'
    )
  })
  it('follows the interaction mode when chat is not said', () => {
    expect(chatOfInteractionMode({ mode: 'vibe' }, 'chat')).toBe(true)
    expect(chatOfInteractionMode({ mode: 'vibe' }, 'terminal')).toBe(false)
  })
  it("counts the chat form of a saved Vibe profile as Vibe's chat, never another family's", () => {
    expect(isChatProfileRef('vibe', 'chat:vibe:own')).toBe(true)
    expect(isChatProfileRef('vibe', 'chat:antigravity:own')).toBe(false)
  })
})
