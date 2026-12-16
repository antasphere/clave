/**
 * How the hold of a server's page reads the client's failures (PRDCT-4500):
 * only a server that answered without the road (its router's 404, or
 * `CapabilityUnavailable`) is one to update; the tagged refusal is a port no
 * page names; any other failure is thrown as it is, so the pane says the
 * server is not answering and never that it is old.
 */
import { NotFoundProblem, InternalServerProblem } from '@structure-ai/http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { holdOnServer } from './server-pages-wiring'

let failure: unknown

vi.mock('@clave/client', () => ({
  createApiClient: () => ({
    loopback: {
      hold: async () => {
        throw failure
      }
    },
    dispose: () => undefined
  })
}))
vi.mock('@effect/platform-node/NodeHttpClient', () => ({ layer: {} }))

const endpointOf = async (): Promise<{ url: string; token: string }> => ({
  url: 'http://127.0.0.1:1',
  token: 'token-for-tests'
})

const holdFailing = async (error: unknown): Promise<unknown> => {
  failure = error
  return holdOnServer(endpointOf, 'srv-one', 3000).then(
    () => {
      throw new Error('the hold was granted')
    },
    (thrown: unknown) => thrown
  )
}

const notCarried = (thrown: unknown): boolean =>
  (thrown as { notCarried?: unknown } | null)?.notCarried === true

/** The client's failure for an answer it read as a problem: an Error whose
 *  cause is the problem, as `packages/client` raises it. */
const answered = (problem: unknown): Error =>
  Object.assign(new Error('the server answered with a problem'), { cause: problem })

describe('holdOnServer: what a failed hold says', () => {
  beforeEach(() => {
    failure = undefined
  })

  it("calls a server that answered its router's 404 one without the road", async () => {
    const thrown = await holdFailing(
      answered(new NotFoundProblem({ error: 'NotFound', message: 'route not found' }))
    )
    expect(notCarried(thrown)).toBe(true)
  })

  it('calls a server that answered CapabilityUnavailable one without the road', async () => {
    const thrown = await holdFailing({ _tag: 'CapabilityUnavailable', capability: 'loopback' })
    expect(notCarried(thrown)).toBe(true)
  })

  it('throws any other failure as it is: a plain error, a 5xx, an unknown tag', async () => {
    const boom = new Error('boom')
    expect(await holdFailing(boom)).toBe(boom)
    const serverError = answered(
      new InternalServerProblem({ error: 'Internal', message: 'something failed' })
    )
    expect(await holdFailing(serverError)).toBe(serverError)
    const timeout = { _tag: 'TimeoutException' }
    expect(await holdFailing(timeout)).toBe(timeout)
  })

  it('throws an unreachable server and a refused token as they are', async () => {
    for (const _tag of ['ServerUnreachable', 'ServerRefused']) {
      const error = { _tag }
      const thrown = await holdFailing(error)
      expect(thrown).toBe(error)
      expect(notCarried(thrown)).toBe(false)
    }
  })

  it('turns the tagged refusal into a refused hold', async () => {
    const thrown = await holdFailing({ _tag: 'LoopbackForwardRefused' })
    expect((thrown as { refused?: unknown }).refused).toBe(true)
    expect(notCarried(thrown)).toBe(false)
  })
})
