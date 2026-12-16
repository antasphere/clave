import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/launch-session', () => ({ launchSession: vi.fn() }))
vi.mock('./session-store', () => ({ useSessionStore: {} }))

import { selection } from './triage-store'
import { useWorkspaceStore } from './workspace-store'
import { useClaudeProfileStore } from './claude-profile-store'
import { useLaunchPrefsStore } from './launch-prefs'

/* The account a triage starts on in a workspace naming a Claude account
   (PRDCT-6183): that account, or none when its label no longer resolves, so
   the form asks the person to pick; elsewhere, the machine's selection. */
describe('the triage selection', () => {
  const profiles = useClaudeProfileStore.getState().profiles
  const workspace = (id: string, claudeAccount?: string): Record<string, unknown> => ({
    id,
    name: id,
    rootDir: `/work/${id}`,
    profileFile: null,
    createdAt: 1,
    ...(claudeAccount !== undefined && { claudeAccount })
  })
  const setUp = (active: string): void => {
    useClaudeProfileStore.setState({
      profiles: [
        ...profiles,
        { ...profiles[0], id: 'build', label: 'Build login', hasToken: true },
        { ...profiles[0], id: 'spare', label: 'Spare', hasToken: true }
      ],
      selectedProfileId: 'spare'
    })
    useWorkspaceStore.setState({
      workspaces: [
        workspace('acme', 'Build login'),
        workspace('gone', 'Gone login'),
        workspace('bare')
      ] as never,
      activeWorkspaceId: active
    })
  }
  afterEach(() => {
    useClaudeProfileStore.setState({ profiles, selectedProfileId: 'default' })
    useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: null })
    useLaunchPrefsStore.setState({ byWorkspace: {} })
  })

  it("starts on the workspace's account", () => {
    setUp('acme')
    expect(selection('claude').accountId).toBe('build')
  })

  it('starts on no account when the label no longer resolves', () => {
    setUp('gone')
    expect(selection('claude').accountId).toBe('')
  })

  it("starts on the machine's selection, or the remembered pick, in a workspace naming none", () => {
    setUp('bare')
    expect(selection('claude').accountId).toBe('spare')
    useLaunchPrefsStore.setState({
      byWorkspace: { bare: { kind: 'claude', dangerousMode: false, claudeProfileId: 'build' } }
    })
    expect(selection('claude').accountId).toBe('build')
  })
})
