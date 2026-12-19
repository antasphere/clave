import { isValidElement, useEffect, useState, type ComponentPropsWithoutRef } from 'react'
import { CodeBracketIcon, EyeIcon } from '@heroicons/react/24/outline'
import {
  createHighlighter,
  createJavaScriptRegexEngine,
  type Highlighter,
  type BundledLanguage,
  type ThemedToken
} from 'shiki'
import { buildHtmlPreviewDoc } from './chat-markdown-helpers'

let highlighter: Promise<Highlighter> | undefined
function getHighlighter(): Promise<Highlighter> {
  return (highlighter ??= createHighlighter({
    themes: [],
    langs: [],
    engine: createJavaScriptRegexEngine()
  }))
}

export function ChatCode({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<'code'>): React.JSX.Element {
  const text = String(children ?? '')
  const language = /language-([^\s]+)/.exec(className ?? '')?.[1]
  const [tokens, setTokens] = useState<ThemedToken[][] | null>(null)
  useEffect(() => {
    let live = true
    const update = async (): Promise<void> => {
      if (!language) return
      const base = document.documentElement.dataset.theme
      const theme = base === 'light' || base === 'coffee' ? 'github-light' : 'github-dark'
      try {
        const highlighter = await getHighlighter()
        await highlighter.loadTheme(theme)
        // Unknown fence languages remain plain text.
        await highlighter.loadLanguage(language as Parameters<Highlighter['loadLanguage']>[0])
        const result = highlighter.codeToTokens(text, { lang: language as BundledLanguage, theme })
        if (live) setTokens(result.tokens)
      } catch {
        if (live) setTokens(null)
      }
    }
    void update()
    const observer = new MutationObserver(() => void update())
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-skin']
    })
    return () => {
      live = false
      observer.disconnect()
    }
  }, [text, language])
  // Syntax colors are provided by the lazily loaded theme, never authored literals.
  return (
    <code {...props} className={className}>
      {tokens
        ? tokens.map((line, i) => (
            <span key={i}>
              {line.map((token, j) => (
                <span
                  key={j}
                  style={{ color: token.color }}
                  className={token.fontStyle ? 'chat-code-emphasis' : undefined}
                >
                  {token.content}
                </span>
              ))}
              {i < tokens.length - 1 ? '\n' : ''}
            </span>
          ))
        : children}
    </code>
  )
}

const HTML_TAG_RE = /<[a-z][\s\S]*>/i

function extractHtmlFence(children: React.ReactNode): string | null {
  if (!isValidElement<{ className?: string; children?: React.ReactNode }>(children)) return null
  const match = /language-([^\s]+)/.exec(children.props.className ?? '')
  const lang = match?.[1]?.toLowerCase()
  if (lang !== 'html' && lang !== 'htm') return null
  const raw = String(children.props.children ?? '')
  return HTML_TAG_RE.test(raw) ? raw : null
}

/** Fenced code block wrapper: renders non-streaming `html` fences with a
 *  Preview / Code toggle over an inert `sandbox=""` iframe, and keeps every
 *  other language as a regular `<pre>`. */
export function ChatPre({
  streaming = false,
  children,
  ...props
}: ComponentPropsWithoutRef<'pre'> & { streaming?: boolean }): React.JSX.Element {
  const html = streaming ? null : extractHtmlFence(children)
  const [mode, setMode] = useState<'preview' | 'code'>('preview')

  if (!html) {
    return <pre {...props}>{children}</pre>
  }

  return (
    <div className="chat-html-block" data-mode={mode}>
      <div className="chat-html-bar">
        <span className="chat-html-label">HTML</span>
        <div className="chat-html-tabs" role="tablist" aria-label="HTML block view">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'preview'}
            className="chat-html-tab"
            data-active={mode === 'preview' ? 'true' : undefined}
            onClick={() => setMode('preview')}
          >
            <EyeIcon aria-hidden="true" />
            Preview
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'code'}
            className="chat-html-tab"
            data-active={mode === 'code' ? 'true' : undefined}
            onClick={() => setMode('code')}
          >
            <CodeBracketIcon aria-hidden="true" />
            Code
          </button>
        </div>
      </div>
      {mode === 'preview' ? (
        <iframe
          className="chat-html-frame"
          sandbox=""
          srcDoc={buildHtmlPreviewDoc(html)}
          title="HTML preview"
        />
      ) : (
        <pre {...props}>{children}</pre>
      )}
    </div>
  )
}
