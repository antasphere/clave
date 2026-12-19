// Reject any potential link reference definition (`]:`) outside fenced code,
// including definitions inside blockquotes/lists or with multi-line labels.
const REF_DEF_RE = /\]:/
const FOOTNOTE_REF_RE = /\[\^[^\]]+\]/
// Any CommonMark HTML block opener (Types 1–7) outside fenced code, including
// inside lists or blockquotes. Falling back to single-pass parsing guarantees
// parity for both CommonMark HTML-block rules and rehypeSafeHtml pairing across
// blank lines (e.g. `<details>...\n\nmarkdown\n\n</details>`).
const HTML_BLOCK_RE = /^[ \t]*(?:(?:>[ \t]*)|(?:[-*+]|\d{1,9}[.)])[ \t]+)*<[A-Za-z/!?]/
// Only column-0 fences can never live inside a list or blockquote container;
// any indented or container-prefixed fence falls back to single-pass parsing so
// container-closing rules can never desynchronize fence state.
const TOP_FENCE_OPEN_RE = /^(`{3,}|~{3,})(.*)$/s
const NON_TOP_FENCE_RE =
  /^(?:[ \t]*(?:(?:>[ \t]*)|(?:[-*+]|\d{1,9}[.)])[ \t]+)+|[ \t]+)(?:`{3,}|~{3,})/
const BLANK_RE = /^[ \t]*$/
const INDENTED_RE = /^(?: {4}| {0,3}\t)/
const ORDERED_MARKER_RE = /^[ ]{0,3}\d{1,9}[.)](?:[ \t]|$)/
const BULLET_MARKER_RE = /^[ ]{0,3}([-*+])(?:[ \t]|$)/
// Single-line plain ASCII prose that cannot trigger any CommonMark or GFM
// construct (no autolinks including `www.`, emphasis, entities, escapes, code,
// lists, tables, links, headings, line breaks, or HTML).
const PLAIN_PARAGRAPH_RE = /^[A-Za-z0-9](?:[A-Za-z0-9 ,;!?']|\.(?=[ ]|$)|:(?!\/))*$/
const ORDERED_LIST_START_RE = /^\d+\.(?: |$)/
const WWW_AUTOLINK_RE = /(?:^|[^A-Za-z0-9])www\./i
const SAFE_TAIL_DELTA_RE = /^[A-Za-z0-9 ,;!?'.:]*$/

export function isPlainParagraph(text: string): boolean {
  return (
    text.length > 0 &&
    PLAIN_PARAGRAPH_RE.test(text) &&
    !ORDERED_LIST_START_RE.test(text) &&
    !WWW_AUTOLINK_RE.test(text)
  )
}

function isClosingFence(line: string, char: string, minLen: number): boolean {
  let i = 0
  while (i < 3 && line.charCodeAt(i) === 32) i++
  let count = 0
  const code = char.charCodeAt(0)
  while (i < line.length && line.charCodeAt(i) === code) {
    count++
    i++
  }
  if (count < minLen) return false
  while (i < line.length) {
    const c = line.charCodeAt(i)
    if (c !== 32 && c !== 9) return false
    i++
  }
  return true
}

type BlockListKind = 'none' | 'ordered' | 'bullet-' | 'bullet*' | 'bullet+'

function listKindOf(line: string): BlockListKind {
  if (ORDERED_MARKER_RE.test(line)) return 'ordered'
  const m = BULLET_MARKER_RE.exec(line)
  if (!m) return 'none'
  return `bullet${m[1]}` as BlockListKind
}

/**
 * Split a Markdown document into independent top-level blocks at safe blank-line
 * boundaries so completed prefix blocks never re-parse or re-render while new
 * text streams onto the tail. Returns `null` when the document has <= 1 block or
 * uses cross-block or container-sensitive constructs (reference definitions,
 * footnotes, HTML blocks, indented code / non-column-0 fences, BOM, or CR/CRLF)
 * where single-pass parsing is required for exact parity.
 */
export function splitMarkdownBlocks(source: string): string[] | null {
  // Reject empty input, any BOM (U+FEFF: splitting makes a mid-doc BOM index 0
  // of a block where micromark strips it), or CR/CRLF (joining normalizes CR).
  if (!source || source.includes('\uFEFF') || source.includes('\r')) return null
  // Fast exit when there is no blank line at all.
  if (!source.includes('\n\n') && !/\n[ \t]+\n/.test(source)) {
    return null
  }

  const lines = source.split('\n')
  const n = lines.length
  let fenceChar = ''
  let fenceLen = 0

  // Pass 1: reject documents with cross-block or container-sensitive constructs
  // outside top-level column-0 fenced code.
  for (let i = 0; i < n; i++) {
    const line = lines[i]
    if (fenceChar) {
      if (isClosingFence(line, fenceChar, fenceLen)) {
        fenceChar = ''
        fenceLen = 0
      }
      continue
    }
    if (BLANK_RE.test(line)) {
      continue
    }
    const open = TOP_FENCE_OPEN_RE.exec(line)
    if (open) {
      const ch = open[1][0]
      if (ch === '~' || !open[2].includes('`')) {
        fenceChar = ch
        fenceLen = open[1].length
        continue
      }
    }
    if (
      INDENTED_RE.test(line) ||
      NON_TOP_FENCE_RE.test(line) ||
      REF_DEF_RE.test(line) ||
      FOOTNOTE_REF_RE.test(line) ||
      HTML_BLOCK_RE.test(line)
    ) {
      return null
    }
  }

  // Pass 2: collect safe block slices.
  const blocks: string[] = []
  let start = 0
  while (start < n && BLANK_RE.test(lines[start])) start++
  if (start >= n) return null

  fenceChar = ''
  fenceLen = 0
  const currentLists = new Set<BlockListKind>()
  const startList = listKindOf(lines[start])
  if (startList !== 'none') currentLists.add(startList)
  let i = start

  while (i < n) {
    const line = lines[i]
    if (fenceChar) {
      if (isClosingFence(line, fenceChar, fenceLen)) {
        fenceChar = ''
        fenceLen = 0
      }
      i++
      continue
    }
    const open = TOP_FENCE_OPEN_RE.exec(line)
    if (open) {
      const ch = open[1][0]
      if (ch === '~' || !open[2].includes('`')) {
        fenceChar = ch
        fenceLen = open[1].length
        i++
        continue
      }
    }
    if (!BLANK_RE.test(line)) {
      const kind = listKindOf(line)
      if (kind !== 'none') currentLists.add(kind)
      i++
      continue
    }

    // Found a blank line outside a fence: locate the next non-blank line.
    const blankStart = i
    while (i < n && BLANK_RE.test(lines[i])) i++
    if (i >= n) {
      // Trailing blank lines carry no Markdown output; trimming them keeps the
      // final completed block's string identical when a new block starts after it.
      blocks.push(lines.slice(start, blankStart).join('\n'))
      start = n
      break
    }

    const nextLine = lines[i]
    // Pass 1 already rejects 4-space/tab indentation outside fences, so only
    // 1–3-space list continuations can appear here.
    const nextIsIndented = currentLists.size > 0 && /^[ ]{1,3}[^ ]/.test(nextLine)
    const nextList = listKindOf(nextLine)
    // Keep loose lists (including ones containing nested lists of another kind)
    // and indented continuations in the same block so list numbering and nesting
    // match single-pass CommonMark/GFM output exactly.
    const continuesBlock = nextIsIndented || (nextList !== 'none' && currentLists.has(nextList))

    if (!continuesBlock) {
      blocks.push(lines.slice(start, blankStart).join('\n'))
      start = i
      currentLists.clear()
      if (nextList !== 'none') currentLists.add(nextList)
    }
  }

  if (start < n) blocks.push(lines.slice(start).join('\n'))
  return blocks.length > 1 ? blocks : null
}

export interface MarkdownSplitState {
  text: string
  blocks: string[] | null
  plainTail: boolean
}

export function nextMarkdownSplit(
  prev: MarkdownSplitState | null,
  text: string
): MarkdownSplitState {
  if (prev && prev.text === text) return prev
  if (
    prev &&
    prev.blocks &&
    prev.plainTail &&
    text.length > prev.text.length &&
    text.startsWith(prev.text)
  ) {
    const delta = text.slice(prev.text.length)
    if (SAFE_TAIL_DELTA_RE.test(delta)) {
      const last = prev.blocks[prev.blocks.length - 1] + delta
      if (isPlainParagraph(last)) {
        const next = prev.blocks.slice(0, -1)
        next.push(last)
        return { text, blocks: next, plainTail: true }
      }
    }
  }
  const next = splitMarkdownBlocks(text)
  const lastBlock = next ? next[next.length - 1] : ''
  const plainTail = next !== null && text.endsWith(lastBlock) && isPlainParagraph(lastBlock)
  return { text, blocks: next, plainTail }
}
