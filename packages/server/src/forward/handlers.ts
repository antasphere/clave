/**
 * The loopback domain on the buses (PRDCT-4500): each command one call on
 * the port. A thrown `LoopbackForwardRefusal` (recognised by its name as
 * well as by its class, as the artefacts' refusal is) is the declared
 * `LoopbackForwardRefused` with its port and its sentence; anything else is
 * `CapabilityUnavailable`.
 */
import { Effect } from 'effect'
import { CommandHandler } from '@structure-ai/cqrs'
import { CapabilityUnavailable } from '@clave/contract/errors'
import {
  HoldLoopbackForward,
  LoopbackForwardRefused,
  ReleaseLoopbackForward
} from '@clave/contract/loopback'
import { LoopbackForwardRefusal } from './loopback-holds'
import { LoopbackForwardPort, type LoopbackForwardService } from './port'

const isRefusal = (error: unknown): error is Error & { readonly port: number } =>
  (error instanceof LoopbackForwardRefusal ||
    (error instanceof Error && error.name === 'LoopbackForwardRefusal')) &&
  typeof (error as { port?: unknown }).port === 'number'

const unavailable = (error: unknown): CapabilityUnavailable =>
  error instanceof CapabilityUnavailable
    ? error
    : new CapabilityUnavailable({
        capability: 'loopback',
        message: error instanceof Error && error.message ? error.message : String(error)
      })

export const loopbackHandlers = [
  CommandHandler.make(HoldLoopbackForward, (p) =>
    Effect.flatMap(LoopbackForwardPort, (port: LoopbackForwardService) =>
      Effect.tryPromise({
        try: async () => (p.holdId === undefined ? port.hold(p.port) : port.hold(p.port, p.holdId)),
        catch: (error): LoopbackForwardRefused | CapabilityUnavailable =>
          isRefusal(error)
            ? new LoopbackForwardRefused({ port: error.port, message: error.message })
            : unavailable(error)
      })
    )
  ),
  CommandHandler.make(ReleaseLoopbackForward, (p) =>
    Effect.flatMap(LoopbackForwardPort, (port: LoopbackForwardService) =>
      Effect.tryPromise({ try: async () => port.release(p.holdId), catch: unavailable })
    )
  )
]
