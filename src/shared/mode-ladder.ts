/**
 * An agent's approval ladder, as the chat adapter needs it: which of two
 * modes asks more. One rule for every agent whose chat runs over the Agent
 * Client Protocol with a ladder of its own (Antigravity, Mistral Vibe); each
 * agent gives its rungs (`shared/antigravity-mode.ts`, `shared/vibe.ts`).
 *
 * The rule fails closed: a word the ladder does not know counts as its Ask,
 * so it is never read as a looser rung than the one somebody named.
 */
export interface ModeLadder {
  /** The rungs, the strictest first. */
  readonly rungs: readonly string[]
  /** The rung a word the ladder does not know reads as: its Ask. */
  readonly ask: string
  /** The rung a session runs on when the agent offers no mode option at all:
   *  what the agent does with nothing said, at its loosest. */
  readonly unsaid: string
}

export const isRung = (ladder: ModeLadder, value: unknown): value is string =>
  (ladder.rungs as readonly unknown[]).includes(value)

/** The strictest of those given, as a rung of the ladder; undefined when
 *  none was said. A word the ladder does not know counts as its Ask. */
export function strictestRung(
  ladder: ModeLadder,
  ...modes: readonly (string | null | undefined)[]
): string | undefined {
  let found: string | undefined
  for (const said of modes) {
    if (said === undefined || said === null) continue
    const mode = isRung(ladder, said) ? said : ladder.ask
    if (found === undefined || ladder.rungs.indexOf(mode) < ladder.rungs.indexOf(found))
      found = mode
  }
  return found
}

/** Whether a session on `current` is no looser than `wanted`. A `current`
 *  the ladder does not know never holds: nothing says what it allows. */
export const holdsRung = (ladder: ModeLadder, current: string, wanted: string): boolean =>
  strictestRung(ladder, current, wanted) === current
