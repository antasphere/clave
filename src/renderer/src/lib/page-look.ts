import type React from 'react'
import { DocumentTextIcon } from '@heroicons/react/24/outline'
import { getTerminalIconComponent } from '../components/ui/terminal-icons'
import {
  resolveColorHex,
  TERMINAL_COLOR_VALUES,
  type GroupPage,
  type GroupTerminalColor,
  type GroupTerminalIcon
} from '../store/session-types'

/** A page button's icon and colour: the terminals' names (an unknown icon is
 *  the document, an unknown colour the blue). */
export function pageLook(page: Pick<GroupPage, 'icon' | 'color'>): {
  Icon: React.ComponentType<React.SVGProps<SVGSVGElement>>
  color: string
} {
  return {
    Icon: page.icon ? getTerminalIconComponent(page.icon as GroupTerminalIcon) : DocumentTextIcon,
    color:
      resolveColorHex(page.color as GroupTerminalColor | undefined) ?? TERMINAL_COLOR_VALUES.blue
  }
}
