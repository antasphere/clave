import {
  ArrowsRightLeftIcon,
  ArrowUturnRightIcon,
  CpuChipIcon,
  XMarkIcon
} from '@heroicons/react/24/outline'
import { useSessionStore } from '../../store/session-store'
import type { LimitRung } from '../../store/session-types'
import { effectiveSwitchMode } from '../../store/account-policy-store'
import { acceptRung, dismissAccountProposal } from '../../lib/account-policy'
import { limitOutLabel, limitOutWords } from '../../lib/limit-report-words'
import { sessionAccountUsage } from '../../lib/switch-account'
import { capStatus, useClaudeAccountsUsage, useCodexAccountsUsage } from '../../store/usage-store'

/**
 * The way on the policy proposes, in the pane's header (ADR 0002, PRDCT-4302):
 * the cap that is out, named in the readouts' words, then the rungs in
 * order as buttons: `Continue on Opus 5.5` (the same account, another
 * model), `Switch to Play` (another account), `Continue on Codex` (another
 * provider, when that road exists). One click takes the rung; the cross
 * puts the ladder away until it changes. In automatic mode on a working tab
 * the first rung says what is about to happen.
 *
 * The pill draws those words short (PRDCT-5393): "Fable out · 2d 5h", then
 * each rung as its glyph and its target ("⇄ Play"). The joining words
 * ("back in", "Switch to") stay in the text as screen-reader text and in
 * each tooltip; a narrow header keeps the glyphs alone (`.limit-proposal`).
 */
function verbOf(rung: LimitRung, automatic: boolean, primary: boolean): string {
  if (rung.kind === 'account') return automatic && primary ? 'Moving to' : 'Switch to'
  if (rung.kind === 'model' && automatic && primary) return 'Continuing on'
  return 'Continue on'
}

function iconOf(rung: LimitRung): React.JSX.Element {
  if (rung.kind === 'model') return <CpuChipIcon className="w-3 h-3" />
  if (rung.kind === 'provider') return <ArrowUturnRightIcon className="w-3 h-3" />
  return <ArrowsRightLeftIcon className="w-3 h-3" />
}

export function AccountProposal({ sessionId }: { sessionId: string }): React.JSX.Element | null {
  const session = useSessionStore((s) => s.sessions.find((x) => x.id === sessionId))
  const proposal = session?.accountProposal ?? null
  const automatic = session ? effectiveSwitchMode(session) === 'automatic' : false
  // Subscribed so a read that lands while the badge is up renames the cap.
  useClaudeAccountsUsage((s) => s.byAccount)
  useCodexAccountsUsage((s) => s.byAccount)
  if (!session || !proposal || proposal.rungs.length === 0) return null
  // The cap that stops THIS tab, named with its return: from the poll's read
  // of the session's own view, else from the CLI's report.
  const stopping = capStatus(sessionAccountUsage(session))?.stopping ?? null
  const why = limitOutLabel(session.limitReported, stopping)
  const words = limitOutWords(session.limitReported, stopping)
  const first = proposal.rungs[0]
  const accountRung = proposal.rungs.find((r) => r.kind === 'account')
  const modelRung = proposal.rungs.find((r) => r.kind === 'model')
  const title = automatic
    ? first.kind === 'model'
      ? `${why}. The tab continues on ${first.label}, the same account, as soon as the agent is idle.`
      : `${why}. The tab moves to ${first.label} as soon as the agent is idle.`
    : first.kind === 'model'
      ? `${why}. Continue on ${first.label} on the same account; the conversation carries on.`
      : `${why}. Switch the tab to ${first.label}; the conversation carries on there.`
  return (
    <span
      className="badge limit-proposal"
      data-limit-proposal={proposal.reason}
      data-account-proposal={accountRung?.kind === 'account' ? accountRung.accountId : undefined}
      data-model-proposal={modelRung?.kind === 'model' ? modelRung.model : undefined}
      title={title}
    >
      <span className="limit-proposal-why">
        {words.out}
        {words.when && (
          <>
            {' · '}
            <span className="sr-only">{words.back}</span>
            {words.when}
          </>
        )}
      </span>
      {proposal.rungs.map((rung, i) => {
        const verb = verbOf(rung, automatic, i === 0)
        return (
          <button
            key={`${rung.kind}:${rung.label}`}
            type="button"
            className="limit-proposal-rung"
            title={`${verb} ${rung.label}`}
            onClick={() => void acceptRung(sessionId, rung)}
            {...(rung.kind === 'account'
              ? { 'data-account-proposal-accept': rung.accountId }
              : rung.kind === 'model'
                ? { 'data-model-proposal-accept': rung.model }
                : { 'data-provider-proposal-accept': rung.adapterId })}
          >
            {iconOf(rung)}
            <span className="sr-only">{`${verb} `}</span>
            <span className="limit-proposal-label">{rung.label}</span>
          </button>
        )
      })}
      <button
        type="button"
        className="limit-proposal-dismiss"
        onClick={() => dismissAccountProposal(sessionId)}
        aria-label="Dismiss"
        title="Dismiss"
        data-account-proposal-dismiss
      >
        <XMarkIcon className="w-3 h-3" />
      </button>
    </span>
  )
}
