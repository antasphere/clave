import { Schema } from 'effect'
import { expect, it } from 'vitest'
import { SessionRecord, SpawnOptions } from './sessions'

// A field the schema does not name is dropped on the wire in silence: a
// Vibe tab without its flag comes back as a Claude tab, and without its
// session id it starts a new conversation at every Resume.
it('carries a Vibe spawn and its policy across the wire', () => {
  const sent = { vibeMode: true, permissionMode: 'smart-approve', effort: 'high' }
  expect(Schema.decodeUnknownSync(SpawnOptions)(sent)).toMatchObject(sent)
})

it('carries a Vibe record with its session, and an older record with no flag', () => {
  const record = {
    id: 's1',
    cwd: '/work',
    folderName: 'work',
    claudeMode: false,
    antigravityMode: false,
    codexMode: false,
    piMode: false,
    claudeAgentsMode: false,
    dangerousMode: false,
    vibeMode: true,
    vibeSessionId: '0b7a3c1e-4d2f-4a8b-9c6d-1e2f3a4b5c6d',
    permissionMode: 'ask'
  }
  expect(Schema.decodeUnknownSync(SessionRecord)(record)).toMatchObject(record)
  const older: Record<string, unknown> = { ...record }
  delete older.vibeMode
  delete older.vibeSessionId
  expect(Schema.decodeUnknownSync(SessionRecord)(older)).not.toHaveProperty('vibeMode')
})
