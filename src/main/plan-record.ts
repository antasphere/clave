/**
 * Who keeps a detected plan on the tab's record (PRDCT-5399). The title
 * generator finds a plan in a terminal Claude tab's transcript and calls
 * `recordPlan` BEFORE the windows are told (`sessionPlanDetected`), so a
 * window that reads the server right after the news agrees with it, and one
 * that was away when it went out reads it there. The terminal manager, which
 * owns the records, sets the recorder when it loads; with none set (a test),
 * nothing is kept and the news still goes.
 */
type PlanRecorder = (sessionId: string, planPath: string) => void

let recorder: PlanRecorder | null = null

export function setPlanRecorder(next: PlanRecorder | null): void {
  recorder = next
}

/** Keep a detected plan on its tab's record; a failure is said and goes no further. */
export function recordPlan(sessionId: string, planPath: string): void {
  try {
    recorder?.(sessionId, planPath)
  } catch (error) {
    console.error(`[plan] Session ${sessionId}: the plan was not kept on its record`, error)
  }
}
