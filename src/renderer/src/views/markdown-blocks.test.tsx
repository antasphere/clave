import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { describe, expect, it } from 'vitest'
import { MarkdownContent } from '../../../../plugins/chat-view/src/markdown-blocks'
import {
  chatUrlTransform,
  rehypeSafeHtml
} from '../../../../plugins/chat-view/src/rehype-safe-html'
import {
  isPlainParagraph,
  nextMarkdownSplit,
  splitMarkdownBlocks,
  type MarkdownSplitState
} from '../../../../plugins/chat-view/src/markdown-blocks-split'
import { LONG_RESPONSE, streamChunk } from '../../../../tests/e2e/renderer-workload.mjs'

const fullHtml = (markdown: string): string =>
  renderToStaticMarkup(<ReactMarkdown remarkPlugins={[remarkGfm]}>{markdown}</ReactMarkdown>)

const splitHtml = (markdown: string, streaming = false): string =>
  renderToStaticMarkup(<MarkdownContent text={markdown} streaming={streaming} components={{}} />)

describe('splitMarkdownBlocks + MarkdownContent parity', () => {
  const cases: Array<[string, string]> = [
    ['headings and paragraphs', '## Title\n\nFirst paragraph.\n\nSecond paragraph.'],
    [
      'LONG_RESPONSE with streamed chunks',
      LONG_RESPONSE + streamChunk(0) + streamChunk(1) + streamChunk(2)
    ],
    [
      'GFM table between paragraphs',
      'Intro [link](https://example.com).\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nTail text'
    ],
    [
      'fenced code block containing blank lines',
      'Before\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\nAfter'
    ],
    [
      'tilde fenced code block containing backticks and blank lines',
      'Before\n\n~~~\n```js\n\n```\n~~~\n\nAfter'
    ],
    ['loose ordered list keeps numbering', '1. first\n\n2. second\n\n3. third\n\nParagraph'],
    ['loose bullet list', '- alpha\n\n- beta\n\n  continuation\n\nDone'],
    ['blockquotes separated by blank line', '> quote one\n\n> quote two\n\nEnd'],
    ['blockquote with internal blank line', '> line 1\n>\n> line 2\n\nAfter'],
    [
      'reference link definitions fall back safely',
      'See [foo][bar].\n\n[bar]: https://example.com'
    ],
    [
      'reference definitions inside blockquotes fall back safely',
      'See [a].\n\n> [a]: https://example.com'
    ],
    [
      'reference definitions inside list items fall back safely',
      'See [a].\n\n- [a]: https://example.com'
    ],
    [
      'multi-line reference definition labels fall back safely',
      '[foo\nbar]: https://example.com\n\nSee [foo bar].'
    ],
    ['mixed list kinds in one block stay unified', '- a\n1. b\n\n2. c'],
    ['ordered list with nested bullet keeps numbering', '1. Step\n   - detail\n\n2. Step two'],
    ['bullet list with nested ordered list stays unified', '- a\n  1. nested\n\n- b'],
    ['asterisk bullet list with nested dash list stays unified', '* a\n  - b\n\n* c'],
    [
      'loose ordered list with indented paragraph and nested bullet',
      '1. one\n\n   para\n   - x\n\n2. two'
    ],
    ['footnote definitions fall back safely', 'Text[^1]\n\n[^1]: Note'],
    ['multi-line HTML comment falls back safely', 'Before\n\n<!--\n\ncomment\n-->\n\nAfter'],
    ['HTML comment inside list falls back safely', '- <!--\n\nfoo\n-->'],
    ['HTML pre block inside list falls back safely', '- <pre>\n\nfoo\n</pre>'],
    ['indented HTML comment inside ordered list falls back safely', '1.  item\n\n    <!--\n\n-->'],
    ['Type 6 HTML block before fence falls back safely', '<div>\n```js\n\nfoo\n```\n\nbar'],
    [
      'Type 6 HTML block before fence inside list falls back safely',
      '- item\n  <div>\n  ```js\n\nfoo\n```\n\nbar'
    ],
    [
      'Type 6 HTML block before fence with ref def falls back safely',
      '<div>\n```\n\n[a]: https://example.com\n```\n\n[a]'
    ],
    ['tab-indented HTML comment inside list falls back safely', '- a\n\n\t<!--\n\nfoo\n-->'],
    [
      'list-prefixed fence before reference definition falls back safely',
      'See [a]\n\n- ```\n  body\n  ```\n\n[a]: https://example.com\n\n[a]'
    ],
    [
      'unclosed list-contained fence before reference definition falls back safely',
      '[x]\n\n- a\n  ```\nfoo\n\n[x]: /u'
    ],
    [
      'list-nested fence with column-0 closing fence falls back safely',
      '1. Install:\n   ```bash\n   npm i\n```\n\nThen run it.\n\nDone.'
    ],
    [
      'list-nested fence interrupted by less-indented line falls back safely',
      '- item\n  ```js\n\ncol0\n  ```\n\nAfter'
    ],
    [
      'ordered list-nested fence interrupted by col0 line falls back safely',
      '1. item\n   ```js\n\ncol0\n   ```\n\nAfter'
    ],
    [
      'list-nested fence interrupted by ref definition falls back safely',
      '- item\n  ```js\n[a]: https://example.com\n  ```\n\nSee [a]'
    ],
    ['indented code block across blank lines', '    code 1\n\n    code 2\n\nParagraph'],
    ['indented code block followed by ordered list marker', 'Before\n\n    code\n\n2. next'],
    ['tab-indented code block followed by ordered list marker', 'Before\n\n \tcode\n\n2. next'],
    ['indented code block followed by empty bullet marker', '    code\n\n- '],
    ['Type 7 HTML tag lazily continuing a bullet item', '- one\n<span>\n\nfoo'],
    ['Type 7 HTML tag lazily continuing a blockquote', '> one\n<span>\n\nfoo'],
    ['Type 7 HTML tag lazily continuing a loose list', '- a\n\n  b\n<span>\n\nfoo'],
    ['CRLF line endings', '## Heading\r\n\r\nFirst\r\n\r\nSecond'],
    ['CRLF inside multi-line block preserves exact newlines', 'a\r\nb\r\n\r\nc'],
    ['mid-document BOM at block start falls back safely', 'a\n\n\uFEFFb'],
    ['fence info string with U+2028 stays unsplit', '``` \u2028\n\nfoo\n```'],
    ['trailing blank lines', 'First\n\nSecond\n\n']
  ]

  for (const [name, input] of cases) {
    it(`matches single-pass ReactMarkdown output exactly: ${name}`, () => {
      expect(splitHtml(input, false)).toBe(fullHtml(input))
      expect(splitHtml(input, true)).toBe(fullHtml(input))
    })
  }

  it('splits LONG_RESPONSE into completed prefix blocks plus an independent tail block', () => {
    const base = splitMarkdownBlocks(LONG_RESPONSE + streamChunk(0))
    const grown = splitMarkdownBlocks(LONG_RESPONSE + streamChunk(0) + streamChunk(1))
    expect(base).not.toBeNull()
    expect(grown).not.toBeNull()
    expect(base!.length).toBeGreaterThan(20)
    expect(grown!.length).toBe(base!.length)
    // Every prefix block stays byte-identical so React.memo skips it completely.
    expect(grown!.slice(0, -1)).toEqual(base!.slice(0, -1))
    expect(grown!.at(-1)).toBe(base!.at(-1)! + streamChunk(1))
  })

  it('matches ReactMarkdown for plain-paragraph fast path and rejects Markdown syntax', () => {
    const plainCases = [
      'Streaming paragraph 24 word 1 word 2.',
      'Hello, world! Ready: yes; trailing spaces   ',
      "It's fine. Next sentence.",
      '12345'
    ]
    for (const sample of plainCases) {
      expect(isPlainParagraph(sample)).toBe(true)
      expect(splitHtml(sample, false)).toBe(fullHtml(sample))
      expect(splitHtml(sample, true)).toBe(fullHtml(sample))
    }

    const nonPlainCases = [
      '1. ordered list item',
      'www.example.com',
      'Use www. now',
      'WWW. ok',
      'https://example.com',
      'foo.bar',
      'user@example.com',
      'inline *emphasis*',
      'inline `code`',
      'entity &amp; here',
      'line one\nline two',
      ' leading space'
    ]
    for (const sample of nonPlainCases) {
      expect(isPlainParagraph(sample)).toBe(false)
      expect(splitHtml(sample, false)).toBe(fullHtml(sample))
      expect(splitHtml(sample, true)).toBe(fullHtml(sample))
    }
    expect(splitHtml('Done\n\nUse www.', true)).toBe(fullHtml('Done\n\nUse www.'))
  })

  it('matches single-pass ReactMarkdown on every step of character-by-character streaming', () => {
    const sample =
      'Intro [link](https://example.com).\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nPlain tail text with www. ok and more words.\n\n> [ref]: https://example.org\n\nSee [ref].'
    let splitState: MarkdownSplitState | null = null
    for (let len = 1; len <= sample.length; len++) {
      const prefix = sample.slice(0, len)
      splitState = nextMarkdownSplit(splitState, prefix)
      expect(splitState.blocks).toEqual(splitMarkdownBlocks(prefix))
      expect(splitHtml(prefix, true)).toBe(fullHtml(prefix))
    }
  })

  it('keeps incremental nextMarkdownSplit exact after trailing whitespace-only blank lines', () => {
    const step1 = nextMarkdownSplit(null, 'First\n\nSecond\n\n ')
    expect(step1.plainTail).toBe(false)
    expect(step1.blocks).toEqual(['First', 'Second'])

    const step2 = nextMarkdownSplit(step1, 'First\n\nSecond\n\n Third')
    expect(step2.blocks).toEqual(splitMarkdownBlocks('First\n\nSecond\n\n Third'))
    expect(step2.blocks).toEqual(['First', 'Second', ' Third'])
    expect(splitHtml('First\n\nSecond\n\n Third', true)).toBe(fullHtml('First\n\nSecond\n\n Third'))
  })

  it('streams nested mixed lists character-by-character with exact parity', () => {
    const sample = '1. Step\n   - detail\n\n2. Step two\n\n- a\n  1. nested\n\n- b'
    let splitState: MarkdownSplitState | null = null
    for (let len = 1; len <= sample.length; len++) {
      const prefix = sample.slice(0, len)
      splitState = nextMarkdownSplit(splitState, prefix)
      expect(splitState.blocks).toEqual(splitMarkdownBlocks(prefix))
      expect(splitHtml(prefix, true)).toBe(fullHtml(prefix))
    }
  })

  it('streams container-scoped and under-indented fences character-by-character with exact parity', () => {
    const samples = [
      '1. Install:\n   ```bash\n   npm i\n```\n\nThen run it.\n\nDone.',
      'See [a]\n\n- ```\n  body\n  ```\n\n[a]: https://example.com\n\n[a]',
      '- item\n  ```js\n[a]: https://example.com\n  ```\n\nSee [a]',
      'Before\n\n    code\n\n2. next',
      '- a\n\n  b\n<span>\n\nfoo'
    ]
    for (const sample of samples) {
      let splitState: MarkdownSplitState | null = null
      for (let len = 1; len <= sample.length; len++) {
        const prefix = sample.slice(0, len)
        splitState = nextMarkdownSplit(splitState, prefix)
        expect(splitState.blocks).toEqual(splitMarkdownBlocks(prefix))
        expect(splitHtml(prefix, true)).toBe(fullHtml(prefix))
      }
    }
  })

  it('matches single-pass ReactMarkdown under rehypeSafeHtml for cross-block and inline HTML', () => {
    const rehypePlugins = [rehypeSafeHtml]
    const samples = [
      '<details>\n<summary>Info</summary>\n\n**Body**\n\n</details>',
      'Intro\n\n<details open>\n<summary>More</summary>\n\n- item 1\n- item 2\n\n</details>\n\nOutro',
      '<div>\n\nParagraph inside div\n\n</div>',
      'Press <kbd>Enter</kbd> to submit.\n\nSecond paragraph with <sub>sub</sub>.'
    ]
    for (const sample of samples) {
      const expected = renderToStaticMarkup(
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={rehypePlugins}
          urlTransform={chatUrlTransform}
        >
          {sample}
        </ReactMarkdown>
      )
      const actual = renderToStaticMarkup(
        <MarkdownContent
          text={sample}
          streaming={true}
          rehypePlugins={rehypePlugins}
          urlTransform={chatUrlTransform}
          components={{}}
        />
      )
      expect(actual).toBe(expected)
    }
  })
})
