// End-to-end verification of Antigravity / Gemini chat support in Clave:
// 1. Native ACP elicitation/create questions (single-select and multi-question
//    with comma-containing multi-select labels + write-in + free-form) render
//    inline via InputPrompt ("Antigravity asks") and round-trip option const IDs.
// 2. Dynamic image capability (`images: true`) allows dropping/sending images
//    directly as ACP `image` content blocks without file-reference downgrade.
// 3. Inbound ACP images, local/file:// markdown images, raw HTML (<details>,
//    <br>, <img>), XSS stripping (<script>, onerror), fenced ```html Preview
//    sandboxed iframe (under real Electron CSP), and tool-output images all
//    render cleanly in the real Electron app.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import {
  REPO,
  launchApp,
  seedWorkspaces,
  seedTrustedRoots,
  callMcp,
  until,
  userDataDir,
  fixturePath
} from './harness.mjs'

const DIR = userDataDir('chat-antigravity-questions-media')
const ROOT = fixturePath('chat-antigravity-questions-media-root')
const STATE = path.join(ROOT, 'acp-state')
const FRAMES = path.join(STATE, 'frames.jsonl')
const MEDIA_PNG = path.join(ROOT, 'stand-in-shot.png')
const AGENT = path.join(REPO, 'tests/e2e/fixtures/acp-agent.mjs')
const WS = {
  id: 'antigravity-media-ws',
  name: 'Antigravity',
  rootDir: ROOT,
  profileFile: null,
  createdAt: 1
}

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`

/** Build a valid RGB PNG of `size x size` pixels (visible swatch for screenshots). */
function makePng(size = 64, rgb = [59, 130, 246]) {
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crcTable[n] = c >>> 0
  }
  const crc32 = (buf) => {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const tag = Buffer.from(type, 'ascii')
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0)
    return Buffer.concat([len, tag, data, crcBuf])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // color type: RGB
  const rowLen = 1 + size * 3
  const raw = Buffer.alloc(rowLen * size)
  for (let y = 0; y < size; y++) {
    const offset = y * rowLen
    raw[offset] = 0
    for (let x = 0; x < size; x++) {
      const px = offset + 1 + x * 3
      const border = x < 4 || y < 4 || x >= size - 4 || y >= size - 4
      raw[px] = border ? 30 : rgb[0]
      raw[px + 1] = border ? 64 : rgb[1]
      raw[px + 2] = border ? 175 : rgb[2]
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

function writeFixtures() {
  rmSync(DIR, { recursive: true, force: true })
  rmSync(ROOT, { recursive: true, force: true })
  mkdirSync(`${ROOT}/bin`, { recursive: true })
  seedWorkspaces(DIR, { workspaces: [WS], activeWorkspaceId: WS.id, fresh: true })
  seedTrustedRoots(DIR, [ROOT])
  writeFileSync(MEDIA_PNG, makePng(64, [59, 130, 246]))
  writeFileSync(
    `${ROOT}/bin/bash`,
    '#!/bin/sh\nif [ "$1" = "-lic" ]; then env -0; else shift; exec /bin/bash --noprofile --norc "$@"; fi\n',
    { mode: 0o755 }
  )
  writeFileSync(
    `${ROOT}/bin/agy`,
    `#!/bin/sh
if [ "$1" = "acp" ]; then
  ACP_STAND_IN_AGY=1
  ACP_STAND_IN_STATE=${quote(STATE)}
  ACP_STAND_IN_MEDIA_PATH=${quote(MEDIA_PNG)}
  export ACP_STAND_IN_AGY ACP_STAND_IN_STATE ACP_STAND_IN_MEDIA_PATH
  exec ${quote(process.execPath)} ${quote(AGENT)} acp
fi
if [ "$1" = "--version" ]; then
  echo "1.5.32"
  exit 0
fi
echo "stub agy"
exec sleep 600
`,
    { mode: 0o755 }
  )
}

const frames = () =>
  existsSync(FRAMES)
    ? readFileSync(FRAMES, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []

async function dragFiles(win, selector, type, files) {
  await win.evaluate(
    ({ selector, type, files }) => {
      const dt = new DataTransfer()
      for (const [name, base64] of Object.entries(files)) {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
        dt.items.add(new File([bytes], name, { type: 'image/png' }))
      }
      document
        .querySelector(selector)
        .dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
    },
    { selector, type, files }
  )
}

async function maybeScreenshot(win, name) {
  const dir = process.env.CLAVE_E2E_SCREENSHOT_DIR?.trim()
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  await win.screenshot({ path: path.join(dir, name) })
}

async function scrollToEnd(view) {
  const scroller = view.locator('.chat-scroll')
  // Step twice so virtua measures any newly mounted bottom rows and settles at the end.
  for (let i = 0; i < 3; i++) {
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    await view.page().waitForTimeout(80)
  }
}

export async function run(t) {
  writeFixtures()
  const env = {
    SHELL: `${ROOT}/bin/bash`,
    PATH: `${ROOT}/bin:${process.env.PATH}`
  }
  let app = null
  const errors = []
  const cspErrors = []
  try {
    const launched = await launchApp(DIR, {
      server: 'in-process',
      args: ['--test-no-machine-usage'],
      env
    })
    app = launched.app
    const win = launched.win
    win.on('pageerror', (e) => errors.push(e.message))
    win.on('console', (msg) => {
      const text = msg.text()
      if (/Content Security Policy|Refused to frame|Refused to load/i.test(text)) {
        cspErrors.push(text)
      }
    })
    await win.evaluate(() => window.electronAPI.preferencesSet('tmuxMode', false))
    await until(async () => {
      try {
        return await callMcp(app, 'list', {})
      } catch {
        return false
      }
    })

    const pane = (id) => win.locator(`.chat-host[data-session-id="${id}"]`)
    const chat = (id) => pane(id).locator('[data-testid="chat-view"]').first()
    const say = (id, text) =>
      win.evaluate(
        async ({ id, text }) =>
          window.electronAPI.sessionsWrite(id, { type: 'user_message', text }),
        { id, text }
      )

    // ── 1. Open an Antigravity chat session ──
    const opened = await callMcp(app, 'openSession', {
      cwd: ROOT,
      mode: 'antigravity',
      chat: true,
      name: 'Antigravity QA'
    })
    const id = opened.sessionId
    assert.ok(id, `antigravity chat opened: ${JSON.stringify(opened)}`)
    await callMcp(app, 'focus', { sessionId: id })
    await chat(id).waitFor({ timeout: 20_000 })
    const kernel = (await win.evaluate(() => window.electronAPI.sessionsList())).find(
      (s) => s.id === id
    )
    assert.equal(kernel?.adapterId, 'antigravity-chat', JSON.stringify(kernel))
    assert.equal(kernel?.transport, 'events', JSON.stringify(kernel))
    assert.equal(kernel?.provider, 'antigravity', JSON.stringify(kernel))
    t.check('Antigravity chat opens on antigravity-chat adapter', true)

    // Verify initialize advertised elicitation.form to agy acp.
    const initFrame = await until(() => frames().find((f) => f.frame?.method === 'initialize'))
    assert.ok(
      initFrame?.frame?.params?.clientCapabilities?.elicitation?.form,
      `initialize advertises elicitation.form: ${JSON.stringify(initFrame?.frame?.params)}`
    )
    t.check('ACP initialize advertises clientCapabilities.elicitation.form', true)

    // ── 2. Antigravity single-select question via elicitation/create ──
    const view = chat(id)
    const card = view.locator('.chat-column .chat-prompt[data-inline="true"][data-kind="question"]')
    await say(id, 'ask question')
    await card.waitFor({ timeout: 15_000 })
    assert.match(await card.locator('.chat-prompt-eyebrow').innerText(), /Antigravity asks/i)
    assert.match(await card.innerText(), /Which language\?/)
    assert.equal(
      await view.locator('.chat-composer-wrap .chat-prompt').count(),
      0,
      'question stays inline, never docked'
    )
    await card.getByRole('radio', { name: /Rust/ }).waitFor()
    await win.waitForTimeout(350)
    await maybeScreenshot(win, '01-antigravity-question.png')
    await card.getByRole('radio', { name: /Rust/ }).click()
    await card.getByRole('button', { name: 'Send', exact: true }).click()
    await view
      .getByText('question: {"action":"accept","content":{"q1":"opt_rs"}}')
      .waitFor({ timeout: 15_000 })
    t.check('single-select ACP elicitation renders inline and submits option const id', true)

    // ── 3. Antigravity multi-question with comma multi-select + write-in + free-form ──
    await say(id, 'ask multi question')
    await card.waitFor({ timeout: 15_000 })
    assert.match(await card.locator('.chat-prompt-eyebrow').innerText(), /Antigravity asks/i)
    await card.getByRole('radio', { name: /TypeScript/ }).click()
    // Single-select in multi-step advances or keeps Next available.
    const nextBtn = card.getByRole('button', { name: 'Next', exact: true })
    if ((await card.getByRole('checkbox', { name: /Lint, format/ }).count()) === 0) {
      await nextBtn.click()
    }
    await card.getByRole('checkbox', { name: /Lint, format/ }).waitFor({ timeout: 10_000 })
    await card.getByRole('checkbox', { name: /Lint, format/ }).click()
    await card.getByRole('checkbox', { name: /Unit tests/ }).click()
    await card
      .locator('.chat-ask-field:not([data-folded="true"]) textarea.chat-field--answer')
      .fill('custom check')
    await nextBtn.click()
    const notesField = card.locator('.chat-ask-field:not([data-folded="true"]) textarea')
    await notesField.waitFor({ timeout: 10_000 })
    await notesField.fill('v1.0 ship')
    await card.getByRole('button', { name: 'Send', exact: true }).click()
    const multiReply = await until(async () => {
      const texts = await view.locator('.chat-prose').allInnerTexts()
      return texts.find((text) => text.includes('questions: ')) ?? null
    }, 15_000)
    assert.ok(multiReply, 'multi-question reply rendered')
    const parsedMulti = JSON.parse(multiReply.slice(multiReply.indexOf('{')).trim())
    assert.equal(parsedMulti.action, 'accept', JSON.stringify(parsedMulti))
    assert.equal(parsedMulti.content?.q1, 'opt_ts', JSON.stringify(parsedMulti))
    assert.deepEqual(parsedMulti.content?.q2, ['chk_lint', 'chk_unit'], JSON.stringify(parsedMulti))
    assert.equal(parsedMulti.content?.q2_other, 'custom check', JSON.stringify(parsedMulti))
    assert.equal(parsedMulti.content?.q3_other, 'v1.0 ship', JSON.stringify(parsedMulti))
    t.check(
      'multi-question ACP elicitation submits option consts, comma labels, write-in, and free-form',
      true
    )

    // ── 4. Outbound image capability & direct ACP image block delivery ──
    const caps = await win.evaluate((sid) => window.electronAPI.sessionsCapabilities(sid), id)
    assert.deepEqual(
      caps,
      { images: true },
      `antigravity-chat capabilities: ${JSON.stringify(caps)}`
    )
    const uploadPng = makePng(32, [34, 197, 94]).toString('base64')
    const paneSel = `.chat-host[data-session-id="${id}"] [data-testid="chat-view"]`
    await dragFiles(win, paneSel, 'dragenter', { 'shot-upload.png': uploadPng })
    await dragFiles(win, paneSel, 'drop', { 'shot-upload.png': uploadPng })
    const chip = view
      .locator('.chat-composer .chat-attachment')
      .filter({ hasText: 'shot-upload.png' })
      .filter({ hasText: /Image #1/i })
    await chip.waitFor({ timeout: 15_000 })
    assert.equal(
      await view.locator('.chat-composer .chat-attachment[data-issue="true"]').count(),
      0,
      'attached image has no unsupported-image error or forced file-reference downgrade'
    )
    const sendBtn = view.getByRole('button', { name: 'Send message', exact: true })
    assert.equal(await sendBtn.isDisabled(), false, 'Send message enabled for image attachment')
    await sendBtn.click()
    const imagePrompt = await until(() =>
      frames().find(
        (f) =>
          f.frame?.method === 'session/prompt' &&
          Array.isArray(f.frame?.params?.prompt) &&
          f.frame.params.prompt.some(
            (b) =>
              b?.type === 'image' &&
              b?.mimeType === 'image/png' &&
              typeof b?.data === 'string' &&
              b.data.length > 0
          )
      )
    )
    assert.ok(imagePrompt, 'stand-in received ACP image content block in session/prompt')
    t.check('antigravity-chat accepts attached images and sends ACP image blocks', true)

    // ── 5. Inbound media, inline HTML, XSS stripping, fenced HTML Preview, tool image ──
    await say(id, 'send media')
    await view
      .locator('.chat-html-block iframe.chat-html-frame')
      .first()
      .waitFor({ timeout: 15_000 })

    // Verify all markdown / ACP / local / file:// images loaded with non-zero dimensions.
    const loadedImgs = await until(async () => {
      const stats = await view.locator('.chat-prose img').evaluateAll((els) =>
        els.map((el) => ({
          alt: el.getAttribute('alt') ?? '',
          src: el.getAttribute('src') ?? '',
          complete: el.complete,
          naturalWidth: el.naturalWidth,
          naturalHeight: el.naturalHeight
        }))
      )
      return stats.length >= 3 && stats.every((img) => img.complete && img.naturalWidth > 0)
        ? stats
        : null
    }, 15_000)
    assert.ok(loadedImgs, 'all inbound ACP, file://, and local markdown images loaded')
    t.check(
      'inbound ACP image, file:// resource_link, and local markdown images load with naturalWidth > 0',
      true
    )

    // Interactive <details>/<summary> + <br> rendered as real DOM, not escaped raw tags.
    const details = view.locator('.chat-prose details').first()
    await details.waitFor()
    const summary = details.locator('summary')
    assert.equal(await summary.innerText(), 'Details')
    await summary.click()
    assert.equal(await details.getAttribute('open'), '', 'clicking <summary> opens <details>')
    assert.ok((await details.locator('br').count()) >= 1, '<br> rendered inside <details>')
    assert.match(await details.innerText(), /Body[\s\S]*Line 2/)
    t.check('inline raw HTML <details>/<summary>/<br> renders interactively', true)

    // Fenced ```html Preview toggle mounts inert sandbox="" iframe rendered under real Electron CSP.
    const htmlBlock = view.locator('.chat-html-block').first()
    const iframe = htmlBlock.locator('iframe.chat-html-frame')
    assert.equal(await iframe.getAttribute('sandbox'), '', 'HTML preview iframe is sandbox=""')
    assert.match((await iframe.getAttribute('srcdoc')) ?? '', /Preview OK/)
    const box = await iframe.boundingBox()
    assert.ok(box && box.width > 100 && box.height > 100, `iframe visible: ${JSON.stringify(box)}`)
    // Toggle Code -> Preview and verify both modes work.
    await htmlBlock.getByRole('tab', { name: 'Code' }).click()
    assert.equal(await htmlBlock.locator('iframe.chat-html-frame').count(), 0)
    assert.match(await htmlBlock.locator('pre code').innerText(), /Preview OK/)
    await htmlBlock.getByRole('tab', { name: 'Preview' }).click()
    await htmlBlock.locator('iframe.chat-html-frame').waitFor()
    t.check('fenced html block renders Preview/Code toggle with inert sandbox="" iframe', true)

    // Frame the images + expanded <details> + fenced HTML Preview iframe for visual verification.
    await details.scrollIntoViewIfNeeded()
    await win.waitForTimeout(200)
    await maybeScreenshot(win, '02-antigravity-media-html.png')

    // Scroll back to bottom so virtua mounts the Capture screenshot tool row below the tall message.
    await scrollToEnd(view)
    const toolSummary = view
      .locator('.chat-tool-run summary', { hasText: 'Capture screenshot' })
      .last()
    await toolSummary.waitFor({ timeout: 15_000 })
    await toolSummary.click()
    await scrollToEnd(view)
    const toolImg = await until(async () => {
      const stats = await view
        .locator('.chat-tool-images img')
        .evaluateAll((els) =>
          els.map((el) => ({ complete: el.complete, naturalWidth: el.naturalWidth }))
        )
      return stats.length >= 1 && stats.every((s) => s.complete && s.naturalWidth > 0)
        ? stats
        : null
    }, 15_000)
    assert.ok(toolImg, 'tool output image loaded in ToolPanel')
    const toolText = await view
      .locator('.chat-tool-panel .chat-tool-section pre')
      .first()
      .innerText()
    assert.match(toolText, /Captured 1x1 preview/)
    assert.ok(!toolText.includes(TINY_PNG_B64), 'tool output text does not dump raw base64')
    t.check('tool output renders image preview without dumping base64 text', true)

    await view.locator('.chat-tool-panel').last().scrollIntoViewIfNeeded()
    await win.waitForTimeout(200)
    await maybeScreenshot(win, '03-antigravity-tool-image.png')

    // Raw HTML <img> + XSS stripping proof in real Electron browser.
    await say(
      id,
      `xss check <img src="data:image/png;base64,${TINY_PNG_B64}" alt="raw-html-img" width="32"><script>window.__claveXss=1</script><img src="data:image/png;base64,${TINY_PNG_B64}" onerror="window.__claveXss=2" alt="safe-raw-img">`
    )
    const xssAudit = await until(async () => {
      await scrollToEnd(view)
      const state = await view.evaluate((el) => {
        const img = el.querySelector('.chat-prose img[alt="raw-html-img"]')
        return {
          found: !!img,
          xssFlag: window.__claveXss ?? null,
          scripts: el.querySelectorAll('.chat-prose script').length,
          onerrors: el.querySelectorAll('.chat-prose [onerror]').length,
          rawImgOk: !!img && img.complete && img.naturalWidth > 0
        }
      })
      return state.found && state.rawImgOk ? state : null
    }, 15_000)
    assert.ok(xssAudit, 'raw HTML <img> mounted and decoded')
    assert.equal(xssAudit.xssFlag, null, `XSS must never run: ${JSON.stringify(xssAudit)}`)
    assert.equal(xssAudit.scripts, 0, 'zero <script> tags in .chat-prose')
    assert.equal(xssAudit.onerrors, 0, 'zero onerror attributes in .chat-prose')
    assert.equal(xssAudit.rawImgOk, true, 'raw HTML <img> loaded cleanly')
    t.check('raw HTML <img> renders while <script> and onerror XSS are stripped', true)

    assert.deepEqual(cspErrors, [], `zero CSP violations: ${JSON.stringify(cspErrors)}`)
    t.check('zero Electron CSP violations (iframe srcDoc and images permitted)', true)
    assert.deepEqual(errors, [], `zero pageerrors: ${JSON.stringify(errors)}`)
    t.check('zero uncaught renderer pageerrors', true)
  } finally {
    if (app) await app.close().catch(() => {})
    rmSync(DIR, { recursive: true, force: true })
    rmSync(ROOT, { recursive: true, force: true })
  }
}
