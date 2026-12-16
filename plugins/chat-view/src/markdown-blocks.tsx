import { Fragment, memo, useMemo, useState, type ComponentProps } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { createEntryMarkdownPlugins } from './markdown-append'
import { isPlainParagraph, nextMarkdownSplit } from './markdown-blocks-split'

const STATIC_REMARK_PLUGINS = [remarkGfm]
type ReactMarkdownProps = ComponentProps<typeof ReactMarkdown>

const MarkdownBlock = memo(function MarkdownBlock({
  text,
  streaming,
  components,
  rehypePlugins,
  urlTransform
}: {
  text: string
  streaming: boolean
  components: Components
  rehypePlugins?: ReactMarkdownProps['rehypePlugins']
  urlTransform?: ReactMarkdownProps['urlTransform']
}): React.JSX.Element {
  const plain = !components.p && isPlainParagraph(text)
  const remarkPlugins = useMemo(
    () => (streaming && !plain ? createEntryMarkdownPlugins(true) : STATIC_REMARK_PLUGINS),
    [streaming, plain]
  )
  if (plain) {
    return <p>{text.endsWith(' ') ? text.replace(/ +$/, '') : text}</p>
  }
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      urlTransform={urlTransform}
      components={components}
    >
      {text}
    </ReactMarkdown>
  )
})

/** Render an assistant entry's Markdown. When safe top-level block boundaries
 *  exist, completed prefix blocks render via memoized `<MarkdownBlock>` leaves
 *  so streaming appends only parse and reconcile the active tail block. */
export const MarkdownContent = memo(function MarkdownContent({
  text,
  streaming,
  components,
  rehypePlugins,
  urlTransform
}: {
  text: string
  streaming: boolean
  components: Components
  rehypePlugins?: ReactMarkdownProps['rehypePlugins']
  urlTransform?: ReactMarkdownProps['urlTransform']
}): React.JSX.Element {
  const [split, setSplit] = useState(() => nextMarkdownSplit(null, text))
  let current = split
  if (split.text !== text) {
    current = nextMarkdownSplit(split, text)
    setSplit(current)
  }
  const items = current.blocks ?? [text]
  const lastIndex = items.length - 1
  return (
    <>
      {items.map((block, index) => (
        <Fragment key={index}>
          {index > 0 ? '\n' : null}
          <MarkdownBlock
            text={block}
            streaming={streaming && index === lastIndex}
            components={components}
            rehypePlugins={rehypePlugins}
            urlTransform={urlTransform}
          />
        </Fragment>
      ))}
    </>
  )
})
