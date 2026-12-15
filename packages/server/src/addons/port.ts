/**
 * The pages port (PRDCT-6246): what the server needs from whoever builds and
 * serves a page. The app's implementation (`src/main/pages/service.ts`) runs
 * each page's build, watches what it names, and serves its folder with the
 * artefacts' preview machinery, through the forwarder; a server with nothing
 * behind it runs on `PagesPort.none`, which refuses every call as unavailable.
 * The add-ons themselves need no port: their store is the workspace files'.
 */
import { Context, Layer } from 'effect'
import { CapabilityUnavailable } from '@clave/contract/errors'
import type {
  PageChanged,
  PageHold,
  PageState,
  PageVariants
} from '@clave/contract/addons/model'

/** The implementation's "no" with the sentence for the person, recognised by
 *  its name as well as its class (the implementation may define its own copy). */
export class PageRefusal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PageRefusal'
  }
}

export interface PagesService {
  /** Hold (or renew a hold of) a page: its build started on the first open. */
  readonly hold: (key: string, holdId?: string) => Promise<PageHold>
  /** Let go of a hold; an unknown one is ignored. */
  readonly release: (key: string, holdId: string) => Promise<void>
  /** Build the page again now. */
  readonly rebuild: (key: string) => Promise<PageState>
  readonly state: (key: string) => Promise<PageState>
  /** The variants a page offers (PRDCT-6489), its list command run now;
   *  nothing is built. */
  readonly variants: (key: string) => Promise<PageVariants>
  readonly subscribe: (listener: (event: PageChanged) => void) => () => void
}

const NO_PAGES = new CapabilityUnavailable({
  capability: 'pages',
  message: 'This server serves no pages.'
})
const refuse = (): Promise<never> => Promise.reject(NO_PAGES)

export class PagesPort extends Context.Tag('@clave/server/Pages')<PagesPort, PagesService>() {
  static layer(service: PagesService): Layer.Layer<PagesPort> {
    return Layer.succeed(PagesPort, service)
  }
  static readonly none: PagesService = {
    hold: refuse,
    release: refuse,
    rebuild: refuse,
    state: refuse,
    variants: refuse,
    subscribe: () => () => {}
  }
}
