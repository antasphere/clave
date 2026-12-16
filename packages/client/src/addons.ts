/**
 * The add-ons domain of the client (PRDCT-6246): the add-ons a server holds,
 * and the pages it builds and serves, of add-ons and `.clave` groups alike,
 * named by their key. A refused add-on is thrown as the contract's
 * `AddonRefused` (with the field), a page the server will not serve as
 * `PageRefused`, a server without pages as `CapabilityUnavailable`.
 */
import type {
  AddonAdded,
  AddonSummary,
  PageHold,
  PageState,
  PageVariants
} from '@clave/contract/addons/model'
import type { Call } from './call'

export interface AddonsClient {
  readonly list: () => Promise<{ readonly addons: ReadonlyArray<AddonSummary> }>
  readonly add: (content: string, source: string) => Promise<AddonAdded>
  readonly remove: (id: string) => Promise<{ readonly removed: boolean }>
  readonly holdPage: (key: string, holdId?: string) => Promise<PageHold>
  readonly releasePage: (key: string, holdId: string) => Promise<void>
  readonly rebuildPage: (key: string) => Promise<PageState>
  readonly pageState: (key: string) => Promise<PageState>
  /** The variants a page offers (PRDCT-6489), its list run now. */
  readonly pageVariants: (key: string) => Promise<PageVariants>
}

export const addonsClient = (call: Call): AddonsClient => ({
  list: () => call((c) => c.addons.list({ payload: {} })),
  add: (content, source) => call((c) => c.addons.add({ payload: { content, source } })),
  remove: (id) => call((c) => c.addons.remove({ payload: { id } })),
  holdPage: (key, holdId) =>
    call((c) => c.addons.holdPage({ payload: holdId === undefined ? { key } : { key, holdId } })),
  releasePage: (key, holdId) =>
    call((c) => c.addons.releasePage({ payload: { key, holdId } })).then(() => undefined),
  rebuildPage: (key) => call((c) => c.addons.rebuildPage({ payload: { key } })),
  pageState: (key) => call((c) => c.addons.pageState({ payload: { key } })),
  pageVariants: (key) => call((c) => c.addons.pageVariants({ payload: { key } }))
})
