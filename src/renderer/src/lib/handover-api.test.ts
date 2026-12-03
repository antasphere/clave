import { afterEach, describe, expect, it, vi } from 'vitest'
import { HandoverRefused, handoverRefusalMessage } from '../../../shared/handover-tools'
import { handoverApi, handoverErrorOf } from './handover-api'

/** The renderer's one door to the server's handover (PRDCT-5678): the bridge
 *  delivers a message alone, and this door makes a marked one a refusal
 *  again, so the window's agent tools answer the rule's own sentence. */
const globals = globalThis as unknown as { window?: { electronAPI?: Record<string, unknown> } }
afterEach(() => {
  delete globals.window
})

describe('a handover through the bridge', () => {
  it('a marked message is a refusal carrying the sentence; anything else a plain Error', () => {
    const refusal = handoverErrorOf(new Error(handoverRefusalMessage('That tab is gone')))
    expect(refusal).toBeInstanceOf(HandoverRefused)
    expect(refusal.message).toBe('That tab is gone')
    const silent = handoverErrorOf(new Error('fetch failed'))
    expect(silent).not.toBeInstanceOf(HandoverRefused)
    expect(silent.message).toBe('fetch failed')
    expect(handoverErrorOf({ unexpected: true })).not.toBeInstanceOf(HandoverRefused)
  })

  it('asks the bridge, answers its plan and preview, and throws the server’s no as a refusal', async () => {
    const plan = { from: 'a', to: 'b', changed: true }
    const sessionsHandOver = vi.fn(async () => plan)
    const sessionsPreviewHandOver = vi.fn(async () => {
      throw new Error(handoverRefusalMessage('A tab cannot hand over to itself'))
    })
    globals.window = { electronAPI: { sessionsHandOver, sessionsPreviewHandOver } }
    expect(await handoverApi.handOver('a', 'b', 'Lane · Invoice export')).toBe(plan)
    expect(sessionsHandOver).toHaveBeenCalledWith('a', 'b', 'Lane · Invoice export')
    const refused = await handoverApi.preview('a').catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(HandoverRefused)
    expect((refused as Error).message).toBe('A tab cannot hand over to itself')
  })

  it('a bridge without the handover says so; one without the event hears nothing', async () => {
    globals.window = { electronAPI: {} }
    await expect(handoverApi.handOver('a', 'b')).rejects.toThrow('its bridge has no handover')
    expect(handoverApi.onOpenerChanged(() => {})).toBeTypeOf('function')
    const off = vi.fn()
    const onSessionOpenerChanged = vi.fn(() => off)
    globals.window = { electronAPI: { onSessionOpenerChanged } }
    const cb = vi.fn()
    expect(handoverApi.onOpenerChanged(cb)).toBe(off)
    expect(onSessionOpenerChanged).toHaveBeenCalledWith(cb)
  })
})
