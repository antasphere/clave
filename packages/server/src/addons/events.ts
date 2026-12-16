/**
 * The pages' news, published as server events (PRDCT-6246): a page's build
 * moved, or its folder changed. One subscription for the life of the
 * server, released with its scope.
 */
import { Effect, Layer } from 'effect'
import { ServerEvents } from '../events'
import { PagesPort } from './port'

export const PagesEventsLive: Layer.Layer<never, never, ServerEvents | PagesPort> =
  Layer.scopedDiscard(
    Effect.gen(function* () {
      const events = yield* ServerEvents
      const pages = yield* PagesPort
      const off = pages.subscribe((event) => {
        Effect.runFork(
          events
            .publish(event)
            .pipe(
              Effect.catchAllCause((cause) =>
                Effect.sync(() => console.error('[clave-server] page event not published', cause))
              )
            )
        )
      })
      yield* Effect.addFinalizer(() => Effect.sync(off))
    })
  )
