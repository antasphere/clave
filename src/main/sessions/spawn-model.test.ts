import { expect, it, vi } from 'vitest'

/* The model main gives a launch naming none, mirrored from `pty-manager.ts`:
   the profile named, else the family's selected one; a chat profile starts on
   its adapter's remembered model, a terminal on its CLI's own default. */
const m = vi.hoisted(() => ({
  selected: 'claude-chat',
  resolve: vi.fn(),
  /** The definitions `resolve` answers by id; an id it does not hold is
   *  answered by its id alone, and `gone` ids are refused as main refuses a
   *  chat profile that no longer exists. */
  profiles: {} as Record<string, Record<string, unknown>>,
  gone: new Set<string>(),
  remembered: { 'claude-chat': 'claude-fable-5-1', 'codex-chat': 'gpt-5.5' } as Record<
    string,
    string
  >
}))
vi.mock('../launch-profile-manager', () => ({
  launchProfileManager: {
    resolve: (family: string, workspaceId?: string | null, profileId?: string) => {
      m.resolve(family, workspaceId, profileId)
      const id = profileId ?? m.selected
      if (m.gone.has(id)) throw new Error('Chat launch profile no longer exists or is unavailable')
      return m.profiles[id] ?? { id }
    }
  },
  eventsProfile: (id?: string | null) =>
    id === 'claude-chat' || id?.startsWith('chat:claude:')
      ? { adapterId: 'claude-chat' }
      : id === 'codex-chat' || id?.startsWith('chat:codex:')
        ? { adapterId: 'codex-chat' }
        : undefined
}))
vi.mock('./chat-model-default', () => ({
  rememberedChatModel: (adapterId: string) => m.remembered[adapterId]
}))
import { rememberedSpawnModel } from './spawn-model'

it('answers the remembered chat model of the profile named, or of the selected one', () => {
  expect(rememberedSpawnModel('claude', 'chat:claude:work', 'ws')).toBe('claude-fable-5-1')
  // The profile named is the one read, never the family's selected one.
  expect(m.resolve.mock.calls.every(([, , id]) => id === 'chat:claude:work')).toBe(true)
  expect(rememberedSpawnModel('codex', 'codex-chat', null)).toBe('gpt-5.5')
  expect(rememberedSpawnModel('claude', undefined, 'ws')).toBe('claude-fable-5-1')
  expect(m.resolve).toHaveBeenLastCalledWith('claude', 'ws', undefined)
})

it('answers nothing for a terminal profile, whose CLI keeps its own default', () => {
  expect(rememberedSpawnModel('claude', 'work', 'ws')).toBeUndefined()
  m.selected = 'work'
  try {
    expect(rememberedSpawnModel('claude', undefined, 'ws')).toBeUndefined()
  } finally {
    m.selected = 'claude-chat'
  }
})

// The lane's verifier, round 2 (R2-1): since PRDCT-5505 a chat starts on the
// model its profile names, so the account is judged by that model, never by
// the last pick the spawn no longer uses for it.
const fable = {
  id: 'chat:claude:fable',
  name: 'Fable (chat)',
  family: 'claude',
  command: ['env', 'ANTHROPIC_MODEL=claude-fable-5-1', 'claude'],
  additionalArgs: []
}
it('answers the model a chat profile names itself, named or selected, never the last pick (PRDCT-5505)', () => {
  m.remembered['claude-chat'] = 'claude-opus-5-5'
  m.profiles[fable.id] = fable
  m.profiles['chat:codex:a'] = {
    id: 'chat:codex:a',
    name: 'A (chat)',
    family: 'codex',
    command: ['codex'],
    additionalArgs: ['-c', 'model="gpt-a"']
  }
  try {
    expect(rememberedSpawnModel('claude', fable.id, 'ws')).toBe('claude-fable-5-1')
    expect(rememberedSpawnModel('codex', 'chat:codex:a', null)).toBe('gpt-a')
    m.selected = fable.id
    expect(rememberedSpawnModel('claude', undefined, 'ws')).toBe('claude-fable-5-1')
  } finally {
    m.selected = 'claude-chat'
    m.remembered['claude-chat'] = 'claude-fable-5-1'
  }
})

it('answers nothing for a chat profile naming a model Clave does not pass on: the CLI runs its own (PRDCT-5505)', () => {
  m.profiles['chat:claude:vertex'] = {
    ...fable,
    id: 'chat:claude:vertex',
    command: ['env', 'ANTHROPIC_MODEL=claude-sonnet-4-5@20250929', 'claude']
  }
  expect(rememberedSpawnModel('claude', 'chat:claude:vertex', 'ws')).toBeUndefined()
})

it('answers the last pick for a named chat profile main no longer resolves, without throwing', () => {
  m.gone.add('chat:claude:deleted')
  expect(rememberedSpawnModel('claude', 'chat:claude:deleted', 'ws')).toBe('claude-fable-5-1')
})
