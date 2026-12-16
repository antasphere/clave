import { create } from 'zustand'
import type { VersionChoice } from '../lib/artefact-version'
import { parseSessionKey } from '@clave/contract/fleet'
import type { Artefact, SlidelessState } from '@clave/contract/artefacts/model'

/**
 * The sessions' artefacts as the window shows them (PRDCT-4474). The servers
 * own the artefacts: each session's link, its preview and its versions live
 * on the server the session runs on, and this store only mirrors what they
 * list and push (`window.electronAPI.artefacts`). What is the window's own is
 * how it shows them: an artefact hidden by the person (until the agent opens
 * one again) and the split of the pane, both kept in `localStorage`.
 *
 * A session keeps several artefacts (PRDCT-5022): `lists` mirrors them as
 * the servers say, oldest first, the front last, and `artefacts` is the one
 * the window shows for each session: the one picked in the panel's bar, for
 * as long as the agent opens nothing newer, else the front one.
 *
 * A tab's web page (its `view`, PRDCT-6508) takes the same slot beside the
 * chat as its artefacts, so the window's own word on which of the two shows
 * lives here too: the page the person closed (`pageHidden`, by its address,
 * so a page at another address shows again) and which of the two came to the
 * front last (`front`). `panelOf` reads them.
 *
 * The Slideless copy is read per machine, `'local'` for this Mac's own
 * server, else the server's id: the owner of a session id is its fleet key's
 * server (`parseSessionKey`).
 */

/** The `localStorage` key of what the window keeps of its own. */
export const VIEW_KEY = 'clave-artefact-view'
export const SPLIT_MIN = 0.25
export const SPLIT_MAX = 0.75
export const SPLIT_DEFAULT = 0.5

export interface ArtefactView {
  /** A session id → the `openedAt` of the artefact the person hid. */
  hidden: Record<string, string>
  /** A session id → the share of the pane the session keeps (the artefact the rest). */
  split: Record<string, number>
  /** A tab id → the address of the page the person closed (PRDCT-6508). */
  pageHidden: Record<string, string>
  /** A tab id → which of its page and its artefact came to the front last (PRDCT-6508). */
  front: Record<string, PanelFront>
}

/** What the slot beside a tab's chat shows of its own (PRDCT-6508). */
export type PanelFront = 'page' | 'artefact'

/**
 * What the slot beside a tab shows, of its page and its artefact (PRDCT-6508):
 * the one at the front when it can show, else the other one when it can, else
 * nothing. A page shows unless the person closed it at this very address; an
 * artefact shows unless the person hid this open of it. With no front known,
 * the artefact wins as it did before the page had a slot, then the page.
 */
export function panelOf({
  page,
  artefact,
  artefactShown,
  pageHidden,
  front
}: {
  /** The tab's page address, or null when it has none. */
  page: string | null
  /** Whether the tab has an artefact at all. */
  artefact: boolean
  /** Whether that artefact shows (`isShown`). */
  artefactShown: boolean
  /** The address of the page the person closed on this tab, if any. */
  pageHidden: string | undefined
  front: PanelFront | undefined
}): PanelFront | null {
  const can: Record<PanelFront, boolean> = {
    page: page !== null && pageHidden !== page,
    artefact: artefact && artefactShown
  }
  const order: PanelFront[] = front === 'page' ? ['page', 'artefact'] : ['artefact', 'page']
  return order.find((kind) => can[kind]) ?? null
}

/** The machine a session runs on: `'local'` for this Mac's own server, else the server's id. */
export const ownerOfSession = (sessionId: string): string => parseSessionKey(sessionId).serverId

/** An artefact shows unless the person hid THIS open of it; a new open by the agent shows again. */
export const isShown = (artefact: Artefact, hidden: Record<string, string>): boolean =>
  hidden[artefact.sessionId] !== artefact.openedAt

/** A pick in the panel's bar: an artefact of the session, for the front it was made on. */
export interface ArtefactPick {
  target: string
  /** The `openedAt` of the session's front when it was picked: a newer open drops the pick. */
  front: string
}

/** The artefact a session shows: the one picked for its current front, else the front. */
export function shownOf(
  list: readonly Artefact[] | undefined,
  pick: ArtefactPick | undefined
): Artefact | undefined {
  const front = list?.at(-1)
  if (!list || !front) return undefined
  if (!pick || pick.front !== front.openedAt) return front
  return list.find((a) => a.target === pick.target) ?? front
}

/** What each session shows, from the lists and the picks. */
export function shownAll(
  lists: Record<string, readonly Artefact[]>,
  picks: Record<string, ArtefactPick>
): Record<string, Artefact> {
  const shown: Record<string, Artefact> = {}
  for (const [sessionId, list] of Object.entries(lists)) {
    const artefact = shownOf(list, picks[sessionId])
    if (artefact) shown[sessionId] = artefact
  }
  return shown
}

/** The servers' list, grouped by session in its order: oldest first, the front last. */
export function groupBySession(listed: readonly Artefact[]): Record<string, Artefact[]> {
  const lists: Record<string, Artefact[]> = {}
  for (const artefact of listed) (lists[artefact.sessionId] ??= []).push(artefact)
  return lists
}

export const clampSplit = (value: number): number =>
  Number.isFinite(value) ? Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, value)) : SPLIT_DEFAULT

/**
 * What the window keeps, for the sessions it still lists only. Only the
 * entries of the machines named in `owners` are judged: a server that has
 * not answered yet must not lose what the window keeps for its sessions.
 *
 * A tab's page is not an artefact the servers list, so its two records
 * (PRDCT-6508) are never judged here: the artefacts' first list can land
 * before the tabs are back, and judging a page's records then would show
 * again a page the person closed. They go with the page or with the tab
 * (`forgetPage`). A split is kept for a tab whose page has a record.
 */
export function pruneView(
  view: ArtefactView,
  listed: ReadonlySet<string>,
  owners: ReadonlySet<string>
): ArtefactView {
  const keep =
    (known: (id: string) => boolean) =>
    <T>(record: Record<string, T>): Record<string, T> =>
      Object.fromEntries(
        Object.entries(record).filter(([id]) => known(id) || !owners.has(ownerOfSession(id)))
      )
  const paged = (id: string): boolean => id in view.front || id in view.pageHidden
  return {
    hidden: keep((id) => listed.has(id))(view.hidden),
    split: keep((id) => listed.has(id) || paged(id))(view.split),
    pageHidden: view.pageHidden,
    front: view.front
  }
}

export function readView(): ArtefactView {
  try {
    const raw = JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}') as Partial<ArtefactView>
    const strings = Object.entries(raw.hidden ?? {}).filter(([, v]) => typeof v === 'string')
    const numbers = Object.entries(raw.split ?? {}).filter(([, v]) => typeof v === 'number')
    const pages = Object.entries(raw.pageHidden ?? {}).filter(([, v]) => typeof v === 'string')
    const fronts = Object.entries(raw.front ?? {}).filter(
      ([, v]) => v === 'page' || v === 'artefact'
    )
    return {
      hidden: Object.fromEntries(strings) as Record<string, string>,
      split: Object.fromEntries(numbers.map(([k, v]) => [k, clampSplit(v as number)])),
      pageHidden: Object.fromEntries(pages) as Record<string, string>,
      front: Object.fromEntries(fronts) as Record<string, PanelFront>
    }
  } catch {
    return { hidden: {}, split: {}, pageHidden: {}, front: {} }
  }
}

function writeView(view: ArtefactView): void {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(view))
  } catch {
    // A full or refused storage loses the window's preference, nothing else.
  }
}

interface ArtefactState extends ArtefactView {
  /** Each session's artefacts, oldest first, the front last (PRDCT-5022). */
  lists: Record<string, Artefact[]>
  /** The artefact each session shows in this window: the pick, else the front. */
  artefacts: Record<string, Artefact>
  /** What the person picked in each session's bar, kept in memory. */
  picks: Record<string, ArtefactPick>
  /** Show this artefact of the session (the bar's dropdown), in front of its page. */
  pick: (sessionId: string, target: string) => void
  /** Bring the tab's page to the front and show it again if the person closed it (PRDCT-6508). */
  showPage: (sessionId: string) => void
  /** The person closed the tab's page at this address (PRDCT-6508). */
  hidePage: (sessionId: string, url: string) => void
  /** The tab lost its page, or is gone: its page's records go (PRDCT-6508). */
  forgetPage: (sessionId: string) => void
  /** Set one session's list (an event), or every list (a read), and what follows from it. */
  setLists: (lists: Record<string, Artefact[]>, only?: string) => void
  slideless: Record<string, SlidelessState>
  /** Hide the artefact the session shows now (its `openedAt`), or show it again (null). */
  setHidden: (sessionId: string, openedAt: string | null) => void
  setSplit: (sessionId: string, value: number) => void
  /** The same for the divider of a tab's page (PRDCT-6508). A page the window has no record
   *  of yet (one found at start) gets its `front` here, the page being what shows: a split
   *  is kept across a start for a tab with a page record only (`pruneView`). */
  splitPage: (sessionId: string, value: number) => void
  /** What each session's panel shows, by session: `live`, `latest` or a version's number
   *  (PRDCT-4494). Kept in memory: a new start shows the live folder. */
  version: Record<string, VersionChoice>
  setVersion: (sessionId: string, openedAt: string, shown: string) => void
  /** The preview address each mounted panel frames, by session: what Open in browser opens
   *  for an artefact of this Mac (PRDCT-4494). Set by the frame, cleared when it unmounts. */
  previewUrl: Record<string, string>
  setPreviewUrl: (sessionId: string, url: string | null) => void
  /** Bumped when a version is saved from the bar, so its chip reads the list again. */
  versionsSaved: Record<string, number>
  noteSaved: (sessionId: string) => void
  /** Read a machine's Slideless once; later changes arrive pushed. */
  readSlideless: (owner: string) => void
  install: (owner: string) => Promise<void>
}

const serverIdOf = (owner: string): string | undefined => (owner === 'local' ? undefined : owner)

export const useArtefactStore = create<ArtefactState>((set, get) => {
  const view = readView()
  const keep = (next: Partial<ArtefactView>): void => {
    set(next)
    const { hidden, split, pageHidden, front } = get()
    writeView({ hidden, split, pageHidden, front })
  }
  const asked = new Set<string>()
  return {
    lists: {},
    artefacts: {},
    picks: {},
    pick: (sessionId, target) => {
      const s = get()
      const last = s.lists[sessionId]?.at(-1)
      if (!last) return
      const picks = { ...s.picks, [sessionId]: { target, front: last.openedAt } }
      set({ picks, artefacts: shownAll(s.lists, picks) })
      // A pick is the person asking for that artefact (PRDCT-6508): it comes
      // in front of the tab's page, and shows even if they had hidden one.
      const hidden = { ...get().hidden }
      delete hidden[sessionId]
      keep({ hidden, front: { ...get().front, [sessionId]: 'artefact' } })
    },
    showPage: (sessionId) => {
      const pageHidden = { ...get().pageHidden }
      delete pageHidden[sessionId]
      keep({ pageHidden, front: { ...get().front, [sessionId]: 'page' } })
    },
    hidePage: (sessionId, url) => keep({ pageHidden: { ...get().pageHidden, [sessionId]: url } }),
    forgetPage: (sessionId) => {
      const { pageHidden, front } = get()
      if (!(sessionId in pageHidden) && !(sessionId in front)) return
      const nextHidden = { ...pageHidden }
      const nextFront = { ...front }
      delete nextHidden[sessionId]
      delete nextFront[sessionId]
      keep({ pageHidden: nextHidden, front: nextFront })
    },
    setLists: (next, only) => {
      const s = get()
      let lists: Record<string, Artefact[]>
      if (only === undefined) lists = next
      else {
        lists = { ...s.lists }
        const own = next[only]
        if (own && own.length > 0) lists[only] = own
        else delete lists[only]
      }
      set({ lists, artefacts: shownAll(lists, s.picks) })
      // The latest shown wins (PRDCT-6508): an artefact the agent opened after
      // the tab's page came to the front takes the front back. Judged against
      // the front this window knew, so a first read at start, which knew
      // nothing, keeps the front the window kept.
      const newer = Object.keys(only === undefined ? lists : { [only]: true }).filter((id) => {
        const was = s.lists[id]?.at(-1)?.openedAt
        const now = lists[id]?.at(-1)?.openedAt
        if (now === undefined) return false
        return was === undefined ? only !== undefined : now > was
      })
      const front = get().front
      const flips = newer.filter((id) => front[id] !== 'artefact')
      if (flips.length > 0)
        keep({ front: { ...front, ...Object.fromEntries(flips.map((id) => [id, 'artefact'])) } })
    },
    slideless: {},
    hidden: view.hidden,
    split: view.split,
    pageHidden: view.pageHidden,
    front: view.front,
    setHidden: (sessionId, openedAt) => {
      const hidden = { ...get().hidden }
      if (openedAt === null) {
        delete hidden[sessionId]
        // Shown again is asked for (PRDCT-6508): it comes in front of the tab's page.
        keep({ hidden, front: { ...get().front, [sessionId]: 'artefact' } })
      } else {
        hidden[sessionId] = openedAt
        keep({ hidden })
      }
    },
    setSplit: (sessionId, value) =>
      keep({ split: { ...get().split, [sessionId]: clampSplit(value) } }),
    splitPage: (sessionId, value) => {
      const { front, split } = get()
      keep({
        split: { ...split, [sessionId]: clampSplit(value) },
        ...(sessionId in front ? {} : { front: { ...front, [sessionId]: 'page' } })
      })
    },
    version: {},
    setVersion: (sessionId, openedAt, shown) =>
      set((s) => ({ version: { ...s.version, [sessionId]: { openedAt, shown } } })),
    previewUrl: {},
    setPreviewUrl: (sessionId, url) =>
      set((s) => {
        if ((s.previewUrl[sessionId] ?? null) === url) return s
        const next = { ...s.previewUrl }
        if (url) next[sessionId] = url
        else delete next[sessionId]
        return { previewUrl: next }
      }),
    versionsSaved: {},
    noteSaved: (sessionId) =>
      set((s) => ({
        versionsSaved: { ...s.versionsSaved, [sessionId]: (s.versionsSaved[sessionId] ?? 0) + 1 }
      })),
    readSlideless: (owner) => {
      if (asked.has(owner)) return
      asked.add(owner)
      window.electronAPI.artefacts
        .slidelessState(serverIdOf(owner))
        .then((state) => set((s) => ({ slideless: { ...s.slideless, [owner]: state } })))
        .catch(() => asked.delete(owner))
    },
    install: async (owner) => {
      const state = await window.electronAPI.artefacts.installSlideless(serverIdOf(owner))
      set((s) => ({ slideless: { ...s.slideless, [owner]: state } }))
    }
  }
})

let started = false
/** The machines whose entries were pruned already: once each, at its first answer. */
const pruned = new Set<string>()
let reads = 0

/**
 * List again: at start, at each connection of the window's server, at each
 * fleet change. The first list prunes what the window keeps for sessions no
 * longer listed: this Mac's at once, a server's once it lists something.
 */
export async function refreshArtefacts(): Promise<void> {
  const read = ++reads
  const listed = await window.electronAPI.artefacts.list()
  if (read !== reads) return
  useArtefactStore.getState().setLists(groupBySession(listed))
  const { artefacts } = useArtefactStore.getState()
  const owners = new Set(['local', ...listed.map((a) => ownerOfSession(a.sessionId))])
  for (const owner of pruned) owners.delete(owner)
  if (owners.size === 0) return
  for (const owner of owners) pruned.add(owner)
  const { hidden, split, pageHidden, front } = useArtefactStore.getState()
  const next = pruneView(
    { hidden, split, pageHidden, front },
    new Set(Object.keys(artefacts)),
    owners
  )
  useArtefactStore.setState(next)
  writeView(next)
}

/** Start following the servers; idempotent, so every view may call it. */
export function initArtefacts(): void {
  if (started) return
  started = true
  const api = window.electronAPI
  const refresh = (): void => {
    void refreshArtefacts().catch(() => undefined)
  }
  // The session's whole list from a server that keeps several; from an older
  // one, its one artefact (or none).
  api.artefacts.onChanged(({ sessionId, artefact, artefacts }) =>
    useArtefactStore
      .getState()
      .setLists({ [sessionId]: artefacts ? [...artefacts] : artefact ? [artefact] : [] }, sessionId)
  )
  api.artefacts.onSlidelessState(({ serverId, state }) =>
    useArtefactStore.setState((s) => ({
      slideless: { ...s.slideless, [serverId ?? 'local']: state }
    }))
  )
  api.onServerConnected(refresh)
  api.onFleetStatus?.((status) => {
    if (status.state === 'connected') refresh()
  })
  api.onFleetConnectionsChanged?.(refresh)
  refresh()
}
