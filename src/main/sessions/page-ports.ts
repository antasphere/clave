/**
 * A page's extra loopback ports as a record keeps them (PRDCT-4500): the
 * other ports of this machine a tab's page calls, which a window attached to
 * the server may then have carried to it (`@clave/server`'s
 * `allowedLoopbackPorts`). The contract's rule (`PagePorts`): integers in
 * 1..65535, sixteen at most. What is not one is dropped, never the page.
 */
export const PAGE_PORTS_MAX = 16

export function sanitizePagePorts(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined
  const ports: number[] = []
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item < 1 || item > 65535) continue
    if (!ports.includes(item)) ports.push(item)
    if (ports.length === PAGE_PORTS_MAX) break
  }
  return ports.length > 0 ? ports : undefined
}
