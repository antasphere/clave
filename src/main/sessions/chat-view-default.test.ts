import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const prefs = vi.hoisted(() => ({
  chatView: null as unknown,
  interactionMode: 'chat' as unknown
}))
vi.mock('../preferences-manager', () => ({
  preferencesManager: {
    get: (key: keyof typeof prefs) => prefs[key],
    set: vi.fn((key: keyof typeof prefs, value: unknown) => (prefs[key] = value))
  }
}))
import {
  initialChatView,
  interactionModeSetting,
  migrateChatView,
  rememberChatView
} from './chat-view-default'
import { readAntigravitySettingFrom } from '../antigravity-setting'

beforeEach(() => {
  prefs.chatView = null
  prefs.interactionMode = 'chat'
})

it('opens a new chat in the view of the interaction mode', () => {
  expect(initialChatView(undefined)).toBe('clave.chat-view/chat')
  prefs.interactionMode = 'enclave'
  expect(initialChatView('clave.chat-view/chat')).toBe('clave.chat-view/terminal')
  prefs.interactionMode = 'folio'
  expect(initialChatView(undefined)).toBe('clave.chat-view/lab')
})

it('opens the Chat view when the mode is the terminal and a chat is forced', () => {
  prefs.interactionMode = 'terminal'
  expect(initialChatView(undefined)).toBe('clave.chat-view/chat')
  expect(initialChatView('clave.chat-view/lab')).toBe('clave.chat-view/chat')
})

it("leaves a profile that names another plugin's view on it", () => {
  prefs.interactionMode = 'enclave'
  expect(initialChatView('acme.viewer/page')).toBe('acme.viewer/page')
})

it('no longer remembers a pane pick: the setting stays the one chosen', () => {
  prefs.interactionMode = 'folio'
  rememberChatView('clave.chat-view/terminal')
  expect(prefs.chatView).toBeNull()
  expect(initialChatView(undefined)).toBe('clave.chat-view/lab')
})

it('moves an old pick into the mode once, while the mode is still its default', () => {
  prefs.chatView = 'clave.chat-view/terminal'
  expect(initialChatView(undefined)).toBe('clave.chat-view/terminal')
  expect(prefs.interactionMode).toBe('enclave')
  expect(prefs.chatView).toBeNull()
  // Once: a later change of the mode is not undone.
  prefs.interactionMode = 'chat'
  migrateChatView()
  expect(prefs.interactionMode).toBe('chat')
})

it('keeps a mode already chosen, and drops an old pick of the wrong shape', () => {
  prefs.interactionMode = 'folio'
  prefs.chatView = 'clave.chat-view/terminal'
  migrateChatView()
  expect(prefs.interactionMode).toBe('folio')
  expect(prefs.chatView).toBeNull()
  prefs.interactionMode = 'chat'
  prefs.chatView = 42
  migrateChatView()
  expect(prefs.interactionMode).toBe('chat')
  expect(prefs.chatView).toBeNull()
  prefs.chatView = 'acme.viewer/page'
  migrateChatView()
  expect(prefs.interactionMode).toBe('chat')
  expect(prefs.chatView).toBeNull()
})

// A server the app started reads the person's mode from the app's own file:
// its own preferences hold no copy (the real reader, on a temp folder).
describe("the interaction mode on a server told the app's folder", () => {
  let dir: string
  const appSays = (mode: string): void => {
    writeFileSync(join(dir, 'preferences.json'), JSON.stringify({ interactionMode: mode }))
    readAntigravitySettingFrom(dir)
  }
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'chat-view-app-'))
  })
  afterEach(() => {
    readAntigravitySettingFrom(undefined)
    rmSync(dir, { recursive: true, force: true })
  })

  it("is the app's enclave over this process's own chat, or its nothing", () => {
    appSays('enclave')
    expect(interactionModeSetting()).toBe('enclave')
    expect(initialChatView(undefined)).toBe('clave.chat-view/terminal')
    prefs.interactionMode = undefined
    expect(interactionModeSetting()).toBe('enclave')
    expect(initialChatView(undefined)).toBe('clave.chat-view/terminal')
  })
  it("opens a chat in the lab view when the app's file says folio", () => {
    appSays('folio')
    expect(initialChatView(undefined)).toBe('clave.chat-view/lab')
  })
  it("is the terminal when the app's file says so, a chat spawn then opening in Chat", () => {
    appSays('terminal')
    prefs.interactionMode = 'folio'
    expect(interactionModeSetting()).toBe('terminal')
    expect(initialChatView(undefined)).toBe('clave.chat-view/chat')
  })
  it("falls to this process's own when the app's file holds a word that is no mode", () => {
    appSays('grid')
    prefs.interactionMode = 'folio'
    expect(interactionModeSetting()).toBe('folio')
    expect(initialChatView(undefined)).toBe('clave.chat-view/lab')
  })
  it("reads this process's own with no folder told, as before", () => {
    writeFileSync(join(dir, 'preferences.json'), JSON.stringify({ interactionMode: 'enclave' }))
    readAntigravitySettingFrom(undefined)
    prefs.interactionMode = 'folio'
    expect(interactionModeSetting()).toBe('folio')
  })
})
