/** A `#rrggbb` colour mixed with black at 30%: the toolbar's buttons, whose
 *  colours read too light on its surface (the terminals' and the pages'). */
export function darken(hex: string | undefined): string | undefined {
  if (!hex) return undefined
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  const f = 0.7
  return `rgb(${Math.round(r * f)}, ${Math.round(g * f)}, ${Math.round(b * f)})`
}
