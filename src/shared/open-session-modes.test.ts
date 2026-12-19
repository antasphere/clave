import { describe, expect, it } from 'vitest'
import {
  DANGEROUS_MODE_FAMILIES,
  STYLE_ARGUMENT_DESCRIPTION,
  listedStyle,
  openStyleField,
  resolveSpawnModes,
  withOpenChat
} from './open-session-modes'

/** The `style` of an open and of a listed tab, one rule for every road (PRDCT-5166). */
describe('the writing style of an open and of a listed tab', () => {
  it('passes the style an agent names untouched, the spawn resolving it', () => {
    expect(openStyleField('claude', 'Quiet')).toEqual({ writingStyle: 'Quiet' })
    expect(openStyleField('antigravity', 'none')).toEqual({ writingStyle: 'none' })
    expect(openStyleField('claude', undefined)).toEqual({})
  })

  it('refuses a style on a terminal, in the words of the other agent-only arguments', () => {
    expect(() => openStyleField('terminal', 'brief')).toThrow(
      'The style argument applies to agent modes only (got mode "terminal")'
    )
    expect(openStyleField('terminal', undefined)).toEqual({})
  })

  it('lists the style a record keeps, and no key for none', () => {
    expect(listedStyle('quiet')).toEqual({ style: 'quiet' })
    expect(listedStyle(undefined)).toEqual({})
    expect(listedStyle(null)).toEqual({})
    expect(listedStyle('none')).toEqual({})
  })

  it('says how to choose a style, where to list them and that a tab keeps its own', () => {
    expect(STYLE_ARGUMENT_DESCRIPTION).toContain('clave_launch_options lists the styles')
    expect(STYLE_ARGUMENT_DESCRIPTION).toContain('A tab keeps the style it was opened with.')
  })
})

describe('the view an open is given before any road (PRDCT-5678)', () => {
  it('keeps the chat the call passes', () => {
    expect(withOpenChat({ mode: 'codex', chat: false }, 'chat', 'darwin')).toEqual({
      mode: 'codex',
      chat: false
    })
  })

  it('lets a named profile decide for itself', () => {
    expect(withOpenChat({ mode: 'codex', profile: 'strict' }, 'chat', 'darwin')).toEqual({
      mode: 'codex',
      profile: 'strict'
    })
  })

  it('follows the interaction mode for a harness with a chat view, and decides nothing for one without', () => {
    expect(withOpenChat({ mode: 'codex' }, 'chat', 'darwin')).toEqual({ mode: 'codex', chat: true })
    expect(withOpenChat({}, 'terminal', 'darwin')).toEqual({ chat: false })
    expect(withOpenChat({ mode: 'terminal' }, 'chat', 'darwin')).toEqual({ mode: 'terminal' })
  })

  it('never offers a Claude chat on Windows, where the terminal stays the answer', () => {
    expect(withOpenChat({}, 'chat', 'win32')).toEqual({})
    expect(withOpenChat({ mode: 'claude' }, 'chat', 'win32')).toEqual({ mode: 'claude' })
    expect(withOpenChat({ mode: 'claude' }, 'terminal', 'win32')).toEqual({
      mode: 'claude',
      chat: false
    })
    expect(withOpenChat({ mode: 'codex' }, 'chat', 'win32')).toEqual({ mode: 'codex', chat: true })
  })
})

describe('a Mistral Vibe open', () => {
  it('starts Vibe alone, with the skip flag and the model it was given', () => {
    expect(resolveSpawnModes({ mode: 'vibe', dangerous: true, model: 'devstral-2' })).toEqual({
      claudeMode: false,
      antigravityMode: false,
      codexMode: false,
      piMode: false,
      opencodeMode: false,
      vibeMode: true,
      dangerousMode: true,
      model: 'devstral-2',
      family: 'vibe'
    })
    expect(DANGEROUS_MODE_FAMILIES.has('vibe')).toBe(true)
  })

  it('is never Vibe for another mode', () => {
    for (const mode of ['claude', 'codex', 'antigravity', 'pi', 'opencode', 'terminal'] as const)
      expect(resolveSpawnModes({ mode }).vibeMode).toBe(false)
  })
})
