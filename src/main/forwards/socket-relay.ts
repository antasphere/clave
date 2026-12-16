/**
 * The WebSocket relay both of the Mac's hops share: the artefact forward
 * (`loopback-forwards.ts`, PRDCT-4473) and the proxy of a server's pages
 * (`server-pages.ts`, PRDCT-4500). The server's socket is opened first and
 * the page's handshake is taken only once it is open, so a refusal is still
 * an HTTP answer to the page. No Electron import.
 */
import type http from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import { FORWARD_HOLD_LIMIT, relayCloseCode } from '@clave/contract/forward'

/** The page's side of every relayed socket of one hop, and the protocol each
 *  upgrade is answered with: the one the server's side chose. */
export class SocketPages {
  private readonly chosenProtocol = new WeakMap<http.IncomingMessage, string>()
  readonly server: WebSocketServer

  constructor() {
    this.server = new WebSocketServer({
      noServer: true,
      perMessageDeflate: false,
      handleProtocols: (_offered, request) => this.chosenProtocol.get(request) ?? false
    })
  }

  choose(request: http.IncomingMessage, protocol: string): void {
    this.chosenProtocol.set(request, protocol)
  }
}

export interface RelaySocketInput {
  readonly pages: SocketPages
  readonly req: http.IncomingMessage
  readonly socket: Duplex
  readonly head: Buffer
  /** `ws(s)://<server>/forward/<lease><path>` */
  readonly url: string
  /** What the server's side sends: the bearer and the names the hop writes. */
  readonly headers: Record<string, string>
  /** The relay's sockets, both sides, closed with the hop. */
  readonly sockets: Set<WebSocket>
  /** The hop is closing: a server's socket opening late is closed at once. */
  readonly closed: () => boolean
  /** Answer the page's upgrade with an error and drop it. */
  readonly refuse: () => void
}

/** The protocols the page offered, in order. */
export const offeredProtocols = (req: http.IncomingMessage): string[] => {
  const value = req.headers['sec-websocket-protocol']
  return ((Array.isArray(value) ? value.join(', ') : value) ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
}

export function relaySocket(input: RelaySocketInput): void {
  const { pages, req, socket, head, sockets, refuse } = input
  const server = new WebSocket(input.url, offeredProtocols(req), {
    headers: input.headers,
    perMessageDeflate: false,
    // A server that takes the connection and never answers the handshake.
    handshakeTimeout: 30_000
  })
  sockets.add(server)
  let held: Array<{ data: Buffer; binary: boolean }> = []
  let heldBytes = 0
  let page: WebSocket | null = null
  const early = (data: RawData, binary: boolean): void => {
    const buffer = asBuffer(data)
    heldBytes += buffer.length
    if (heldBytes > FORWARD_HOLD_LIMIT) {
      server.close(1009)
      refuse()
    } else held.push({ data: buffer, binary })
  }
  let decided = false
  const fail = (): void => {
    if (decided) return
    decided = true
    sockets.delete(server)
    server.terminate()
    refuse()
  }
  socket.once('close', () => {
    if (!decided) fail()
  })
  server.once('unexpected-response', (request, response) => {
    response.resume()
    request.destroy()
    fail()
  })
  server.on('error', () => {
    if (!decided) fail()
    else if (page && page.readyState === WebSocket.OPEN) page.close(1011)
  })
  server.on('message', (data, binary) => {
    if (page) page.send(asBuffer(data), { binary })
    else early(data, binary)
  })
  server.once('open', () => {
    if (decided || input.closed() || socket.destroyed) {
      decided = true
      server.close(1001)
      return
    }
    decided = true
    pages.choose(req, server.protocol)
    pages.server.handleUpgrade(req, socket, head, (accepted) => {
      page = accepted
      sockets.add(page)
      for (const frame of held) page.send(frame.data, { binary: frame.binary })
      held = []
      heldBytes = 0
      page.on('message', (data, binary) => {
        if (server.readyState === WebSocket.OPEN) server.send(asBuffer(data), { binary })
      })
      page.on('close', (code, reason) => {
        sockets.delete(accepted)
        if (server.readyState === WebSocket.OPEN || server.readyState === WebSocket.CONNECTING)
          server.close(relayCloseCode(code), reason)
      })
      page.on('error', () => {
        if (server.readyState === WebSocket.OPEN) server.close(1011)
      })
      // The server's side may have closed while the handshake was taken.
      if (server.readyState !== WebSocket.OPEN) page.close(1011)
    })
  })
  server.on('close', (code, reason) => {
    sockets.delete(server)
    if (page && (page.readyState === WebSocket.OPEN || page.readyState === WebSocket.CONNECTING))
      page.close(relayCloseCode(code), reason)
  })
}

export const asBuffer = (data: RawData): Buffer =>
  Buffer.isBuffer(data)
    ? data
    : Array.isArray(data)
      ? Buffer.concat(data)
      : Buffer.from(data as ArrayBuffer)
