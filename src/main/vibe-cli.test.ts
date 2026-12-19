import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { vibeHome, vibeSessionWritten } from './vibe-cli'

const ID = '0b7a3c1e-4d2f-4a8b-9c6d-1e2f3a4b5c6d'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'clave-vibe-cli-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('vibeHome', () => {
  it('is VIBE_HOME when set, trimmed', () => {
    expect(vibeHome({ HOME: root, VIBE_HOME: `  ${root}/own  ` })).toBe(`${root}/own`)
  })

  it('is ~/.vibe when VIBE_HOME is unset or blank', () => {
    expect(vibeHome({ HOME: root })).toBe(join(root, '.vibe'))
    expect(vibeHome({ HOME: root, VIBE_HOME: '   ' })).toBe(join(root, '.vibe'))
  })
})

describe('vibeSessionWritten', () => {
  it('finds the folder the CLI writes at the first turn', () => {
    mkdirSync(join(root, '.vibe', 'logs', 'session', 'unified', ID), { recursive: true })
    expect(vibeSessionWritten(ID, { HOME: root })).toBe(true)
  })

  it('is false for a session that never ran a turn', () => {
    mkdirSync(join(root, '.vibe', 'logs', 'session', 'unified'), { recursive: true })
    expect(vibeSessionWritten(ID, { HOME: root })).toBe(false)
  })

  it('looks under VIBE_HOME when it is set', () => {
    const own = join(root, 'elsewhere')
    mkdirSync(join(own, 'logs', 'session', 'unified', ID), { recursive: true })
    expect(vibeSessionWritten(ID, { HOME: root, VIBE_HOME: own })).toBe(true)
    expect(vibeSessionWritten(ID, { HOME: root })).toBe(false)
  })
})
