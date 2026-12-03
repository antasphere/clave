import { useState } from 'react'
import { StopCircleIcon } from '@heroicons/react/24/outline'
import {
  ContextMenu,
  type ContextMenuItem
} from '../../../src/renderer/src/components/ui/ContextMenu'
import type { SubAgent } from './terminal-status'

/** How one running thing can be stopped by itself: `task` when the session
 *  stops a single background task (a Claude chat, `stop_task`), `turn` for an
 *  agent the turn waits on (it has no task of its own and stops with the
 *  turn), `none` where the provider stops no single task (Codex, a plugin's
 *  provider): no menu at all. */
export type WorkStop = 'task' | 'turn' | 'none'

/** The stop a Claude chat offers each card. Escape and the Interrupt button
 *  end the turn alone and leave the background work running (PRDCT-5691), so
 *  this menu is the one way to stop one agent or one command by itself. */
export function claudeWorkStop(agent: SubAgent): WorkStop {
  return agent.taskId ? 'task' : 'turn'
}

/** The stop each card of a session of `provider` offers: only Claude's
 *  adapter stops one task; Codex's and a plugin's refuse `stop_task`. */
export function workStopFor(provider: string): (agent: SubAgent) => WorkStop {
  return provider === 'claude' ? claudeWorkStop : () => 'none'
}

/** The entries of a running card's menu: stop it, or say why it cannot be
 *  stopped by itself. */
export function workMenuItems(
  agent: SubAgent,
  stop: WorkStop,
  onStop: (agent: SubAgent) => void
): ContextMenuItem[] {
  const icon = <StopCircleIcon className="w-3.5 h-3.5" />
  if (stop === 'task')
    return [
      {
        label: agent.kind === 'shell' ? 'Stop this command' : 'Stop this agent',
        icon,
        danger: true,
        onClick: () => onStop(agent),
        attributes: { 'data-work-stop': agent.id }
      }
    ]
  return [
    {
      label: 'Stops with the answer (Esc)',
      icon,
      disabled: true,
      onClick: () => {},
      attributes: { 'data-work-stop-with-turn': agent.id }
    }
  ]
}

/** The right-click menu of the running cards (PRDCT-5692), shared by the
 *  strip under the composer (`WorkCards`) and Folio's dock: a right-click on a
 *  card opens it at the pointer, and it closes by itself when that card's work
 *  ends, so a stop never names a task that has gone. */
export function useWorkMenu(
  agents: SubAgent[],
  stopOf: (agent: SubAgent) => WorkStop,
  onStop: (agent: SubAgent) => void
): {
  /** The handler a card's row takes, for its own agent. */
  onContextMenu: (agent: SubAgent) => (event: React.MouseEvent) => void
  /** Whether a menu is up (Folio's dock stays open under it). */
  open: boolean
  menu: React.ReactNode
} {
  const [menu, setMenu] = useState<{ agent: SubAgent; x: number; y: number } | null>(null)
  const running = menu !== null && agents.some((agent) => agent.id === menu.agent.id)
  // A card whose work ended takes its menu with it, for good: an agent woken
  // again later under the same id does not bring back a menu nobody opened.
  // Set while rendering, React's way to bring state in line with new props.
  if (menu !== null && !running) setMenu(null)
  const onContextMenu =
    (agent: SubAgent) =>
    (event: React.MouseEvent): void => {
      if (stopOf(agent) === 'none') return
      event.preventDefault()
      event.stopPropagation()
      setMenu({ agent, x: event.clientX, y: event.clientY })
    }
  return {
    onContextMenu,
    open: running,
    menu:
      menu && running ? (
        <ContextMenu
          items={workMenuItems(menu.agent, stopOf(menu.agent), (agent) => {
            setMenu(null)
            onStop(agent)
          })}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          attributes={{ 'data-work-menu': menu.agent.id }}
        />
      ) : null
  }
}
