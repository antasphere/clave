/**
 * A group's page has no versions (PRDCT-6246): it is built again from its
 * record by its command, so its view offers no version bar, neither Clave's
 * chip nor Slideless's own bar in the frame, whose Save version would keep
 * versions of a folder the build writes again. An artefact keeps its bar
 * (`lib/artefact-version.test.ts`, and Save version from Clave's bar in
 * `tests/e2e/fleet-artefacts.spec.mjs`).
 */
import { describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createRoot } from 'react-dom/client'
import { withVersion } from '../../lib/artefact-version'
import { PageFrame, PageViewPanel } from './PageViewPanel'

const hide = vi.fn()
vi.mock('../../store/page-store', () => ({
  pageId: (serverId: string, key: string) => `${serverId}\u0000${key}`,
  usePageStore: Object.assign(
    (select: (s: unknown) => unknown) => select({ states: {}, hide, heard: () => {} }),
    { getState: () => ({ heard: () => {} }) }
  )
}))
// The hold answers at once with the page's address.
vi.mock('../../lib/artefact-hold', () => ({
  startHoldLoop: (deps: { onUrl: (url: string) => void }) => {
    deps.onUrl('http://127.0.0.1:4100/')
    return { wake: () => {}, stop: () => {} }
  }
}))
// The tooltip's portal and pointer machinery are not what is under test.
vi.mock('@clave/ui/components', () => ({
  IconButton: (props: { tooltip: unknown } & React.ButtonHTMLAttributes<HTMLButtonElement>) => {
    const button = { ...props } as Partial<typeof props>
    delete button.tooltip
    return <button {...button} />
  }
}))

const page = { key: 'addon:tasks/board', id: 'board', title: 'Board', serverId: 'local' }

describe('the page view', () => {
  it('frames the working folder without Slideless’s bar, whatever the url asked', () => {
    const src = (url: string): string | undefined =>
      renderToStaticMarkup(<PageFrame url={url} title="Board" />).match(/src="([^"]*)"/)?.[1]
    expect(src('http://127.0.0.1:4100/')).toBe('http://127.0.0.1:4100/?bar=0')
    expect(src('http://127.0.0.1:4100/?v=2')).toBe('http://127.0.0.1:4100/?bar=0')
    expect(src('http://127.0.0.1:4100/?bar=1')).toBe('http://127.0.0.1:4100/?bar=0')
  })

  it('carries no version controls of its own', () => {
    const html = renderToStaticMarkup(<PageViewPanel page={page} />)
    expect(html).toContain('data-testid="page-view-title"')
    expect(html).not.toMatch(/Save version|Live|version/i)
  })

  it('leaves the artefacts’ frame its version: the choice stays theirs', () => {
    expect(withVersion('http://127.0.0.1:4100/', '3')).toBe('http://127.0.0.1:4100/?bar=0&v=3')
  })
})

/**
 * The least DOM react-dom mounts into: elements, text, attributes, the tree.
 * The unit suite has no DOM on purpose (vitest.config.ts); this one test needs
 * a node's identity across renders, and nothing else of a browser.
 */
class FakeNode {
  childNodes: FakeNode[] = []
  parentNode: FakeNode | null = null
  attributes: Record<string, string> = {}
  style: Record<string, unknown> & { setProperty: (k: string, v: string) => void }
  nodeValue: string | null = null
  constructor(
    readonly nodeType: number,
    readonly nodeName: string,
    readonly ownerDocument: FakeDocument | null,
    readonly namespaceURI = 'http://www.w3.org/1999/xhtml'
  ) {
    const style: Record<string, unknown> = {}
    this.style = Object.assign(style, {
      setProperty: (k: string, v: string) => void (style[k] = v)
    })
  }
  get tagName(): string {
    return this.nodeName
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null
  }
  get nextSibling(): FakeNode | null {
    const siblings = this.parentNode?.childNodes ?? []
    return siblings[siblings.indexOf(this) + 1] ?? null
  }
  set textContent(value: string) {
    this.childNodes = []
    if (value) this.appendChild(this.ownerDocument!.createTextNode(value))
  }
  get textContent(): string {
    return this.nodeValue ?? this.childNodes.map((c) => c.textContent).join('')
  }
  appendChild(child: FakeNode): FakeNode {
    return this.insertBefore(child, null)
  }
  insertBefore(child: FakeNode, before: FakeNode | null): FakeNode {
    child.parentNode?.removeChild(child)
    const at = before ? this.childNodes.indexOf(before) : -1
    if (at < 0) this.childNodes.push(child)
    else this.childNodes.splice(at, 0, child)
    child.parentNode = this
    return child
  }
  removeChild(child: FakeNode): FakeNode {
    this.childNodes = this.childNodes.filter((c) => c !== child)
    child.parentNode = null
    return child
  }
  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value)
  }
  setAttributeNS(_ns: string, name: string, value: string): void {
    this.setAttribute(name, value)
  }
  removeAttribute(name: string): void {
    delete this.attributes[name]
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null
  }
  hasAttribute(name: string): boolean {
    return name in this.attributes
  }
  contains(node: FakeNode | null): boolean {
    for (let n = node; n; n = n.parentNode) if (n === this) return true
    return false
  }
  /** No event reaches a node here: the listeners are taken and never called. */
  listeners = 0
  addEventListener(): void {
    this.listeners++
  }
  removeEventListener(): void {
    this.listeners--
  }
  /** Every element under this one, depth first. */
  all(): FakeNode[] {
    return this.childNodes.flatMap((c) => [c, ...c.all()])
  }
}

class FakeDocument extends FakeNode {
  documentElement: FakeNode
  body: FakeNode
  activeElement: FakeNode | null = null
  defaultView = globalThis
  constructor() {
    super(9, '#document', null)
    this.documentElement = this.createElement('html')
    this.body = this.createElement('body')
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.body)
  }
  createElement(tag: string): FakeNode {
    return new FakeNode(1, tag.toUpperCase(), this)
  }
  createElementNS(ns: string, tag: string): FakeNode {
    return new FakeNode(1, tag, this, ns)
  }
  createTextNode(text: string): FakeNode {
    const node = new FakeNode(3, '#text', this)
    node.nodeValue = text
    return node
  }
}

describe('a kept page hidden and shown again (PRDCT-6340)', () => {
  it('has the artefact panel’s bar: its title, Build again, then Hide page, no segmented control', () => {
    const html = renderToStaticMarkup(<PageViewPanel page={page} />)
    expect(html).toMatch(/<header class="pane-header">/)
    expect(html).toContain('class="pane-header-lead"')
    expect(html).toContain('class="pane-header-title" data-testid="page-view-title"')
    expect(html).not.toContain('segmented')
    expect(html).not.toContain('Sessions')
    const actions = html.slice(html.indexOf('pane-header-actions'))
    expect(actions.indexOf('Build again')).toBeGreaterThan(-1)
    expect(actions.indexOf('Hide page')).toBeGreaterThan(actions.indexOf('Build again'))
  })

  it('« Hide page » calls hide, and the frame is the same node after active goes false then true', async () => {
    const document = new FakeDocument()
    const fake = globalThis as unknown as Record<string, unknown>
    const before = {
      document: fake.document,
      window: fake.window,
      act: fake.IS_REACT_ACT_ENVIRONMENT
    }
    Object.assign(fake, {
      document,
      window: Object.assign(globalThis, { HTMLIFrameElement: class {} }),
      IS_REACT_ACT_ENVIRONMENT: true
    })
    try {
      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container as unknown as HTMLElement)
      const frame = (): FakeNode | undefined =>
        container.all().find((n) => n.attributes['data-testid'] === 'page-view-frame')
      await act(async () => root.render(<PageViewPanel page={page} active />))
      const first = frame()
      expect(first?.attributes.src).toBe('http://127.0.0.1:4100/?bar=0')
      await act(async () => root.render(<PageViewPanel page={page} active={false} />))
      expect(frame()).toBe(first)
      await act(async () => root.render(<PageViewPanel page={page} active />))
      expect(frame()).toBe(first)
      expect(frame()?.attributes.src).toBe('http://127.0.0.1:4100/?bar=0')

      const back = container.all().find((n) => n.attributes['data-testid'] === 'page-view-back')
      const onClick = Object.entries(back ?? {}).find(([k]) =>
        k.startsWith('__reactProps')
      )?.[1] as { onClick?: () => void } | undefined
      onClick?.onClick?.()
      expect(hide).toHaveBeenCalledTimes(1)
      await act(async () => root.unmount())
    } finally {
      Object.assign(fake, {
        document: before.document,
        window: before.window,
        IS_REACT_ACT_ENVIRONMENT: before.act
      })
    }
  })
})
