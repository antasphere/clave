import * as HttpApiBuilder from '@effect/platform/HttpApiBuilder'
import { HttpCqrs } from '@structure-ai/http'
import { ClaveApi } from '@clave/contract/api'
import * as A from '@clave/contract/addons'

/** PRDCT-6246: the add-ons and the pages, under the bearer token like every route. */
export const AddonsLive = HttpApiBuilder.group(ClaveApi, 'addons', (handlers) =>
  handlers
    .handle('list', HttpCqrs.query(A.ListAddons))
    .handle('add', HttpCqrs.command(A.AddAddon))
    .handle('remove', HttpCqrs.command(A.RemoveAddon))
    .handle('holdPage', HttpCqrs.command(A.HoldPage))
    .handle('releasePage', HttpCqrs.command(A.ReleasePage))
    .handle('rebuildPage', HttpCqrs.command(A.RebuildPage))
    .handle('pageState', HttpCqrs.query(A.GetPageState))
    .handle('pageVariants', HttpCqrs.query(A.ListPageVariants))
)
