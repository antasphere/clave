/** The add-ons group of the HTTP API (PRDCT-6246): apart from the model so a
 *  renderer that reads the types never pulls the HTTP framework's sources. */
import { ApiGroup, HttpCqrs } from '@structure-ai/http'
import {
  AddAddon,
  GetPageState,
  HoldPage,
  ListAddons,
  ListPageVariants,
  RebuildPage,
  ReleasePage,
  RemoveAddon
} from './model'

export const addonsGroup = ApiGroup.make('addons')
  .add(HttpCqrs.queryEndpoint('list', '/addons', ListAddons))
  .add(HttpCqrs.commandEndpoint('add', '/addons/add', AddAddon))
  .add(HttpCqrs.commandEndpoint('remove', '/addons/remove', RemoveAddon))
  // The pages, of add-ons and of `.clave` files alike, by their key.
  .add(HttpCqrs.commandEndpoint('holdPage', '/pages/hold', HoldPage))
  .add(HttpCqrs.commandEndpoint('releasePage', '/pages/release', ReleasePage))
  .add(HttpCqrs.commandEndpoint('rebuildPage', '/pages/rebuild', RebuildPage))
  .add(HttpCqrs.queryEndpoint('pageState', '/pages/state', GetPageState))
  .add(HttpCqrs.queryEndpoint('pageVariants', '/pages/variants', ListPageVariants))
