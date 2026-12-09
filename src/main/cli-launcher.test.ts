import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'fs'
import { execFileSync } from 'child_process'
import os from 'os'
import path from 'path'
import {
  LAUNCHER_MARKER,
  installCliLauncher,
  launcherSupported,
  launcherText,
  writeLauncher
} from './cli-launcher'

let home: string
let target: string

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'clave-launcher-'))
  target = path.join(home, '.local', 'bin', 'clave')
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const install = (
  execPath = '/Applications/Clave.app/Contents/MacOS/Clave'
): ReturnType<typeof installCliLauncher> =>
  installCliLauncher({
    home,
    execPath,
    resourcesPath: '/Applications/Clave.app/Contents/Resources'
  })

describe('the clave launcher the app writes at start', () => {
  it('writes it when absent: the marker, the app runtime as Node, the bundled script, mode 0755', () => {
    expect(install()).toEqual({ target, outcome: 'written' })
    const text = readFileSync(target, 'utf8')
    expect(text).toBe(
      [
        '#!/bin/sh',
        LAUNCHER_MARKER,
        `ELECTRON_RUN_AS_NODE=1 exec '/Applications/Clave.app/Contents/MacOS/Clave' '/Applications/Clave.app/Contents/Resources/cli/clave.mjs' "$@"`,
        ''
      ].join('\n')
    )
    expect(statSync(target).mode & 0o777).toBe(0o755)
    expect(readdirSync(path.dirname(target))).toEqual(['clave'])
  })

  it('leaves an identical launcher alone', () => {
    install()
    // A rewrite renames a new file in: the same inode is the same file.
    const before = statSync(target).ino
    expect(install().outcome).toBe('unchanged')
    expect(statSync(target).ino).toBe(before)
  })

  it('rewrites its own launcher when the app moved', () => {
    install()
    expect(install('/Users/me/Applications/Clave.app/Contents/MacOS/Clave').outcome).toBe(
      'rewritten'
    )
    expect(readFileSync(target, 'utf8')).toContain("exec '/Users/me/Applications/Clave.app/")
  })

  it('never writes over a file without the marker, a link to one, or a folder', () => {
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, '#!/bin/sh\necho mine\n')
    expect(install().outcome).toBe('foreign')
    expect(readFileSync(target, 'utf8')).toBe('#!/bin/sh\necho mine\n')

    rmSync(target)
    const other = path.join(home, 'other-clave')
    writeFileSync(other, '#!/bin/sh\necho other\n')
    symlinkSync(other, target)
    expect(install().outcome).toBe('foreign')
    expect(readFileSync(other, 'utf8')).toBe('#!/bin/sh\necho other\n')

    rmSync(target)
    symlinkSync(path.join(home, 'gone'), target)
    expect(install().outcome).toBe('foreign')
    expect(existsSync(path.join(home, 'gone'))).toBe(false)

    rmSync(target)
    mkdirSync(target)
    expect(install().outcome).toBe('foreign')
  })

  it('quotes paths the shell would otherwise split or expand', () => {
    const odd = path.join(home, "it's $HOME `x`")
    const text = launcherText({ execPath: '/bin/echo', scriptPath: odd })
    const file = path.join(home, 'launcher')
    expect(writeLauncher(file, text)).toBe('written')
    expect(execFileSync('/bin/sh', [file, 'a b'], { encoding: 'utf8' })).toBe(`${odd} a b\n`)
  })

  it('runs on a Mac and an installed Linux, not an AppImage, a snap or Windows', () => {
    expect(launcherSupported('darwin', {})).toBe(true)
    expect(launcherSupported('linux', {})).toBe(true)
    expect(launcherSupported('linux', { APPIMAGE: '/x.AppImage' })).toBe(false)
    expect(launcherSupported('linux', { SNAP: '/snap/clave/1' })).toBe(false)
    expect(launcherSupported('win32', {})).toBe(false)
  })
})
