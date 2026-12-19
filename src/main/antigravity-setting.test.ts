import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const own = vi.hoisted(() => ({ settings: {} as unknown }))
vi.mock('./preferences-manager', () => ({ preferencesManager: { get: () => own.settings } }))
import {
  personAntigravityRung,
  personVibeRung,
  readAntigravitySettingFrom
} from './antigravity-setting'

let dir: string
const save = (text: string): void => writeFileSync(join(dir, 'preferences.json'), text)
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agy-setting-'))
  own.settings = {}
})
afterEach(() => {
  readAntigravitySettingFrom(undefined)
  rmSync(dir, { recursive: true, force: true })
})

describe('personAntigravityRung', () => {
  it("reads the app's file from the server it started, at each spawn", () => {
    readAntigravitySettingFrom(dir)
    save('{"harnessSettings":{"antigravity":{"permissionDefault":"plan"}}}')
    expect(personAntigravityRung()).toBe('plan')
    save('{"harnessSettings":{"antigravity":{"permissionDefault":"default"}}}')
    expect(personAntigravityRung()).toBe('default')
  })
  it('asks when that file is there and does not read', () => {
    readAntigravitySettingFrom(dir)
    save('{"harnessSettings":')
    expect(personAntigravityRung()).toBe('default')
  })
  it('reads its own preferences with no app folder, or no file in it', () => {
    own.settings = { antigravity: { permissionDefault: 'plan' } }
    expect(personAntigravityRung()).toBe('plan')
    readAntigravitySettingFrom(dir)
    expect(personAntigravityRung()).toBe('plan')
  })
})

describe('the setting a launch carries', () => {
  it('counts on a server that holds no app folder, the stricter of the two', () => {
    readAntigravitySettingFrom(undefined)
    expect(personAntigravityRung('plan')).toBe('plan')
    own.settings = { antigravity: { permissionDefault: 'default' } }
    expect(personAntigravityRung('auto')).toBe('default')
  })
  it('never outlives a change where the app’s own file is read', () => {
    readAntigravitySettingFrom(dir)
    save('{"harnessSettings":{"antigravity":{"permissionDefault":"auto"}}}')
    expect(personAntigravityRung('plan')).toBe('auto')
  })
})

describe('personVibeRung', () => {
  it("reads the app's file from the server it started, over this process's own", () => {
    own.settings = { vibe: { permissionDefault: 'auto-approve' } }
    readAntigravitySettingFrom(dir)
    save('{"harnessSettings":{"vibe":{"permissionDefault":"ask"}}}')
    expect(personVibeRung()).toBe('ask')
  })
  it("is nothing when the app's file names no Vibe setting: the file wins over this process's own", () => {
    own.settings = { vibe: { permissionDefault: 'auto-approve' } }
    readAntigravitySettingFrom(dir)
    save('{"harnessSettings":{}}')
    expect(personVibeRung()).toBeUndefined()
  })
  it('asks when that file is there and does not read', () => {
    own.settings = { vibe: { permissionDefault: 'auto-approve' } }
    readAntigravitySettingFrom(dir)
    save('{"harnessSettings":')
    expect(personVibeRung()).toBe('ask')
  })
  it("reads this process's own preferences with no file in the app's folder, or no folder told", () => {
    own.settings = { vibe: { permissionDefault: 'smart-approve' } }
    readAntigravitySettingFrom(dir)
    expect(personVibeRung()).toBe('smart-approve')
    readAntigravitySettingFrom(undefined)
    expect(personVibeRung()).toBe('smart-approve')
  })
  it("never reads the file's Antigravity rung as Vibe's", () => {
    readAntigravitySettingFrom(dir)
    save('{"harnessSettings":{"antigravity":{"permissionDefault":"plan"}}}')
    expect(personVibeRung()).toBeUndefined()
  })
  it('leaves personAntigravityRung as it was on a file that names a Vibe setting too', () => {
    readAntigravitySettingFrom(dir)
    save(
      '{"harnessSettings":{"antigravity":{"permissionDefault":"plan"},"vibe":{"permissionDefault":"auto-approve"}}}'
    )
    expect(personAntigravityRung()).toBe('plan')
    expect(personVibeRung()).toBe('auto-approve')
  })
})
