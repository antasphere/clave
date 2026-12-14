/**
 * Where a pin's pages show (PRDCT-6340), pure. An add-on that names the
 * workspace which IS the matched project (`AppliedAddon.workspace`, the
 * key `tasks.acme`) puts its `placement: "toolbar"` pages on THAT
 * workspace's toolbar, once, whatever number of groups its project file
 * holds; everywhere else (a workspace with another key, or none: a machine
 * holding fifty projects) they stay on the project's group row. A page with
 * no placement is a row page wherever it is.
 *
 * The same rule decides whether a discovered project's `toolbar: true` group
 * draws its terminals on the toolbar: only in the workspace that is the
 * project, when an add-on says which one that is.
 */
import type { PinnedGroup, PinnedGroupPage } from '../store/session-types'

type PlacedPin = Pick<PinnedGroup, 'pages' | 'addons'>

/** Whether a pin's page is a button of the toolbar of the workspace with this key. */
export function onToolbar(
  pin: PlacedPin,
  page: PinnedGroupPage,
  workspaceKey: string | null | undefined
): boolean {
  // `page.source` is `addon:<id>`: the add-on the page comes from, among
  // those applied to its pin.
  return (
    page.placement === 'toolbar' &&
    !!workspaceKey &&
    (pin.addons ?? []).some((a) => `addon:${a.id}` === page.source && a.workspace === workspaceKey)
  )
}

/** The pages drawn on the pin's group row: every page that is not on the toolbar here. */
export function rowPagesOf(
  pin: PlacedPin,
  workspaceKey: string | null | undefined
): PinnedGroupPage[] {
  return (pin.pages ?? []).filter((page) => !onToolbar(pin, page, workspaceKey))
}

/** The toolbar's pages for a workspace: across its pins, in pin order, one per page key. */
export function toolbarPagesOf(
  pins: ReadonlyArray<PlacedPin>,
  workspaceKey: string | null | undefined
): PinnedGroupPage[] {
  const seen = new Set<string>()
  const out: PinnedGroupPage[] = []
  for (const pin of pins)
    for (const page of pin.pages ?? []) {
      if (!page.key || seen.has(page.key) || !onToolbar(pin, page, workspaceKey)) continue
      seen.add(page.key)
      out.push(page)
    }
  return out
}

/** Whether a `toolbar: true` pin shows on the toolbar of the workspace with this key. */
export function toolbarPinShown(
  pin: Pick<PinnedGroup, 'discoveredBy' | 'addons'>,
  workspaceKey: string | null | undefined
): boolean {
  // The workspace's own file, an ad-hoc pin: today's behaviour.
  if (!pin.discoveredBy) return true
  const named = (pin.addons ?? []).flatMap((a) => (a.workspace ? [a.workspace] : []))
  // A discovered repository no add-on calls a project's: today's behaviour.
  if (named.length === 0) return true
  // A discovered project: on its own workspace's toolbar only.
  return !!workspaceKey && named.includes(workspaceKey)
}
