// A Mistral Vibe terminal (PRDCT-6764), proved on what the agent PROCESS
// received, never on the options the launch was called with. The argv
// recorder stands in for `vibe` on the PATH the app was launched with: an
// agent opens a Vibe tab through `openSession` with `permissionMode: 'ask'`,
// and the process gets `--approval-policy ask` and the `--session-id` its
// record keeps beside `vibeMode: true`; a second one opened `dangerous: true`
// runs on `--approval-policy auto-approve`.
// Pinned to the in-process server like writing-style-launch: the stand-in is
// found on the PATH the app was launched with. tmux is off for the run: a
// terminal on the shared tmux socket would take the server's PATH.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  launchApp,
  seedWorkspaces,
  seedTrustedRoots,
  callMcp,
  until,
  userDataDir,
  fixturePath
} from './harness.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const RECORDER = path.join(HERE, 'fixtures', 'argv-recorder.mjs')
const DIR = userDataDir('vibe-terminal')
const ROOT = fixturePath('vibe-terminal-root')
// Where the recorder writes: its working directory, the tab's.
const RECORDED = path.join(ROOT, 'argv-record.jsonl')
const WS = { id: 'vibe-ws', name: 'Vibe', rootDir: ROOT, profileFile: null, createdAt: 1 }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`

function writeFixtures() {
  rmSync(DIR, { recursive: true, force: true })
  rmSync(ROOT, { recursive: true, force: true })
  mkdirSync(`${ROOT}/bin`, { recursive: true })
  seedWorkspaces(DIR, { workspaces: [WS], activeWorkspaceId: WS.id, fresh: true })
  seedTrustedRoots(DIR, [ROOT])
  writeFileSync(
    `${ROOT}/bin/bash`,
    '#!/bin/sh\nif [ "$1" = "-lic" ]; then env -0; else shift; exec /bin/bash --noprofile --norc "$@"; fi\n',
    { mode: 0o755 }
  )
  // `vibe` on the PATH: the recorder notes its argv, then the tab stays up as
  // the real CLI waits at its prompt.
  writeFileSync(
    `${ROOT}/bin/vibe`,
    `#!/bin/sh\n${quote(process.execPath)} ${quote(RECORDER)} "$@"\nexec sleep 600\n`,
    { mode: 0o755 }
  )
}

const lines = () =>
  existsSync(RECORDED)
    ? readFileSync(RECORDED, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []

function recordsOf(userData, id) {
  const dir = path.join(userData, 'session-records')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8')))
    .filter((record) => record.id === id)
}

const after = (argv, flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined)

export async function run(t) {
  writeFixtures()
  const { app, win } = await launchApp(DIR, {
    server: 'in-process',
    args: ['--test-no-machine-usage'],
    env: { SHELL: `${ROOT}/bin/bash`, PATH: `${ROOT}/bin:${process.env.PATH}` }
  })
  const errors = []
  win.on('pageerror', (e) => errors.push(e.message))
  try {
    await win.evaluate(() => window.electronAPI.preferencesSet('tmuxMode', false))
    await until(async () => {
      try {
        return await callMcp(app, 'list', {})
      } catch {
        return false
      }
    })
    const userData = await app.evaluate(({ app }) => app.getPath('userData'))
    const records = (id) => [...new Set([userData, DIR])].flatMap((dir) => recordsOf(dir, id))
    const processOf = (id) =>
      until(async () => lines().find((p) => p.sessionId === id), { tries: 80 }).catch(() => null)

    // ── 1. A Vibe terminal in Ask ──
    const asked = await callMcp(app, 'openSession', {
      cwd: ROOT,
      mode: 'vibe',
      permissionMode: 'ask',
      chat: false,
      name: 'Vibe asks'
    })
    t.check('the open answered a session', !!asked?.sessionId, asked)
    await callMcp(app, 'focus', { sessionId: asked.sessionId })
    const askedProcess = await processOf(asked.sessionId)
    const askedArgv = askedProcess?.argv ?? []
    t.check('the vibe on the PATH was the process Clave spawned', askedProcess !== null, lines())
    t.equal(
      'the process runs on the approval policy named, in its own word',
      after(askedArgv, '--approval-policy'),
      'ask'
    )
    const sessionId = after(askedArgv, '--session-id')
    t.check('the process starts under an id Clave named', UUID.test(sessionId ?? ''), askedArgv)
    t.check('a new session resumes nothing', !askedArgv.includes('--resume'), askedArgv)
    const askedRecord = await until(async () =>
      records(asked.sessionId).find((r) => r.vibeMode === true)
    ).catch(() => null)
    t.check(
      'its record is a Vibe tab, never a Claude one',
      askedRecord?.vibeMode === true && askedRecord?.claudeMode === false,
      records(asked.sessionId)
    )
    t.equal('its record keeps the session the process runs', askedRecord?.vibeSessionId, sessionId)
    t.equal('its record keeps the policy that was said', askedRecord?.permissionMode, 'ask')

    // ── 2. A Vibe terminal opened dangerous ──
    const loose = await callMcp(app, 'openSession', {
      cwd: ROOT,
      mode: 'vibe',
      dangerous: true,
      chat: false,
      name: 'Vibe auto'
    })
    t.check('the second open answered a session', !!loose?.sessionId, loose)
    await callMcp(app, 'focus', { sessionId: loose.sessionId })
    const looseProcess = await processOf(loose.sessionId)
    const looseArgv = looseProcess?.argv ?? []
    t.equal('dangerous runs on auto-approve', after(looseArgv, '--approval-policy'), 'auto-approve')
    t.check(
      'the dangerous tab starts under an id of its own',
      UUID.test(after(looseArgv, '--session-id') ?? '') &&
        after(looseArgv, '--session-id') !== sessionId,
      looseArgv
    )

    t.equal('no page error', errors.join('\n'), '')
  } finally {
    await app.close()
  }
}
