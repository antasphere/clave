import * as DropdownMenu from '@clave/ui/primitives/dropdown-menu'
import { ChevronDownIcon } from '@heroicons/react/24/outline'
import type { Artefact } from '@clave/contract/artefacts/model'
import { useArtefactStore } from '../../store/artefact-store'
import { useSessionStore } from '../../store/session-store'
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

/**
 * The title of the panel beside a tab, and the one picker of what it shows
 * when there is more than one thing to show: the tab's artefacts (PRDCT-5022)
 * and its web page (PRDCT-6508). The same list in the artefact panel's bar
 * and in the page's bar. Picking an artefact shows it, until the agent opens
 * another; picking the page brings it to the front.
 */
export function ArtefactPicker({
  sessionId,
  shown
}: {
  sessionId: string
  /** What the panel shows: an artefact, or the page under the title it has now. */
  shown: { kind: 'artefact'; artefact: Artefact } | { kind: 'page'; title: string }
}): React.JSX.Element {
  const list = useArtefactStore((s) => s.lists[sessionId])
  const pick = useArtefactStore((s) => s.pick)
  const showPage = useArtefactStore((s) => s.showPage)
  const view = useSessionStore((s) => s.sessions.find((x) => x.id === sessionId)?.view)
  const name = useSessionStore((s) => s.sessions.find((x) => x.id === sessionId)?.name)
  const title = shown.kind === 'artefact' ? shown.artefact.title : shown.title
  // The page's own bar names the page the reader is on (view-title, the specs' anchor).
  const testId = shown.kind === 'page' ? 'view-title' : undefined
  const items = pickerItems(
    list,
    view
      ? { title: shown.kind === 'page' ? shown.title : view.title || name || '', url: view.url }
      : null
  )
  if (items.length < 2)
    return (
      <span className="pane-header-title" data-testid={testId}>
        {title}
      </span>
    )
  const selected = (item: PickerItem): boolean =>
    item.kind === 'page'
      ? shown.kind === 'page'
      : shown.kind === 'artefact' && item.target === shown.artefact.target
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="artefact-picker"
          aria-label="Artefact shown"
          title="Which of the session's pages the panel shows"
        >
          <span className="pane-header-title" data-testid={testId}>
            {title}
          </span>
          <ChevronDownIcon className="w-3 h-3 flex-shrink-0" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side="bottom"
          align="start"
          sideOffset={6}
          className="menu-surface menu-pop z-50 min-w-[16rem] max-h-[60vh] overflow-auto p-1"
          aria-label="Artefacts"
        >
          <DropdownMenu.Label className="menu-label">Show</DropdownMenu.Label>
          {items.map((item) => (
            <DropdownMenu.Item
              key={item.key}
              className="menu-item"
              data-selected={selected(item) ? 'true' : undefined}
              data-target={item.kind === 'artefact' ? item.target : undefined}
              data-page={item.kind === 'page' ? 'true' : undefined}
              title={item.tip}
              onSelect={() =>
                item.kind === 'page' ? showPage(sessionId) : pick(sessionId, item.target)
              }
            >
              <span className="flex-1 truncate">{item.title}</span>
              <span className="menu-hint whitespace-nowrap">{item.hint}</span>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
