import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '../../../src/shared/session-model'
import { PermissionModeMenu } from './PermissionModeMenu'
import { nextPermissionMode } from './permission-mode'
import { emptyConversation, reduceConversation } from './reducer'

/* The mode control of a chat is the agent's own: the modes, their names and
   their order come from the session's `permission_mode` event, as a Vibe chat
   sends its four policies. Reduced from the stream, as the views reduce it. */
const VIBE_MODES = [
  { id: 'ask', label: 'Ask' },
  { id: 'accept-edits', label: 'Accept Edits' },
  { id: 'smart-approve', label: 'Smart Approve' },
  { id: 'auto-approve', label: 'Auto Approve' }
]
const reduce = (events: SessionEvent[]): ReturnType<typeof reduceConversation> =>
  events.reduce((state, event) => reduceConversation(state, { event, at: 1 }), emptyConversation)

describe("a Vibe chat's mode control", () => {
  it("lists Vibe's four modes by Vibe's names, in Vibe's order", () => {
    const state = reduce([{ type: 'permission_mode', mode: 'accept-edits', modes: VIBE_MODES }])
    expect(state.permissionMode?.mode).toBe('accept-edits')
    expect(state.permissionMode?.modes.map((m) => [m.id, m.label])).toEqual([
      ['ask', 'Ask'],
      ['accept-edits', 'Accept Edits'],
      ['smart-approve', 'Smart Approve'],
      ['auto-approve', 'Auto Approve']
    ])
  })

  it("shows the current mode by Vibe's name on the chip", () => {
    const html = renderToStaticMarkup(
      createElement(PermissionModeMenu, {
        mode: 'smart-approve',
        modes: VIBE_MODES,
        disabled: false,
        onSelect: () => {}
      })
    )
    expect(html).toContain('data-mode="smart-approve"')
    expect(html).toContain('>Smart Approve</span>')
  })

  it("steps through Vibe's modes in Vibe's order with Shift+Tab, round to the first", () => {
    expect(nextPermissionMode('ask', VIBE_MODES)).toBe('accept-edits')
    expect(nextPermissionMode('smart-approve', VIBE_MODES)).toBe('auto-approve')
    expect(nextPermissionMode('auto-approve', VIBE_MODES)).toBe('ask')
  })

  it("says a change in the transcript by Vibe's names", () => {
    const state = reduce([
      { type: 'permission_mode', mode: 'ask', modes: VIBE_MODES },
      { type: 'permission_mode', mode: 'accept-edits', modes: VIBE_MODES }
    ])
    expect(state.entries.filter((e) => e.kind === 'mode')).toMatchObject([
      { mode: 'accept-edits', label: 'Accept Edits', from: 'ask', fromLabel: 'Ask' }
    ])
  })
})
