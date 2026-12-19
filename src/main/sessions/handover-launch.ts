/**
 * The launch a successor inherits (PRDCT-5678), read once, by the host that
 * keeps the record, and carried by `PreviewHandOver`'s answer to every road:
 * a Clave server's own tools, the Mac's served tools and the window's. Before
 * it each road read its own copy, and the window's held what the tab was
 * LAUNCHED with: a tab started with the skip flag whose person then chose
 * `plan` handed a successor that skipped permissions on that road alone.
 */
import { handoverSource, type HandoverSource } from '../../shared/handover-tools'
import type { SessionRecord } from './adapters/pty-backend'

/** A session's mode as the renderer's `sessionMode` spells it: from the
 *  record's flags when the host keeps one, else from the provider's id. */
export function modeOf(record: SessionRecord | undefined, provider: string): string {
  if (record) {
    if (record.antigravityMode) return 'antigravity'
    if (record.codexMode) return 'codex'
    if (record.piMode) return 'pi'
    if (record.opencodeMode) return 'opencode'
    if (record.vibeMode) return 'vibe'
    if (record.claudeAgentsMode) return 'claude-agents'
    if (record.claudeMode) return 'claude'
    return 'terminal'
  }
  return ['claude', 'codex', 'antigravity', 'pi', 'opencode', 'vibe', 'claude-agents'].includes(
    provider
  )
    ? provider
    : 'terminal'
}

/** The launch of the tab a successor takes over from: its record's, the
 *  folder alone for a live session that keeps none. */
export function handoverLaunch(
  record: SessionRecord | undefined,
  session: { readonly cwd: string; readonly provider: string } | undefined
): HandoverSource {
  return handoverSource(
    record ?? { cwd: session?.cwd ?? '' },
    modeOf(record, session?.provider ?? '')
  )
}
