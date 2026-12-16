import { closeSync, openSync, readSync } from 'node:fs'
import { basename, dirname } from 'node:path'

/**
 * What a page shown beside a session is called (PRDCT-6516). Until then it
 * took the name of the folder or file it was opened from, and four pages of
 * one session read « page », « page », « guide », « guides ». A page names
 * itself: its `<title>`. One that carries none takes its folder's name, or
 * the folder above when that one says nothing (`page`, `dist`), and the
 * service asks the « Page names » helper for a better one.
 */

/** How much of a page is read for its title and its text: a page's head and
 *  first screen are there, an inlined font or picture further down is not. */
const READ_BYTES = 256 * 1024
/** A name longer than this is cut on a word, with an ellipsis. */
export const MAX_NAME_CHARS = 80

/** A `<title>` that names nothing: what an editor or a scaffold writes. */
const SAYS_NOTHING =
  /^(?:untitled(?: document| page)?|document|new (?:page|document|tab)|index(?:\.html?)?|page|title|home|vite(?: app| \+ \w+)?|react app)$/i
/** A folder that names nothing: where a build or a release is written. */
const FOLDER_SAYS_NOTHING =
  /^(?:page|pages|dist|build|out|output|public|site|stage|release|html|www|web|preview|index\.html?)$/i

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  middot: '·',
  ndash: '–',
  mdash: '—',
  laquo: '«',
  raquo: '»',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“'
}

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? whole
    const point = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
    return Number.isFinite(point) && point > 0 && point <= 0x10ffff
      ? String.fromCodePoint(point)
      : whole
  })
}

const oneLine = (text: string): string => decode(text).replace(/\s+/g, ' ').trim()

function clip(name: string): string {
  if (name.length <= MAX_NAME_CHARS) return name
  const cut = name.slice(0, MAX_NAME_CHARS - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > MAX_NAME_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/** The head of a page, or '' when it cannot be read: a page that went away
 *  between two reads keeps the name it had. */
function head(page: string): string {
  let fd: number | null = null
  try {
    fd = openSync(page, 'r')
    const buffer = Buffer.alloc(READ_BYTES)
    return buffer.toString('utf8', 0, readSync(fd, buffer, 0, READ_BYTES, 0))
  } catch {
    return ''
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/** The page's own `<title>`, on one line, or null when it has none or one
 *  that names nothing. A `<title>` inside an inline SVG is a drawing's, not
 *  the page's: only the one before `</head>`, or before any `<body>`. */
export function titleOfHtml(html: string): string | null {
  const end = html.search(/<\/head\s*>|<body[\s>]/i)
  const found = /<title(?:\s[^>]*)?>([\s\S]*?)<\/title\s*>/i.exec(
    end < 0 ? html : html.slice(0, end)
  )
  if (!found) return null
  const title = oneLine(found[1]!.replace(/<[^>]+>/g, ' '))
  return title && !SAYS_NOTHING.test(title) ? clip(title) : null
}

/** What a reader sees on the page, on one line: the helper's material. */
export function textOfHtml(html: string): string {
  const body = /<body[\s>]/i.exec(html)
  return oneLine(
    (body ? html.slice(body.index) : html)
      .replace(/<(script|style|svg|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
}

/** The name a page takes from where it is: its folder's or its file's, or
 *  the folder above when that one names nothing. */
export function nameOfPlace(target: string): string {
  const own = basename(target)
  if (!FOLDER_SAYS_NOTHING.test(own)) return own
  const above = basename(dirname(target))
  return above && !FOLDER_SAYS_NOTHING.test(above) ? above : own
}

export interface PageName {
  readonly title: string
  /** The page said it itself (`<title>`): no helper is asked. */
  readonly own: boolean
  /** What a reader sees, for the helper; '' when the page named itself. */
  readonly text: string
}

/** The name of the page at `page`, opened from `target`. */
export function nameOfPage(target: string, page: string): PageName {
  const html = head(page)
  const title = titleOfHtml(html)
  if (title !== null) return { title, own: true, text: '' }
  return { title: nameOfPlace(target), own: false, text: textOfHtml(html) }
}

/** The page's own title now, or null: read again when a turn ends. */
export function ownTitleOf(page: string): string | null {
  return titleOfHtml(head(page))
}
