import { describe, expect, it } from 'vitest'
import {
  accountForLaunch,
  resolveAccountRef,
  workspaceAccountOf,
  type AccountFacts
} from './served-accounts'
import type { ServedPoolAccount } from './served-core'

/**
 * The served pool's pick for a launch is judged for the model the launch
 * will run (PRDCT-4253): an account whose Fable week is spent takes a launch
 * on Opus and refuses one on Fable. The same facts a routine run and the
 * served clave_open_session read.
 */
const week = { kind: 'weekly_all', scope: null, usedPercentage: 40, severity: 'normal' }
const fable = { kind: 'weekly_scoped', scope: 'Fable', usedPercentage: 100, severity: 'critical' }
const open = { kind: 'weekly_all', scope: null, usedPercentage: 10, severity: 'normal' }
const accounts: ServedPoolAccount[] = [
  {
    id: 'default',
    label: 'Default',
    usable: true,
    usage: { tightest: week, windows: [week, fable] }
  },
  { id: 'spare', label: 'Spare', usable: true, usage: { tightest: open, windows: [open] } }
]
const facts: AccountFacts = {
  accounts: () => accounts,
  selectedAccountId: () => 'default'
}

const codexWeek = { kind: 'weekly_all', scope: null, usedPercentage: 30, severity: 'normal' }
const sparkBlock = { kind: 'session', scope: 'Spark', usedPercentage: 100, severity: 'critical' }
const codexFacts: AccountFacts = {
  accounts: () => [
    {
      id: 'default',
      label: 'Default',
      usable: true,
      usage: { tightest: codexWeek, windows: [codexWeek, sparkBlock] }
    },
    { id: 'spare', label: 'Spare', usable: true, usage: { tightest: open, windows: [open] } }
  ],
  selectedAccountId: () => 'default'
}

describe('the served launch picks its account for its model', () => {
  it('judges a Codex account for its model buckets: Spark out skips it on Spark only', () => {
    expect(accountForLaunch(codexFacts, 'codex', 'gpt-5.3-codex-spark').id).toBe('spare')
    expect(accountForLaunch(codexFacts, 'codex', 'gpt-5.3-codex').id).toBe('default')
    expect(accountForLaunch(codexFacts, 'codex').id).toBe('default')
    expect(resolveAccountRef(codexFacts, 'codex', 'any', 'gpt-5.3-codex-spark').id).toBe('spare')
  })
  it('keeps the selected account for Opus and no model, skips it for Fable', () => {
    expect(accountForLaunch(facts, 'claude', 'claude-opus-5-5').id).toBe('default')
    expect(accountForLaunch(facts, 'claude').id).toBe('default')
    expect(accountForLaunch(facts, 'claude', 'claude-fable-5-1').id).toBe('spare')
  })
  it('resolves "any" and nothing through the same pick for the same model', () => {
    expect(resolveAccountRef(facts, 'claude', 'any', 'claude-fable-5-1').id).toBe('spare')
    expect(resolveAccountRef(facts, 'claude', undefined, 'claude-fable-5-1').id).toBe('spare')
    expect(resolveAccountRef(facts, 'claude', 'any', 'claude-opus-5-5').id).toBe('default')
    // A named account is an instruction, whatever its caps.
    expect(resolveAccountRef(facts, 'claude', 'Default', 'claude-fable-5-1').id).toBe('default')
  })
})

/** PRDCT-6183: a workspace names the Claude account its sessions run on when
 *  none is picked. */
describe("a workspace's Claude account, where nothing is picked", () => {
  const full = { kind: 'weekly_all', scope: null, usedPercentage: 99, severity: 'critical' }
  const pool: ServedPoolAccount[] = [
    { id: 'default', label: 'Default', usable: true, usage: { tightest: open, windows: [open] } },
    { id: 'build', label: 'Build login', usable: true, usage: { tightest: open, windows: [open] } },
    { id: 'spare', label: 'Spare', usable: true, usage: { tightest: open, windows: [open] } }
  ]
  const named = (label: string | undefined, accounts = pool): AccountFacts => ({
    accounts: () => accounts,
    selectedAccountId: () => 'default',
    workspaceClaudeAccount: (id) => (id === 'ws-acme' ? label : undefined),
    workspaceName: (id) => (id === 'ws-acme' ? 'Client A' : undefined)
  })

  it('nothing named in such a workspace starts on its account, the routine road included', () => {
    expect(
      resolveAccountRef(named('Build login'), 'claude', undefined, undefined, 'ws-acme')
    ).toMatchObject({ id: 'build', label: 'Build login' })
    expect(accountForLaunch(named('Build login'), 'claude', undefined, 'ws-acme').id).toBe('build')
    // Another workspace, or none: the selection, as before.
    expect(
      resolveAccountRef(named('Build login'), 'claude', undefined, undefined, 'ws-other').id
    ).toBe('default')
    expect(resolveAccountRef(named('Build login'), 'claude', undefined).id).toBe('default')
  })
  it('an explicit account wins over it; "any" is not a pick and stays on it (PRDCT-6183, F4)', () => {
    expect(
      resolveAccountRef(named('Build login'), 'claude', 'Spare', undefined, 'ws-acme').id
    ).toBe('spare')
    expect(
      resolveAccountRef(named('Build login'), 'claude', 'default', undefined, 'ws-acme').id
    ).toBe('default')
    expect(resolveAccountRef(named('Build login'), 'claude', 'any', undefined, 'ws-acme').id).toBe(
      'build'
    )
    // Out of such a workspace, `any` is the pool's pick as before.
    expect(resolveAccountRef(named('Build login'), 'claude', 'any', undefined, 'ws-other').id).toBe(
      'default'
    )
    // `any` in a workspace whose label no longer resolves is refused too.
    expect(() =>
      resolveAccountRef(named('Gone login'), 'claude', 'any', undefined, 'ws-acme')
    ).toThrow('names the Claude account "Gone login"')
  })
  it('is Claude only: a Codex launch in that workspace keeps its own selection', () => {
    expect(
      resolveAccountRef(named('Build login'), 'codex', undefined, undefined, 'ws-acme').id
    ).toBe('default')
  })
  it('a label that no longer resolves refuses the start in one sentence, never another account', () => {
    // Renamed or removed.
    expect(() =>
      resolveAccountRef(named('Gone login'), 'claude', undefined, undefined, 'ws-acme')
    ).toThrow(
      'The workspace "Client A" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
    )
    // Now on two accounts.
    const twins = [...pool, { ...pool[1], id: 'build-2' }]
    expect(() =>
      accountForLaunch(named('Build login', twins), 'claude', undefined, 'ws-acme')
    ).toThrow(
      'The workspace "Client A" names the Claude account "Build login", which 2 accounts carry: rename one in Clave, then start again.'
    )
    // Exact labels only.
    expect(() =>
      resolveAccountRef(named('build login'), 'claude', undefined, undefined, 'ws-acme')
    ).toThrow('"build login", which is no account of this machine')
    // A process with no workspace names names the workspace by its id.
    const nameless: AccountFacts = {
      accounts: () => pool,
      selectedAccountId: () => 'default',
      workspaceClaudeAccount: () => 'Gone login'
    }
    expect(() => accountForLaunch(nameless, 'claude', undefined, 'ws-acme')).toThrow(
      'The workspace "ws-acme" names'
    )
  })
  it('is strict at its limit: the account is kept, with the recommendation on as well', () => {
    const spent = pool.map((a) =>
      a.id === 'build' ? { ...a, usable: false, usage: { tightest: full, windows: [full] } } : a
    )
    expect(
      resolveAccountRef(named('Build login', spent), 'claude', undefined, undefined, 'ws-acme').id
    ).toBe('build')
    const recommending: AccountFacts = {
      ...named('Build login', spent),
      useRecommendedAccount: () => true
    }
    expect(accountForLaunch(recommending, 'claude', undefined, 'ws-acme').id).toBe('build')
    expect(accountForLaunch(recommending, 'claude', 'claude-fable-5-1', 'ws-acme').id).toBe('build')
    // Out of the workspace, the same pool still rotates off the spent account.
    expect(
      accountForLaunch({ ...recommending, selectedAccountId: () => 'build' }, 'claude').id
    ).not.toBe('build')
    // `any` is not a pick: it stays on the workspace's account at its limit too.
    expect(resolveAccountRef(recommending, 'claude', 'any', undefined, 'ws-acme').id).toBe('build')
    // An explicit ref still wins.
    expect(resolveAccountRef(recommending, 'claude', 'Spare', undefined, 'ws-acme').id).toBe(
      'spare'
    )
  })
  it('workspaceAccountOf answers the account, nothing, or the refusal', () => {
    expect(workspaceAccountOf(named('Build login'), 'claude', 'ws-acme')).toMatchObject({
      account: { id: 'build' }
    })
    expect(workspaceAccountOf(named(undefined), 'claude', 'ws-acme')).toBeUndefined()
    expect(workspaceAccountOf(named('Build login'), 'claude', null)).toBeUndefined()
    expect(workspaceAccountOf(named('Build login'), 'codex', 'ws-acme')).toBeUndefined()
    expect(workspaceAccountOf(named('Gone login'), 'claude', 'ws-acme')).toEqual({
      refusal:
        'The workspace "Client A" names the Claude account "Gone login", which is no account of this machine: add it (clave account add) or name another (clave workspace add --account).'
    })
    expect(
      workspaceAccountOf(
        { accounts: () => pool, selectedAccountId: () => undefined },
        'claude',
        'ws-acme'
      )
    ).toBeUndefined()
  })
})
