/** Settings → Usage's Vibe page: the plan's one monthly window, read from Vibe. */
import { beforeEach, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const noop = (): void => undefined
  const localStorage = {
    getItem: () => null,
    setItem: noop,
    removeItem: noop,
    clear: noop,
    key: () => null,
    length: 0
  }
  Object.assign(globalThis, {
    localStorage,
    window: { localStorage, addEventListener: noop, removeEventListener: noop, electronAPI: {} },
    document: { addEventListener: noop, removeEventListener: noop, visibilityState: 'visible' }
  })
})
const read = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  loads: [] as unknown[],
  retry: undefined as (() => void) | undefined
}))
vi.mock('../../store/usage-store', async (original) => {
  const real = await original<typeof import('../../store/usage-store')>()
  const nav = { provider: 'vibe', select: () => undefined }
  return {
    ...real,
    useUsageNavigation: (select: (s: typeof nav) => unknown) => select(nav),
    useVibeUsageStore: () => read.state
  }
})
vi.mock('../settings/primitives', async (original) => {
  const real = await original<typeof import('../settings/primitives')>()
  return {
    ...real,
    // The callout's actions, kept so a test can press Retry.
    SettingsCallout: (props: { text: string; actions?: { props: { onClick: () => void } } }) => {
      read.retry = props.actions?.props.onClick
      return <div data-callout>{props.text}</div>
    }
  }
})

import { renderToStaticMarkup } from 'react-dom/server'
import { TooltipProvider } from '@clave/ui/components'
import { UsagePanel } from './UsagePanel'

const render = (): string =>
  renderToStaticMarkup(
    <TooltipProvider>
      <UsagePanel />
    </TooltipProvider>
  )

const load = async (options?: unknown): Promise<void> => {
  read.loads.push(options)
}

beforeEach(() => {
  read.loads = []
  read.retry = undefined
})

it('draws the monthly window with its label and percentage, dated by its reset', () => {
  const resetsAt = Date.now() + 9 * 86_400_000
  read.state = {
    status: 'ready',
    error: null,
    load,
    data: {
      fetchedAt: Date.now(),
      windows: [
        {
          key: 'vibe-monthly',
          label: 'Monthly · Pro',
          kind: 'monthly',
          scope: null,
          usedPercentage: 42,
          resetsAt,
          severity: null
        }
      ]
    }
  }
  const html = render()
  expect(html).toContain('data-usage-provider="vibe"')
  expect(html).toContain('data-vibe-account-usage="default"')
  expect(html).toContain('data-usage-chart="monthly"')
  expect(html).toContain('Monthly limit')
  expect(html).not.toContain('Weekly limits')
  expect(html).toContain('Monthly · Pro')
  expect(html).toContain('42%')
  // The headline and the caption date the month's reset, not a week's.
  expect(html).toContain('Next monthly reset')
  expect(html).not.toContain('No monthly limit read yet')
  expect(html).toContain('Resets ')
  // One window, no session block.
  expect(html).not.toContain('data-usage-chart="session"')
  expect(column(html)).toBe(true)
})

it('offers Vibe in the provider switch, by the Mistral mark', () => {
  read.state = { status: 'idle', error: null, load, data: null }
  const html = render()
  expect(html).toMatch(/aria-pressed="true"[^>]*>(?:(?!<\/button>).)*Vibe<\/button>/)
})

it('says the sign-in error, and its Retry reads Vibe again, forced', () => {
  read.state = {
    status: 'error',
    error: 'Sign in to Vibe to see its usage: run vibe --setup in a terminal.',
    load,
    data: null
  }
  const html = render()
  expect(html).toContain('Sign in to Vibe to see its usage: run vibe --setup in a terminal.')
  expect(html).toContain('Could not be read')
  read.retry!()
  expect(read.loads).toContainEqual({ force: true })
})

/** A read that answered a message and no window. */
const said = (message: string): Record<string, unknown> => ({
  status: 'ready',
  error: null,
  load,
  data: { fetchedAt: Date.now(), windows: [], message }
})
/** Whether a usage column is drawn. */
const column = (html: string): boolean => html.includes('Monthly ·') || /\d+%/.test(html)

it('says Vibe is on an API key when it reports no window', () => {
  read.state = said('Vibe is using an API key, billed per use. Plan limits do not apply.')
  const html = render()
  expect(html).toContain('Vibe is using an API key, billed per use. Plan limits do not apply.')
  expect(html).not.toContain('data-usage-errors')
})

it("says a plan's usage could not be read this time, with its Retry and no column", () => {
  read.state = {
    status: 'error',
    error: "Vibe could not read the plan's usage this time. Retry in a moment.",
    load,
    data: null
  }
  const html = render()
  expect(html).toContain('Vibe could not read the plan&#x27;s usage this time. Retry in a moment.')
  expect(html).toContain('data-usage-errors')
  expect(column(html)).toBe(false)
  read.retry!()
  expect(read.loads).toContainEqual({ force: true })
})

it('says Vibe counts plan usage for Mistral models only, with no column and no Retry', () => {
  read.state = said(
    'Vibe counts plan usage for Mistral models only. Set a Mistral model as its default to see it.'
  )
  const html = render()
  expect(html).toContain(
    'Vibe counts plan usage for Mistral models only. Set a Mistral model as its default to see it.'
  )
  expect(column(html)).toBe(false)
  expect(html).not.toContain('data-usage-errors')
  expect(read.retry).toBeUndefined()
})
