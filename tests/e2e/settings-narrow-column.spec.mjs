// Settings narrow with the column (both sidebars open, a narrow window): every
// page stays inside its card instead of keeping the width of its widest line and
// running on under the right sidebar, clipped by the card. The view's boxes in
// the card are flex items, whose floor is their content's min-content width
// unless they say `min-width: 0` (AppShell's view wrappers, `.settings-scroller`).
import { mkdirSync } from 'node:fs'
import {
  launchApp,
  seedWorkspaces,
  seedTrustedRoots,
  userDataDir,
  fixturePath
} from './harness.mjs'

const DIR = userDataDir('settings-narrow-column')
const ROOT = fixturePath('settings-narrow-column-root')
const WS = { id: 'narrow-ws', name: 'Narrow', rootDir: ROOT, profileFile: null, createdAt: 1 }
const SECTIONS = [
  'general',
  'agents',
  'helpers',
  'styles',
  'integrations',
  'appearance',
  'audio',
  'keymaps',
  'updates',
  'plugins',
  'usage',
  'activity',
  'accounts',
  'servers',
  'mobile'
]

export async function run(t) {
  mkdirSync(ROOT, { recursive: true })
  seedWorkspaces(DIR, { workspaces: [WS], activeWorkspaceId: WS.id, fresh: true })
  seedTrustedRoots(DIR, [ROOT])
  const { app, win } = await launchApp(DIR)
  try {
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      // The window's own floor (main's `minWidth`): the narrowest the column gets.
      w.setBounds({ ...w.getBounds(), width: 800, height: 800 })
    })
    await win.evaluate(() => {
      const s = window.__claveSessionStoreForTests.getState()
      if (!s.sidebarOpen) s.toggleSidebar?.()
      if (!s.fileTreeOpen) s.toggleFileTree()
    })
    for (const section of SECTIONS) {
      await win.evaluate(
        (sec) => window.__claveSessionStoreForTests.getState().openSettings(sec),
        section
      )
      await win.waitForTimeout(600)
      const m = await win.evaluate(() => {
        const scroller = [...document.querySelectorAll('.settings-scroller')].find(
          (el) => el.offsetParent !== null
        )
        if (!scroller) return null
        const card = scroller.closest('.floating-card').getBoundingClientRect()
        const box = scroller.getBoundingClientRect()
        return {
          card: Math.round(card.width),
          scroller: Math.round(box.width),
          overflowRight: Math.round(box.right - card.right),
          scrollX: scroller.scrollWidth - scroller.clientWidth,
          wide: [...scroller.querySelectorAll('*')]
            .filter((el) => el.getBoundingClientRect().right > box.right - 6 + 1)
            .slice(-3)
            .map(
              (el) =>
                `${el.tagName}.${String(el.className).slice(0, 60)} w=${Math.round(el.getBoundingClientRect().width)}`
            )
        }
      })
      t.check(`${section}: the page is inside its card`, m !== null && m.overflowRight <= 0, m)
      t.check(`${section}: no sideways scroll`, m !== null && m.scrollX <= 0, m)
    }
  } finally {
    await app.close()
  }
}
