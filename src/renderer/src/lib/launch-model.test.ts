import { describe, expect, it, vi } from 'vitest'

const selected = vi.hoisted(() => ({ claude: 'claude-chat', codex: 'codex-terminal' }))
/** The profiles the window holds, as the host lists them (chat forms too). */
const held = vi.hoisted(() => ({ profiles: [] as Array<Record<string, unknown>> }))
vi.mock('../store/launch-profile-store', () => ({
  selectedLaunchProfile: (family: 'claude' | 'codex') =>
    held.profiles.find((p) => p.id === selected[family]) ?? { id: selected[family] },
  selectedChatProfile: () => undefined,
  profilesFor: (family: string) => held.profiles.filter((p) => p.family === family)
}))
import { chatAdapterOf, localOpenProfileId, rememberedLaunchModel } from './launch-model'

/**
 * The model a launch is judged by (PRDCT-4302): a chat launch starts on the
 * model last picked in its adapter's composer, a terminal CLI on a default
 * this Mac cannot read. Passing the wrong one skips an account that could
 * take the launch, or lands on one whose family cap is out.
 */
describe('chatAdapterOf', () => {
  it('names the chat adapter of a built-in chat profile and of a derived chat variant', () => {
    expect(chatAdapterOf('claude', 'claude-chat')).toBe('claude-chat')
    expect(chatAdapterOf('codex', 'codex-chat')).toBe('codex-chat')
    expect(chatAdapterOf('claude', 'chat:claude:work')).toBe('claude-chat')
    expect(chatAdapterOf('codex', 'chat:codex:work')).toBe('codex-chat')
  })
  it('is nothing for a terminal profile, or a chat of the other family', () => {
    expect(chatAdapterOf('claude', 'claude-work')).toBeNull()
    expect(chatAdapterOf('claude', 'codex-chat')).toBeNull()
    expect(chatAdapterOf('codex', 'chat:claude:work')).toBeNull()
  })
})

describe('localOpenProfileId', () => {
  /** The launcher's own exception (`transportProfileFor`, launch-session.ts):
   *  a Claude chat is not offered on Windows, so an open there that names no
   *  profile runs the family's selected terminal profile, whatever the mode. */
  it('answers the selected terminal profile for Claude on Windows under a chat mode, the chat default elsewhere', () => {
    selected.claude = 'claude-work'
    try {
      expect(localOpenProfileId('claude', 'chat', 'ws', 'win32')).toBe('claude-work')
      expect(localOpenProfileId('claude', 'chat', 'ws', 'darwin')).toBe('claude-chat')
      expect(localOpenProfileId('codex', 'chat', 'ws', 'win32')).toBe('codex-chat')
    } finally {
      selected.claude = 'claude-chat'
    }
  })
})

describe('rememberedLaunchModel', () => {
  /** Main's answer per adapter (PRDCT-4420: the read goes to the manager
   *  that holds the composer's pick, keyed by adapter, never to a key of the
   *  renderer's own preference file). */
  const read = (models: unknown): ((adapterId: string) => Promise<string | null | undefined>) =>
    vi.fn(async (adapterId: string) =>
      models && typeof models === 'object'
        ? ((models as Record<string, string>)[adapterId] ?? null)
        : (models as string | null | undefined)
    )
  it('reads the remembered model of the chat adapter the launch profile stands for', async () => {
    const r = read({ 'claude-chat': 'claude-opus-5-5', 'codex-chat': 'gpt-5.5' })
    expect(await rememberedLaunchModel('claude', 'claude-chat', null, r)).toBe('claude-opus-5-5')
    expect(await rememberedLaunchModel('codex', 'chat:codex:work', 'ws', r)).toBe('gpt-5.5')
    expect(r).toHaveBeenCalledWith('claude-chat')
    expect(r).toHaveBeenCalledWith('codex-chat')
  })
  it('asks main by adapter id, never the renderer preference file by key', async () => {
    const r = read({ 'claude-chat': 'claude-opus-5-5' })
    await rememberedLaunchModel('claude', 'claude-chat', null, r)
    expect(r).not.toHaveBeenCalledWith('chatModels')
  })
  it("falls to the family's selected profile when the launch names none", async () => {
    const r = read({ 'claude-chat': 'claude-opus-5-5', 'codex-chat': 'gpt-5.5' })
    expect(await rememberedLaunchModel('claude', undefined, 'ws', r)).toBe('claude-opus-5-5')
    // The selected Codex profile is a terminal: its model is the CLI's own.
    expect(await rememberedLaunchModel('codex', undefined, 'ws', r)).toBeUndefined()
  })
  it('knows nothing for a terminal launch, a missing or malformed preference, or a stored default alias', async () => {
    expect(
      await rememberedLaunchModel('claude', 'claude-work', null, read({ 'claude-chat': 'x' }))
    ).toBeUndefined()
    expect(
      await rememberedLaunchModel('claude', 'claude-chat', null, read(undefined))
    ).toBeUndefined()
    expect(await rememberedLaunchModel('claude', 'claude-chat', null, read(42))).toBeUndefined()
    expect(
      await rememberedLaunchModel('claude', 'claude-chat', null, read({ 'claude-chat': 'bad..id' }))
    ).toBeUndefined()
    expect(
      await rememberedLaunchModel('claude', 'claude-chat', null, read({ 'claude-chat': 'default' }))
    ).toBeUndefined()
    expect(
      await rememberedLaunchModel(
        'claude',
        'claude-chat',
        null,
        read({ 'claude-chat': 'default[1m]' })
      )
    ).toBeUndefined()
    const failing = vi.fn(async () => {
      throw new Error('no preferences')
    })
    expect(await rememberedLaunchModel('claude', 'claude-chat', null, failing)).toBeUndefined()
  })
})

// The lane's verifier, round 2 (R2-1): since PRDCT-5505 a chat starts on the
// model its profile names, so the launcher judges the account by that model,
// never by the last pick the spawn no longer uses for it.
describe('rememberedLaunchModel for a chat profile that names its own model (PRDCT-5505)', () => {
  const profile = (
    id: string,
    family: string,
    command: string[],
    additionalArgs: string[] = []
  ): void => {
    held.profiles.push({ id, name: id, family, command, additionalArgs })
  }
  const lastPick = (): ReturnType<typeof vi.fn> =>
    vi.fn(async (adapterId: string) =>
      adapterId === 'claude-chat' ? 'claude-opus-5-5' : 'gpt-remembered'
    )

  it('answers the model the profile names, named or selected, and never asks for the last pick', async () => {
    held.profiles.length = 0
    profile('chat:claude:fable', 'claude', ['env', 'ANTHROPIC_MODEL=claude-fable-5-1', 'claude'])
    profile('chat:codex:a', 'codex', ['codex'], ['-c', 'model="gpt-a"'])
    const read = lastPick()
    expect(await rememberedLaunchModel('claude', 'chat:claude:fable', null, read)).toBe(
      'claude-fable-5-1'
    )
    expect(await rememberedLaunchModel('codex', 'chat:codex:a', 'ws', read)).toBe('gpt-a')
    selected.claude = 'chat:claude:fable'
    try {
      expect(await rememberedLaunchModel('claude', undefined, 'ws', read)).toBe('claude-fable-5-1')
    } finally {
      selected.claude = 'claude-chat'
    }
    expect(read).not.toHaveBeenCalled()
  })

  it('answers nothing for one naming a model Clave does not pass on, and the last pick for one naming none', async () => {
    held.profiles.length = 0
    profile('chat:claude:vertex', 'claude', [
      'env',
      'ANTHROPIC_MODEL=claude-sonnet-4-5@20250929',
      'claude'
    ])
    profile('chat:claude:plain', 'claude', ['claude'])
    const read = lastPick()
    expect(await rememberedLaunchModel('claude', 'chat:claude:vertex', null, read)).toBeUndefined()
    expect(read).not.toHaveBeenCalled()
    expect(await rememberedLaunchModel('claude', 'chat:claude:plain', null, read)).toBe(
      'claude-opus-5-5'
    )
    // A chat profile the window does not hold is judged by the last pick, as before.
    expect(await rememberedLaunchModel('claude', 'chat:claude:unknown', null, read)).toBe(
      'claude-opus-5-5'
    )
  })
})
