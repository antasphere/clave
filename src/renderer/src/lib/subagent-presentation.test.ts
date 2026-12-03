import { describe, expect, it } from 'vitest'
import type { Session } from '../store/session-types'
import { subagentPresentation } from './subagent-presentation'

/**
 * In a nest, the rows of a handover chain read first and by rank (PRDCT-5678):
 * the store's order is the order the tabs were created, which a restart or a
 * person's nesting breaks, so a chain could read `(2/3)` before `(1/3)`.
 */
const session = (id: string, over: Partial<Session> = {}): Session => ({
  id,
  cwd: '/fixture',
  folderName: 'fixture',
  name: id,
  alive: true,
  activityStatus: 'idle',
  promptWaiting: null,
  claudeMode: false,
  antigravityMode: false,
  codexMode: true,
  dangerousMode: false,
  claudeSessionId: null,
  sessionType: 'local',
  detectedUrl: null,
  serverStatus: null,
  serverCommand: null,
  hasUnseenActivity: false,
  userRenamed: true,
  planFilePath: null,
  workspaceId: 'fixture-workspace',
  ...over
})
const shown = (sessions: Session[], root: string): string[] =>
  (
    subagentPresentation(sessions, new Set(sessions.map((s) => s.id))).descendants.get(root) ?? []
  ).map((s) => s.name)

describe('the rows of a nest', () => {
  it('read a chain by rank whatever order the store holds, a helper after them', () => {
    const rows = [
      session('lead', { name: 'Lane · Invoice export' }),
      session('helper', { name: 'Fixture runner', spawnedBy: 'lead' }),
      session('second', { name: '(2/3) Lane · Invoice export', spawnedBy: 'lead' }),
      session('first', { name: '(1/3) Lane · Invoice export', spawnedBy: 'lead' })
    ]
    expect(shown(rows, 'lead')).toEqual([
      '(1/3) Lane · Invoice export',
      '(2/3) Lane · Invoice export',
      'Fixture runner'
    ])
  })

  it('keep two chains at one depth apart, each by rank, the others in the store’s order', () => {
    const rows = [
      session('coord', { name: 'Wave · Billing' }),
      session('z', { name: 'Notes', spawnedBy: 'coord' }),
      session('b2', { name: '(2/3) Lane B', spawnedBy: 'coord' }),
      session('a1', { name: '(1/3) Lane A', spawnedBy: 'coord' }),
      session('b1', { name: '(1/3) Lane B', spawnedBy: 'coord' }),
      session('y', { name: 'Checks', spawnedBy: 'coord' }),
      session('a2', { name: '(2/3) Lane A', spawnedBy: 'coord' })
    ]
    expect(shown(rows, 'coord')).toEqual([
      '(1/3) Lane A',
      '(2/3) Lane A',
      '(1/3) Lane B',
      '(2/3) Lane B',
      'Notes',
      'Checks'
    ])
  })

  it('keep depth first: a numbered row deeper down never reads before a shallower one', () => {
    const rows = [
      session('lead', { name: 'Lane · Invoice export' }),
      session('helper', { name: 'Fixture runner', spawnedBy: 'lead' }),
      session('deep', { name: '(1/2) Fixture runner', spawnedBy: 'helper' })
    ]
    expect(shown(rows, 'lead')).toEqual(['Fixture runner', '(1/2) Fixture runner'])
  })
})
