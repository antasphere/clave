const cache = new WeakMap<readonly { id: string }[], Map<string, unknown>>()

/** O(1) lookup by `id` backed by a WeakMap keyed on the array reference.
 *  The index is built lazily on first lookup for each array snapshot and
 *  garbage-collected automatically when the snapshot is replaced. */
export function findById<T extends readonly { id: string }[]>(
  items: T,
  id: string
): T[number] | undefined {
  let map = cache.get(items) as Map<string, T[number]> | undefined
  if (!map) {
    map = new Map<string, T[number]>()
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (!map.has(item.id)) map.set(item.id, item)
    }
    cache.set(items, map)
  }
  return map.get(id)
}
