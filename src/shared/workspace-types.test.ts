import { expect, it } from 'vitest'
import {
  isWorkspaceAccountRefusal,
  matchWorkspaceAccount,
  workspaceAccountRefusal,
  workspaceForPath
} from './workspace-types'

it('infers the most specific whole path, with either path separator', () => {
  const workspaces = [
    { id: 'parent', rootDir: '/work' },
    { id: 'nested', rootDir: '/work/nested/' },
    { id: 'windows', rootDir: 'C:\\projects\\app' }
  ]
  expect(workspaceForPath(workspaces, '/work/nested/src/')).toBe('nested')
  expect(workspaceForPath(workspaces, '/work')).toBe('parent')
  expect(workspaceForPath(workspaces, '/worker')).toBeUndefined()
  expect(workspaceForPath(workspaces, 'C:\\projects\\app\\src')).toBe('windows')
  expect(workspaceForPath(workspaces, undefined)).toBeUndefined()
})

// PRDCT-6183: a workspace's Claude account is matched by its exact label.
it("matches a workspace's Claude account by its exact label only, never the Default", () => {
  const accounts = [
    { id: 'default', label: 'Default' },
    { id: 'build', label: 'Build login' },
    { id: 'spaced', label: ' Spaced login ' }
  ]
  expect(matchWorkspaceAccount(accounts, 'Build login')).toEqual({
    ok: true,
    account: accounts[1]
  })
  // Surrounding spaces are part of the label (verifier F4): neither side is trimmed.
  expect(matchWorkspaceAccount(accounts, ' Build login ')).toEqual({ ok: false, why: 'none' })
  expect(matchWorkspaceAccount(accounts, 'Build login ')).toEqual({ ok: false, why: 'none' })
  expect(matchWorkspaceAccount(accounts, 'Spaced login')).toEqual({ ok: false, why: 'none' })
  expect(matchWorkspaceAccount(accounts, ' Spaced login ')).toMatchObject({
    ok: true,
    account: { id: 'spaced' }
  })
  expect(matchWorkspaceAccount(accounts, 'build login')).toEqual({ ok: false, why: 'none' })
  expect(matchWorkspaceAccount(accounts, 'Default')).toEqual({ ok: false, why: 'none' })
  expect(
    matchWorkspaceAccount([...accounts, { id: 'twin', label: 'Build login' }], 'Build login')
  ).toEqual({ ok: false, why: 'many', count: 2 })
})

it('words the refusal of a label that no longer resolves, naming the workspace and the label', () => {
  expect(workspaceAccountRefusal('Client A', 'Build login', { why: 'none' })).toBe(
    'The workspace "Client A" names the Claude account "Build login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
  )
  const twice = workspaceAccountRefusal('Client A', 'Build login', { why: 'many', count: 2 })
  expect(twice).toBe(
    'The workspace "Client A" names the Claude account "Build login", which 2 accounts carry: rename one in Clave, then start again.'
  )
  expect(isWorkspaceAccountRefusal(twice)).toBe(true)
  expect(isWorkspaceAccountRefusal('The server could not start the session in /work.')).toBe(false)
})
