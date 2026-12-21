import type { SessionGoal } from '../../../src/shared/session-model'
import { GOAL_STATUS_LABEL, compactTokens } from './terminal-status'

/** The goal the agent works on by itself (PRDCT-6853): where it stands, then
 *  the objective, cut to the room there is and whole in the title. Nothing
 *  while the conversation has no goal. */
export function GoalChip({
  goal,
  variant = 'term'
}: {
  goal: SessionGoal | null
  variant?: 'term' | 'chat'
}): React.JSX.Element | null {
  if (!goal) return null
  const status = GOAL_STATUS_LABEL[goal.status]
  return (
    <span
      className={variant === 'chat' ? 'chat-goal' : 'term-goal'}
      data-status={goal.status}
      title={`${status}: ${goal.objective}`}
    >
      <span className="chat-goal-status">{status}</span>
      <span className="chat-goal-objective">{goal.objective}</span>
    </span>
  )
}

/** How full the context is: a bar and "(used/window)". Before a turn has named
 *  the window the bar stays empty and only the count shows. The chat variant
 *  wears the chat view's material and drops the parentheses. */
export function ContextMeter({
  used,
  window,
  variant = 'term'
}: {
  used: number | null
  window: number | null
  variant?: 'term' | 'chat'
}): React.JSX.Element {
  const ratio = used !== null && window ? Math.min(1, used / window) : 0
  const count =
    used === null
      ? window
        ? `0/${compactTokens(window)}`
        : '—'
      : window
        ? `${compactTokens(used)}/${compactTokens(window)}`
        : compactTokens(used)
  const label = variant === 'chat' ? count : `(${count})`
  const chat = variant === 'chat'
  return (
    <span
      className={chat ? 'chat-context' : 'term-context'}
      title={
        used !== null && window
          ? `Context: ${Math.round(ratio * 100)}% used`
          : 'Context: known after the first answer'
      }
    >
      <span
        className={chat ? 'chat-context-bar' : 'term-context-bar'}
        role="meter"
        aria-label="Context used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(ratio * 100)}
        data-level={ratio >= 0.9 ? 'high' : ratio >= 0.7 ? 'mid' : undefined}
      >
        <span
          className={chat ? 'chat-context-fill' : 'term-context-fill'}
          data-some={used ? 'true' : undefined}
          style={{ inlineSize: `${ratio * 100}%` }}
        />
      </span>
      <span className={chat ? 'chat-context-count' : 'term-dim'}>{label}</span>
    </span>
  )
}
