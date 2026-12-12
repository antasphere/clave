/** The add-ons domain on the server (PRDCT-6246): the store and the pages'
 *  registry (light, also exported by `../workspace-files/light.ts`), the
 *  pages port, the handlers, the event bridge and the API group. */
export * from './store'
export * from './pages'
export * from './apply'
export { PagesPort, PageRefusal, type PagesService } from './port'
export { addonHandlers } from './handlers'
export { PagesEventsLive } from './events'
export { AddonsLive } from './api'
