/**
 * The wire shape of a `.clave` file: a field the schema does not name is
 * dropped on the wire, silently (Effect Schema ignores excess properties), so
 * every field the renderer and the parser know is pinned here by name, and a
 * maximal result goes through encode, JSON and decode unchanged.
 */
import { Schema } from 'effect'
import { describe, expect, it } from 'vitest'
import { ClaveFileReadResult, ClaveGroup, ClaveSession, ClaveTerminal } from './model'

describe('the .clave wire shape', () => {
  it('names every field of the six-place mirror (CLAUDE.md)', () => {
    expect(Object.keys(ClaveGroup.fields).sort()).toEqual(
      [
        'category',
        'color',
        'cwd',
        'addons',
        'logo',
        'name',
        'pages',
        'prompt',
        'routines',
        'sessions',
        'terminals',
        'toolbar',
        'view'
      ].sort()
    )
    expect(Object.keys(ClaveSession.fields).sort()).toEqual(
      [
        'account',
        'antigravityMode',
        'claudeAgentsMode',
        'claudeMode',
        'codexMode',
        'cwd',
        'dangerousMode',
        'launchPrompt',
        'name',
        'opencodeMode',
        'piMode',
        'prompt',
        'rootSession',
        'vibeMode'
      ].sort()
    )
    expect(Object.keys(ClaveTerminal.fields).sort()).toEqual(
      [
        'autoLaunchLocalhost',
        'color',
        'command',
        'commandMode',
        'cwd',
        'groupView',
        'icon',
        'persistent',
        'serverUrl'
      ].sort()
    )
  })

  it('carries a maximal result through encode, JSON and decode unchanged', () => {
    const result: typeof ClaveFileReadResult.Type = {
      type: 'multi',
      groups: [
        {
          name: 'G',
          cwd: '/w',
          color: 'teal',
          toolbar: true,
          category: 'Work',
          logo: 'data:image/png;base64,AQ==',
          prompt: 'brief',
          view: 'https://example.test',
          sessions: [
            {
              cwd: '/w/lib',
              name: 't',
              claudeMode: true,
              antigravityMode: false,
              codexMode: false,
              piMode: true,
              claudeAgentsMode: false,
              dangerousMode: true,
              prompt: 'S',
              rootSession: true,
              account: 'Work',
              launchPrompt: 'before\n\nS'
            }
          ],
          terminals: [
            {
              command: 'npm run dev',
              commandMode: 'auto',
              color: 'blue',
              icon: 'bolt',
              cwd: '/w/web',
              autoLaunchLocalhost: true,
              persistent: true,
              serverUrl: 'http://localhost:3000',
              groupView: true
            }
          ],
          pages: [
            {
              id: 'board',
              title: 'Board',
              icon: 'bolt',
              color: 'purple',
              build: 'tasks page build {{page_dir}}',
              watch: ['/w/knowledge'],
              key: 'tasks/acme/board',
              source: 'addon:tasks'
            },
            { id: 'notes', title: 'Notes', icon: 'eye', color: 'teal', folder: '/w/notes' }
          ],
          addons: [{ id: 'tasks', slug: 'acme', recordPath: '/w' }]
        }
      ]
    }
    const back = Schema.decodeUnknownSync(ClaveFileReadResult)(
      JSON.parse(JSON.stringify(Schema.encodeSync(ClaveFileReadResult)(result)))
    )
    expect(back).toEqual(result)
  })
})

// PRDCT-5399: the window keeps the revision of the last change it heard of a
// watched file; a change event that dropped it on the way would leave the
// window comparing with an older one, and a reconnect would read the file
// again for nothing, asking the trust question again for an untrusted file.
describe('a watched file’s change on the wire', () => {
  it('carries the revision the watcher settled on, and none from a server older than it', async () => {
    const { ServerEvent } = await import('../events')
    const decode = Schema.decodeUnknownSync(ServerEvent)
    const told = { _tag: 'workspace_files.changed', path: '/w/a.clave', revision: 'f'.repeat(64) }
    expect(decode(told)).toEqual(told)
    expect(decode({ _tag: 'workspace_files.changed', path: '/w/a.clave' })).toEqual({
      _tag: 'workspace_files.changed',
      path: '/w/a.clave'
    })
  })
})
