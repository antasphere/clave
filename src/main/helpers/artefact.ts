import { artefactNamePrompt, parseArtefactNameReply } from '../../shared/artefact-name'
import { HELPER_SYSTEM_PREAMBLE } from '../../shared/helper-prompt'
import { defineHelper } from './registry'

/**
 * The name of a page shown beside a session, for a page that carries no
 * `<title>` of its own (PRDCT-6516): read once from the text a reader sees,
 * clipped by the prompt. Nobody waits on it: the page shows under its
 * folder's name until the answer comes, and keeps it when none does.
 */
export const artefactNameHelper = defineHelper<string, string>({
  id: 'artefact-name',
  label: 'Page names',
  systemPrompt: `${HELPER_SYSTEM_PREAMBLE} Your one task: name an HTML page in two to six words, from the text a reader sees on it.`,
  buildPrompt: artefactNamePrompt,
  parseReply: (stdout) => parseArtefactNameReply(stdout),
  model: 'haiku',
  timeoutMs: 30_000,
  // Below the tab title (70) and the page title (50): the page is already
  // shown and named, the better name may come a moment later.
  priority: 45,
  concurrency: 1,
  attempts: 2
})
