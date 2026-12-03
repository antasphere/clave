import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { tempDataDir } from './ports/testing'

/**
 * A plan a terminal Claude tab writes is kept on the tab's record BEFORE the
 * windows are told (PRDCT-5399): a window that reads the server right after
 * the news agrees with it, and one that was away when it went out reads it
 * there. The transcript is a real file under a home of the test's own; the
 * news and the record are stood in for, in the order they are reached.
 */
const order = vi.hoisted(() => [] as string[])
vi.mock('electron', () => {
  throw new Error('the title generator imported electron')
})
vi.mock('child_process', () => ({ execFile: vi.fn() }))
vi.mock('./sessions/adapters/pty-backend', () => ({
  getLoginShellEnv: () => ({ PATH: '/bin' }),
  getUserShell: () => '/bin/zsh',
  accountTokenForSpawn: () => undefined
}))
vi.mock('./launch-profile-manager', () => ({
  launchProfileManager: { resolveClaudeCli: vi.fn() }
}))
vi.mock('./session-history', () => ({ TITLE_HELPER_MARKER: 'Generate a short 2-4 word title' }))
vi.mock('./server/session-events', () => ({
  sessionPlanDetected: (id: string, planPath: string) => order.push(`told:${id}:${planPath}`),
  sessionTitleChanged: vi.fn(),
  sessionCleared: vi.fn()
}))

import { cleanup, scheduleTitleGeneration } from './title-generator'
import { setPlanRecorder } from './plan-record'

const home = fs.realpathSync(tempDataDir('clave-plan-home-'))
const previousHome = process.env.HOME
const cwd = '/work/plan.project'
const conversation = 'conversation-1'

/** The transcript of `conversation` as Claude writes it, with the lines given. */
function transcript(lines: unknown[]): void {
  const dir = path.join(home, '.claude', 'projects', cwd.replace(/[/.]/g, '-'))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, `${conversation}.jsonl`),
    lines.map((line) => JSON.stringify(line)).join('\n') + '\n'
  )
}

beforeEach(() => {
  process.env.HOME = home
  order.length = 0
})
afterEach(() => {
  cleanup('tab-1')
  setPlanRecorder(null)
  process.env.HOME = previousHome
})

describe('a plan a terminal tab writes', () => {
  it('is kept on the tab’s record before the windows are told', async () => {
    const plan = path.join(home, 'plan.md')
    fs.writeFileSync(plan, '# The plan\n')
    transcript([{ type: 'assistant', planFilePath: plan }])
    setPlanRecorder((id, planPath) => order.push(`record:${id}:${planPath}`))
    scheduleTitleGeneration('tab-1', cwd, conversation, null)
    await vi.waitFor(() => expect(order).toHaveLength(2))
    expect(order).toEqual([`record:tab-1:${plan}`, `told:tab-1:${plan}`])
  })

  it('a record that cannot be written stops nothing: the windows are still told', async () => {
    const plan = path.join(home, 'other-plan.md')
    fs.writeFileSync(plan, '# Another plan\n')
    transcript([{ type: 'assistant', planFilePath: plan }])
    const failed = vi.spyOn(console, 'error').mockImplementation(() => {})
    setPlanRecorder(() => {
      order.push('record:refused')
      throw new Error('the disk is full')
    })
    try {
      scheduleTitleGeneration('tab-1', cwd, conversation, null)
      await vi.waitFor(() => expect(order).toHaveLength(2))
      expect(order).toEqual(['record:refused', `told:tab-1:${plan}`])
      expect(failed).toHaveBeenCalled()
    } finally {
      failed.mockRestore()
    }
  })

  it('a plan whose file does not exist is neither kept nor told', async () => {
    transcript([{ type: 'assistant', planFilePath: path.join(home, 'gone.md') }])
    setPlanRecorder((id, planPath) => order.push(`record:${id}:${planPath}`))
    scheduleTitleGeneration('tab-1', cwd, conversation, null)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(order).toEqual([])
  })
})
