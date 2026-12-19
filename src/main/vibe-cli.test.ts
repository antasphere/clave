import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { vibeHome, vibeSessionFolderMoved, vibeSessionWritten } from './vibe-cli'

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

describe("a session folder of the person's own (`session_logging.save_dir`)", () => {
  const config = (dir: string, text: string): void => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'config.toml'), text)
  }

  it('is read in the home config, in its table or inline, with either quote', () => {
    config(join(root, '.vibe'), '[session_logging]\nsave_dir = "/somewhere/else"\n')
    expect(vibeSessionFolderMoved({ HOME: root })).toBe(true)
    config(join(root, '.vibe'), "session_logging = { save_dir = '~/sessions' }\n")
    expect(vibeSessionFolderMoved({ HOME: root })).toBe(true)
  })

  it("is read in the folder's own config, and in an environment variable of Vibe's", () => {
    const project = join(root, 'project')
    config(join(project, '.vibe'), '[session_logging]\n  save_dir = "logs"\n')
    expect(vibeSessionFolderMoved({ HOME: root }, project)).toBe(true)
    expect(vibeSessionFolderMoved({ HOME: root })).toBe(false)
    expect(vibeSessionFolderMoved({ HOME: root, VIBE_SESSION_LOGGING__SAVE_DIR: '/x' })).toBe(true)
    expect(vibeSessionFolderMoved({ HOME: root, VIBE_SESSION_LOGGING__SAVE_DIR: ' ' })).toBe(false)
  })

  it('is not read from a comment, an empty value, another key, or a missing file', () => {
    expect(vibeSessionFolderMoved({ HOME: root })).toBe(false)
    config(
      join(root, '.vibe'),
      '# save_dir = "/old"\n[session_logging]\nsave_dir = ""\nsession_prefix = "session"\n'
    )
    expect(vibeSessionFolderMoved({ HOME: root })).toBe(false)
  })

  it('makes a session the default folder does not hold count as written: it is resumed', () => {
    // `--session-id` is refused for an id a saved session has, so a wrong
    // "never written" would lose the conversation for good.
    config(join(root, '.vibe'), '[session_logging]\nsave_dir = "/somewhere/else"\n')
    expect(vibeSessionWritten(ID, { HOME: root })).toBe(true)
    const project = join(root, 'project')
    config(join(project, '.vibe'), '[session_logging]\nsave_dir = "logs"\n')
    rmSync(join(root, '.vibe', 'config.toml'))
    expect(vibeSessionWritten(ID, { HOME: root }, project)).toBe(true)
    expect(vibeSessionWritten(ID, { HOME: root })).toBe(false)
  })
})
