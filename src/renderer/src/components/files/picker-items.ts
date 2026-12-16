import type { Artefact } from '@clave/contract/artefacts/model'
import { shortTime } from '../../lib/artefact-version'

/** One row of the picker: an artefact of the tab, or its web page (PRDCT-6508). */
export type PickerItem =
  | { kind: 'artefact'; key: string; title: string; hint: string; target: string; tip: string }
  | { kind: 'page'; key: string; title: string; hint: string; tip: string }

/**
 * The picker's rows: the tab's page first when it has one, then its
 * artefacts newest first, each with the time it was opened (PRDCT-5022).
 */
export function pickerItems(
  list: readonly Artefact[] | undefined,
  page: { title: string; url: string } | null
): PickerItem[] {
  const items: PickerItem[] = []
  if (page)
    items.push({ kind: 'page', key: 'page', title: page.title, hint: 'web page', tip: page.url })
  for (const a of [...(list ?? [])].reverse())
    items.push({
      kind: 'artefact',
      key: a.target,
      title: a.title,
      hint: shortTime(a.openedAt),
      target: a.target,
      tip: a.page
    })
  return items
}
