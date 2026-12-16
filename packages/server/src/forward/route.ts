/**
 * The server's hop of the forward carrier (PRDCT-4473): `/forward/<lease>/…`
 * relays a request to a page this server serves on its own loopback, the
 * port registered under the lease (`registry.ts`). It sits INSIDE the token
 * check, so only a caller holding this server's token reaches any page, and
 * the lease names a port on `127.0.0.1` and nothing else.
 *
 * The page answers only its own `Host` and trusts only its own `Origin`, so
 * both are rewritten here, the way the page would see them if it were opened
 * on this machine: `Host` always, `Origin` only as the Mac's hop reports it
 * in `x-clave-forward-origin` (the page's own origin as `self`, a stranger's
 * as it was). Credentials stop here: the bearer and any cookie are never
 * relayed, and the page's `set-cookie` never leaves.
 *
 * The path is carried as it was received, never decoded or normalised: the
 * page decides what `/a/../b` means, and the server's own API is never
 * reached by one, whatever it holds. Bodies go up and answers come down as
 * streams, so an event stream is relayed chunk by chunk and a large upload
 * is never collected in memory. `node:http` (and `ws` for an upgrade) runs
 * under Node and under Bun alike; `fetch` would buffer neither way.
 *
 * A PAGE lease (PRDCT-4500, `registry.ts`) is a web page a tab or a group of
 * this server shows, a dev server the person signs in to. It must see the
 * request its own browser would send, so nothing of it is rewritten: its
 * `Host`, `Origin`, cookie and authorization ride from the Mac's hop under
 * the carrier's names (`@clave/contract/forward`) and are put back under
 * their own here, the server's bearer still stopping at this hop. Its
 * `Set-Cookie` lines go back as one encoded header the Mac's hop unpacks.
 * Such an app may listen on the IPv4 loopback alone or on the IPv6 one
 * alone, so the address is found by trying both, once, and remembered.
 */
import http from 'node:http'
import net from 'node:net'
import { Effect, Either, Runtime, Stream } from 'effect'
import * as Socket from '@effect/platform/Socket'
import * as HttpServerRequest from '@effect/platform/HttpServerRequest'
import * as HttpServerResponse from '@effect/platform/HttpServerResponse'
import * as NodeStream from '@effect/platform-node/NodeStream'
import { WebSocket, type RawData } from 'ws'
import {
  FORWARD_AUTHORIZATION_HEADER,
  FORWARD_COOKIE_HEADER,
  FORWARD_HOLD_LIMIT,
  FORWARD_HOST_HEADER,
  FORWARD_ORIGIN_HEADER,
  FORWARD_PAGE_HEADER,
  FORWARD_PATH,
  FORWARD_REFUSED,
  FORWARD_REFUSED_HEADER,
  FORWARD_SELF_ORIGIN,
  FORWARD_SET_COOKIE_HEADER,
  HOP_BY_HOP_HEADERS,
  connectionListed,
  encodeSetCookies,
  isLoopbackHost,
  relayCloseCode
} from '@clave/contract/forward'
import { type Wrap, pathOf } from '../auth'
import type { ForwardRegistry, ForwardTarget, LoopbackAddress } from './registry'

/** How long the page has to answer with its headers. */
export const FORWARD_HEADERS_TIMEOUT_MS = 30_000

/** The raw request line's target: the lease, then the rest exactly as sent. */
const FORWARD_URL = /^\/forward\/([0-9a-f]{32})([/?][^]*)?$/

/** The names a request to the page never carries: the hop's own, and the
 *  credentials and identity this server checked or will set itself. */
const DROPPED_UP = new Set(['authorization', 'cookie', 'host', 'origin', FORWARD_ORIGIN_HEADER])

const refused = (
  status: number,
  error: 'UnknownForward' | 'ForwardTargetGone' | 'ForwardTargetSilent',
  message: string
): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.unsafeJson(
    { error, message },
    { status, headers: { [FORWARD_REFUSED_HEADER]: FORWARD_REFUSED } }
  )

const unknownForward = (): HttpServerResponse.HttpServerResponse =>
  refused(404, 'UnknownForward', 'This server forwards no such page.')
const targetGone = (): HttpServerResponse.HttpServerResponse =>
  refused(502, 'ForwardTargetGone', 'The page this server forwards is not answering.')
const targetSilent = (): HttpServerResponse.HttpServerResponse =>
  refused(504, 'ForwardTargetSilent', 'The page this server forwards is not answering.')

type HeaderBag = Readonly<Record<string, string | readonly string[] | undefined>>

/** The headers of a request as the page should receive them. */
export const upstreamHeaders = (incoming: HeaderBag, port: number): Record<string, string> => {
  const listed = connectionListed(incoming['connection'] as string | string[] | undefined)
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(incoming)) {
    const lower = name.toLowerCase()
    if (value === undefined) continue
    if (HOP_BY_HOP_HEADERS.has(lower) || listed.has(lower) || DROPPED_UP.has(lower)) continue
    out[lower] = Array.isArray(value) ? value.join(', ') : (value as string)
  }
  out['host'] = `127.0.0.1:${port}`
  const origin = targetOrigin(incoming[FORWARD_ORIGIN_HEADER], port)
  if (origin !== undefined) out['origin'] = origin
  return out
}

/** The Origin the page sees: its own for `self`, a stranger's as it was,
 *  none when the Mac's hop reported none. */
const targetOrigin = (
  reported: string | readonly string[] | undefined,
  port: number
): string | undefined => {
  if (reported === undefined) return undefined
  const value = Array.isArray(reported) ? reported.join(', ') : (reported as string)
  return value === FORWARD_SELF_ORIGIN ? `http://127.0.0.1:${port}` : value
}

/** The headers of the page's answer as the caller receives them. */
const downstreamHeaders = (incoming: http.IncomingHttpHeaders): Record<string, string> => {
  const listed = connectionListed(incoming['connection'])
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined) continue
    if (HOP_BY_HOP_HEADERS.has(name) || listed.has(name) || name === 'set-cookie') continue
    // Only this hop says `refused`: a page that set the header itself would
    // have the Mac's hop read its answer as this server's refusal.
    if (name === FORWARD_REFUSED_HEADER) continue
    out[name] = Array.isArray(value) ? value.join(', ') : value
  }
  return out
}

// ── PRDCT-4500: page mode ──

/** The names a page-mode request never carries under the name it arrived
 *  with: the hop's own, and the four the Mac's hop moved aside. */
const PAGE_DROPPED_UP = new Set([
  'authorization',
  'cookie',
  'host',
  'origin',
  FORWARD_ORIGIN_HEADER,
  FORWARD_HOST_HEADER,
  FORWARD_COOKIE_HEADER,
  FORWARD_AUTHORIZATION_HEADER
])

const single = (value: string | readonly string[] | undefined): string | undefined =>
  value === undefined ? undefined : Array.isArray(value) ? value.join(', ') : (value as string)

/** What the page's `Host` says, when it is a loopback authority on the
 *  lease's own port: the value to send, and the address it names when it is
 *  a literal one. Anything else (another host, another port, a user part, a
 *  path) is not the page's and falls back to `localhost:<port>`: a forged
 *  header never steers this hop to a name of its choosing. */
const pageAuthority = (
  reported: string | undefined,
  port: number
): { readonly host: string; readonly literal: string | undefined } => {
  const fallback = { host: `localhost:${port}`, literal: undefined }
  if (reported === undefined || reported === '' || /[\s/\\?#@]/.test(reported)) return fallback
  let url: URL
  try {
    url = new URL(`http://${reported}`)
  } catch {
    return fallback
  }
  if (url.username !== '' || url.password !== '' || !isLoopbackHost(url.hostname)) return fallback
  const named = url.port === '' ? 80 : Number(url.port)
  if (named !== port) return fallback
  const bare = url.hostname.replace(/^\[|\]$/g, '')
  const literal = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bare) || bare === '::1' ? bare : undefined
  return { host: reported, literal }
}

/** The headers of a page-mode request as the app should receive them, and
 *  the literal loopback address its `Host` names, if any. */
export const pageUpstreamHeaders = (
  incoming: HeaderBag,
  port: number,
  options: { readonly socket?: boolean } = {}
): { readonly headers: Record<string, string>; readonly literal: string | undefined } => {
  const listed = connectionListed(incoming['connection'] as string | string[] | undefined)
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(incoming)) {
    const lower = name.toLowerCase()
    if (value === undefined) continue
    if (HOP_BY_HOP_HEADERS.has(lower) || listed.has(lower) || PAGE_DROPPED_UP.has(lower)) continue
    // A socket's handshake is the `ws` client's own to write.
    if (options.socket === true && lower.startsWith('sec-websocket-')) continue
    out[lower] = Array.isArray(value) ? value.join(', ') : (value as string)
  }
  const authority = pageAuthority(single(incoming[FORWARD_HOST_HEADER]), port)
  out['host'] = authority.host
  // In page mode `self` is not special: the Mac's hop sends the literal
  // origin, and a `self` that still arrives means the page's own.
  const origin = single(incoming[FORWARD_ORIGIN_HEADER])
  if (origin !== undefined)
    out['origin'] = origin === FORWARD_SELF_ORIGIN ? `http://${authority.host}` : origin
  const cookie = single(incoming[FORWARD_COOKIE_HEADER])
  if (cookie !== undefined) out['cookie'] = cookie
  const authorization = single(incoming[FORWARD_AUTHORIZATION_HEADER])
  if (authorization !== undefined) out['authorization'] = authorization
  return { headers: out, literal: authority.literal }
}

/** The headers of the app's answer in page mode: as a preview's, with its
 *  `Set-Cookie` lines as ONE encoded header (a header bag that joins
 *  repeated names would merge them into one bad line), and the mark that
 *  says the answer is the app's. Only this hop writes either. */
export const pageDownstreamHeaders = (
  incoming: http.IncomingHttpHeaders
): Record<string, string> => {
  const out = downstreamHeaders(incoming)
  delete out[FORWARD_SET_COOKIE_HEADER]
  // Whatever the app answered, a `401` included, it is the app that said it.
  out[FORWARD_PAGE_HEADER] = '1'
  const lines = incoming['set-cookie']
  if (lines !== undefined && lines.length > 0)
    out[FORWARD_SET_COOKIE_HEADER] = encodeSetCookies(lines)
  return out
}

/** How long a probe of one loopback address may take. */
const PROBE_TIMEOUT_MS = 3_000

/** Whether something accepts a connection on `address:port`; the probe's
 *  socket is closed at once. A plain connect, no happy eyeballs, so it runs
 *  the same under Node and under Bun. */
const accepts = (address: LoopbackAddress, port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect({ host: address, port })
    const done = (ok: boolean): void => {
      clearTimeout(timer)
      socket.destroy()
      resolve(ok)
    }
    const timer = setTimeout(() => done(false), PROBE_TIMEOUT_MS)
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })

/** The loopback address a page target answers on: the one remembered, else
 *  the IPv4 loopback, else the IPv6 one, the first that accepts; none when
 *  neither does. */
const pageAddress = async (target: ForwardTarget): Promise<LoopbackAddress | undefined> => {
  if (target.address !== undefined) return target.address
  for (const address of ['127.0.0.1', '::1'] as const)
    if (await accepts(address, target.port)) {
      target.address = address
      return address
    }
  return undefined
}

/** Where a page-mode request goes: the literal address its `Host` names,
 *  else the target's resolved one. `forget` drops a remembered address that
 *  stopped accepting, so the next request resolves again. */
const pageDestination = (
  target: ForwardTarget,
  literal: string | undefined
): Effect.Effect<{ readonly address: string; readonly forget: () => void } | undefined> =>
  literal !== undefined
    ? Effect.succeed({ address: literal, forget: () => {} })
    : Effect.map(
        Effect.promise(() => pageAddress(target)),
        (address) =>
          address && {
            address,
            forget: () => {
              if (target.address === address) delete target.address
            }
          }
      )

/** A connect that failed, as opposed to a connection that broke later. */
const isConnectFailure = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | undefined)?.syscall === 'connect'

const isUpgrade = (request: HttpServerRequest.HttpServerRequest): boolean =>
  (request.headers['upgrade'] ?? '').toLowerCase() === 'websocket'

export const forwardRoute =
  (registry: ForwardRegistry | undefined): Wrap =>
  (app) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const path = pathOf(request.url)
      if (path !== FORWARD_PATH && !path.startsWith(`${FORWARD_PATH}/`)) return yield* app
      // The RAW request target, never through `new URL`: a `..` or an
      // encoded slash is the page's to read, and must not be resolved here.
      const match = FORWARD_URL.exec(request.url)
      const target = match && registry ? registry.resolve(match[1]!) : undefined
      if (!match || !target) return unknownForward()
      const tail = match[2] ?? '/'
      const rest = tail.startsWith('?') ? `/${tail}` : tail
      if (target.mode === 'page') return yield* relayPage(request, target, rest)
      if (isUpgrade(request))
        return yield* relaySocket(request, {
          address: '127.0.0.1',
          port: target.port,
          rest,
          headers: {},
          origin: targetOrigin(request.headers[FORWARD_ORIGIN_HEADER], target.port)
        })
      return yield* relayHttp(request, {
        address: '127.0.0.1',
        port: target.port,
        rest,
        headers: upstreamHeaders(request.headers, target.port),
        answerHeaders: downstreamHeaders
      })
    })

/** A page lease's request: its own headers back under their names, to the
 *  loopback address the app listens on. */
const relayPage = (
  request: HttpServerRequest.HttpServerRequest,
  target: ForwardTarget,
  rest: string
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest
> =>
  Effect.gen(function* () {
    const socket = isUpgrade(request)
    const { headers, literal } = pageUpstreamHeaders(request.headers, target.port, { socket })
    const destination = yield* pageDestination(target, literal)
    if (!destination) return targetGone()
    if (socket)
      return yield* relaySocket(request, {
        address: destination.address,
        port: target.port,
        rest,
        headers,
        origin: undefined,
        onConnectFailed: destination.forget
      })
    return yield* relayHttp(request, {
      address: destination.address,
      port: target.port,
      rest,
      headers,
      answerHeaders: pageDownstreamHeaders,
      onConnectFailed: destination.forget
    })
  })

interface HttpUpstream {
  readonly address: string
  readonly port: number
  readonly rest: string
  readonly headers: Record<string, string>
  readonly answerHeaders: (incoming: http.IncomingHttpHeaders) => Record<string, string>
  /** Told when the connection to the page could not be made at all. */
  readonly onConnectFailed?: () => void
}

/** One request to the page, its answer streamed back as it comes. */
const relayHttp = (
  request: HttpServerRequest.HttpServerRequest,
  to: HttpUpstream
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.flatMap(Effect.runtime<never>(), (runtime) =>
    Effect.async<HttpServerResponse.HttpServerResponse>((resume) => {
      const build = (): http.ClientRequest | undefined => {
        try {
          return http.request({
            host: to.address,
            port: to.port,
            method: request.method,
            path: to.rest,
            headers: to.headers,
            // One connection per request: an answer abandoned half-way is
            // destroyed, and a pooled socket would carry its remains.
            agent: false
          })
        } catch {
          // A request `node:http` refuses to build. The listener answers 400
          // to such a request line before this route, so this is a last guard.
          return undefined
        }
      }
      const upstream = build()
      if (!upstream) {
        resume(Effect.succeed(targetGone()))
        return
      }
      let settled = false
      const timer = setTimeout(() => {
        settle(targetSilent())
        upstream.destroy()
      }, FORWARD_HEADERS_TIMEOUT_MS)
      const settle = (response: HttpServerResponse.HttpServerResponse): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resume(Effect.succeed(response))
      }
      upstream.setNoDelay(true)

      upstream.on('error', (error) => {
        if (!settled && isConnectFailure(error)) to.onConnectFailed?.()
        settle(targetGone())
      })
      upstream.on('response', (answer) => {
        const headers = to.answerHeaders(answer.headers)
        const status = answer.statusCode ?? 502
        if (request.method === 'HEAD' || status === 204 || status === 304) {
          answer.resume()
          settle(HttpServerResponse.empty({ status, headers }))
          return
        }
        const length = Number(answer.headers['content-length'])
        // Read through the platform's own reader, never through the answer's
        // async iterator: an iterator's `return()` waits for the read in
        // flight, so on a stream that says nothing (a preview's reload stream
        // between two edits) the caller's leaving would be noticed only at
        // the next chunk, and every reloaded frame would leave a connection
        // open on the page until then. This reader lets go at once.
        const body = NodeStream.fromReadable<unknown, Uint8Array>(
          () => answer,
          (e) => e
        ).pipe(
          // The caller left (the platform interrupts the answer) or the page
          // broke off: the request to the page goes too, never left open.
          Stream.ensuring(
            Effect.sync(() => {
              if (!answer.complete) upstream.destroy()
            })
          )
        )
        settle(
          HttpServerResponse.stream(body, {
            status,
            headers,
            ...(Number.isFinite(length) && length > 0 && { contentLength: length })
          })
        )
      })

      // The body goes up as a stream, back-pressured, on a fiber of its own:
      // the answer may come back before the body is all sent.
      if (request.method === 'GET' || request.method === 'HEAD') upstream.end()
      else {
        const pump = Runtime.runFork(runtime)(
          Stream.runForEach(request.stream, (chunk) =>
            Effect.async<void>((done) => {
              if (upstream.destroyed) return done(Effect.void)
              if (upstream.write(chunk)) return done(Effect.void)
              const resumeOnce = (): void => {
                upstream.off('drain', resumeOnce)
                upstream.off('close', resumeOnce)
                done(Effect.void)
              }
              upstream.on('drain', resumeOnce)
              upstream.on('close', resumeOnce)
            })
          ).pipe(
            Effect.matchCause({
              onSuccess: () => {
                if (!upstream.destroyed) upstream.end()
              },
              onFailure: () => upstream.destroy()
            })
          )
        )
        upstream.on('close', () => Runtime.runFork(runtime)(pump.interruptAsFork(pump.id())))
      }

      // The caller went away before the page answered.
      return Effect.sync(() => {
        clearTimeout(timer)
        upstream.destroy()
      })
    })
  )

const asBuffer = (data: RawData): Buffer =>
  Buffer.isBuffer(data)
    ? data
    : Array.isArray(data)
      ? Buffer.concat(data)
      : Buffer.from(data as ArrayBuffer)

/**
 * The WebSocket relay. The page's socket is opened FIRST, and the caller's
 * handshake taken only once it is open, so a page that refuses is still an
 * HTTP answer (502) rather than a socket that opens and dies.
 */
interface SocketUpstream {
  readonly address: string
  readonly port: number
  readonly rest: string
  /** Request headers for the page's handshake, `host` among them in page mode. */
  readonly headers: Record<string, string>
  readonly origin: string | undefined
  readonly onConnectFailed?: () => void
}

const relaySocket = (
  request: HttpServerRequest.HttpServerRequest,
  to: SocketUpstream
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest
> =>
  Effect.gen(function* () {
    const offered = (request.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .map((p) => p.trim())
      .filter((p) => p.length > 0)
    const authority = to.address.includes(':') ? `[${to.address}]` : to.address
    const target = new WebSocket(`ws://${authority}:${to.port}${to.rest}`, offered, {
      perMessageDeflate: false,
      // A page that takes the connection and never answers the handshake.
      handshakeTimeout: FORWARD_HEADERS_TIMEOUT_MS,
      headers: to.headers,
      ...(to.origin !== undefined && { origin: to.origin })
    })
    // What the page sends before the caller's side is open is held, within
    // a bound: the page cannot make this server keep an unbounded backlog.
    let held: Array<string | Buffer> = []
    let heldBytes = 0
    let overflow = false
    const onEarly = (data: RawData, isBinary: boolean): void => {
      const frame = isBinary ? asBuffer(data) : asBuffer(data).toString('utf8')
      heldBytes += typeof frame === 'string' ? Buffer.byteLength(frame) : frame.length
      if (heldBytes > FORWARD_HOLD_LIMIT) overflow = true
      else held.push(frame)
    }
    const opened = yield* Effect.async<boolean>((resume) => {
      let done = false
      const finish = (ok: boolean): void => {
        if (done) return
        done = true
        resume(Effect.succeed(ok))
      }
      target.once('open', () => {
        target.on('message', onEarly)
        finish(true)
      })
      target.once('unexpected-response', (req, res) => {
        res.resume()
        req.destroy()
        finish(false)
      })
      target.on('error', (error) => {
        if (!done && isConnectFailure(error)) to.onConnectFailed?.()
        finish(false)
      })
      return Effect.sync(() => target.terminate())
    })
    if (!opened) {
      target.terminate()
      return targetGone()
    }

    const upgraded = yield* Effect.either(HttpServerRequest.upgrade)
    if (Either.isLeft(upgraded)) {
      target.close(1011)
      return HttpServerResponse.text('A forwarded socket is a WebSocket.', { status: 426 })
    }
    const socket = upgraded.right
    yield* Effect.scoped(
      Effect.gen(function* () {
        const write = yield* socket.writer
        const runtime = yield* Effect.runtime<never>()
        const send = (chunk: string | Uint8Array | Socket.CloseEvent): void => {
          Runtime.runFork(runtime)(Effect.ignore(write(chunk)))
        }
        let ready = false
        target.off('message', onEarly)
        target.on('message', (data, isBinary) => {
          if (!ready) return onEarly(data, isBinary)
          send(isBinary ? asBuffer(data) : asBuffer(data).toString('utf8'))
        })
        target.on('close', (code, reason) => {
          send(new Socket.CloseEvent(relayCloseCode(code), reason.toString('utf8')))
        })
        target.on('error', () => send(new Socket.CloseEvent(1011, '')))
        const outcome = yield* Effect.either(
          socket.runRaw(
            (data) => {
              if (target.readyState === WebSocket.OPEN)
                target.send(data, { binary: typeof data !== 'string' })
            },
            {
              onOpen: Effect.sync(() => {
                ready = true
                if (overflow) {
                  send(new Socket.CloseEvent(1009, ''))
                  target.close(1009)
                } else for (const frame of held) send(frame)
                held = []
                heldBytes = 0
              })
            }
          )
        )
        // The caller's side ended: the page's goes with the same code.
        if (target.readyState === WebSocket.OPEN || target.readyState === WebSocket.CONNECTING) {
          if (Either.isRight(outcome)) target.close(1000)
          else if (Socket.SocketCloseError.is(outcome.left))
            target.close(relayCloseCode(outcome.left.code), outcome.left.closeReason ?? '')
          else target.close(1011)
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (target.readyState === WebSocket.CONNECTING) target.terminate()
            else if (target.readyState === WebSocket.OPEN) target.close(1001)
          })
        )
      )
    ).pipe(Effect.catchAllCause(() => Effect.void))
    return HttpServerResponse.empty()
  })
