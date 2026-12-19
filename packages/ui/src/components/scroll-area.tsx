import * as React from 'react'
import { cn } from '../lib/utils'

/** Native scroll container styled by the global thin-scrollbar rules in
 *  system.css. Keeps the `[data-radix-scroll-area-viewport]` attribute and
 *  inner content wrapper without Radix's per-frame rAF scroll-polling loop. */
const ScrollArea = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & {
    viewportRef?: React.Ref<HTMLDivElement>
  }
>(({ className, children, viewportRef, ...props }, ref) => (
  <div ref={ref} className={cn('relative overflow-hidden', className)} {...props}>
    <div
      ref={viewportRef}
      data-radix-scroll-area-viewport=""
      className="h-full w-full rounded-[inherit] overflow-y-auto overflow-x-hidden overscroll-contain"
    >
      <div>{children}</div>
    </div>
  </div>
))
ScrollArea.displayName = 'ScrollArea'

const ScrollBar = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & {
    orientation?: 'vertical' | 'horizontal'
  }
>(() => null)
ScrollBar.displayName = 'ScrollBar'

export { ScrollArea, ScrollBar }
