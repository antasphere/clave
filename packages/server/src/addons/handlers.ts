/**
 * The add-ons domain on the buses (PRDCT-6246). The add-ons' store is the
 * workspace files' own (`WorkspaceFiles.addAddon`), so a file the store
 * refuses is the declared `AddonRefused` naming the field; the pages are one
 * call each on the pages port, a thrown `PageRefusal` the declared
 * `PageRefused`, anything else `CapabilityUnavailable`.
 */
import { Effect } from 'effect'
import { CommandHandler, QueryHandler } from '@structure-ai/cqrs'
import { CapabilityUnavailable } from '@clave/contract/errors'
import {
  AddAddon,
  AddonRefused,
  GetPageState,
  HoldPage,
  ListAddons,
  ListPageVariants,
  PageRefused,
  RebuildPage,
  ReleasePage,
  RemoveAddon
} from '@clave/contract/addons'
import { WorkspaceFilesPort } from '../workspace-files/port'
import { AddonFileRefused } from './store'
import { PageRefusal, PagesPort, type PagesService } from './port'

const isPageRefusal = (error: unknown): error is Error =>
  error instanceof PageRefusal || (error instanceof Error && error.name === 'PageRefusal')

const unavailable = (error: unknown): CapabilityUnavailable =>
  error instanceof CapabilityUnavailable
    ? error
    : new CapabilityUnavailable({
        capability: 'pages',
        message: error instanceof Error && error.message ? error.message : String(error)
      })

const page = <A>(
  run: (port: PagesService) => Promise<A>
): Effect.Effect<A, PageRefused | CapabilityUnavailable, PagesPort> =>
  Effect.flatMap(PagesPort, (port) =>
    Effect.tryPromise({
      try: () => run(port),
      catch: (error): PageRefused | CapabilityUnavailable =>
        isPageRefusal(error) ? new PageRefused({ message: error.message }) : unavailable(error)
    })
  )

const plain = <A>(
  run: (port: PagesService) => Promise<A>
): Effect.Effect<A, CapabilityUnavailable, PagesPort> =>
  Effect.flatMap(PagesPort, (port) =>
    Effect.tryPromise({ try: () => run(port), catch: unavailable })
  )

export const addonHandlers = [
  CommandHandler.make(AddAddon, (p) =>
    Effect.flatMap(WorkspaceFilesPort, (files) =>
      Effect.try({
        try: () => files.addAddon(p.content, p.source),
        catch: (error) =>
          error instanceof AddonFileRefused ||
          (error instanceof Error && error.name === 'AddonFileRefused')
            ? new AddonRefused({
                message: error.message,
                field: (error as AddonFileRefused).field
              })
            : new AddonRefused({ message: String(error), field: '(file)' })
      })
    )
  ),
  QueryHandler.make(ListAddons, () =>
    Effect.map(WorkspaceFilesPort, (files) => ({ addons: files.listAddons() }))
  ),
  CommandHandler.make(RemoveAddon, (p) =>
    Effect.map(WorkspaceFilesPort, (files) => ({ removed: files.removeAddon(p.id) }))
  ),
  CommandHandler.make(HoldPage, (p) =>
    page((pages) => (p.holdId === undefined ? pages.hold(p.key) : pages.hold(p.key, p.holdId)))
  ),
  CommandHandler.make(ReleasePage, (p) => plain((pages) => pages.release(p.key, p.holdId))),
  CommandHandler.make(RebuildPage, (p) => page((pages) => pages.rebuild(p.key))),
  QueryHandler.make(GetPageState, (p) => page((pages) => pages.state(p.key))),
  QueryHandler.make(ListPageVariants, (p) => page((pages) => pages.variants(p.key)))
] as const
