/**
 * The one place the renderer reaches the server's handover (PRDCT-5678), as
 * `nest-api.ts` is for nesting: hand a tab over to its successor, preview
 * what a successor would inherit, and hear every opener a handover
 * re-pointed, whoever asked. The window's agent tools and the store go
 * through here, so a test stands in for the server by mocking this module.
 */

import type { HandoverPlan, HandoverPreview } from '@clave/contract/handover-rules'
import { HandoverRefused, handoverRefusalIn } from '../../../shared/handover-tools'

/** An opener the server re-pointed, as it tells every window. */
export interface OpenerChangedEvent {
  id: string
  openedBy: string | null
}

/** What a call across the bridge threw, as this realm throws it: the
 *  server's no as a `HandoverRefused` carrying its sentence, anything else as
 *  a plain Error with the words that came. */
export function handoverErrorOf(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err)
  const refusal = handoverRefusalIn(message)
  return refusal === null ? new Error(message) : new HandoverRefused(refusal)
}

const bridge = (): NonNullable<Window['electronAPI']> => {
  const api = window.electronAPI
  if (!api?.sessionsHandOver || !api.sessionsPreviewHandOver)
    throw new Error('This window cannot hand a tab over: its bridge has no handover')
  return api
}

export const handoverApi = {
  /** Hand `from` over to `to` on the records; the plan the server wrote.
   *  Throws a `HandoverRefused` with the server's sentence when it said no. */
  async handOver(from: string, to: string, name?: string): Promise<HandoverPlan> {
    const api = bridge()
    try {
      return await api.sessionsHandOver(from, to, name)
    } catch (err) {
      throw handoverErrorOf(err)
    }
  },
  /** What a successor of `from` would inherit, refused as the handover
   *  would refuse on `from`'s side. */
  async preview(from: string): Promise<HandoverPreview> {
    const api = bridge()
    try {
      return await api.sessionsPreviewHandOver(from)
    } catch (err) {
      throw handoverErrorOf(err)
    }
  },
  /** Hear every opener a handover re-pointed. A bridge without the channel
   *  hears nothing, and its unsubscribe does nothing. */
  onOpenerChanged(cb: (event: OpenerChangedEvent) => void): () => void {
    return window.electronAPI?.onSessionOpenerChanged?.(cb) ?? (() => {})
  }
}
