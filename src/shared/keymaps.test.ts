import { describe, expect, it } from 'vitest'
import {
  KEYMAP_ACTIONS,
  KEYMAP_SEQUENCE_TIMEOUT_MS,
  KeymapMatcher,
  canonicalizeBinding,
  chordToAccelerator,
  formatKeyBinding,
  isMouseChord,
  keyEventToChord,
  mouseEventToChord,
  overridesFromResolved,
  type KeyEventLike,
  type MouseEventLike,
  parseKeymapOverrides,
  resolveKeymapConfig
} from './keymaps'

describe('keymap defaults', () => {
  it('keeps every existing Clave app shortcut and adds the command prefix', () => {
    const config = resolveKeymapConfig()

    expect(config.masterKey).toBe('Mod+K')
    expect(config.bindings.newTerminal).toContain('Mod+T')
    expect(config.bindings.newClaude).toEqual(['Mod+N', 'Master C'])
    expect(config.bindings.newDangerousClaude).toContain('Mod+D')
    expect(config.bindings.newClaudeAgents).toContain('Mod+Shift+A')
    expect(config.bindings.newAntigravity).toContain('Mod+I')
    expect(config.bindings.newCodex).toContain('Mod+U')
    expect(config.bindings.newYoloCodex).toContain('Mod+Y')
    expect(config.bindings.resetSessions).toEqual(['Mod+Shift+Backspace'])
    // ⌘⌫ closed the tab from the composer, one key from ⌥⌫ (PRDCT-5693).
    expect(config.bindings.killFocusedSession).toEqual(['MouseMiddle'])
    expect(config.bindings.archiveAndKillSession).toEqual([])
    expect(config.bindings.newPi).toContain('Mod+Shift+P')
    expect(config.bindings.newClaudeAtFolder).toEqual(['Mod+Alt+N'])
    expect(config.bindings.newPiAtFolder).toEqual(['Mod+Alt+Shift+P'])
    expect(config.bindings.newOpencode).toEqual([])
    expect(config.bindings.newOpencodeAtFolder).toEqual([])
    // Mistral Vibe has no default key, as OpenCode.
    expect(config.bindings.newVibe).toEqual([])
    expect(config.bindings.newVibeAtFolder).toEqual([])
    expect(KEYMAP_ACTIONS).toHaveLength(52)
  })

  it('keeps the master key off the chords a terminal owns', () => {
    // Clave's keydown listener captures before xterm.js sees the event, so a
    // Ctrl chord as master key eats tmux's own prefix and readline's editing
    // keys inside every session. On macOS only Command chords are the app's.
    const master = resolveKeymapConfig().masterKey
    expect(master).not.toBeNull()
    expect(master!.startsWith('Mod+')).toBe(true)
    expect(master).not.toMatch(/(^|\+)Ctrl\+/)
  })
})

describe('keymap syntax', () => {
  it('canonicalizes capital letters without implying Shift', () => {
    expect(canonicalizeBinding('ctrl+b')).toBe('Ctrl+B')
    expect(canonicalizeBinding('ctrl+shift+b')).toBe('Ctrl+Shift+B')
    expect(canonicalizeBinding(' master   c  n ')).toBe('Master C N')
    expect(() => canonicalizeBinding('Master C Master')).toThrow(
      'Master can only be the first sequence step'
    )
  })

  it('normalizes a macOS keyboard event with exact modifiers', () => {
    expect(
      keyEventToChord({ key: 'b', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false })
    ).toBe('Ctrl+B')
    expect(
      keyEventToChord({ key: 'B', metaKey: false, ctrlKey: true, altKey: false, shiftKey: true })
    ).toBe('Ctrl+Shift+B')
    expect(
      keyEventToChord({ key: '?', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true })
    ).toBe('Mod+Shift+/')
  })

  it('reads an Option chord off the physical key macOS rewrote', () => {
    // ⌥ rewrites event.key on macOS — sometimes to a dead key, more often to the
    // composed glyph — so ⌥⌘T arrives as '†' and ⌥⌘N as 'Dead'. Both must land on
    // the binding the user configured, which is what event.code carries.
    expect(
      keyEventToChord({
        key: '†',
        code: 'KeyT',
        metaKey: true,
        ctrlKey: false,
        altKey: true,
        shiftKey: false
      })
    ).toBe('Mod+Alt+T')
    expect(
      keyEventToChord({
        key: 'Dead',
        code: 'KeyN',
        metaKey: true,
        ctrlKey: false,
        altKey: true,
        shiftKey: false
      })
    ).toBe('Mod+Alt+N')
    expect(
      keyEventToChord({
        key: '©',
        code: 'KeyG',
        metaKey: true,
        ctrlKey: false,
        altKey: true,
        shiftKey: false
      })
    ).toBe('Mod+Alt+G')
    expect(
      keyEventToChord({
        key: 'Å',
        code: 'KeyA',
        metaKey: true,
        ctrlKey: false,
        altKey: true,
        shiftKey: true
      })
    ).toBe('Mod+Alt+Shift+A')
    // Without Option, event.key still wins: it is what respects the layout.
    expect(
      keyEventToChord({
        key: '{',
        code: 'BracketLeft',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: true
      })
    ).toBe('Mod+Shift+[')
  })

  it('formats Mod and Master for the current macOS UI', () => {
    expect(formatKeyBinding('Mod+Shift+A', 'Mod+K')).toBe('⌘⇧A')
    expect(formatKeyBinding('Master C', 'Mod+K')).toBe('⌘K C')
    expect(formatKeyBinding('Master C', 'Ctrl+B')).toBe('⌃B C')
  })
})

describe('keymap validation', () => {
  it('accepts versioned overrides, unbound actions, and two bindings', () => {
    const parsed = parseKeymapOverrides({
      version: 1,
      masterKey: null,
      bindings: { newClaude: [], newTerminal: ['Mod+T', 'Master T'] }
    })

    expect(parsed).toEqual({
      ok: true,
      value: {
        version: 1,
        masterKey: null,
        bindings: { newClaude: [], newTerminal: ['Mod+T', 'Master T'] }
      }
    })
  })

  it('reports unknown actions, excess bindings, malformed sequences, and conflicts together', () => {
    const parsed = parseKeymapOverrides({
      version: 1,
      bindings: {
        unknownAction: ['Mod+Q'],
        newClaude: ['Mod+N', 'Master C', 'Master N'],
        newTerminal: ['Ctrl+B C'],
        newCodex: ['Mod+N']
      }
    })

    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.errors.map((error) => error.message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Unknown action'),
        expect.stringContaining('at most 2'),
        expect.stringContaining('must start with Master'),
        expect.stringContaining('already assigned')
      ])
    )
  })

  it('stores only differences from the code defaults', () => {
    const config = resolveKeymapConfig({
      version: 1,
      masterKey: 'Ctrl+K',
      bindings: { newClaude: ['Mod+J'] }
    })

    expect(overridesFromResolved(config)).toEqual({
      version: 1,
      masterKey: 'Ctrl+K',
      bindings: { newClaude: ['Mod+J'] }
    })
  })
})

describe('command mode matching', () => {
  it('matches direct chords immediately and requires exact modifiers', () => {
    const matcher = new KeymapMatcher(resolveKeymapConfig())

    expect(matcher.handleChord('Mod+N', 0)).toEqual({ kind: 'matched', actionId: 'newClaude' })
    expect(matcher.handleChord('Mod+Ctrl+N', 1)).toEqual({ kind: 'none' })
  })

  it('enters through Master, consumes an unmatched key, and exits', () => {
    const master = resolveKeymapConfig().masterKey!
    const matcher = new KeymapMatcher(resolveKeymapConfig())

    expect(matcher.handleChord(master, 0)).toEqual({ kind: 'pending', sequence: master })
    expect(matcher.handleChord('X', 20)).toEqual({ kind: 'cancelled', sequence: `${master} X` })
    expect(matcher.handleChord('C', 30)).toEqual({ kind: 'none' })
  })

  it('matches command sequences and exits after the 300ms inter-key deadline', () => {
    const config = resolveKeymapConfig({
      version: 1,
      bindings: {
        newClaude: ['Master C'],
        newTerminal: ['Master C N']
      }
    })
    const master = config.masterKey!
    const matcher = new KeymapMatcher(config)

    expect(matcher.handleChord(master, 0).kind).toBe('pending')
    expect(matcher.handleChord('C', 10)).toEqual({ kind: 'pending', sequence: `${master} C` })
    expect(matcher.expire(10 + KEYMAP_SEQUENCE_TIMEOUT_MS - 1).kind).toBe('pending')
    expect(matcher.expire(10 + KEYMAP_SEQUENCE_TIMEOUT_MS)).toEqual({
      kind: 'matched',
      actionId: 'newClaude'
    })

    expect(matcher.handleChord(master, 400).kind).toBe('pending')
    expect(matcher.handleChord('C', 410).kind).toBe('pending')
    expect(matcher.handleChord('N', 420)).toEqual({ kind: 'matched', actionId: 'newTerminal' })
  })

  it('disables command mode when masterKey is unset but keeps direct bindings', () => {
    const master = resolveKeymapConfig().masterKey!
    const matcher = new KeymapMatcher(resolveKeymapConfig({ version: 1, masterKey: null }))

    expect(matcher.handleChord(master, 0)).toEqual({ kind: 'none' })
    expect(matcher.handleChord('Mod+N', 1)).toEqual({ kind: 'matched', actionId: 'newClaude' })
  })
})

describe('mouse bindings', () => {
  const click = (
    button: number,
    mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}
  ): MouseEventLike => ({
    button,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...mods
  })

  it('names the middle, back and forward buttons, with their modifiers', () => {
    expect(mouseEventToChord(click(1))).toBe('MouseMiddle')
    expect(mouseEventToChord(click(3))).toBe('MouseBack')
    expect(mouseEventToChord(click(4))).toBe('MouseForward')
    expect(mouseEventToChord(click(1, { metaKey: true, altKey: true }))).toBe('Mod+Alt+MouseMiddle')
  })

  it('leaves the left and right buttons to selection, drag and the context menu', () => {
    expect(mouseEventToChord(click(0))).toBeNull()
    expect(mouseEventToChord(click(2))).toBeNull()
    expect(mouseEventToChord(click(0, { metaKey: true }))).toBeNull()
  })

  it('canonicalizes and formats a mouse chord like a key chord', () => {
    expect(canonicalizeBinding('alt+mousemiddle')).toBe('Alt+MouseMiddle')
    expect(canonicalizeBinding('middleclick')).toBe('MouseMiddle')
    expect(isMouseChord('Alt+MouseBack')).toBe(true)
    expect(isMouseChord('Mod+M')).toBe(false)
    expect(formatKeyBinding('MouseMiddle', 'Mod+K')).toBe('Middle click')
    expect(formatKeyBinding('Alt+MouseForward', 'Mod+K')).toBe('⌥Forward button')
  })

  it('refuses a mouse button inside a sequence or as the master key', () => {
    expect(() => canonicalizeBinding('Master MouseMiddle')).toThrow(
      'A mouse button cannot be part of a key sequence'
    )
    const master = parseKeymapOverrides({ version: 1, masterKey: 'MouseMiddle' })
    expect(master.ok).toBe(false)
    const sequence = parseKeymapOverrides({
      version: 1,
      bindings: { newTerminal: ['Master MouseBack'] }
    })
    expect(sequence.ok).toBe(false)
  })

  it('persists a mouse binding and refuses one bound twice', () => {
    const parsed = parseKeymapOverrides({
      version: 1,
      bindings: { archiveAndKillSession: ['alt+mousemiddle'] }
    })
    expect(parsed).toEqual({
      ok: true,
      value: { version: 1, bindings: { archiveAndKillSession: ['Alt+MouseMiddle'] } }
    })
    const twice = parseKeymapOverrides({
      version: 1,
      bindings: { archiveAndKillSession: ['MouseMiddle'] }
    })
    expect(twice.ok).toBe(false)
  })

  it('matches a click without touching a pending command sequence', () => {
    const master = resolveKeymapConfig().masterKey!
    const matcher = new KeymapMatcher(resolveKeymapConfig())
    expect(matcher.matchMouse('MouseMiddle')).toBe('killFocusedSession')
    expect(matcher.matchMouse('Alt+MouseBack')).toBeNull()

    expect(matcher.handleChord(master, 0).kind).toBe('pending')
    expect(matcher.matchMouse('MouseMiddle')).toBe('killFocusedSession')
    // The sequence survived the click: the next key still completes it.
    expect(matcher.handleChord('C', 10)).toEqual({ kind: 'matched', actionId: 'newClaude' })
  })

  it('marks exactly the session actions as acting on the clicked row', () => {
    const targeted = KEYMAP_ACTIONS.filter((action) => action.targetsSession).map((a) => a.id)
    expect(targeted.sort()).toEqual(['archiveAndKillSession', 'killFocusedSession'])
  })
})

describe('Back and Forward (PRDCT-5155)', () => {
  const press = (key: string, code: string, mods: Partial<KeyEventLike> = {}): string | null =>
    keyEventToChord({
      key,
      code,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...mods
    })

  it('are bound to ⌘[ and ⌘] and to the mouse side buttons, and to nothing else', () => {
    const config = resolveKeymapConfig()
    expect(config.bindings.navigateBack).toEqual(['Mod+[', 'MouseBack'])
    expect(config.bindings.navigateForward).toEqual(['Mod+]', 'MouseForward'])
    for (const binding of ['Mod+[', 'MouseBack', 'Mod+]', 'MouseForward']) {
      const owners = KEYMAP_ACTIONS.filter((a) => a.defaultBindings.includes(binding))
      expect(owners.map((a) => a.id)).toHaveLength(1)
    }
    expect(parseKeymapOverrides({ version: 1 }).ok).toBe(true)
    const back = KEYMAP_ACTIONS.find((a) => a.id === 'navigateBack')
    expect(back?.label).toBe('Go back')
    expect(back?.category).toBe('Navigation')
    expect(formatKeyBinding('Mod+[', 'Mod+K')).toBe('⌘[')
  })

  it('answer the keys and the side buttons, beside the bracket chords of tabs and workspaces', () => {
    const matcher = new KeymapMatcher(resolveKeymapConfig())
    expect(matcher.handleChord(press('[', 'BracketLeft', { metaKey: true })!, 0)).toEqual({
      kind: 'matched',
      actionId: 'navigateBack'
    })
    expect(matcher.handleChord(press(']', 'BracketRight', { metaKey: true })!, 1)).toEqual({
      kind: 'matched',
      actionId: 'navigateForward'
    })
    expect(
      matcher.handleChord(press('{', 'BracketLeft', { metaKey: true, shiftKey: true })!, 2)
    ).toEqual({ kind: 'matched', actionId: 'previousSession' })
    expect(
      matcher.handleChord(press('[', 'BracketLeft', { metaKey: true, ctrlKey: true })!, 3)
    ).toEqual({ kind: 'matched', actionId: 'previousWorkspace' })
    const side = (button: number): string =>
      mouseEventToChord({ button, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false })!
    expect(matcher.matchMouse(side(3))).toBe('navigateBack')
    expect(matcher.matchMouse(side(4))).toBe('navigateForward')
  })
})

describe('the update key (PRDCT-4832)', () => {
  it('is Ctrl+Shift+Space by default and the defaults still parse', () => {
    expect(resolveKeymapConfig().bindings.playUpdate).toEqual(['Ctrl+Shift+Space'])
    expect(parseKeymapOverrides({ version: 1 }).ok).toBe(true)
    expect(KEYMAP_ACTIONS.find((a) => a.id === 'playUpdate')?.label).toBe(
      'Play or pause the update'
    )
  })
})

describe('chordToAccelerator', () => {
  it('maps the modifiers per platform', () => {
    expect(chordToAccelerator('Mod+K', 'darwin')).toBe('Command+K')
    expect(chordToAccelerator('Mod+K', 'linux')).toBe('Super+K')
    expect(chordToAccelerator('Ctrl+Shift+Space', 'darwin')).toBe('Control+Shift+Space')
    expect(chordToAccelerator('Alt+1', 'win32')).toBe('Alt+1')
  })
  it('names the keys as Electron does', () => {
    const cases: [string, string][] = [
      ['Enter', 'Return'],
      ['Escape', 'Esc'],
      ['Backspace', 'Backspace'],
      ['Delete', 'Delete'],
      ['Tab', 'Tab'],
      ['ArrowUp', 'Up'],
      ['ArrowDown', 'Down'],
      ['ArrowLeft', 'Left'],
      ['ArrowRight', 'Right'],
      ['Home', 'Home'],
      ['End', 'End'],
      ['PageUp', 'PageUp'],
      ['PageDown', 'PageDown'],
      ['F1', 'F1'],
      ['F24', 'F24'],
      ['a', 'A'],
      ['7', '7'],
      ['[', '['],
      ['/', '/']
    ]
    for (const [key, name] of cases)
      expect(chordToAccelerator(`Ctrl+${key}`, 'darwin')).toBe(`Control+${name}`)
    expect(chordToAccelerator('Ctrl++', 'darwin')).toBe('Control+Plus')
  })
  it('refuses what the OS cannot hold', () => {
    expect(chordToAccelerator('MouseMiddle', 'darwin')).toBeNull()
    expect(chordToAccelerator('Mod+MouseBack', 'darwin')).toBeNull()
    expect(chordToAccelerator('Master C', 'darwin')).toBeNull()
    expect(chordToAccelerator('Mod+K Mod+J', 'darwin')).toBeNull()
    expect(chordToAccelerator('', 'darwin')).toBeNull()
  })
})
