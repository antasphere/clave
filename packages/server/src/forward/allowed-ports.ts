/**
 * Which loopback ports of this machine a window may have carried to it as a
 * web page (PRDCT-4500): only those this server's own records name as a page.
 * A tab's page and a group's view give their own port, and their extra
 * `ports` (an API the page's scripts call on another port); a group's
 * terminal gives the port of the address it declares it serves.
 *
 * Only a server-local page opens the road: a page whose own address is not a
 * loopback `http:` address gives nothing, whatever its `ports` say, so an
 * agent cannot open a port of this machine by naming it beside a page that
 * lives elsewhere. Pure, no Effect: the entries call it at every hold.
 */
import { loopbackPortOf } from '@clave/contract/forward'

export interface PageLike {
  readonly url: string
  readonly ports?: readonly number[] | undefined
}

export interface GroupLike {
  readonly view?: PageLike | null | undefined
  readonly terminals: ReadonlyArray<{ readonly serverUrl?: string | undefined }>
}

const isPort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535

const addPage = (into: Set<number>, page: PageLike | null | undefined): void => {
  if (!page || typeof page.url !== 'string') return
  const own = loopbackPortOf(page.url)
  if (own === undefined) return
  into.add(own)
  for (const extra of page.ports ?? []) if (isPort(extra)) into.add(extra)
}

export const allowedLoopbackPorts = (input: {
  readonly pages: Iterable<PageLike | null | undefined>
  readonly groups: Iterable<GroupLike>
}): Set<number> => {
  const allowed = new Set<number>()
  for (const page of input.pages) addPage(allowed, page)
  for (const group of input.groups) {
    addPage(allowed, group.view)
    for (const terminal of group.terminals) {
      if (typeof terminal.serverUrl !== 'string') continue
      const port = loopbackPortOf(terminal.serverUrl)
      if (port !== undefined) allowed.add(port)
    }
  }
  return allowed
}
