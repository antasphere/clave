import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import type { Workspace } from '../shared/workspace-types'
import { eachTestPorts, tempDataDir } from './ports/testing'
import { WorkspaceManager, mergePinsPartition } from './workspace-manager'

/**
 * The state file is written one pins partition (workspace id) at a time. The
 * silent defect this guards: a pin re-stamped from the null partition to a
 * workspace id was written into the new partition while its old copy stayed in
 * the file, and the two hydrated side by side at the next boot — one more copy
 * of the same group per boot (four "Curio" groups after four restarts).
 */
const pin = (id: string, workspaceId: string | null, name = id): Record<string, unknown> => ({
  id,
  name,
  workspaceId
})

describe('mergePinsPartition — a pin id lives in exactly one partition', () => {
  it('replaces the scoped partition and leaves other workspaces alone', () => {
    const existing = [pin('a', 'ws1'), pin('b', 'ws2'), pin('c', null)]
    const next = mergePinsPartition(existing, 'ws1', [pin('a2', 'ws1')])
    expect(next).toEqual([pin('b', 'ws2'), pin('c', null), pin('a2', 'ws1')])
  })

  it('a re-stamped pin leaves its old partition when its new one is written', () => {
    const existing = [pin('curio', null, 'Curio'), pin('exos', 'ws1', 'Exos')]
    const next = mergePinsPartition(existing, 'ws1', [
      pin('exos', 'ws1', 'Exos'),
      pin('curio', 'ws1', 'Curio')
    ])
    expect(next).toEqual([pin('exos', 'ws1', 'Exos'), pin('curio', 'ws1', 'Curio')])
    expect(next.filter((p) => (p as { id: string }).id === 'curio')).toHaveLength(1)
  })

  it('the null partition is a real partition: writing it empty clears it', () => {
    const existing = [pin('curio', null), pin('exos', 'ws1')]
    expect(mergePinsPartition(existing, null, [])).toEqual([pin('exos', 'ws1')])
  })

  it("'all' replaces the whole list", () => {
    expect(mergePinsPartition([pin('a', 'ws1'), pin('b', null)], 'all', [pin('z', 'ws9')])).toEqual(
      [pin('z', 'ws9')]
    )
  })

  it('a pin without a string id is kept as-is (never matched, never dropped)', () => {
    const odd = { name: 'no id', workspaceId: null }
    expect(mergePinsPartition([odd, pin('a', 'ws1')], 'ws1', [pin('a', 'ws1')])).toEqual([
      odd,
      pin('a', 'ws1')
    ])
  })
})

describe.each(eachTestPorts())('WorkspaceManager on %s', (_name, makePorts) => {
  const readFile = (dir: string, name: string): unknown =>
    JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8'))

  it('starts empty without a file and writes the state file', () => {
    const ports = makePorts()
    expect(new WorkspaceManager(ports).load()).toEqual({
      version: 1,
      workspaces: [],
      pins: [],
      pinsMigrated: true,
      lastActiveWorkspaceId: null,
      activeWorkspaceId: null,
      revision: 0,
      instance: expect.any(String)
    })
    expect(fs.existsSync(path.join(ports.dir, 'workspace-state.json'))).toBe(true)
  })

  // The stamp (PRDCT-3405): what a window compares a fold against.
  it('stamps the state per process: the revision moves at every registry or pins write, never on disk', () => {
    const ports = makePorts()
    const manager = new WorkspaceManager(ports)
    const { instance } = manager.load()
    expect(manager.updateRegistry([])).toEqual({ revision: 1, instance })
    expect(manager.updatePins('ws-1', [pin('p', 'ws-1')])).toEqual({ revision: 2, instance })
    expect(manager.updatePins(null, [])).toEqual({ revision: 3, instance })
    // The last-active workspace is not in the change event: no revision for it.
    manager.setLastActive('ws-1')
    expect(manager.load()).toMatchObject({ revision: 3, instance })
    // Nothing of the stamp reaches the file: a fresh process starts over.
    expect(readFile(ports.dir, 'workspace-state.json')).not.toHaveProperty('revision')
    expect(readFile(ports.dir, 'workspace-state.json')).not.toHaveProperty('instance')
    const fresh = new WorkspaceManager(ports)
    expect(fresh.load().revision).toBe(0)
    expect(fresh.load().instance).not.toBe(instance)
    // Two managers are two instances, even on the same folder.
    expect(new WorkspaceManager(ports).load().instance).not.toBe(fresh.load().instance)
  })

  it('persists the registry, the pins and the last-active, and a fresh manager reads them back', () => {
    const ports = makePorts()
    const ws: Workspace = {
      id: 'ws-1',
      name: 'Root',
      rootDir: tempDataDir('clave-ws-root-'),
      profileFile: null,
      createdAt: 1
    }
    const p = pin('p-1', 'ws-1')
    const manager = new WorkspaceManager(ports)
    manager.updateRegistry([ws])
    manager.updatePins('ws-1', [p])
    manager.setLastActive('ws-1')

    const fresh = new WorkspaceManager(ports)
    expect(fresh.getWorkspaces()).toEqual([ws])
    expect(fresh.load().pins).toEqual([p])
    expect(fresh.getLastActiveWorkspaceId()).toBe('ws-1')
    expect(fresh.resolveInitialWorkspaceId()).toBe('ws-1')
    expect(fresh.isRegistered('ws-1')).toBe(true)
    // A session's cwd exists: realpath applies to both sides (/var is /private/var on macOS).
    fs.mkdirSync(path.join(ws.rootDir, 'sub'))
    expect(fresh.resolveWorkspaceForCwd(path.join(ws.rootDir, 'sub'))).toBe('ws-1')
  })

  it('a file from the previous release carrying only the old key is written back with both', () => {
    const ports = makePorts()
    fs.writeFileSync(
      path.join(ports.dir, 'workspace-state.json'),
      JSON.stringify({ version: 1, workspaces: [], pins: [], activeWorkspaceId: 'old' })
    )
    expect(new WorkspaceManager(ports).load().lastActiveWorkspaceId).toBe('old')
    expect(readFile(ports.dir, 'workspace-state.json')).toMatchObject({
      lastActiveWorkspaceId: 'old',
      activeWorkspaceId: 'old'
    })
  })

  it('migrates the retired per-file registry into one workspace per root and trusts the roots', () => {
    const ports = makePorts()
    const root1 = path.join(tempDataDir('clave-ws-mig-'), '.antasphere')
    const root2 = path.join(tempDataDir('clave-ws-mig-'), 'projects')
    fs.mkdirSync(root1)
    fs.mkdirSync(root2)
    // The generated Init snapshot existed on disk, under the data directory.
    fs.mkdirSync(path.join(ports.dir, 'init'))
    fs.writeFileSync(
      path.join(ports.dir, 'clave-preferences.json'),
      JSON.stringify({
        workspaces: [
          {
            id: 'a',
            claveFilePath: path.join(root1, '.clave', 'workspaces', 'default.clave'),
            rootDir: root1
          },
          { id: 'b', path: root2 },
          { id: 'c', claveFilePath: path.join(ports.dir, 'init', 'workspace.clave') }
        ],
        activeWorkspaceId: 'b'
      })
    )

    const state = new WorkspaceManager(ports).load()
    const real1 = fs.realpathSync(root1)
    const real2 = fs.realpathSync(root2)
    expect(state.workspaces.map((w) => [w.name, w.rootDir])).toEqual([
      ['Antasphere', real1],
      ['Projects', real2]
    ])
    expect(state.pinsMigrated).toBe(false)
    const second = state.workspaces.find((w) => w.rootDir === real2)!
    expect(state.lastActiveWorkspaceId).toBe(second.id)
    expect(readFile(ports.dir, 'clave-trusted-roots.json')).toEqual([real1, real2])
  })

  // PRDCT-5822: the server adds a workspace itself, one rule for every client.
  describe('add', () => {
    const folder = (prefix = 'clave-ws-add-'): string => fs.realpathSync(tempDataDir(prefix))
    const refusal = (
      outcome: ReturnType<WorkspaceManager['add']>
    ): { reason: string; message: string } | null =>
      outcome.ok ? null : { reason: outcome.reason, message: outcome.message }

    it('adds a folder: realpath-normalised, named from its root, a fresh id, the revision bumped', () => {
      const manager = new WorkspaceManager(makePorts())
      const real = folder('clave-ws-.acme-')
      // Spelled with a trailing slash and a `.`: the same folder.
      const outcome = manager.add({ rootDir: `${real}/./` })
      expect(outcome).toMatchObject({ ok: true, created: true, changed: true })
      const ws = (outcome as { workspace: Workspace }).workspace
      expect(ws.rootDir).toBe(real)
      expect(ws.name).toBe(
        path.basename(real).charAt(0).toUpperCase() + path.basename(real).slice(1)
      )
      expect(ws.profileFile).toBeNull()
      expect(ws).not.toHaveProperty('key')
      expect(typeof ws.createdAt).toBe('number')
      expect(manager.getWorkspaces()).toEqual([ws])
      expect(manager.load().revision).toBe(1)
      // Persisted: a fresh manager reads it back.
      expect(new WorkspaceManager(manager['ports']).getWorkspaces()).toEqual([ws])
    })

    it('takes the name and the key given, and a profile relative to the root', () => {
      const manager = new WorkspaceManager(makePorts())
      const root = folder()
      const outcome = manager.add({
        rootDir: root,
        name: '  Project A ',
        key: 'project-a',
        profileFile: '.clave/workspaces/default.clave'
      })
      // The profile does not exist: it cannot be read for its key.
      expect(refusal(outcome)?.reason).toBe('invalid-profile')
      fs.mkdirSync(path.join(root, '.clave', 'workspaces'), { recursive: true })
      fs.writeFileSync(path.join(root, '.clave', 'workspaces', 'default.clave'), '{"groups": []}')
      const added = manager.add({
        rootDir: root,
        name: '  Project A ',
        key: 'project-a',
        profileFile: '.clave/workspaces/default.clave'
      })
      expect(added).toMatchObject({
        ok: true,
        created: true,
        workspace: {
          name: 'Project A',
          key: 'project-a',
          profileFile: path.join(root, '.clave', 'workspaces', 'default.clave')
        }
      })
    })

    it('refuses a relative path, a path that is not a folder and a malformed key, each in one sentence', () => {
      const manager = new WorkspaceManager(makePorts())
      const root = folder()
      const file = path.join(root, 'notes.txt')
      fs.writeFileSync(file, 'x')
      expect(refusal(manager.add({ rootDir: 'srv/acme' }))).toEqual({
        reason: 'not-absolute',
        message: 'Choose an absolute folder.'
      })
      expect(refusal(manager.add({ rootDir: '   ' }))?.reason).toBe('not-absolute')
      expect(refusal(manager.add({ rootDir: file }))).toEqual({
        reason: 'not-a-folder',
        message: 'That path is not a folder.'
      })
      expect(refusal(manager.add({ rootDir: path.join(root, 'missing') }))?.reason).toBe(
        'not-a-folder'
      )
      for (const key of ['', '-acme', 'acme corp', 'a/b', 'x'.repeat(129)])
        expect(refusal(manager.add({ rootDir: root, key }))?.reason).toBe('invalid-key')
      expect(refusal(manager.add({ rootDir: root, key: '' }))?.message).toMatch(/^A workspace key /)
      // The longest key the rule allows, and every character it allows.
      expect(manager.add({ rootDir: root, key: `A${'x'.repeat(127)}` }).ok).toBe(true)
      expect(manager.getWorkspaces()).toHaveLength(1)
    })

    // Verifier F4: a profile that is not strict JSON was added before keys
    // existed (the app reads such files leniently), and still is, with no key.
    it('adds a profile that is not strict JSON as carrying no key', () => {
      const manager = new WorkspaceManager(makePorts())
      const root = folder()
      const loose = path.join(root, 'loose.clave')
      fs.writeFileSync(loose, '{ "groups": [], // a comment\n }')
      const added = manager.add({ rootDir: root, profileFile: loose })
      expect(added).toMatchObject({ ok: true, created: true, workspace: { profileFile: loose } })
      expect(added.ok && added.workspace).not.toHaveProperty('key')
      // A key given with it is taken as given.
      const other = folder()
      const broken = path.join(other, 'broken.clave')
      fs.writeFileSync(broken, '{ not json')
      expect(manager.add({ rootDir: other, key: 'acme', profileFile: broken })).toMatchObject({
        ok: true,
        workspace: { key: 'acme' }
      })
    })

    // Verifier F2: trust is by prefix, so the root of the disk would trust everything.
    it('refuses the root of the disk', () => {
      const manager = new WorkspaceManager(makePorts())
      for (const rootDir of ['/', '/.', '//', '/tmp/..'])
        expect(refusal(manager.add({ rootDir }))).toEqual({
          reason: 'too-broad',
          message: 'Choose a project folder, not the root of the disk.'
        })
      expect(manager.getWorkspaces()).toEqual([])
    })

    // Verifier F7 (M10): a link to a registered root is that root.
    it('answers a symlink to a registered root as that workspace', () => {
      const manager = new WorkspaceManager(makePorts())
      const root = folder()
      const linkDir = folder('clave-ws-link-')
      const link = path.join(linkDir, 'to-root')
      fs.symlinkSync(root, link, 'dir')
      const first = manager.add({ rootDir: root }) as { workspace: Workspace }
      expect(manager.add({ rootDir: link })).toEqual({
        ok: true,
        created: false,
        changed: false,
        accountChanged: false,
        workspace: first.workspace
      })
      // And a folder reached through the link is inside it.
      fs.mkdirSync(path.join(root, 'sub'))
      expect(refusal(manager.add({ rootDir: path.join(link, 'sub') }))?.reason).toBe('overlap')
      expect(manager.getWorkspaces()).toHaveLength(1)
    })

    // Verifier F1: on a case-insensitive disk (the Mac's default) one folder
    // typed in three cases is one root, stored in the case the disk keeps.
    const caseInsensitive = (() => {
      const probe = tempDataDir('clave-ws-CaseProbe-')
      try {
        return fs.existsSync(probe.replace('CaseProbe', 'caseprobe'))
      } finally {
        fs.rmSync(probe, { recursive: true, force: true })
      }
    })()
    // Round 2 of the verifier (R2-F1): the profile is stored under the root
    // as the disk spells it, so discovery's paths and the stored profile
    // compare equal (the pins and the routines skip the profile that way).
    it('stores the profile under the root in the disk’s form, through a link', () => {
      const manager = new WorkspaceManager(makePorts())
      const root = folder()
      fs.writeFileSync(path.join(root, 'workspace.clave'), '{}')
      const linkDir = folder('clave-ws-link-')
      const link = path.join(linkDir, 'to-root')
      fs.symlinkSync(root, link, 'dir')
      const added = manager.add({ rootDir: link, profileFile: path.join(link, 'workspace.clave') })
      const real = fs.realpathSync.native(root)
      expect(added).toMatchObject({
        ok: true,
        workspace: { rootDir: real, profileFile: path.join(real, 'workspace.clave') }
      })
    })

    it.skipIf(!caseInsensitive)('stores a profile typed in another case in the disk’s case', () => {
      const manager = new WorkspaceManager(makePorts())
      const parent = folder()
      fs.mkdirSync(path.join(parent, 'Other'))
      fs.writeFileSync(path.join(parent, 'Other', 'workspace.clave'), '{}')
      const added = manager.add({
        rootDir: path.join(parent, 'other'),
        profileFile: path.join(parent, 'other', 'workspace.clave')
      })
      const onDisk = fs.realpathSync.native(path.join(parent, 'Other'))
      expect(added).toMatchObject({
        ok: true,
        workspace: { rootDir: onDisk, profileFile: path.join(onDisk, 'workspace.clave') }
      })
    })

    it.skipIf(!caseInsensitive)('treats a folder typed in another case as the same root', () => {
      const ports = makePorts()
      const manager = new WorkspaceManager(ports)
      const parent = folder()
      fs.mkdirSync(path.join(parent, 'Case'))
      const onDisk = path.join(parent, 'Case')
      const first = manager.add({ rootDir: path.join(parent, 'case') })
      expect(first).toMatchObject({ ok: true, created: true, workspace: { rootDir: onDisk } })
      const ws = (first as { workspace: Workspace }).workspace
      expect(manager.add({ rootDir: path.join(parent, 'CASE') })).toMatchObject({
        ok: true,
        created: false,
        workspace: { id: ws.id }
      })
      // A key given in another case lands on the one workspace.
      expect(manager.add({ rootDir: onDisk, key: 'upper' })).toMatchObject({
        ok: true,
        created: false,
        workspace: { id: ws.id, key: 'upper' }
      })
      fs.mkdirSync(path.join(onDisk, 'Inner'))
      expect(refusal(manager.add({ rootDir: path.join(parent, 'CASE', 'inner') }))?.reason).toBe(
        'overlap'
      )
      expect(manager.getWorkspaces()).toHaveLength(1)
      // A root registered before this rule, in another case, is still the same root.
      const legacy = new WorkspaceManager(ports)
      legacy.updateRegistry([{ ...ws, rootDir: path.join(parent, 'cASE') }])
      expect(legacy.add({ rootDir: onDisk })).toMatchObject({
        ok: true,
        created: false,
        workspace: { id: ws.id }
      })
    })

    it('refuses a folder inside a workspace, and one holding a workspace', () => {
      const manager = new WorkspaceManager(makePorts())
      const root = folder()
      fs.mkdirSync(path.join(root, 'inner'))
      expect(manager.add({ rootDir: path.join(root, 'inner') }).ok).toBe(true)
      expect(refusal(manager.add({ rootDir: root }))).toEqual({
        reason: 'overlap',
        message: 'That folder overlaps a workspace already on this server.'
      })
      fs.mkdirSync(path.join(root, 'inner', 'deeper'))
      expect(refusal(manager.add({ rootDir: path.join(root, 'inner', 'deeper') }))?.reason).toBe(
        'overlap'
      )
      expect(manager.getWorkspaces()).toHaveLength(1)
      expect(manager.load().revision).toBe(1)
    })

    it('answers the same root as it stands, and changes nothing', () => {
      const manager = new WorkspaceManager(makePorts())
      const root = folder()
      const first = manager.add({ rootDir: root, key: 'acme' })
      const again = manager.add({ rootDir: `${root}/`, name: 'Other name' })
      expect(again).toEqual({
        ok: true,
        created: false,
        changed: false,
        accountChanged: false,
        workspace: (first as { workspace: Workspace }).workspace
      })
      expect(manager.add({ rootDir: root, key: 'acme' })).toMatchObject({
        ok: true,
        created: false,
        changed: false
      })
      expect(manager.getWorkspaces()).toHaveLength(1)
      expect(manager.load().revision).toBe(1)
    })

    it('writes a key on a registered root that had none', () => {
      const ports = makePorts()
      const manager = new WorkspaceManager(ports)
      const root = folder()
      const first = manager.add({ rootDir: root }) as { workspace: Workspace }
      const keyed = manager.add({ rootDir: root, key: 'acme' })
      expect(keyed).toEqual({
        ok: true,
        created: false,
        changed: true,
        accountChanged: false,
        workspace: { ...first.workspace, key: 'acme' }
      })
      expect(manager.load().revision).toBe(2)
      expect(new WorkspaceManager(ports).getWorkspaces()).toEqual([
        { ...first.workspace, key: 'acme' }
      ])
    })

    // PRDCT-6183: the workspace's Claude account, by label.
    const accounts = [
      { id: 'default', label: 'Default' },
      { id: 'acct-build', label: 'Build login' },
      { id: 'acct-a', label: 'Twin login' },
      { id: 'acct-b', label: 'Twin login' },
      { id: 'acct-other', label: 'Other login' }
    ]

    it("stores a new workspace's Claude account, and reads it back", () => {
      const ports = makePorts()
      const manager = new WorkspaceManager(ports)
      const root = folder()
      const added = manager.add({ rootDir: root, claudeAccount: 'Build login' }, accounts)
      expect(added).toMatchObject({
        ok: true,
        created: true,
        changed: true,
        accountChanged: false,
        workspace: { claudeAccount: 'Build login' }
      })
      const id = (added as { workspace: Workspace }).workspace.id
      expect(manager.claudeAccountOf(id)).toBe('Build login')
      expect(new WorkspaceManager(ports).claudeAccountOf(id)).toBe('Build login')
      // A workspace naming none, an unknown id, no id: none.
      const bare = manager.add({ rootDir: folder() }) as { workspace: Workspace }
      expect(bare.workspace).not.toHaveProperty('claudeAccount')
      expect(manager.claudeAccountOf(bare.workspace.id)).toBeUndefined()
      expect(manager.claudeAccountOf('nope')).toBeUndefined()
      expect(manager.claudeAccountOf(null)).toBeUndefined()
    })

    it("replaces a registered root's Claude account when another is given, and says so", () => {
      const manager = new WorkspaceManager(makePorts())
      const root = folder()
      const first = manager.add({ rootDir: root, key: 'acme' }, accounts) as {
        workspace: Workspace
      }
      // Named on a root registered without one.
      expect(manager.add({ rootDir: root, claudeAccount: 'Build login' }, accounts)).toEqual({
        ok: true,
        created: false,
        changed: true,
        accountChanged: true,
        workspace: { ...first.workspace, claudeAccount: 'Build login' }
      })
      expect(manager.load().revision).toBe(2)
      // The same one again: nothing written.
      expect(
        manager.add({ rootDir: root, key: 'acme', claudeAccount: 'Build login' }, accounts)
      ).toMatchObject({ ok: true, created: false, changed: false, accountChanged: false })
      // None given: the stored one stays.
      expect(manager.add({ rootDir: root })).toMatchObject({
        changed: false,
        accountChanged: false,
        workspace: { claudeAccount: 'Build login' }
      })
      expect(manager.load().revision).toBe(2)
      // Another one replaces it, the key and the rest untouched.
      expect(manager.add({ rootDir: root, claudeAccount: 'Other login' }, accounts)).toEqual({
        ok: true,
        created: false,
        changed: true,
        accountChanged: true,
        workspace: { ...first.workspace, claudeAccount: 'Other login' }
      })
      // A key added with an account: both land.
      const other = folder()
      manager.add({ rootDir: other })
      expect(
        manager.add({ rootDir: other, key: 'beta', claudeAccount: 'Build login' }, accounts)
      ).toMatchObject({
        changed: true,
        accountChanged: true,
        workspace: { key: 'beta', claudeAccount: 'Build login' }
      })
    })

    it('refuses a Claude account that is malformed, the Default, unknown or on two accounts', () => {
      const manager = new WorkspaceManager(makePorts())
      const root = folder()
      for (const bad of ['', '   ', 'a\u0007b', 'x'.repeat(121)])
        expect(refusal(manager.add({ rootDir: root, claudeAccount: bad }, accounts))).toEqual({
          reason: 'invalid-account',
          message:
            'A Claude account label is not blank, holds no control character and is 120 characters at most.'
        })
      for (const own of ['Default', 'default', ' DEFAULT '])
        expect(refusal(manager.add({ rootDir: root, claudeAccount: own }, accounts))?.reason).toBe(
          'default-account'
        )
      expect(
        refusal(manager.add({ rootDir: root, claudeAccount: 'Gone login' }, accounts))
      ).toEqual({
        reason: 'unknown-account',
        message:
          'No Claude account is labelled "Gone login" on this server: add it first (clave account add).'
      })
      // Labels match exactly.
      expect(
        refusal(manager.add({ rootDir: root, claudeAccount: 'build login' }, accounts))?.reason
      ).toBe('unknown-account')
      expect(
        refusal(manager.add({ rootDir: root, claudeAccount: 'Twin login' }, accounts))
      ).toEqual({
        reason: 'ambiguous-account',
        message:
          '2 Claude accounts are labelled "Twin login": rename one in Clave, then run this again.'
      })
      expect(manager.getWorkspaces()).toEqual([])
      // A registered root keeps its account through a refusal.
      manager.add({ rootDir: root, claudeAccount: 'Build login' }, accounts)
      expect(
        refusal(manager.add({ rootDir: root, claudeAccount: 'Gone login' }, accounts))?.reason
      ).toBe('unknown-account')
      expect(manager.getWorkspaces()[0].claudeAccount).toBe('Build login')
      // The 120th character is allowed.
      const long = 'y'.repeat(120)
      expect(
        refusal(
          manager.add({ rootDir: folder(), claudeAccount: long }, [{ id: 'acct-y', label: long }])
        )
      ).toBeNull()
    })

    it('refuses another key on a keyed root, and a key that names another root', () => {
      const manager = new WorkspaceManager(makePorts())
      const acme = folder()
      const other = folder()
      expect(manager.add({ rootDir: acme, key: 'acme' }).ok).toBe(true)
      expect(refusal(manager.add({ rootDir: acme, key: 'project-a' }))).toEqual({
        reason: 'key-mismatch',
        message: 'That folder is already a workspace with the key acme, not project-a.'
      })
      // Never answered as the existing one: a script would believe its folder registered.
      expect(refusal(manager.add({ rootDir: other, key: 'acme' }))).toEqual({
        reason: 'key-taken',
        message: `The key acme already names the workspace at ${acme}.`
      })
      // A keyless root registered already cannot take a key another root holds.
      expect(manager.add({ rootDir: other }).ok).toBe(true)
      expect(refusal(manager.add({ rootDir: other, key: 'acme' }))?.reason).toBe('key-taken')
      expect(manager.getWorkspaces().map((w) => w.key)).toEqual(['acme', undefined])
    })

    it('reads the key off the profile file when none is given, and refuses one that differs', () => {
      const manager = new WorkspaceManager(makePorts())
      const root = folder()
      const profile = path.join(root, 'default.clave')
      fs.writeFileSync(profile, JSON.stringify({ $schema: 'clave/1.0', key: 'acme', groups: [] }))
      expect(
        refusal(manager.add({ rootDir: root, key: 'project-a', profileFile: profile }))
      ).toEqual({
        reason: 'key-mismatch',
        message: 'The profile file carries the key acme, not project-a.'
      })
      const added = manager.add({ rootDir: root, profileFile: profile })
      expect(added).toMatchObject({
        ok: true,
        created: true,
        workspace: { key: 'acme', profileFile: profile }
      })
      // The same key given as well: agreed.
      expect(manager.add({ rootDir: root, key: 'acme', profileFile: profile })).toMatchObject({
        ok: true,
        created: false
      })
    })

    it('refuses a profile that cannot be read, is not an object, or carries a malformed key', () => {
      const manager = new WorkspaceManager(makePorts())
      const root = folder()
      expect(refusal(manager.add({ rootDir: root, profileFile: 'missing.clave' }))).toEqual({
        reason: 'invalid-profile',
        message: 'That profile file cannot be read as a .clave file.'
      })
      for (const [name, content] of [
        ['list.clave', '["key"]'],
        ['string.clave', '"acme"'],
        ['null.clave', 'null']
      ]) {
        fs.writeFileSync(path.join(root, name), content)
        expect(refusal(manager.add({ rootDir: root, profileFile: name }))?.reason).toBe(
          'invalid-profile'
        )
      }
      const numeric = path.join(root, 'numeric.clave')
      fs.writeFileSync(numeric, JSON.stringify({ key: 42 }))
      expect(refusal(manager.add({ rootDir: root, profileFile: numeric }))?.reason).toBe(
        'invalid-profile'
      )
      const spaced = path.join(root, 'spaced.clave')
      fs.writeFileSync(spaced, JSON.stringify({ key: 'acme corp' }))
      expect(refusal(manager.add({ rootDir: root, profileFile: spaced }))?.reason).toBe(
        'invalid-key'
      )
      // A profile with no key adds a keyless workspace.
      const plain = path.join(root, 'plain.clave')
      fs.writeFileSync(plain, JSON.stringify({ groups: [] }))
      const added = manager.add({ rootDir: root, profileFile: plain })
      expect(added.ok && added.workspace.key).toBeUndefined()
      expect(manager.getWorkspaces()).toHaveLength(1)
    })
  })
})
