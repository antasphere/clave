import { describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { resourceKey } from '@clave/contract/fleet'

// open-link and ToolGroup reach session-store, which reads localStorage at load.
vi.hoisted(() => {
  const memory = new Map<string, string>()
  Object.assign(globalThis, {
    localStorage: {
      getItem: (k: string) => memory.get(k) ?? null,
      setItem: (k: string, v: string) => void memory.set(k, v),
      removeItem: (k: string) => memory.delete(k),
      clear: () => memory.clear()
    }
  })
})

import { ChatImage, ChatMarkdown } from '../../../../plugins/chat-view/src/ChatMarkdown'
import {
  buildHtmlPreviewDoc,
  ChatMarkdownContext,
  resolveLocalPath
} from '../../../../plugins/chat-view/src/chat-markdown-helpers'
import { chatUrlTransform } from '../../../../plugins/chat-view/src/rehype-safe-html'
import { ToolPanel } from '../../../../plugins/chat-view/src/ToolGroup'

Object.assign(globalThis, { React })

const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const DATA_PNG = `data:image/png;base64,${PNG_1X1}`

const renderMd = (markdown: string, options: { streaming?: boolean; cwd?: string } = {}): string =>
  renderToStaticMarkup(
    <ChatMarkdownContext.Provider value={options.cwd}>
      <ChatMarkdown streaming={options.streaming ?? false} onError={() => {}}>
        {markdown}
      </ChatMarkdown>
    </ChatMarkdownContext.Provider>
  )

describe('chatUrlTransform', () => {
  it('allows http, https, mailto, file, relative/absolute paths, and base64 image data URIs', () => {
    expect(chatUrlTransform('https://example.com/a.png', 'src')).toBe('https://example.com/a.png')
    expect(chatUrlTransform('http://localhost:3000/a.png', 'src')).toBe(
      'http://localhost:3000/a.png'
    )
    expect(chatUrlTransform('mailto:team@example.com', 'href')).toBe('mailto:team@example.com')
    expect(chatUrlTransform('file:///tmp/shot.png', 'src')).toBe('file:///tmp/shot.png')
    expect(chatUrlTransform('/Users/dev/shot.png', 'src')).toBe('/Users/dev/shot.png')
    expect(chatUrlTransform('./assets/diagram.png', 'src')).toBe('./assets/diagram.png')
    expect(chatUrlTransform(DATA_PNG, 'src')).toBe(DATA_PNG)
  })

  it('rejects javascript:, vbscript:, data:text/html, control-char smuggling, and data: hrefs', () => {
    expect(chatUrlTransform('javascript:alert(1)', 'href')).toBe('')
    expect(chatUrlTransform('java\tscript:alert(1)', 'href')).toBe('')
    expect(chatUrlTransform('vbscript:msgbox(1)', 'href')).toBe('')
    expect(chatUrlTransform('data:text/html,<script>alert(1)</script>', 'src')).toBe('')
    expect(chatUrlTransform('data:text/html;base64,PHNjcmlwdD4=', 'src')).toBe('')
    expect(chatUrlTransform('data:image/svg+xml,<svg onload=alert(1)>', 'src')).toBe('')
    expect(chatUrlTransform(DATA_PNG, 'href')).toBe('')
  })
})

describe('resolveLocalPath', () => {
  it('resolves file:// URLs, absolute paths, and cwd-relative paths', () => {
    expect(resolveLocalPath('file:///Users/dev/my%20shot.png')).toEqual({
      resourcePath: '/Users/dev/my shot.png',
      displayPath: '/Users/dev/my shot.png',
      openableLocalPath: '/Users/dev/my shot.png'
    })
    expect(resolveLocalPath('/Users/dev/shot.png?v=2')).toEqual({
      resourcePath: '/Users/dev/shot.png',
      displayPath: '/Users/dev/shot.png',
      openableLocalPath: '/Users/dev/shot.png'
    })
    expect(resolveLocalPath('./assets/../shot.png', '/Users/dev/project')).toEqual({
      resourcePath: '/Users/dev/project/shot.png',
      displayPath: '/Users/dev/project/shot.png',
      openableLocalPath: '/Users/dev/project/shot.png'
    })
  })

  it('wraps remote fleet paths in resourceKey and marks them non-openable locally', () => {
    const remoteCwd = resourceKey('file', 'srv-1', '/home/dev/app')
    expect(resolveLocalPath('./img/chart.png', remoteCwd)).toEqual({
      resourcePath: resourceKey('file', 'srv-1', '/home/dev/app/img/chart.png'),
      displayPath: '/home/dev/app/img/chart.png',
      openableLocalPath: null
    })
    expect(resolveLocalPath('/tmp/out.png', remoteCwd)).toEqual({
      resourcePath: resourceKey('file', 'srv-1', '/tmp/out.png'),
      displayPath: '/tmp/out.png',
      openableLocalPath: null
    })
  })

  it('returns null for external URLs, data URIs, and remote-host file:// URLs', () => {
    expect(resolveLocalPath('https://example.com/a.png')).toBeNull()
    expect(resolveLocalPath(DATA_PNG)).toBeNull()
    expect(resolveLocalPath('file://evil-host/share/a.png')).toBeNull()
    expect(resolveLocalPath('./relative.png')).toBeNull()
  })
})

describe('ChatMarkdown safe raw HTML rendering', () => {
  it('renders <details>/<summary> with inner markdown, <br>, <kbd>, <table>, and inline tags', () => {
    const md = [
      '<details>',
      '<summary>More info</summary>',
      '',
      'Here is **bold** markdown and <kbd>Cmd</kbd>+<kbd>K</kbd>.',
      '',
      '</details>',
      '',
      'Line one<br>Line two with <sub>sub</sub> and <sup>sup</sup>.'
    ].join('\n')
    const html = renderMd(md)
    expect(html).toContain('<details>')
    expect(html).toContain('<summary>More info</summary>')
    expect(html).toContain('<strong>bold</strong>')
    expect(html).toContain('<kbd>Cmd</kbd>')
    expect(html).toContain('<br/>')
    expect(html).toContain('<sub>sub</sub>')
    expect(html).toContain('<sup>sup</sup>')
    expect(html).not.toContain('&lt;details&gt;')
  })

  it('renders raw HTML <img> through ChatImage and <a> through link rules', () => {
    const html = renderMd(
      `<img src="${DATA_PNG}" alt="Diagram" width="240"> <a href="file:///tmp/report.html">Report</a>`
    )
    expect(html).toContain(`src="${DATA_PNG}"`)
    expect(html).toContain('alt="Diagram"')
    expect(html).toContain('width="240"')
    expect(html).toContain('href="file:///tmp/report.html"')
    expect(html).toContain('>Report</a>')
  })

  it('strips scripts, styles, iframes, event handlers, javascript: links, and data:text/html', () => {
    const payload = [
      'Safe text',
      '<script>window.__xss = 1</script>',
      '<style>body{display:none}</style>',
      '<iframe src="https://evil.test">nope</iframe>',
      `<img src="${DATA_PNG}" onerror="alert(1)" onclick="alert(2)" alt="ok">`,
      '<a href="javascript:alert(1)">Bad link</a>',
      '<img src="data:text/html;base64,PHNjcmlwdD4=" alt="bad">',
      '<div style="position:fixed" onmouseover="evil()">Visible</div>'
    ].join('\n\n')
    const html = renderMd(payload)
    expect(html).toContain('Safe text')
    expect(html).toContain('Visible')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('__xss')
    expect(html).not.toContain('<style')
    expect(html).not.toContain('display:none')
    expect(html).not.toContain('<iframe')
    expect(html).not.toContain('onerror')
    expect(html).not.toContain('onclick')
    expect(html).not.toContain('onmouseover')
    expect(html).not.toContain('position:fixed')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('data:text/html')
    // Disallowed href degrades to inert span while preserving text.
    expect(html).toContain('<span>Bad link</span>')
  })
})

describe('ChatMarkdown image rendering', () => {
  it('renders data:image and https:// markdown images directly inside clickable preview triggers', () => {
    const html = renderMd(`![Inline](${DATA_PNG})\n\n![Remote](https://example.com/pic.png)`)
    expect(html).toContain(`src="${DATA_PNG}"`)
    expect(html).toContain('src="https://example.com/pic.png"')
    expect(html).toContain('class="chat-image-btn"')
  })

  it('shows a graceful fallback for local images when no Electron bridge is present', () => {
    const html = renderMd('![Screenshot](/Users/dev/shot.png)', { cwd: '/Users/dev' })
    expect(html).toContain('class="chat-image-fallback"')
    expect(html).toContain('Screenshot')
    expect(html).toContain('/Users/dev/shot.png')
  })
})

describe('Fenced HTML code block preview', () => {
  it('renders a Preview/Code toggle and inert sandbox="" iframe for completed ```html blocks', () => {
    const html = renderMd('```html\n<div class="card"><h1>Hello</h1></div>\n```')
    expect(html).toContain('class="chat-html-block"')
    expect(html).toContain('Preview')
    expect(html).toContain('Code')
    expect(html).toContain('<iframe')
    expect(html).toContain('sandbox=""')
    expect(html).toContain('srcDoc="')
    expect(html).toContain('&lt;h1&gt;Hello&lt;/h1&gt;')
  })

  it('stays plain code while streaming and for non-HTML fences', () => {
    const streamingHtml = renderMd('```html\n<div>Streaming</div>\n```', { streaming: true })
    expect(streamingHtml).not.toContain('class="chat-html-block"')
    expect(streamingHtml).not.toContain('<iframe')

    const tsHtml = renderMd('```ts\nconst x = 1\n```')
    expect(tsHtml).not.toContain('class="chat-html-block"')
    expect(tsHtml).not.toContain('<iframe')
  })

  it('injects strict CSP into full HTML documents and wraps fragments cleanly', () => {
    const frag = buildHtmlPreviewDoc('<p>Hi</p>')
    expect(frag).toContain('<!doctype html>')
    expect(frag).toContain('default-src &#39;none&#39;'.replace(/&#39;/g, "'"))
    expect(frag).toContain('<p>Hi</p>')

    const full = buildHtmlPreviewDoc(
      '<!doctype html><html><head><title>T</title></head><body>Ok</body></html>'
    )
    expect(full).toContain('Content-Security-Policy')
    expect(full).toContain('<title>T</title>')
  })
})

describe('ToolPanel image output rendering', () => {
  it('renders image blocks from tool output via ChatImage and redacts huge base64 in raw view', () => {
    const huge = 'A'.repeat(400)
    const html = renderToStaticMarkup(
      createElement(ToolPanel, {
        tool: {
          kind: 'tool',
          id: 't1',
          name: 'screenshot',
          input: { url: 'https://example.com' },
          output: [
            { type: 'text', text: 'Captured page' },
            { type: 'image', mimeType: 'image/png', data: PNG_1X1, alt: 'Page shot' },
            { type: 'image', mimeType: 'image/png', data: huge, alt: 'Large shot' }
          ],
          complete: true,
          at: 0
        }
      })
    )
    expect(html).toContain('Captured page')
    expect(html).toContain('class="chat-tool-images"')
    expect(html).toContain(`src="${DATA_PNG}"`)
    expect(html).toContain('alt="Page shot"')
    const rawSection = html.slice(html.indexOf('<details class="chat-tool-raw">'))
    expect(rawSection).toContain('[base64 data, 400 chars]')
    expect(rawSection).not.toContain(huge)
  })
})

describe('ChatImage standalone', () => {
  it('renders direct data URI without crashing outside Electron', () => {
    const html = renderToStaticMarkup(createElement(ChatImage, { src: DATA_PNG, alt: 'Pixel' }))
    expect(html).toContain(`src="${DATA_PNG}"`)
    expect(html).toContain('alt="Pixel"')
  })

  it('rejects unencoded data:image/svg+xml payloads passed directly to ChatImage', () => {
    const html = renderToStaticMarkup(
      createElement(ChatImage, {
        src: 'data:image/svg+xml,<svg onload=alert(1)>',
        alt: 'Bad SVG'
      })
    )
    expect(html).toContain('class="chat-image-fallback"')
    expect(html).not.toContain('<img')
  })
})
