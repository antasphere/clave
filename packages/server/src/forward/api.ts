import * as HttpApiBuilder from '@effect/platform/HttpApiBuilder'
import { HttpCqrs } from '@structure-ai/http'
import { ClaveApi } from '@clave/contract/api'
import * as L from '@clave/contract/loopback'

/** PRDCT-4500: a web page on the server's own loopback, under the bearer token like every route. */
export const LoopbackLive = HttpApiBuilder.group(ClaveApi, 'loopback', (handlers) =>
  handlers
    .handle('hold', HttpCqrs.command(L.HoldLoopbackForward))
    .handle('release', HttpCqrs.command(L.ReleaseLoopbackForward))
)
