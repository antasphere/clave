import { memo, useContext, useEffect, useMemo, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import { PhotoIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { createEntryMarkdownPlugins } from './markdown-append'
import { chatUrlTransform, rehypeSafeHtml } from './rehype-safe-html'
import {
  ChatMarkdownContext,
  DIRECT_IMAGE_URL_RE,
  resolveLocalPath,
  stripQueryHash
} from './chat-markdown-helpers'
import { ChatCode, ChatPre } from './code'
import { openLink, wantsExternal } from '../../../src/renderer/src/lib/open-link'
import { useViewSessionStore } from '../../../src/renderer/src/views/session-store'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle
} from '../../../src/renderer/src/components/ui/dialog'

const REHYPE_PLUGINS = [rehypeSafeHtml]

function useChatCwd(explicit?: string): string | undefined {
  const fromContext = useContext(ChatMarkdownContext)
  const focusedCwd = useViewSessionStore((state) => {
    if (explicit !== undefined || fromContext !== undefined) return undefined
    const id = state.focusedSessionId
    return id ? state.sessions.find((s) => s.id === id)?.cwd : undefined
  })
  return explicit ?? fromContext ?? focusedCwd
}

function labelFromSrc(src: string, alt?: string, displayPath?: string): string {
  if (alt?.trim()) return alt.trim()
  const source = displayPath || src
  if (source.startsWith('data:')) return 'Image'
  const clean = stripQueryHash(source)
  const tail = clean.split('/').filter(Boolean).pop()
  return tail || 'Image'
}

/** Inline image renderer shared by chat markdown (`![...](...)`, raw `<img>`)
 *  and tool result previews (`ToolPanel`). Resolves local/fleet paths through
 *  `readImageAsDataUrl`, handles `data:image/...` and `https://...` directly,
 *  provides click-to-enlarge dialog preview, and degrades cleanly on failure. */
export function ChatImage({
  src,
  alt,
  title,
  width,
  height,
  cwd
}: {
  src?: string
  alt?: string
  title?: string
  width?: number | string
  height?: number | string
  cwd?: string
}): React.JSX.Element {
  const effectiveCwd = useChatCwd(cwd)
  const local = useMemo(
    () => (src ? resolveLocalPath(src, effectiveCwd) : null),
    [src, effectiveCwd]
  )
  const directSrc = !local && src && DIRECT_IMAGE_URL_RE.test(src) ? src : null
  const [loaded, setLoaded] = useState<{ forKey: string; dataUrl: string | null } | null>(null)
  const [brokenFor, setBrokenFor] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  const resourceKeyStr = local?.resourcePath ?? null
  const hasReader =
    typeof window !== 'undefined' && typeof window.electronAPI?.readImageAsDataUrl === 'function'
  useEffect(() => {
    if (!resourceKeyStr || !hasReader) return
    let live = true
    void window.electronAPI.readImageAsDataUrl(resourceKeyStr).then(
      (dataUrl) => {
        if (live) setLoaded({ forKey: resourceKeyStr, dataUrl })
      },
      () => {
        if (live) setLoaded({ forKey: resourceKeyStr, dataUrl: null })
      }
    )
    return () => {
      live = false
    }
  }, [resourceKeyStr, hasReader])

  const resolvedSrc = directSrc
    ? directSrc
    : resourceKeyStr && loaded?.forKey === resourceKeyStr
      ? loaded.dataUrl
      : null
  const loading = !!resourceKeyStr && hasReader && loaded?.forKey !== resourceKeyStr
  const failed =
    !src ||
    (!directSrc && !resourceKeyStr) ||
    (!!resourceKeyStr && !hasReader) ||
    (!!resourceKeyStr && loaded?.forKey === resourceKeyStr && !loaded.dataUrl) ||
    (!!resolvedSrc && brokenFor === resolvedSrc)

  const caption = labelFromSrc(src ?? '', alt, local?.displayPath)
  const locationText = local?.displayPath ?? (src && !src.startsWith('data:') ? src : undefined)

  if (loading) {
    return (
      <span className="chat-image-fallback" role="status" data-state="loading">
        <PhotoIcon aria-hidden="true" />
        <span className="chat-image-fallback-text">{caption}</span>
      </span>
    )
  }

  if (failed || !resolvedSrc) {
    return (
      <span className="chat-image-fallback" data-state="error" title={locationText}>
        <PhotoIcon aria-hidden="true" />
        <span className="chat-image-fallback-text">
          {caption}
          {locationText && locationText !== caption && (
            <span className="chat-image-fallback-path">{locationText}</span>
          )}
        </span>
      </span>
    )
  }

  return (
    <span className="chat-image-wrap">
      <button
        type="button"
        className="chat-image-btn"
        title={title || caption}
        aria-label={`View image: ${caption}`}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setOpen(true)
        }}
      >
        <img
          src={resolvedSrc}
          alt={alt ?? ''}
          title={title}
          width={width}
          height={height}
          onError={() => setBrokenFor(resolvedSrc)}
        />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="chat-attachment-dialog chat-image-dialog">
          <div className="chat-attachment-dialog-head">
            <span className="chat-attachment-dialog-titles">
              <DialogTitle>{caption}</DialogTitle>
            </span>
            <DialogClose className="chat-turn-copy" aria-label="Close image preview">
              <XMarkIcon />
            </DialogClose>
          </div>
          {locationText && (
            <DialogDescription className="chat-attachment-dialog-path">
              {locationText}
            </DialogDescription>
          )}
          <div className="chat-attachment-dialog-body" data-kind="image">
            <img src={resolvedSrc} alt={alt ?? caption} />
          </div>
          {local?.openableLocalPath && (
            <div className="chat-prompt-actions chat-attachment-dialog-foot">
              <span className="chat-prompt-spacer" />
              <button
                type="button"
                className="chat-prompt-btn"
                onClick={() => {
                  const target = local.openableLocalPath
                  if (target) void window.electronAPI?.openPath?.(target)
                }}
              >
                Open file
              </button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </span>
  )
}

/** Shared Markdown renderer for ChatView, TerminalEntry, and FolioView.
 *  Preserves `createEntryMarkdownPlugins` streaming parser reuse while adding
 *  safe raw-HTML rendering, local/data/remote image display, `file://` link
 *  opening, and fenced HTML preview toggles. */
export const ChatMarkdown = memo(function ChatMarkdown({
  children,
  streaming = false,
  cwd,
  onError
}: {
  children: string
  streaming?: boolean
  cwd?: string
  onError: (error: unknown) => void
}): React.JSX.Element {
  const effectiveCwd = useChatCwd(cwd)
  const remarkPlugins = useMemo(() => createEntryMarkdownPlugins(streaming), [streaming])
  const components = useMemo<Components>(
    () => ({
      code: ChatCode,
      pre: ({ children: preChildren, ...rest }) => (
        <ChatPre streaming={streaming} {...rest}>
          {preChildren}
        </ChatPre>
      ),
      table: ({ children: tableChildren }) => (
        <div className="chat-table-scroll">
          <table>{tableChildren}</table>
        </div>
      ),
      img: ({ src, alt, title, width, height }) => (
        <ChatImage
          src={src}
          alt={alt}
          title={title}
          width={width}
          height={height}
          cwd={effectiveCwd}
        />
      ),
      a: ({ href, children: linkChildren }) => {
        if (href && /^(https?:|mailto:)/i.test(href)) {
          return (
            <a
              href={href}
              onClick={(event) => {
                event.preventDefault()
                void openLink(href, { external: wantsExternal(event) }).catch(onError)
              }}
            >
              {linkChildren}
            </a>
          )
        }
        if (href && /^file:/i.test(href)) {
          const resolved = resolveLocalPath(href, effectiveCwd)
          if (resolved?.openableLocalPath) {
            const target = resolved.openableLocalPath
            return (
              <a
                href={href}
                title={resolved.displayPath}
                onClick={(event) => {
                  event.preventDefault()
                  const opener = window.electronAPI?.openPath
                  if (!opener) return
                  void opener(target)
                    .then((err) => {
                      if (err) onError(new Error(err))
                    })
                    .catch(onError)
                }}
              >
                {linkChildren}
              </a>
            )
          }
        }
        return <span>{linkChildren}</span>
      }
    }),
    [effectiveCwd, onError, streaming]
  )

  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={REHYPE_PLUGINS}
      urlTransform={chatUrlTransform}
      components={components}
    >
      {children}
    </ReactMarkdown>
  )
})
