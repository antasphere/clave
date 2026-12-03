/**
 * Model references shared by process launches and chat model switches.
 * Allow aliases, provider-qualified ids, and a trailing context size such as
 * `opus[1m]`. Brackets elsewhere, shell syntax, and leading flags stay invalid.
 */
export function isValidModelName(model: string): boolean {
  if (model.length > 200 || model.includes('..')) return false
  return /^[A-Za-z0-9](?:[A-Za-z0-9._/:-]*[A-Za-z0-9])?(?:\[[1-9][0-9]*[km]\])?$/.test(model)
}

// The provider may report a dated id (claude-haiku-4-5-20251001) or one with
// its context size (claude-fable-5-1[1m]) where a menu or a pick names the
// plain one. Those two aside, ids must be EQUAL: a prefix match took Fable 5.1
// (claude-fable-5-1) for Fable 5 (claude-fable-5).
const plainModelId = (id: string): string => id.replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '')
/** Whether two ids name one model, a context suffix or a date stamp aside:
 *  the chat view's word for a pick the provider confirmed, and the host's
 *  before it remembers one (PRDCT-5505). */
export const sameModelId = (reported: string, id: string): boolean =>
  plainModelId(reported) === plainModelId(id)
