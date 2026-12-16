import { session } from 'electron'
import { serverProfileSessions } from './forwards/server-profile-registry'

/**
 * Write the renderers' localStorage to disk now. Chromium commits it lazily,
 * and the composer drafts live there (`views/draft-store.ts`): a quit or an
 * update that ends the process before the commit would lose the prompt the
 * reader typed and did not send. Called at the start of the quit and right
 * before an update's `quitAndInstall`. Never throws: a failed flush costs a
 * draft, never the quit. Every server page profile made this run is flushed
 * too, storage and cookies (PRDCT-4500): a page's sign-in or storage written
 * just before a quit is otherwise lost in the same lazy window.
 */
export function flushRendererStorage(): void {
  try {
    session.defaultSession.flushStorageData()
  } catch (error) {
    console.error('[quit] flushing renderer storage failed:', error)
  }
  for (const profile of serverProfileSessions()) {
    try {
      profile.flushStorageData()
      // A promise the quit never waits on: a failed cookie flush stops nothing.
      profile.cookies.flushStore().catch(() => undefined)
    } catch (error) {
      console.error('[quit] flushing a server page profile failed:', error)
    }
  }
}
