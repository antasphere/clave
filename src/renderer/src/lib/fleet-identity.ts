import {
  LOCAL_SERVER_ID,
  resourceKey,
  parseResourceKey,
  type ResourceKind
} from '@clave/contract/fleet'
import { isLoopbackHost } from '@clave/contract/forward'

/** All renderer caches keep the encoded key. Decode only at a routing boundary. */
export function ownerOf(key: string | null | undefined): string {
  if (!key?.startsWith('clave-owner:')) return LOCAL_SERVER_ID
  const kind = key.split(':')[1] as ResourceKind
  if (!['session', 'group', 'workspace', 'file', 'request'].includes(kind))
    throw new Error('Invalid resource identity.')
  return parseResourceKey(kind, key).serverId
}
export const isRemoteKey = (key: string | null | undefined): boolean =>
  ownerOf(key) !== LOCAL_SERVER_ID

export function partitionLayout<
  T extends { groups: Array<{ id: string }>; displayOrder: string[] }
>(state: T, serverId: string): T {
  return {
    ...state,
    groups: state.groups.filter((g) => ownerOf(g.id) === serverId),
    displayOrder: state.displayOrder.filter((id) => ownerOf(id) === serverId)
  }
}

/**
 * How a page a server's tab or group shows reaches this Mac (PRDCT-4500):
 * - `direct`: an http(s) address on another host, which this Mac reaches itself.
 * - `server`: an http address on the server's own loopback, shown through
 *   the server in a profile of that server.
 * - `https-loopback`: an https address on the server's loopback, which is not carried.
 * - `file`: anything else, a file on the server.
 */
export type RemotePageRoad = 'direct' | 'server' | 'https-loopback' | 'file'

export function remotePageRoad(value: string): RemotePageRoad {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return 'file'
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'file'
  // `[::]`, the any-address, names the server's own machine as `0.0.0.0` does.
  if (!isLoopbackHost(url.hostname) && url.hostname !== '[::]') return 'direct'
  return url.protocol === 'http:' ? 'server' : 'https-loopback'
}

/** A server's page this Mac opens by itself: an address on another host.
 *  A server's loopback or a file on it never names a page of this Mac. */
export const canOpenRemotePage = (value: string): boolean => remotePageRoad(value) === 'direct'

export function ownedFilePath(root: string, file: string): string {
  const ref = parseResourceKey('file', root)
  const path = file.startsWith('/') ? file : `${ref.id.replace(/\/$/, '')}/${file}`
  return resourceKey('file', ref.serverId, path)
}
