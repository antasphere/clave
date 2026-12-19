import { describe, expect, it } from 'vitest'
import { scrollPlainRowIntoView } from '../../../../plugins/chat-view/src/rows-plain'

const rect = (top: number, height: number): DOMRect =>
  ({ top, height, bottom: top + height, left: 0, right: 400, width: 400, x: 0, y: top }) as DOMRect

describe('scrollPlainRowIntoView', () => {
  it('scrolls index 0 with start alignment to scrollTop 0 (including top padding)', () => {
    const scroller = {
      scrollTop: 240,
      clientHeight: 500,
      getBoundingClientRect: () => rect(100, 500)
    }
    scrollPlainRowIntoView(scroller, { getBoundingClientRect: () => rect(140, 40) }, 0, 'start')
    expect(scroller.scrollTop).toBe(0)
  })

  it('centers a target row inside the scroller without calling scrollIntoView', () => {
    const scroller = {
      scrollTop: 100,
      clientHeight: 400,
      getBoundingClientRect: () => rect(50, 400)
    }
    // Row sits 650px below scroller top (so offset in scroller = 100 + 650 = 750), height 60.
    // Centered scrollTop = 750 - (400 - 60) / 2 = 580.
    scrollPlainRowIntoView(scroller, { getBoundingClientRect: () => rect(700, 60) }, 5, 'center')
    expect(scroller.scrollTop).toBe(580)
  })

  it('aligns non-zero rows to start without negative scrollTop', () => {
    const scroller = {
      scrollTop: 20,
      clientHeight: 400,
      getBoundingClientRect: () => rect(100, 400)
    }
    scrollPlainRowIntoView(scroller, { getBoundingClientRect: () => rect(50, 40) }, 2, 'start')
    expect(scroller.scrollTop).toBe(0)
  })
})
