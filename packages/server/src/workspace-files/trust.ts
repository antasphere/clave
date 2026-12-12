/**
 * The `.clave` TRUST BOUNDARY (place 2 of the six-place mirror rule in the
 * app's CLAUDE.md; it lived in `src/main/ipc-handlers/clave-trust.ts` until
 * the workspace files moved to the server, wave 3).
 *
 * A `.clave` file can act the moment it is opened: run commands without
 * asking, launch agents with permissions disabled, auto-submit a prompt that
 * sets an agent working, and put a page inside Clave. For a file nobody
 * trusted, the client shows a review dialog listing exactly what would run,
 * and "Open safely" strips those powers.
 *
 * `describeElevated` decides what that dialog discloses; `sanitizeElevated`
 * decides what survives "Open safely". Both enumerate fields by hand, so
 * EVERY new `.clave` field that can drive an agent must be added to both or
 * it silently bypasses the gate, a failure with no symptom, which is why this
 * module imports nothing but the contract's types and is covered by
 * `trust.test.ts` rather than only by the running app.
 */
import type { ClaveFileReadResult, ClaveGroup } from '@clave/contract/workspace-files'

export type { ClaveFileReadResult, ClaveGroup }

/** What acts on launch without the person's input: auto-run commands,
 *  auto-submitted prompts (the group's and the sessions'), dangerousMode. */
export function describeElevated(result: ClaveFileReadResult): {
  autoCommands: string[]
  prompts: string[]
  dangerous: boolean
  /** The routines the file would schedule (ADR 0004), by name: each one
   *  acts with nobody at the keyboard, so the file is elevated by their
   *  presence alone, and their prompts are listed with the others. */
  routines: string[]
  /** Every page the file would show inside Clave (PRDCT-6246), by title and
   *  what it shows: a page renders in Clave on a click and a `folder` page
   *  serves a folder of the disk, so a file is elevated by its pages alone,
   *  a page with no build included. */
  pages: string[]
} {
  const groups = result.type === 'multi' ? result.groups : [result]
  const autoCommands: string[] = []
  const prompts: string[] = []
  const routines: string[] = []
  const pages: string[] = []
  let dangerous = false
  for (const g of groups) {
    for (const r of g.routines ?? []) {
      routines.push(r.name)
      if (r.prompt.trim()) prompts.push(`routine ${r.name}: ${r.prompt}`)
      if (r.dangerousMode) dangerous = true
    }
    for (const t of g.terminals) {
      if (t.commandMode === 'auto' && t.command.trim()) autoCommands.push(t.command)
    }
    // A page's build (PRDCT-6246) runs a command the moment the page is
    // first opened, and again at every change of what it watches, with no
    // keypress: an auto-run command like a terminal's.
    for (const p of g.pages ?? []) {
      if (p.build && p.build.trim()) autoCommands.push(`page ${p.id}: ${p.build}`)
      pages.push(
        `${p.title} (${p.id}): ${p.folder !== undefined ? `the folder ${p.folder}` : 'what its build makes'}`
      )
    }
    // A group-level prompt is auto-submitted to every session the group's `+`
    // launches, so it is elevated for exactly the same reason a session prompt is.
    if (g.prompt && g.prompt.trim()) prompts.push(g.prompt)
    for (const s of g.sessions) {
      if (s.dangerousMode) dangerous = true
      if (s.prompt && s.prompt.trim()) prompts.push(s.prompt)
    }
  }
  return { autoCommands, prompts, dangerous, routines, pages }
}

/** Strip elevated behavior: downgrade auto to prefill, disable dangerousMode,
 *  drop auto-submitted prompts (an untrusted file must not drive the agent),
 *  and drop both view declarations, `groupView` and the group's own `view`,
 *  since each renders a page inside Clave on the first group click, which an
 *  untrusted file must not arrange; the terminal itself stays. The pages
 *  (PRDCT-6246) go too, for both reasons at once. The routines
 *  (ADR 0004) go whole: an untrusted file may not schedule anything, and a
 *  routine listed but never run would read as a bug. */
export function sanitizeElevated(result: ClaveFileReadResult): ClaveFileReadResult {
  const sanitizeGroup = (g: ClaveGroup): ClaveGroup => ({
    ...g,
    prompt: undefined,
    view: undefined,
    routines: undefined,
    // The pages (PRDCT-6246) go whole, like the view: a build runs a command,
    // and every page renders inside Clave. An add-on's pages are applied
    // after this, the add-on having been trusted by being added.
    pages: undefined,
    sessions: g.sessions.map((s) => ({ ...s, dangerousMode: false, prompt: undefined })),
    terminals: g.terminals.map((t) => ({
      ...t,
      ...(t.commandMode === 'auto' ? { commandMode: 'prefill' as const } : {}),
      ...(t.groupView ? { groupView: undefined } : {})
    }))
  })
  if (result.type === 'multi') {
    return { type: 'multi', groups: result.groups.map(sanitizeGroup) }
  }
  return { type: 'single', ...sanitizeGroup(result) }
}
