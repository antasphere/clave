import { launchFromRecord, type DigestRecordOf } from '../exchange-digest'
import { artefactNameHelper } from '../helpers/artefact'
import { runHelper } from '../helpers/runner'
import type { ArtefactDeps } from './service'

/**
 * The « Page names » helper as the artefact service asks it (PRDCT-6516):
 * run on the launch of the host's own record of the session, as its digests
 * are, so the name is read on the account the tab runs on. Every way it can
 * end badly (switched off in Settings, a limit, a reply that is no name) is
 * null: the page keeps its folder's name.
 */
export function pageNamer(recordOf: DigestRecordOf): NonNullable<ArtefactDeps['nameWith']> {
  return async (text, sessionId) => {
    const record = recordOf(sessionId)
    const outcome = await runHelper(
      artefactNameHelper,
      text,
      record ? launchFromRecord(record) : {},
      { owner: sessionId }
    )
    return outcome.ok ? outcome.value : null
  }
}
