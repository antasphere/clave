// Pinned to the in-process server (wave 3 of the server/client split,
// PRDCT-3293): this spec opens a session through the agent tools, which main
// still answers from its own session host; attached, that host is not the
// server's, so the pin goes when the tools answer from the server (lane D,
// PRDCT-3294). Not a known failure.
/**
 * A link followed inside a view is never a dead end.
 *
 * The view is an Electron <webview> with a history of its own, and its bar
 * (the artefact panel's, PRDCT-6508) carries back and forward, home in its
 * menu, and names the page the reader is actually on.
 * Before this, the view was an iframe the app could neither read nor drive: a
 * link inside an exos wave page navigated it in place, the header kept the
 * declared title, and nothing brought the wave page back (PRDCT-2247).
 *
 * The spec serves three linked pages from a server of its own and drives the
 * guest from the host (`webview.executeJavaScript`), so every assertion is on
 * what the header shows and what the guest is on — not on the DOM being there.
 * The link policy is asserted at its boundaries: a link to another local
 * port stays in the pane; a link to the wider web opens in the system browser
 * (a stubbed shell.openExternal counts it) and leaves the pane where it was;
 * a redirect is followed in the pane, to the wider web as to a local page,
 * and sends nothing to the browser (PRDCT-6510); a file: link does neither;
 * a popup goes to the browser. The
 * guest's confinement is asserted from inside it: no require, no process, no
 * bridge, and a file: src never attaches at all. Delete the `will-navigate` or
 * `will-redirect` handler in view-guests.ts and the matching checks go red;
 * delete the `will-attach-webview` hardening and the confinement checks do.
 */
import {
  launchApp,
  seedWorkspaces,
  seedTrustedRoots,
  userDataDir,
  callMcp,
  fixturePath
} from './harness.mjs'
import { mkdirSync, writeFileSync, symlinkSync, existsSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'

const DIR = userDataDir('view-navigation')
const ROOT = fixturePath('view-navigation-root')
const WS = {
  id: 'eeeeeeee-0000-4000-8000-00000000000f',
  name: 'Views',
  rootDir: ROOT,
  profileFile: null,
  createdAt: 1
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Three pages that link each other, plus the two links the policy must refuse. */
function serve() {
  const page = (title, links) =>
    `<html><head><title>${title}</title></head><body>${links
      .map(
        ([href, id, target]) =>
          `<a id="${id}" href="${href}"${target ? ` target="${target}"` : ''}>${id}</a>`
      )
      .join('')}</body></html>`
  const server = http.createServer((req, res) => {
    const routes = {
      '/': page('Home page', [['/second', 'to-second']]),
      '/second': page('Second page', [
        ['/third', 'to-third'],
        ['https://example.com/', 'to-web'],
        ['file:///etc/hosts', 'to-file'],
        ['https://linear.app/antasphere/issue/PRDCT-1', 'to-blank', '_blank']
      ]),
      '/third': page('Third page', [['/', 'to-home']]),
      '/redirects': page('Redirects page', [
        ['/redirect-out', 'to-redirect-out'],
        ['/redirect-local', 'to-redirect-local']
      ])
    }
    const path = req.url.split('?')[0]
    if (path === '/redirect-out') {
      res.writeHead(302, { Location: 'https://example.com/landed' })
      res.end()
      return
    }
    if (path === '/redirect-local') {
      res.writeHead(302, { Location: '/third' })
      res.end()
      return
    }
    const html = routes[path]
    if (!html) {
      res.writeHead(404)
      res.end('nope')
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(html)
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  )
}

/** The header's trail: what it names, where it says the reader is, what is enabled. */
function header(win) {
  return win.evaluate(() => {
    // Every opened view stays mounted, hidden behind the visible one with
    // aria-hidden; the header under test is the one the reader can see.
    const q = (id) =>
      [...document.querySelectorAll(`[data-testid="${id}"]`)].find(
        (el) => !el.closest('[aria-hidden="true"]')
      )
    return {
      title: q('view-title')?.textContent ?? null,
      url: q('view-current-url')?.textContent ?? null,
      back: q('view-nav-back') ? !q('view-nav-back').disabled : null,
      forward: q('view-nav-forward') ? !q('view-nav-forward').disabled : null,
      // Home is in the page menu (PRDCT-6508): the bar says whether it is enabled.
      home: (() => {
        const bar = q('view-title')?.closest('[data-at-home]')
        return bar ? bar.getAttribute('data-at-home') === 'false' : null
      })()
    }
  })
}

/** The guest the reader can see (hidden panes keep theirs mounted). */
const VISIBLE_GUEST = `[...document.querySelectorAll('webview')].find((w) => !w.closest('[aria-hidden="true"]') && w.getBoundingClientRect().width > 0)`

/** What the guest itself reports — the second witness beside the header. */
function guest(win) {
  return win.evaluate(async (pick) => {
    const wv = new Function(`return ${pick}`)()
    if (!wv) return null
    try {
      return { url: wv.getURL(), title: await wv.executeJavaScript('document.title') }
    } catch (e) {
      return { error: String(e) }
    }
  }, VISIBLE_GUEST)
}

/** The guest whose src ends with `suffix` (several pages can be mounted);
 *  waits briefly for it to report its url, which lands after the load. */
function guestBySrc(win, suffix, code) {
  return win.evaluate(
    async ({ suffix, code }) => {
      const wv = [...document.querySelectorAll('webview')].find((w) =>
        (w.getAttribute('src') || '').endsWith(suffix)
      )
      if (!wv) return null
      try {
        let url = ''
        for (let i = 0; i < 20 && !url; i++) {
          url = wv.getURL()
          if (!url) await new Promise((r) => setTimeout(r, 150))
        }
        const out = code
          ? await Promise.race([
              wv.executeJavaScript(code),
              new Promise((r) => setTimeout(() => r('TIMEOUT'), 8000))
            ])
          : null
        return { url, out }
      } catch (e) {
        return { error: String(e) }
      }
    },
    { suffix, code }
  )
}

/** Run code inside the visible guest, as a user gesture unless told otherwise.
 *  A guest that never answers (a page that never loaded) reads 'TIMEOUT'
 *  rather than hanging the run: a check must be able to fail. */
function runInGuest(win, code, gesture = true) {
  return win.evaluate(
    ({ code, gesture, pick }) =>
      Promise.race([
        new Function(`return ${pick}`)().executeJavaScript(code, gesture),
        new Promise((r) => setTimeout(() => r('TIMEOUT'), 8000))
      ]),
    { code, gesture, pick: VISIBLE_GUEST }
  )
}

/** Click a link inside the guest page by its id, AS A USER WOULD: the second
 *  argument of executeJavaScript grants a user gesture. Without it Chromium's
 *  history-manipulation intervention marks the page left behind as skippable
 *  (a script navigated away with no user activation), back does nothing and
 *  canGoBack reads false — the exact symptom under test, produced by the test
 *  itself. Verified 2026-09-11: same click, gesture off → back false with two
 *  history entries; gesture on → back true. */
function clickInGuest(win, id) {
  return win.evaluate(
    ({ id, pick }) =>
      new Function(`return ${pick}`)().executeJavaScript(
        `document.getElementById(${JSON.stringify(id)}).click()`,
        true
      ),
    { id, pick: VISIBLE_GUEST }
  )
}

/** Wait until the header's url ends with `suffix` — and, when `title` is
 *  given, until the header names it: the title lands on its own event after
 *  the url, and reading it on the url alone was flaky. */
async function untilAt(win, suffix, title = null, ms = 6000) {
  const t0 = Date.now()
  const there = (h) => (h.url ?? '').endsWith(suffix) && (title === null || h.title === title)
  let h = await header(win)
  while (!there(h) && Date.now() - t0 < ms) {
    await sleep(150)
    h = await header(win)
  }
  return h
}

/** What is painted at three quarters of the pane's width: where a tab's page
 *  shows, beside its terminal (PRDCT-6508). */
function paneSlotTag(win) {
  return win.evaluate(() => {
    const grid = [...document.querySelectorAll('div')].find((d) =>
      (d.className || '').toString().includes('grid gap-2')
    )
    const pane = grid?.parentElement
    if (!pane) return null
    const r = pane.getBoundingClientRect()
    return document.elementFromPoint(r.x + r.width * 0.75, r.y + r.height / 2)?.tagName ?? null
  })
}

/** The slot's tag once the page has painted: a served page keeps its loading
 *  notice over the frame until its first load ends. */
async function untilSlotWebview(win, ms = 6000) {
  const t0 = Date.now()
  let tag = await paneSlotTag(win)
  while (tag !== 'WEBVIEW' && Date.now() - t0 < ms) {
    await sleep(150)
    tag = await paneSlotTag(win)
  }
  return tag
}

/** Home, from the page menu of the page on screen. */
async function goHome(win) {
  await win.click('[aria-label="Page menu"]:visible')
  await win.click('[role="menuitem"]:has-text("Home")')
}

export async function run(t) {
  mkdirSync(ROOT, { recursive: true })
  seedWorkspaces(DIR, { workspaces: [WS], activeWorkspaceId: WS.id, fresh: true })
  seedTrustedRoots(DIR, [ROOT])
  const { server, port } = await serve()
  const HOME = `http://127.0.0.1:${port}`

  const { app, win } = await launchApp(DIR, {
    server: 'in-process',
    // Synthetic devices avoid hardware/TCC without bypassing permission handlers.
    args: ['--use-fake-device-for-media-stream']
  })
  try {
    // Count what leaves for the system browser instead of letting it open.
    await app.evaluate(({ shell }) => {
      globalThis.__e2eExternal = []
      shell.openExternal = async (url) => {
        globalThis.__e2eExternal.push(url)
      }
    })
    const external = () => app.evaluate(() => globalThis.__e2eExternal)

    const opened = await callMcp(app, 'openSession', { mode: 'terminal', cwd: ROOT, name: 'nav' })
    const sessionId = opened?.sessionId
    t.check('a session opens to carry the view', typeof sessionId === 'string', opened)
    await sleep(2500)

    // Attaching shows the page beside the tab's terminal (PRDCT-6508).
    await callMcp(app, 'setSessionView', { sessionId, url: HOME, title: 'Nav' })
    let h = await untilAt(win, `${port}/`)
    t.equal(
      'the view is a web view, painted beside the terminal',
      await untilSlotWebview(win),
      'WEBVIEW'
    )
    t.equal('CONTROL: at home the header names the declared title', h.title, 'Nav')
    t.equal('CONTROL: at home the url is the home url', h.url, `${HOME}/`)
    t.check(
      'CONTROL: at home nothing is enabled — no back, no forward, no home',
      h.back === false && h.forward === false && h.home === false,
      h
    )

    // Follow a link: the trail starts, the header follows the guest.
    await clickInGuest(win, 'to-second')
    h = await untilAt(win, '/second', 'Second page')
    t.equal('following a link shows the new url in the header', h.url, `${HOME}/second`)
    t.equal("and the guest's own title, not the declared one", h.title, 'Second page')
    t.check(
      'back and home light up, forward stays off',
      h.back === true && h.home === true && h.forward === false,
      h
    )
    let g = await guest(win)
    t.equal('the guest agrees it is on the second page', g?.url, `${HOME}/second`)

    // Back returns; forward goes again.
    await win.click('[data-testid="view-nav-back"]:visible')
    h = await untilAt(win, `${port}/`, 'Nav')
    t.equal('back returns to home', h.url, `${HOME}/`)
    t.check(
      'at home again: back off, forward on, home off',
      h.back === false && h.forward === true && h.home === false,
      h
    )
    t.equal('and the title is the declared one again', h.title, 'Nav')
    await win.click('[data-testid="view-nav-forward"]:visible')
    h = await untilAt(win, '/second')
    t.equal('forward goes to the second page again', h.url, `${HOME}/second`)

    // Two deep, home comes back in one click.
    await clickInGuest(win, 'to-third')
    h = await untilAt(win, '/third')
    t.equal('a second link goes deeper', h.url, `${HOME}/third`)
    await goHome(win)
    h = await untilAt(win, `${port}/`)
    t.equal('home returns from two deep in one click', h.url, `${HOME}/`)
    g = await guest(win)
    t.equal('and the guest is on the home page', g?.title, 'Home page')

    // The policy's boundaries, from the second page.
    await clickInGuest(win, 'to-second')
    h = await untilAt(win, '/second')
    const beforeWeb = await external()
    await clickInGuest(win, 'to-web')
    await sleep(1500)
    const afterWeb = await external()
    t.equal(
      'a link to the wider web opens in the system browser',
      afterWeb.length - beforeWeb.length,
      1
    )
    t.equal('with that url', afterWeb[afterWeb.length - 1], 'https://example.com/')
    g = await guest(win)
    t.equal('and the pane stays where it was', g?.url, `${HOME}/second`)
    h = await header(win)
    t.equal('so does the header', h.url, `${HOME}/second`)

    await clickInGuest(win, 'to-file')
    await sleep(1500)
    t.equal('a file: link opens nothing', (await external()).length, afterWeb.length)
    g = await guest(win)
    t.equal('and moves nothing', g?.url, `${HOME}/second`)

    // The guest is confined: no node, no bridge — a page in a view has no
    // more power than it would in a browser tab.
    const powers = await runInGuest(
      win,
      '({ require: typeof require, process: typeof process, module: typeof module, bridge: typeof window.electronAPI, node: typeof globalThis.__dirname })',
      false
    )
    t.check(
      'the guest has no node and no bridge',
      Object.values(powers).every((v) => v === 'undefined'),
      powers
    )

    // A loopback main frame may use audio alone. Other permissions remain
    // denied. Ask for streams too, so the request and check handlers must
    // agree, and stop every synthetic track even if a refusal regresses.
    const perms = await runInGuest(
      win,
      `(async () => {
        const q = {}
        for (const name of ['microphone', 'camera', 'geolocation', 'notifications']) {
          try { q[name] = (await navigator.permissions.query({ name })).state }
          catch (e) { q[name] = 'ERR ' + e.name }
        }
        const attempt = async (constraints) => {
          try {
            const stream = await navigator.mediaDevices.getUserMedia(constraints)
            const tracks = stream.getTracks()
            const kinds = tracks.map((track) => track.kind)
            tracks.forEach((track) => track.stop())
            return { kinds, stopped: tracks.every((track) => track.readyState === 'ended') }
          } catch (e) { return { error: e.name } }
        }
        q.audio = await attempt({ audio: true })
        q.video = await attempt({ video: true })
        q.mixed = await attempt({ audio: true, video: true })
        return q
      })()`
    )
    t.check(
      'the local guest is granted microphone permission',
      perms.microphone === 'granted',
      perms
    )
    t.check(
      'the local guest receives audio alone and releases its tracks',
      perms.audio.kinds?.length === 1 &&
        perms.audio.kinds[0] === 'audio' &&
        perms.audio.stopped === true,
      perms.audio
    )
    t.check(
      'the local guest is denied camera, geolocation and notifications',
      ['camera', 'geolocation', 'notifications'].every((name) => perms[name] === 'denied'),
      perms
    )
    t.equal('the local guest cannot open a camera stream', perms.video.error, 'NotAllowedError')
    t.equal('the local guest cannot open mixed audio/video', perms.mixed.error, 'NotAllowedError')

    // A file: src never attaches: the tag is created, the guest is not.
    const fileAttach = await win.evaluate(async () => {
      const wv = document.createElement('webview')
      wv.setAttribute('src', 'file:///etc/hosts')
      wv.style.cssText = 'width:200px;height:100px'
      let attached = false
      wv.addEventListener('dom-ready', () => (attached = true))
      document.body.appendChild(wv)
      await new Promise((r) => setTimeout(r, 2000))
      let id = null
      try {
        id = wv.getWebContentsId()
      } catch {
        id = 'no guest'
      }
      wv.remove()
      return { attached, id }
    })
    t.check(
      'a file: src never attaches a guest',
      fileAttach.attached === false && fileAttach.id === 'no guest',
      fileAttach
    )

    // A popup from the page goes to the browser and moves nothing.
    const beforePopup = (await external()).length
    await runInGuest(win, "window.open('https://example.com/popup')")
    await sleep(1200)
    const afterPopup = await external()
    t.equal('a popup opens in the system browser', afterPopup.length - beforePopup, 1)
    t.equal('with its url', afterPopup[afterPopup.length - 1], 'https://example.com/popup')
    t.equal('and the pane stays where it was', (await guest(win))?.url, `${HOME}/second`)

    // The exos pages open their tasks with target="_blank": same path, same rule.
    await clickInGuest(win, 'to-blank')
    await sleep(1200)
    const afterBlank = await external()
    t.equal(
      'a target=_blank link opens in the system browser',
      afterBlank.length - afterPopup.length,
      1
    )
    t.equal(
      'with its url',
      afterBlank[afterBlank.length - 1],
      'https://linear.app/antasphere/issue/PRDCT-1'
    )
    t.equal('and moves nothing', (await guest(win))?.url, `${HOME}/second`)

    // A redirect belongs to the navigation that started it (PRDCT-6510): a link
    // of the page's own site that answers a 302 to another site lands in the
    // pane, as a sign-in passing through another site does, and nothing goes
    // to the system browser. A link straight to another site still does (the
    // `to-web` check above). A local redirect is followed as before.
    await runInGuest(win, "location.assign('/redirects')")
    h = await untilAt(win, '/redirects', 'Redirects page')
    const beforeRedirect = (await external()).length
    await clickInGuest(win, 'to-redirect-out')
    // The target may not answer on a machine with no network: the pane lands
    // on it all the same, an error page at that address.
    h = await untilAt(win, '/landed', null, 8000)
    t.equal(
      'a 302 to another site is followed in the pane',
      (await guest(win))?.url,
      'https://example.com/landed'
    )
    t.equal('and the bar says where the pane landed', h.url, 'https://example.com/landed')
    const afterRedirect = await external()
    t.equal('and nothing goes to the system browser', afterRedirect.length - beforeRedirect, 0)
    await win.click('[data-testid="view-nav-back"]:visible')
    h = await untilAt(win, '/redirects', 'Redirects page')
    await clickInGuest(win, 'to-redirect-local')
    h = await untilAt(win, '/third', 'Third page')
    t.equal('a 302 to a local page is followed', h.url, `${HOME}/third`)
    t.equal(
      'and nothing more left for the browser',
      (await external()).length,
      afterRedirect.length
    )

    // Back to the second page for the reload check.
    await runInGuest(win, "location.assign('/second')")
    h = await untilAt(win, '/second', 'Second page')

    // Reload keeps the trail: still on the second page, back still possible.
    await win.click('[data-testid="view-reload"]:visible')
    await sleep(1500)
    h = await header(win)
    t.equal('reload reloads the page the reader is on, not home', h.url, `${HOME}/second`)
    t.check('and the trail survives it', h.back === true, h)

    // Leaving for another tab and coming back keeps the page: the page of a
    // tab shown alone stays mounted, hidden, while another tab shows.
    const other = await callMcp(app, 'openSession', { mode: 'terminal', cwd: ROOT, name: 'other' })
    await sleep(1500)
    await win.click(`[data-sidebar-item-id="${other?.sessionId}"]`)
    await sleep(800)
    t.check(
      "another tab on screen hides the first tab's page",
      (await paneSlotTag(win)) !== 'WEBVIEW',
      await paneSlotTag(win)
    )
    await win.click(`[data-sidebar-item-id="${sessionId}"]`)
    await sleep(800)
    h = await header(win)
    t.equal('leaving for another tab and coming back keeps the page', h.url, `${HOME}/second`)

    // ---- A page served from disk gets the same trail, scoped to its folder.
    const FOLDER = `${ROOT}/pages`
    mkdirSync(FOLDER, { recursive: true })
    const filePage = (title, links) =>
      `<html><head><title>${title}</title></head><body>${links
        .map(([href, id]) => `<a id="${id}" href="${href}">${id}</a>`)
        .join('')}</body></html>`
    writeFileSync(
      `${FOLDER}/dash.html`,
      filePage('Dash page', [
        ['two.html', 'to-two'],
        ['../outside.html', 'to-outside'],
        [`${HOME}/second`, 'to-local-http'],
        ['https://example.com/', 'to-web-from-file']
      ])
    )
    writeFileSync(`${FOLDER}/two.html`, filePage('Two page', [['dash.html', 'to-dash']]))
    writeFileSync(`${ROOT}/outside.html`, filePage('Outside page', []))
    // What a page must NOT reach: a file outside its folder, through a symlink
    // planted beside it, and another page's folder, through a guessed token.
    writeFileSync(`${ROOT}/outside-secret.txt`, 'OUTSIDE-ROOT-SECRET')
    if (!existsSync(`${FOLDER}/link.txt`))
      symlinkSync(`${ROOT}/outside-secret.txt`, `${FOLDER}/link.txt`)

    const openedFile = await callMcp(app, 'openSession', {
      mode: 'terminal',
      cwd: ROOT,
      name: 'pages'
    })
    const fileSessionId = openedFile?.sessionId
    t.check(
      'a second session opens to carry a file view',
      typeof fileSessionId === 'string',
      openedFile
    )
    await sleep(1500)
    await callMcp(app, 'setSessionView', {
      sessionId: fileSessionId,
      url: `${FOLDER}/dash.html`,
      title: 'Dash'
    })
    await sleep(800)
    // The row's page icon selects the tab and shows its page.
    await win.click(`[data-sidebar-item-id="${fileSessionId}"] .sidebar-tab-view[data-view]`)
    h = await untilAt(win, '/pages/dash.html', 'Dash')
    t.equal(
      'a file view is a web view too, painted beside the terminal',
      await untilSlotWebview(win),
      'WEBVIEW'
    )
    t.check("at home the address line is the file's path", h.url.endsWith('/pages/dash.html'), h)
    t.check(
      'and nothing is enabled',
      h.back === false && h.forward === false && h.home === false,
      h
    )
    let fg = await guestBySrc(win, '/dash.html', 'document.title')
    t.check(
      'the guest is served through clave-preview',
      /^clave-preview:\/\//.test(fg?.url ?? ''),
      fg
    )
    t.equal('and shows the page', fg?.out, 'Dash page')

    // A sibling in the same folder: in the pane, shown as a path.
    await clickInGuest(win, 'to-two')
    h = await untilAt(win, '/pages/two.html', 'Two page')
    t.check(
      'a link to a sibling file stays in the pane and reads as a path',
      h.url.endsWith('/pages/two.html'),
      h
    )
    t.check('with back and home enabled', h.back === true && h.home === true, h)
    await win.click('[data-testid="view-nav-back"]:visible')
    h = await untilAt(win, '/pages/dash.html', 'Dash')
    t.check('back returns to the file', h.url.endsWith('/pages/dash.html') && h.home === false, h)

    // Outside the folder: the protocol answers, the page does not reach it.
    await clickInGuest(win, 'to-outside')
    await sleep(1500)
    // The guest has navigated (its src follows it), so ask the visible one.
    const refusal = await runInGuest(win, 'document.body.innerText', false)
    t.check(
      "a link outside the folder gets the protocol's refusal, not the file",
      /Not found|Outside preview root/.test(refusal ?? ''),
      refusal
    )
    h = await header(win)
    t.check('and back is there to leave it', h.back === true, h)
    await goHome(win)
    h = await untilAt(win, '/pages/dash.html', 'Dash')
    t.check('home returns to the file', h.url.endsWith('/pages/dash.html'), h)

    // From a file page, the web rules are unchanged.
    await clickInGuest(win, 'to-local-http')
    h = await untilAt(win, '/second', 'Second page')
    t.equal('a link to a local server stays in the pane', h.url, `${HOME}/second`)
    await goHome(win)
    h = await untilAt(win, '/pages/dash.html', 'Dash')
    const beforeFileWeb = (await external()).length
    await clickInGuest(win, 'to-web-from-file')
    await sleep(1500)
    t.equal(
      'a link to the wider web opens in the system browser',
      (await external()).length - beforeFileWeb,
      1
    )
    fg = await guestBySrc(win, '/dash.html', 'document.title')
    t.equal('and the file page stays', fg?.out, 'Dash page')

    // The folder is the page's whole world: a symlink out of it is refused by
    // the protocol, a guessed token reaches nothing.
    const reach = await runInGuest(
      win,
      `(async () => { const r = {}; for (const [k, u] of [['link', 'link.txt'], ['token', 'clave-preview://deadbeefdeadbeefdeadbeef/dash.html']]) { try { const x = await fetch(u); r[k] = x.status + '|' + (await x.text()).slice(0, 24) } catch (e) { r[k] = 'BLOCKED' } } return r })()`,
      false
    )
    t.check(
      'a symlink out of the folder is refused by the protocol',
      /^403\|/.test(reach?.link ?? ''),
      reach
    )
    t.check(
      'a guessed token reaches nothing',
      reach?.token !== undefined && !/^200/.test(reach.token),
      reach
    )

    // The file view follows its file: an agent rewriting the report reloads it
    // where the reader is.
    writeFileSync(`${FOLDER}/dash.html`, filePage('Dash page v2', [['two.html', 'to-two']]))
    const t1 = Date.now()
    let dashTitle = await runInGuest(win, 'document.title', false)
    while (dashTitle !== 'Dash page v2' && Date.now() - t1 < 8000) {
      await sleep(250)
      dashTitle = await runInGuest(win, 'document.title', false)
    }
    t.equal('a change on disk reloads the file view by itself', dashTitle, 'Dash page v2')

    // ---- A page on another host whose FIRST answer is a redirect (PRDCT-6510).
    // The pane read its home off a history a first load does not have, so the
    // hop was judged a link to another site: the address went to the system
    // browser and the pane stayed on « Loading the page… » for ever. Played on
    // an address of this machine that is not loopback, where a local page's
    // grant does not hide it; a machine with none says so and skips.
    const lan = Object.values(os.networkInterfaces())
      .flat()
      .find((a) => a && a.family === 'IPv4' && !a.internal)?.address
    if (!lan) t.check('a first-load redirect: no address beside loopback here, not played', true)
    else {
      // A second site (another port of the same address), where the first
      // one's `/out/` sends its visitor: a home that answers with a redirect
      // to ANOTHER site, as http to https or a short address does.
      let FAR = ''
      let outs = 0
      const link = (href, id) => `<a id="${id}" href="${href}">${id}</a>`
      const near = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html' })
        if (req.url.startsWith('/more'))
          return res.end(
            `<html><head><title>More page</title></head><body>${link(`http://${lan}:9/else`, 'to-third-site')}${link(`${FAR}/home`, 'to-far-home')}</body></html>`
          )
        res.end(
          `<html><head><title>Near page</title></head><body>${link('/more', 'to-more')}</body></html>`
        )
      })
      await new Promise((resolve) => near.listen(0, lan, resolve))
      const NEAR = `http://${lan}:${near.address().port}`
      const far = http.createServer((req, res) => {
        if (req.url.startsWith('/in/')) {
          res.writeHead(302, { Location: '/pass?to=%2Fhome' })
          return res.end()
        }
        if (req.url.startsWith('/out/')) {
          // The second visit lands elsewhere: a home's redirect may change
          // (signed out, then signed in), and Home greys where THIS load landed.
          outs += 1
          res.writeHead(302, { Location: outs > 1 ? `${NEAR}/landed?again=1` : `${NEAR}/landed` })
          return res.end()
        }
        if (req.url.startsWith('/pass')) {
          res.writeHead(302, { Location: '/home' })
          return res.end()
        }
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end('<html><head><title>Landed page</title></head><body>landed</body></html>')
      })
      await new Promise((resolve) => far.listen(0, lan, resolve))
      try {
        FAR = `http://${lan}:${far.address().port}`
        const openedFar = await callMcp(app, 'openSession', {
          mode: 'terminal',
          cwd: ROOT,
          name: 'far'
        })
        await sleep(1500)
        const beforeFar = (await external()).length
        await callMcp(app, 'setSessionView', {
          sessionId: openedFar?.sessionId,
          url: `${FAR}/in/token`,
          title: 'Far'
        })
        await sleep(800)
        await win.click(
          `[data-sidebar-item-id="${openedFar?.sessionId}"] .sidebar-tab-view[data-view]`
        )
        h = await untilAt(win, '/home', 'Landed page', 10000)
        t.equal(
          'a redirect on a page’s first load is followed in the pane',
          (await guest(win))?.url,
          `${FAR}/home`
        )
        t.equal('and the bar says where it landed', h.url, `${FAR}/home`)
        t.equal('and nothing goes to the system browser', (await external()).length - beforeFar, 0)
        const veil = await win.evaluate(() =>
          [...document.querySelectorAll('[data-testid="web-page-panel"]')]
            .filter((el) => !el.closest('[aria-hidden="true"]'))
            .some((el) => /Loading the page/.test(el.textContent ?? ''))
        )
        t.equal('and the loading notice has left the pane', veil, false)

        // The home answers with a redirect to another site. The pane is at
        // home where it landed; that site's own pages stay, the way back to
        // the declared site stays, any other site is the system browser's.
        // (Before, the pane was "away from home" for ever: every link stayed
        // in it, to any site, and Home never greyed.)
        await callMcp(app, 'setSessionView', {
          sessionId: openedFar?.sessionId,
          url: `${FAR}/out/token`,
          title: 'Far two'
        })
        h = await untilAt(win, '/landed', 'Far two', 10000)
        t.equal(
          'a home that redirects to another site lands there, in the pane',
          (await guest(win))?.url,
          `${NEAR}/landed`
        )
        t.equal('where it landed is home: Home is greyed', h.home, false)
        t.equal('and nothing went to the system browser', (await external()).length - beforeFar, 0)
        await clickInGuest(win, 'to-more')
        h = await untilAt(win, '/more', 'More page')
        t.equal('a link within the site it landed on stays in the pane', h.url, `${NEAR}/more`)
        t.equal('and Home is enabled away from the landing', h.home, true)
        await clickInGuest(win, 'to-third-site')
        await sleep(1500)
        const afterThird = await external()
        t.equal(
          'from there, a link to yet another site opens the system browser',
          afterThird.length - beforeFar,
          1
        )
        t.equal('with its address', afterThird[afterThird.length - 1], `http://${lan}:9/else`)
        t.equal('and the pane stays where it was', (await guest(win))?.url, `${NEAR}/more`)
        await clickInGuest(win, 'to-far-home')
        h = await untilAt(win, '/home', 'Landed page')
        t.equal('a link back to the declared site stays in the pane', h.url, `${FAR}/home`)
        t.equal('and opens nothing more', (await external()).length, afterThird.length)
        await goHome(win)
        h = await untilAt(win, '/landed?again=1', 'Far two', 10000)
        t.equal(
          'Home loads the declared address again, and lands where it leads this time',
          h.url,
          `${NEAR}/landed?again=1`
        )
        t.equal('greyed again where this load landed', h.home, false)
      } finally {
        far.close()
        near.close()
      }
    }

    // ---- An .html FILE TAB is the same guest: it follows the file, and reloads.
    const TAB = `${ROOT}/tab.html`
    const tabPage = (v) =>
      `<html><head><title>Tab</title></head><body><p id="v">version ${v}</p></body></html>`
    writeFileSync(TAB, tabPage('one'))
    const openedTab = await callMcp(app, 'openFile', { path: TAB, view: 'rendered' })
    t.check('an .html file tab opens', !!openedTab && !openedTab.error, openedTab)
    await sleep(3000)
    let tg = await guestBySrc(win, '/tab.html', 'document.getElementById("v").textContent')
    t.equal('the file tab renders the page in a web view', tg?.out, 'version one')

    // The file changes on disk (an editor, an agent): the page follows.
    writeFileSync(TAB, tabPage('two'))
    const t0 = Date.now()
    while ((tg?.out ?? '') !== 'version two' && Date.now() - t0 < 8000) {
      await sleep(250)
      tg = await guestBySrc(win, '/tab.html', 'document.getElementById("v").textContent')
    }
    t.equal('a change on disk reloads the file tab by itself', tg?.out, 'version two')

    // The Reload button reloads the page in place.
    await win.evaluate(() => {
      const wv = [...document.querySelectorAll('webview')].find((w) =>
        (w.getAttribute('src') || '').endsWith('/tab.html')
      )
      wv.__e2eLoads = 0
      wv.addEventListener('did-finish-load', () => (wv.__e2eLoads += 1))
    })
    const reloadBtn = await win.$('[data-testid="file-tab-reload"]')
    t.check('the file tab has a Reload button', !!reloadBtn)
    await reloadBtn?.click()
    await sleep(1500)
    const loads = await win.evaluate(
      () =>
        [...document.querySelectorAll('webview')].find((w) =>
          (w.getAttribute('src') || '').endsWith('/tab.html')
        )?.__e2eLoads
    )
    t.equal('and it reloads the page', loads, 1)
  } finally {
    await app.close()
    server.close()
  }
}
