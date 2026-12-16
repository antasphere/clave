// Pinned to the in-process server (wave 3 of the server/client split,
// PRDCT-3293): this spec opens a session through the agent tools, which main
// still answers from its own session host; attached, that host is not the
// server's, so the pin goes when the tools answer from the server (lane D,
// PRDCT-3294). Not a known failure.
/**
 * A tab's attached web page shows BESIDE its terminal, in the slot an artefact
 * takes (PRDCT-6508), and never covers it.
 *
 * The lesson this spec keeps from the failure it was first written for: what
 * the DOM says is not what is on screen. The page's panel once mounted with
 * its header and title while the terminal still painted over its body (a
 * `position: absolute` panel and xterm's `position: relative` wrappers paint
 * in the same layer, and DOM order decided). So every assertion that matters
 * is a HIT TEST, `elementFromPoint`, which answers "what is actually on top":
 * at a quarter of the pane's width the terminal, at three quarters the page.
 * Take the slot's z-index away (`.linked-document-slot`) or put the page back
 * over the whole pane and the checks below go red.
 */
import {
  launchApp,
  seedWorkspaces,
  seedTrustedRoots,
  userDataDir,
  callMcp,
  fixturePath
} from './harness.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'

const DIR = userDataDir('session-view')
const ROOT = fixturePath('session-view-root')
const PAGE = `${ROOT}/dash.html`
const MARKER = 'E2E-SESSION-VIEW-MARKER'
const WS = {
  id: 'eeeeeeee-0000-4000-8000-00000000000e',
  name: 'Views',
  rootDir: ROOT,
  profileFile: null,
  createdAt: 1
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** What is painted at a share of the main pane's width, mid-height, and the classes above it. */
function paneAt(win, share) {
  return win.evaluate((share) => {
    // Anchor on the terminal mosaic and step out to the pane that holds both it
    // and the slot beside it. A CSS-class query for the pane itself matches
    // sidebar chrome with the same utility classes.
    const grid = [...document.querySelectorAll('div')].find((d) =>
      (d.className || '').toString().includes('grid gap-2')
    )
    const pane = grid?.parentElement
    if (!pane) return { error: 'no main pane' }
    const r = pane.getBoundingClientRect()
    const top = document.elementFromPoint(r.x + r.width * share, r.y + r.height / 2)
    const chain = []
    for (let el = top; el && chain.length < 10; el = el.parentElement) {
      chain.push((el.className || '').toString())
    }
    return { tag: top?.tagName ?? null, chain }
  }, share)
}

const xterm = (hit) => !!hit.chain?.some((c) => c.includes('xterm'))

/** How many guests the slot's page panels hold, shown or not. */
const guests = (win) =>
  win.evaluate(() => document.querySelectorAll('[data-page-session] webview').length)

/** What the window's stored records say of a tab's page. */
const records = (win, id) =>
  win.evaluate((id) => {
    const raw = localStorage.getItem('clave-artefact-view')
    const state = raw ? JSON.parse(raw) : {}
    return {
      stored: raw !== null,
      pageHidden: id in (state.pageHidden ?? {}),
      front: id in (state.front ?? {})
    }
  }, id)

export async function run(t) {
  mkdirSync(ROOT, { recursive: true })
  writeFileSync(PAGE, `<html><body style="background:#123456"><h1>${MARKER}</h1></body></html>`)
  seedWorkspaces(DIR, { workspaces: [WS], activeWorkspaceId: WS.id, fresh: true })
  seedTrustedRoots(DIR, [ROOT])

  const { app, win } = await launchApp(DIR, { server: 'in-process' })
  try {
    // Nothing here may reach the system browser: a real browser window on
    // this machine is the person's.
    await app.evaluate(({ shell }) => {
      shell.openExternal = async () => {}
    })
    const opened = await callMcp(app, 'openSession', {
      mode: 'terminal',
      cwd: ROOT,
      name: 'viewer'
    })
    const sessionId = opened?.sessionId
    t.check('a session opens to carry the page', typeof sessionId === 'string', opened)
    await sleep(3000)

    // CONTROL: with no page, the terminal owns the whole pane. Without this a
    // hit test that never finds xterm (a broken selector, an unmounted grid)
    // would read as the change working.
    const before = await paneAt(win, 0.75)
    t.check('CONTROL: the terminal owns the whole pane before the page', xterm(before), before)

    // Attaching shows the page beside the terminal, with no click.
    await callMcp(app, 'setSessionView', { sessionId, url: PAGE, title: 'Dash' })
    await sleep(2500)
    const frame = await win.evaluate(() => {
      const f = document.querySelector('[data-page-session] webview')
      if (!f) return null
      const r = f.getBoundingClientRect()
      return { src: f.getAttribute('src'), width: r.width, height: r.height }
    })
    t.check(
      'the page renders through clave-preview in the slot beside the chat',
      /^clave-preview:\/\//.test(frame?.src ?? ''),
      frame
    )
    t.check('at a usable size', (frame?.width ?? 0) > 200 && (frame?.height ?? 0) > 200, frame)
    const left = await paneAt(win, 0.25)
    const right = await paneAt(win, 0.75)
    t.check('the terminal is still on screen at a quarter of the pane', xterm(left), left)
    t.equal('the page is painted at three quarters of the pane', right.tag, 'WEBVIEW')

    // The bar's close hides it: the terminal takes the whole pane again, alive.
    await win.click('[data-page-session] [aria-label="Hide page"]')
    await sleep(1500)
    const hidden = await paneAt(win, 0.75)
    t.check('the X hides the page and the terminal takes the whole pane', xterm(hidden), hidden)
    t.check(
      'and the session is still alive',
      (await callMcp(app, 'list', {})).sessions.find((s) => s.id === sessionId)?.alive === true
    )
    // A hidden page is not kept running behind the terminal: its guest is gone.
    t.equal('a hidden page keeps no guest mounted', await guests(win), 0)

    // The agent attaches it again, at the same address: the reader hid it, the
    // agent shows it, and the latest of the two wins (PRDCT-6508).
    await callMcp(app, 'setSessionView', { sessionId, url: PAGE, title: 'Dash' })
    await sleep(2500)
    const again = await paneAt(win, 0.75)
    t.equal('attached again at the same address, a hidden page shows', again.tag, 'WEBVIEW')
    await win.click('[data-page-session] [aria-label="Hide page"]')
    await sleep(1500)

    // The row's icon brings it back.
    const glyph = win.locator(`[data-sidebar-item-id="${sessionId}"] .sidebar-tab-view[data-view]`)
    t.equal("the row's page icon is there", await glyph.count(), 1)
    await glyph.click()
    await sleep(2000)
    const back = await paneAt(win, 0.75)
    t.equal("the row's icon brings the page back beside the terminal", back.tag, 'WEBVIEW')

    // The keyboard road (verifier round 1 of PRDCT-3933): the glyph is a span
    // inside the row's button, and a real Enter or Space on it used to open
    // the page and then click the row, which took it away again. A real key
    // press, never a synthetic keydown, is what proves it.
    for (const key of ['Enter', ' ']) {
      const close = win.locator('[data-page-session] [aria-label="Hide page"]')
      if (await close.isVisible().catch(() => false)) await close.click()
      await sleep(1200)
      await glyph.focus()
      await win.keyboard.press(key)
      await sleep(2000)
      const byKey = await paneAt(win, 0.75)
      t.equal(
        `${key === ' ' ? 'Space' : key} on the focused page icon shows the page and keeps it`,
        byKey.tag,
        'WEBVIEW'
      )
    }

    // A closed tab leaves nothing of its page in the window's records: a
    // hidden page's record would otherwise stay in storage for ever.
    await win.click('[data-page-session] [aria-label="Hide page"]')
    await sleep(1200)
    const kept = await records(win, sessionId)
    t.check('CONTROL: the window remembers the hidden page of an open tab', kept.pageHidden, kept)
    await callMcp(app, 'closeSession', { sessionId })
    await sleep(2500)
    const gone = await records(win, sessionId)
    t.check(
      "closing the tab forgets its page's records, in storage too",
      gone.stored && !gone.pageHidden && !gone.front,
      gone
    )
  } finally {
    await app.close()
  }
}
