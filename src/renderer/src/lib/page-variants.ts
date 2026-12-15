/**
 * A page's variants in a window (PRDCT-6489), pure. A variant is a page of its
 * own whose key is its page's key, `~` and the variant's id: shown, kept and
 * built like any page, under the page's button.
 */
import {
  VARIANT_ID_PATTERN,
  splitVariantKey,
  variantKey
} from '@clave/contract/addons/rules'
import type { GroupPage } from '../store/session-types'
import { pageId } from './page-dots'

/** A key with its variant cut off: the page's own key. */
export const pageKeyOf = (key: string): string => splitVariantKey(key).page

/** A variant as a page to show: the page's look, the variant's key, the two titles joined. */
export function variantPage(
  page: GroupPage,
  variant: { id: string; label: string; key: string }
): GroupPage {
  const { variants: _variants, ...rest } = page
  void _variants
  return { ...rest, key: variant.key, title: `${page.title} · ${variant.label}` }
}

/** Whether the page on screen (`visibleId`, a `pageId`) is this page or one of its variants. */
export function showsPage(visibleId: string | null, serverId: string, key: string): boolean {
  if (visibleId === null) return false
  if (visibleId === pageId(serverId, key)) return true
  // Built from the parts: the id of a variant of this page with an empty id
  // is the prefix every variant of it shares.
  const prefix = pageId(serverId, variantKey(key, ''))
  return visibleId.startsWith(prefix) && VARIANT_ID_PATTERN.test(visibleId.slice(prefix.length))
}
