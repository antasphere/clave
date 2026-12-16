/**
 * One card beside a session at a time (PRDCT-4474): its linked document or
 * its artefact, whichever was opened last. Judged on what changed between
 * two looks at the pane, never on the look itself, so a document the person
 * reopens wins over the artefact shown before it, and an artefact the agent
 * opens wins over the document.
 *
 * A tab's web page (PRDCT-6508) takes the same slot and counts here as an
 * artefact does: a page that comes to show hides the tab's document, and a
 * document that becomes visible after it hides the page.
 */
export interface PaneDocument {
  readonly id: string
  readonly sessionId: string
  readonly revision: number
  readonly hidden: boolean
}

export interface PaneLook {
  readonly documents: readonly PaneDocument[]
  /** The sessions whose artefact shows. */
  readonly shownArtefacts: ReadonlySet<string>
  /** The tabs whose page shows (PRDCT-6508). */
  readonly shownPages?: ReadonlySet<string>
}

export interface PaneChange {
  /** Documents to hide: their session's artefact or page has just been shown. */
  readonly hideDocuments: ReadonlyArray<{ id: string; revision: number }>
  /** Sessions whose artefact to hide: their document has just become visible. */
  readonly hideArtefacts: readonly string[]
  /** Tabs whose page to hide: their document has just become visible (PRDCT-6508). */
  readonly hidePages: readonly string[]
}

const NONE: ReadonlySet<string> = new Set()

const visibleDocuments = (look: PaneLook): Map<string, PaneDocument> =>
  new Map(look.documents.filter((d) => !d.hidden).map((d) => [d.sessionId, d]))

export function latestOpenedWins(previous: PaneLook, next: PaneLook): PaneChange {
  const before = visibleDocuments(previous)
  const after = visibleDocuments(next)
  const hideDocuments: Array<{ id: string; revision: number }> = []
  const hideArtefacts: string[] = []
  const hidePages: string[] = []
  // The two cards a document can share its slot with, each with what it showed before.
  const cards = [
    { was: previous.shownArtefacts, now: next.shownArtefacts, hide: hideArtefacts },
    { was: previous.shownPages ?? NONE, now: next.shownPages ?? NONE, hide: hidePages }
  ]
  for (const card of cards)
    for (const sessionId of card.now) {
      if (card.was.has(sessionId)) continue
      const doc = after.get(sessionId)
      if (doc && !hideDocuments.some((d) => d.id === doc.id))
        hideDocuments.push({ id: doc.id, revision: doc.revision })
    }
  for (const [sessionId, doc] of after) {
    if (before.has(sessionId)) continue
    // Shown at the same look as a card: the card has already won above.
    if (hideDocuments.some((d) => d.id === doc.id)) continue
    for (const card of cards) if (card.now.has(sessionId)) card.hide.push(sessionId)
  }
  return { hideDocuments, hideArtefacts, hidePages }
}
