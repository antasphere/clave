/**
 * Mistral Vibe's words as Clave needs them, pure: its approval policies, the
 * flags a profile sets one with, and where its CLI keeps a session. Measured
 * on vibe 3.2.7, 19 December 2026.
 *
 * The rule fails closed. Vibe starts on the `default_approval_policy` of its
 * own config when no flag names one, and that default may be `auto-approve`:
 * so a word somebody named is never dropped (a word this does not know reads
 * as Ask), and a pick never runs looser than the profile it runs on. Only
 * where nothing was said does Vibe's own default apply.
 */

/** The policies, the strictest first: Vibe's own order (`vibe --help`). */
export const VIBE_MODES = ['ask', 'accept-edits', 'smart-approve', 'auto-approve'] as const
export type VibeMode = (typeof VIBE_MODES)[number]

/** The policy that never asks: what Cmd+Y and `dangerous: true` force. */
export const VIBE_BYPASS_MODE: VibeMode = 'auto-approve'

export const isVibeMode = (value: unknown): value is VibeMode =>
  (VIBE_MODES as readonly unknown[]).includes(value)

/** A word a launch names, as Vibe's policy: its own four, and the two Claude
 *  spells differently (`default` is Ask, `acceptEdits` is Accept edits).
 *  Anything else asks. Undefined only when nothing was said. */
export function vibeMode(said: string | null | undefined): VibeMode | undefined {
  if (said === undefined || said === null) return undefined
  if (isVibeMode(said)) return said
  if (said === 'acceptEdits') return 'accept-edits'
  return 'ask'
}

/** The strictest of those given; undefined when none was said. */
export function stricterVibeMode(
  ...modes: readonly (string | null | undefined)[]
): VibeMode | undefined {
  let found: VibeMode | undefined
  for (const said of modes) {
    const mode = vibeMode(said)
    if (mode && (!found || VIBE_MODES.indexOf(mode) < VIBE_MODES.indexOf(found))) found = mode
  }
  return found
}

export interface VibeProfileFlags {
  /** The policy the profile's own flags name, the last one winning as on the
   *  command line; a value that is no policy is kept as written. Undefined
   *  when no flag names one. */
  policy?: string
  /** Every other token, in order. */
  rest: string[]
}

/** The flags of a profile that set its approval policy, apart from the rest:
 *  `--approval-policy <name>` (and `=`), `--auto-approve` and its alias
 *  `--yolo`, `--smart-approve`, and `--agent <name>` when the name is a
 *  policy's (`vibe --help`: "an approval policy name still selects that
 *  policy"). An `--agent` that names a real agent stays in the rest. */
export function vibeProfileFlags(tokens: readonly string[]): VibeProfileFlags {
  const out: VibeProfileFlags = { rest: [] }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === '--auto-approve' || token === '--yolo') {
      out.policy = VIBE_BYPASS_MODE
      continue
    }
    if (token === '--smart-approve') {
      out.policy = 'smart-approve'
      continue
    }
    const flag = /^--(approval-policy|agent)(?:=([\s\S]*))?$/.exec(token)
    if (!flag) {
      out.rest.push(token)
      continue
    }
    const inline = flag[2] !== undefined
    const value = inline ? flag[2] : (tokens[i + 1] ?? '')
    if (flag[1] === 'agent' && !isVibeMode(value)) {
      out.rest.push(token)
      continue
    }
    if (!inline) i++
    out.policy = value
  }
  return out
}

/**
 * A profile's own arguments with the policy a terminal tab runs on, in the
 * words the CLI takes. Never throws: a restart kills the tab before it builds
 * these, and a throw would lose the tab.
 *
 *  - `dangerous` (Cmd+Y, `dangerous: true`) runs on auto-approve, whatever
 *    the profile says: the person asked for it for this launch.
 *  - A mode that was named runs, or the profile's own when that one asks
 *    more: neither loosens the other.
 *  - Nothing named: the profile's own tokens, untouched, and with no flag of
 *    its own Vibe's default.
 */
export function vibeModeArgv(
  tokens: readonly string[],
  input: { dangerous?: boolean; mode?: string | null }
): string[] {
  const { policy, rest } = vibeProfileFlags(tokens)
  if (input.dangerous === true) return [...rest, '--approval-policy', VIBE_BYPASS_MODE]
  const named = vibeMode(input.mode)
  if (!named) return [...tokens]
  return [...rest, '--approval-policy', stricterVibeMode(named, policy) ?? named]
}

/** Where the CLI keeps a session it has written, under its home (`VIBE_HOME`,
 *  else `~/.vibe`): a folder named by the session's id. A session that never
 *  ran a turn has none, and `vibe --resume <id>` then answers "Session not
 *  found" and exits. */
export function vibeSessionDir(home: string, sessionId: string): string {
  return `${home.replace(/\/+$/, '')}/logs/session/unified/${sessionId}`
}
