import { Parser } from 'htmlparser2'
import type { Element, ElementContent, Properties, Root, RootContent } from 'hast'

/* Safe raw-HTML parsing for chat markdown: Gemini / Antigravity frequently
   emits inline and block HTML (<details>, <summary>, <br>, <img>, <table>,
   <kbd>, <sub>, <sup>, <a>, etc.) inside markdown responses. react-markdown
   leaves `raw` hast nodes as literal source text unless a rehype plugin parses
   them. This plugin re-parses any container that holds a `raw` node via
   htmlparser2 while preserving already-parsed markdown element children (such
   as paragraphs or strong/code spans inside <details>...</details>) through
   per-call opaque comment placeholders, and emits only strictly allowlisted
   tags, attributes, and URL schemes. */

const ALLOWED_TAGS = new Set([
  'br',
  'hr',
  'details',
  'summary',
  'div',
  'span',
  'p',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'del',
  'ins',
  'sub',
  'sup',
  'kbd',
  'mark',
  'code',
  'pre',
  'blockquote',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'a',
  'img',
  'figure',
  'figcaption',
  'abbr',
  'cite',
  'small',
  'caption',
  'colgroup',
  'col'
])

/** Containers whose entire subtree (including inner text) must be discarded. */
const DROP_CONTENT_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'noscript',
  'template',
  'textarea',
  'title',
  'head',
  'svg',
  'math',
  'form',
  'button',
  'select',
  'option',
  'input'
])

const GLOBAL_ATTRS = new Set(['title', 'dir', 'lang'])
const TAG_ATTRS: Record<string, ReadonlySet<string>> = {
  a: new Set(['href']),
  img: new Set(['src', 'alt', 'width', 'height']),
  details: new Set(['open']),
  ol: new Set(['start']),
  th: new Set(['colspan', 'rowspan', 'scope', 'align', 'abbr', 'headers']),
  td: new Set(['colspan', 'rowspan', 'align', 'abbr', 'headers']),
  col: new Set(['span']),
  colgroup: new Set(['span']),
  blockquote: new Set(['cite']),
  del: new Set(['cite', 'datetime']),
  ins: new Set(['cite', 'datetime'])
}

const ATTR_TO_PROP: Record<string, string> = {
  colspan: 'colSpan',
  rowspan: 'rowSpan',
  datetime: 'dateTime'
}

const SAFE_DATA_IMAGE_RE =
  /^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/i
const SAFE_PROTOCOL_RE = /^(https?|mailto|file)$/i
const DIMENSION_RE = /^\d{1,5}(?:px|%)?$/

/** Strip ASCII control characters and surrounding whitespace before checking a
 *  URL's scheme so control-char smuggling (`java\tscript:`) cannot bypass it. */
function normalizeUrl(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (code >= 0x20 && code !== 0x7f) out += raw[i]
  }
  return out.trim()
}

/** URL transform for chat markdown links and images. Allows http(s), mailto,
 *  file, base64 image data URIs, and relative/absolute file paths; rejects
 *  javascript:, vbscript:, data:text/html, and unknown schemes. */
export function chatUrlTransform(value: string, key?: string): string {
  const cleaned = normalizeUrl(value)
  if (!cleaned) return ''
  const colon = cleaned.indexOf(':')
  const slash = cleaned.indexOf('/')
  const question = cleaned.indexOf('?')
  const hash = cleaned.indexOf('#')
  const hasScheme =
    colon !== -1 &&
    (slash === -1 || colon < slash) &&
    (question === -1 || colon < question) &&
    (hash === -1 || colon < hash)

  if (!hasScheme) return cleaned

  const scheme = cleaned.slice(0, colon)
  if (SAFE_PROTOCOL_RE.test(scheme)) return cleaned
  if (scheme.toLowerCase() === 'data') {
    // Allow base64 image payloads for image sources only (never links).
    if (key === 'href') return ''
    return SAFE_DATA_IMAGE_RE.test(cleaned) ? cleaned : ''
  }
  return ''
}

function sanitizeAttributes(tag: string, attribs: Record<string, string>): Properties {
  const allowed = TAG_ATTRS[tag]
  const props: Properties = {}
  for (const [rawKey, rawVal] of Object.entries(attribs)) {
    const key = rawKey.toLowerCase()
    if (key.startsWith('on') || key === 'style' || key === 'class') continue
    if (!GLOBAL_ATTRS.has(key) && !allowed?.has(key)) continue
    if (key === 'open') {
      props.open = true
      continue
    }
    if (key === 'href' || key === 'src') {
      const safe = chatUrlTransform(rawVal, key)
      if (safe) props[key] = safe
      continue
    }
    if (key === 'width' || key === 'height') {
      const trimmed = rawVal.trim()
      if (DIMENSION_RE.test(trimmed)) props[key] = trimmed
      continue
    }
    if (key === 'colspan' || key === 'rowspan' || key === 'span' || key === 'start') {
      const n = Number.parseInt(rawVal, 10)
      if (Number.isFinite(n) && n > 0 && n <= 1000) {
        props[ATTR_TO_PROP[key] ?? key] = n
      }
      continue
    }
    props[ATTR_TO_PROP[key] ?? key] = rawVal
  }
  return props
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

let markerCounter = 0

function parseFragment(
  children: readonly (RootContent | ElementContent)[],
  markerPrefix: string
): ElementContent[] {
  const placeholders: ElementContent[] = []
  let html = ''
  for (const child of children) {
    if (child.type === 'raw') {
      // Neutralize any attempt in untrusted HTML to forge our placeholder token.
      html += child.value.split(markerPrefix).join('')
    } else if (child.type === 'text') {
      html += escapeText(child.value)
    } else if (child.type === 'element') {
      const processed = processContainer(child)
      const index = placeholders.length
      placeholders.push(processed)
      html += `<!--${markerPrefix}${index}-->`
    } else if (child.type === 'comment') {
      // Strip raw HTML comments from output.
    }
  }

  const rootChildren: ElementContent[] = []
  // Stack frames track either an emitted allowed element or an unwrapped
  // non-allowed element (element === null) so closing tags pop cleanly.
  const stack: Array<{ tag: string; element: Element | null }> = []
  let dropDepth = 0

  const currentChildren = (): ElementContent[] => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].element) return stack[i].element!.children
    }
    return rootChildren
  }

  const parser = new Parser(
    {
      onopentag(rawName, attribs) {
        const tag = rawName.toLowerCase()
        if (dropDepth > 0) {
          dropDepth++
          return
        }
        if (DROP_CONTENT_TAGS.has(tag)) {
          dropDepth = 1
          return
        }
        if (!ALLOWED_TAGS.has(tag)) {
          stack.push({ tag, element: null })
          return
        }
        const element: Element = {
          type: 'element',
          tagName: tag,
          properties: sanitizeAttributes(tag, attribs),
          children: []
        }
        currentChildren().push(element)
        stack.push({ tag, element })
      },
      ontext(data) {
        if (dropDepth > 0 || !data) return
        currentChildren().push({ type: 'text', value: data })
      },
      oncomment(data) {
        if (dropDepth > 0) return
        if (!data.startsWith(markerPrefix)) return
        const index = Number.parseInt(data.slice(markerPrefix.length), 10)
        if (Number.isInteger(index) && index >= 0 && index < placeholders.length) {
          currentChildren().push(placeholders[index])
        }
      },
      onclosetag(rawName) {
        const tag = rawName.toLowerCase()
        if (dropDepth > 0) {
          dropDepth--
          return
        }
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].tag === tag) {
            stack.splice(i)
            return
          }
        }
      }
    },
    { decodeEntities: true }
  )

  parser.write(html)
  parser.end()

  return rootChildren
}

function processContainer<T extends Root | Element>(node: T): T {
  const hasRaw = node.children.some((child) => child.type === 'raw')
  if (!hasRaw) {
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i]
      if (child.type === 'element') {
        node.children[i] = processContainer(child)
      }
    }
    return node
  }
  const markerPrefix = `__CLAVE_SAFE_HTML_${++markerCounter}_${Math.random().toString(36).slice(2)}__`
  const nextChildren = parseFragment(node.children, markerPrefix)
  return { ...node, children: nextChildren }
}

/** Rehype plugin that parses `raw` HTML hast nodes into sanitized hast
 *  elements while preserving remark-parsed markdown children inside them. */
export function rehypeSafeHtml(): (tree: Root) => Root {
  return (tree: Root): Root => processContainer(tree)
}
