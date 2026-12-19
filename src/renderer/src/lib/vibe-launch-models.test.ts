import { describe, expect, it, vi } from 'vitest'
import { launchModelsOf } from './launch-options-input'

// The session store reads localStorage at import; nothing here touches it.
vi.mock('../store/session-store', () => ({ useSessionStore: {} }))

describe("Mistral Vibe's rows in the launch listing", () => {
  const source = {} as Parameters<typeof launchModelsOf>[0]
  it("lists Vibe's default, then each model it lists, by its alias", () => {
    expect(
      launchModelsOf(source, 'vibe', 'unavailable', 'unavailable', [
        { id: 'devstral-2', label: 'Devstral 2' },
        { id: 'mistral-medium-3', label: 'Mistral Medium 3' }
      ])
    ).toEqual([
      { id: null, label: 'Default', family: 'Default' },
      { id: 'devstral-2', label: 'Devstral 2', family: 'Devstral 2' },
      { id: 'mistral-medium-3', label: 'Mistral Medium 3', family: 'Mistral Medium 3' }
    ])
  })
  it('is unavailable when the list could not be read', () => {
    expect(launchModelsOf(source, 'vibe', 'unavailable', 'unavailable', 'unavailable')).toBe(
      'unavailable'
    )
  })
  it('is unavailable when Vibe lists no model', () => {
    expect(launchModelsOf(source, 'vibe', 'unavailable', 'unavailable', [])).toBe('unavailable')
  })
  it('never borrows Codex’s or Antigravity’s list', () => {
    expect(
      launchModelsOf(
        source,
        'vibe',
        [{ id: 'gpt-5.5', label: 'GPT-5.5' }],
        [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon' }]
      )
    ).toBe('unavailable')
  })
  it("leaves Antigravity's rows to Antigravity's list", () => {
    expect(
      launchModelsOf(source, 'antigravity', 'unavailable', 'unavailable', [
        { id: 'devstral-2', label: 'Devstral 2' }
      ])
    ).toBe('unavailable')
  })
})
