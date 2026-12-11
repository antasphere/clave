import { describe, expect, it, vi } from 'vitest'
import {
  accountForLaunch,
  resolveAccountRef,
  workspaceAccountId,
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
    workspaceClaudeAccount: (id) => (id === 'ws-acme' ? label : undefined)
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
  it('an explicit account wins over it, and "any" is the pool\'s pick', () => {
    expect(
      resolveAccountRef(named('Build login'), 'claude', 'Spare', undefined, 'ws-acme').id
    ).toBe('spare')
    expect(
      resolveAccountRef(named('Build login'), 'claude', 'default', undefined, 'ws-acme').id
    ).toBe('default')
    expect(resolveAccountRef(named('Build login'), 'claude', 'any', undefined, 'ws-acme').id).toBe(
      'default'
    )
  })
  it('is Claude only: a Codex launch in that workspace keeps its own selection', () => {
    expect(
      resolveAccountRef(named('Build login'), 'codex', undefined, undefined, 'ws-acme').id
    ).toBe('default')
  })
  it('a label that no longer resolves launches as before, and says why once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(
      resolveAccountRef(named('Gone login'), 'claude', undefined, undefined, 'ws-acme').id
    ).toBe('default')
    const twins = [...pool, { ...pool[1], id: 'build-2' }]
    expect(
      resolveAccountRef(named('Build login', twins), 'claude', undefined, undefined, 'ws-acme').id
    ).toBe('default')
    // Exact labels only.
    expect(
      resolveAccountRef(named('build login'), 'claude', undefined, undefined, 'ws-acme').id
    ).toBe('default')
    expect(warn).toHaveBeenCalledTimes(3)
    expect(warn.mock.calls[0][0]).toContain('ws-acme')
    expect(warn.mock.calls[0][0]).toContain('"Gone login"')
    warn.mockRestore()
  })
  it("takes the selection's place under the same rotation: at its limit, the pool moves on", () => {
    const spent = pool.map((a) =>
      a.id === 'build' ? { ...a, usage: { tightest: full, windows: [full] } } : a
    )
    expect(
      resolveAccountRef(named('Build login', spent), 'claude', undefined, undefined, 'ws-acme').id
    ).not.toBe('build')
  })
  it('workspaceAccountId answers the id, or nothing', () => {
    expect(workspaceAccountId(named('Build login'), 'claude', 'ws-acme')).toBe('build')
    expect(workspaceAccountId(named(undefined), 'claude', 'ws-acme')).toBeUndefined()
    expect(workspaceAccountId(named('Build login'), 'claude', null)).toBeUndefined()
    expect(
      workspaceAccountId(
        { accounts: () => pool, selectedAccountId: () => undefined },
        'claude',
        'ws-acme'
      )
    ).toBeUndefined()
  })
})
