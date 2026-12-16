/**
 * A DOM for the few unit tests that need a node's identity across renders
 * (a kept page's frame must be the same node after it was hidden): the unit
 * suite has no DOM on purpose (vitest.config.ts), and nothing else of a
 * browser is needed. Test code only: nothing the app runs imports it.
 */
/** The least DOM react-dom mounts into: elements, text, attributes, the tree. */
export class FakeNode {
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

export class FakeDocument extends FakeNode {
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

/** Run `body` with a fake document as the global one, then put the globals back. */
export async function withFakeDom(body: (document: FakeDocument) => Promise<void>): Promise<void> {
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
    await body(document)
  } finally {
    Object.assign(fake, {
      document: before.document,
      window: before.window,
      IS_REACT_ACT_ENVIRONMENT: before.act
    })
  }
}
