/* eslint-disable @typescript-eslint/explicit-function-return-type -- a plain JS test */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The postinstall rebuilds the native modules against Electron's headers for
// the app, and leaves them as npm built them for a server install, which runs
// under Node and has no Electron (PRDCT-6181: the rebuild stopped the install
// on Debian 12). The script runs in a copy of its folder, with a stand-in
// `electron-builder` first on the PATH that records being called.

const here = path.dirname(fileURLToPath(import.meta.url))

describe.skipIf(process.platform === 'win32')('postinstall', () => {
  let dir
  let marker
  let env

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'clave-postinstall-'))
    mkdirSync(path.join(dir, 'scripts'))
    mkdirSync(path.join(dir, 'bin'))
    copyFileSync(path.join(here, 'postinstall.cjs'), path.join(dir, 'scripts', 'postinstall.cjs'))
    marker = path.join(dir, 'called')
    writeFileSync(
      path.join(dir, 'bin', 'electron-builder'),
      `#!/bin/sh\necho "$@" > ${JSON.stringify(marker)}\n`,
      { mode: 0o755 }
    )
    env = { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}` }
    delete env.ELECTRON_SKIP_BINARY_DOWNLOAD
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const run = (extra) =>
    spawnSync(process.execPath, [path.join(dir, 'scripts', 'postinstall.cjs')], {
      env: { ...env, ...extra },
      encoding: 'utf8'
    })

  it('rebuilds the native modules for Electron in an app install', () => {
    const result = run({})
    expect(result.status).toBe(0)
    expect(existsSync(marker)).toBe(true)
  })

  it('leaves them built for Node when the Electron binary is skipped (a server install)', () => {
    const result = run({ ELECTRON_SKIP_BINARY_DOWNLOAD: '1' })
    expect(result.status).toBe(0)
    expect(existsSync(marker)).toBe(false)
    expect(result.stdout).toContain('native modules stay built for Node')
  })

  it('still gives node-pty its spawn-helper +x bit in a server install (a server on a Mac)', () => {
    const helper = path.join(dir, 'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper')
    mkdirSync(path.dirname(helper), { recursive: true })
    writeFileSync(helper, '', { mode: 0o644 })
    const result = run({ ELECTRON_SKIP_BINARY_DOWNLOAD: '1' })
    expect(result.status).toBe(0)
    expect(statSync(helper).mode & 0o777).toBe(0o755)
  })

  it('rebuilds when the variable holds anything but 1', () => {
    const result = run({ ELECTRON_SKIP_BINARY_DOWNLOAD: '0' })
    expect(result.status).toBe(0)
    expect(existsSync(marker)).toBe(true)
  })
})
