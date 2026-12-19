import { useEffect, useState, type ReactElement } from 'react'
import { ArrowPathIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import type { UsageWindow, CodexAccount } from '../../../../preload/index.d'
import { LOCAL_SERVER_ID } from '@clave/contract/fleet'
import {
  billsPerUse,
  OTHER_SESSIONS_WORDS,
  harnessUsageText,
  type HarnessUsageBilling,
  type HarnessUsageRange,
  type UsageHarness
} from '@clave/contract/settings/harness-usage-view'
import { ensureHarnessUsage, useHarnessUsage } from '../../store/harness-usage-store'
import {
  codexUsageStore,
  claudeUsageStore,
  USAGE_PROVIDER_LABELS,
  useUsageNavigation,
  useClaudeAccountsUsage,
  useCodexAccountsUsage,
  refreshAllUsage,
  summarize,
  useAntigravityUsageStore,
  useVibeUsageStore,
  tightestWindow,
  isWeeklyWindow,
  formatResetAt,
  formatResetIn,
  formatAge,
  capLevel,
  columnLabel,
  type AccountUsageSummary
} from '../../store/usage-store'
import {
  useClaudeProfileStore,
  describeClaudeProfileAuth,
  type ClaudeProfile
} from '../../store/claude-profile-store'
import { ClaudeLogo, CodexLogo, AntigravityLogo, PiLogo, OpenCodeLogo } from '../icons/cli-logos'
import { MistralLogo } from '../icons/provider-logos'
import { useCodexAccountStore, describeCodexAccountAuth } from '../../store/codex-account-store'
import { SettingsCallout, SettingsRow, SettingsSection } from '../settings/primitives'
import { UsageColumn } from './UsageColumn'
import { useNow } from '../../lib/use-now'

export type Tool = 'claude' | 'codex' | 'antigravity' | 'vibe' | 'pi' | 'opencode'

const TOOLS: { key: Tool; label: string; Logo: (p: { className?: string }) => ReactElement }[] = [
  { key: 'claude', label: 'Claude Code', Logo: ClaudeLogo },
  { key: 'codex', label: 'Codex', Logo: CodexLogo },
  { key: 'antigravity', label: 'Antigravity', Logo: AntigravityLogo },
  { key: 'vibe', label: 'Vibe', Logo: MistralLogo },
  { key: 'pi', label: 'Pi', Logo: PiLogo },
  // PRDCT-4551: OpenCode's usage, per connection, as Pi's.
  { key: 'opencode', label: 'OpenCode', Logo: OpenCodeLogo }
]

/** The provider switch: the side panel's tab bar, at page width. `tools`
 *  narrows it to the providers a machine can answer for (a server reads
 *  Claude and Codex only). */
export function ToolToggle({
  tool,
  onChange,
  tools
}: {
  tool: Tool
  onChange: (t: Tool) => void
  tools?: readonly Tool[]
}): ReactElement {
  const shown = tools ? TOOLS.filter((t) => tools.includes(t.key)) : TOOLS
  return (
    <div className="launcher-panel">
      <div className="launcher-row">
        {shown.map(({ key, label, Logo }, index) => {
          const active = key === tool
          return (
            <div key={key} className="contents">
              {index > 0 && <span className="launcher-sep" />}
              <button
                onClick={() => onChange(key)}
                className="panel-tab flex-1 justify-center"
                data-selected={active ? 'true' : undefined}
                aria-pressed={active}
              >
                <Logo className="w-3.5 h-3.5 flex-shrink-0" />
                {label}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ── The quota overview ──────────────────────────────────────────────────────
//
// One page per provider, read top to bottom in the order the questions get
// asked: which weekly limit resets next and which one is closest to running
// out (two tiles), how every account's weekly caps compare (the main chart),
// and the 5-hour session block (a second, smaller chart). The accounts sit in
// the same order in both charts: the soonest weekly reset first.

export type QuotaProvider = 'claude' | 'codex' | 'antigravity' | 'vibe'

/** The cap that decides a provider's period: the week for most, the month for
 *  Vibe, whose plan meters one monthly allowance. */
type Period = 'weekly' | 'monthly'
const PERIOD_WORDS: Record<Period, { title: string; description: string }> = {
  weekly: {
    title: 'Weekly limits',
    description: 'The caps that decide your week, per account. Soonest reset first.'
  },
  monthly: {
    title: 'Monthly limit',
    description: "The plan's allowance for the month."
  }
}
/** Whether a window is the cap of `period`, by the service's own kind. */
function ofPeriod(period: Period): (w: UsageWindow) => boolean {
  return period === 'weekly' ? isWeeklyWindow : (w) => w.kind === 'monthly'
}

/** One account as the overview needs it: who it is and what its read says. */
interface AccountRead {
  id: string
  label: string
  auth: string
  summary: AccountUsageSummary | undefined
}

function windowsOf(account: AccountRead): UsageWindow[] {
  return account.summary?.status === 'error' ? [] : (account.summary?.windows ?? [])
}

/** The weekly caps (and anything longer than a session the service invents);
 *  the 5-hour session block is `sessionOf`. */
function weeklyOf(account: AccountRead): UsageWindow[] {
  return windowsOf(account).filter((w) => w.kind !== 'session')
}
function sessionOf(account: AccountRead): UsageWindow[] {
  return windowsOf(account).filter((w) => w.kind === 'session')
}

/** The soonest reset among an account's caps of `period`, or Infinity. */
function nextPeriodReset(account: AccountRead, period: Period): number {
  const resets = weeklyOf(account)
    .filter(ofPeriod(period))
    .map((w) => w.resetsAt)
    .filter((at): at is number => at != null)
  return resets.length > 0 ? Math.min(...resets) : Number.POSITIVE_INFINITY
}

/** The accounts in the order both charts draw them: the next weekly reset
 *  first, an account that could not be read last, the Connections page's order
 *  breaking ties. */
function orderAccounts(accounts: AccountRead[], period: Period): AccountRead[] {
  return accounts
    .map((account, index) => ({ account, index }))
    .sort((a, b) => {
      const failedA = a.account.summary?.status === 'error' ? 1 : 0
      const failedB = b.account.summary?.status === 'error' ? 1 : 0
      if (failedA !== failedB) return failedA - failedB
      const resetA = nextPeriodReset(a.account, period)
      const resetB = nextPeriodReset(b.account, period)
      if (resetA !== resetB) return resetA < resetB ? -1 : 1
      return a.index - b.index
    })
    .map(({ account }) => account)
}

/** One account's group in a chart: its columns, then its name under them. */
function AccountGroup({
  provider,
  account,
  windows,
  now,
  primary,
  period
}: {
  provider: QuotaProvider
  account: AccountRead
  windows: UsageWindow[]
  now: number
  period: Period
  /** The weekly chart: the group that stands for the account in the tests
   *  and carries its credential. */
  primary: boolean
}): ReactElement {
  const status = account.summary?.status ?? 'idle'
  const accountAttr = primary
    ? provider === 'claude'
      ? { 'data-claude-account-usage': account.id }
      : provider === 'codex'
        ? { 'data-codex-account-usage': account.id }
        : provider === 'vibe'
          ? { 'data-vibe-account-usage': account.id }
          : { 'data-antigravity-account-usage': account.id }
    : {}
  const soonest = windows
    .filter(ofPeriod(period))
    .map((w) => w.resetsAt)
    .filter((at): at is number => at != null)
  const resetAt = primary && soonest.length > 0 ? formatResetAt(Math.min(...soonest)) : null
  return (
    <div className="usage-chart-group" data-usage-account={account.id} {...accountAttr}>
      <div className="usage-chart-columns">
        {windows.length > 0 ? (
          windows.map((w) => <UsageColumn key={w.key} window={w} now={now} />)
        ) : status === 'loading' || status === 'idle' ? (
          <span className="usage-column-placeholder animate-pulse" aria-label="Reading usage" />
        ) : (
          <span className="usage-chart-empty">
            {status === 'error'
              ? 'Could not be read'
              : primary
                ? (account.summary?.message ?? 'No limits reported')
                : 'No session limit'}
          </span>
        )}
      </div>
      <div className="usage-chart-caption">
        <span className="usage-chart-account" title={account.label}>
          {account.label}
        </span>
        {primary && account.auth !== account.label && (
          <span className="usage-chart-meta">{account.auth}</span>
        )}
        {resetAt && <span className="usage-chart-meta">Resets {resetAt}</span>}
      </div>
    </div>
  )
}

/** A chart: one group per account, every column on the same 0–100% scale,
 *  so a glance across the row compares every account's caps. */
function UsageChart({
  provider,
  accounts,
  pick,
  primary,
  kind,
  now,
  period
}: {
  provider: QuotaProvider
  accounts: AccountRead[]
  pick: (account: AccountRead) => UsageWindow[]
  primary: boolean
  kind: Period | 'session'
  now: number
  period: Period
}): ReactElement {
  return (
    <div className="settings-card usage-chart" data-usage-chart={kind}>
      <div className="usage-chart-plot">
        {accounts.map((account) => (
          <AccountGroup
            key={account.id}
            provider={provider}
            account={account}
            windows={pick(account)}
            now={now}
            primary={primary}
            period={period}
          />
        ))}
      </div>
    </div>
  )
}

/** A headline number: the question it answers, the answer, whose it is.
 *  Shared with the Activity page's headlines. */
export function StatTile({
  label,
  value,
  detail,
  level,
  full = false,
  hint
}: {
  label: string
  value: string
  detail: string
  level?: 'normal' | 'warning' | 'critical'
  /** At its limit already: the value says so, the warning icon would repeat it. */
  full?: boolean
  /** The tile's plain definition, as a native tooltip. */
  hint?: string
}): ReactElement {
  return (
    <div className="settings-card" data-level={level} title={hint}>
      {/* One child, so the card's row seams never cut the tile. */}
      <div className="usage-tile">
        <span className="usage-tile-label">{label}</span>
        <span className="usage-tile-value">
          {level === 'critical' && !full && <ExclamationTriangleIcon aria-hidden />}
          {value}
        </span>
        <span className="usage-tile-detail">{detail}</span>
      </div>
    </div>
  )
}

/** The two questions first: which weekly limit resets next, and which cap
 *  is closest to stopping you. */
function QuotaHeadlines({
  accounts,
  now,
  period
}: {
  accounts: AccountRead[]
  now: number
  period: Period
}): ReactElement {
  const weekly = accounts.flatMap((account) =>
    weeklyOf(account)
      .filter(ofPeriod(period))
      .map((w) => ({ account, w }))
  )
  const next = weekly
    .filter(({ w }) => w.resetsAt != null)
    .sort((a, b) => (a.w.resetsAt ?? 0) - (b.w.resetsAt ?? 0))[0]
  const every = accounts.flatMap((account) => windowsOf(account).map((w) => ({ account, w })))
  const closest = every.sort((a, b) => {
    const tight = tightestWindow([a.w, b.w])
    return tight === a.w ? -1 : tight === b.w ? 1 : 0
  })[0]
  return (
    <div className="usage-tiles" data-usage-headlines>
      <StatTile
        label={`Next ${period} reset`}
        value={next ? (formatResetIn(next.w.resetsAt, now) ?? '—') : '—'}
        detail={
          next
            ? `${next.account.label} · ${columnLabel(next.w)} · ${formatResetAt(next.w.resetsAt)}`
            : `No ${period} limit read yet`
        }
      />
      <StatTile
        label="Closest to its limit"
        value={closest ? `${Math.round(closest.w.usedPercentage)}% used` : '—'}
        level={closest ? capLevel(closest.w) : undefined}
        full={!!closest && closest.w.usedPercentage >= 100}
        detail={
          closest
            ? `${closest.account.label} · ${closest.w.label}${
                closest.w.resetsAt != null
                  ? ` · resets ${formatResetIn(closest.w.resetsAt, now)}`
                  : ''
              }`
            : 'No limit read yet'
        }
      />
    </div>
  )
}

/** A provider's whole overview: the headlines, the weekly chart, the session
 *  chart, then whatever could not be read, each with its reason. The reads
 *  come from the caller (`byAccount`, `load`): this Mac's per-account stores
 *  on the Usage page, a server's settings when the machine picker names one. */
export function QuotaOverview({
  provider,
  accounts: listed,
  byAccount,
  load,
  onRetry,
  period = 'weekly'
}: {
  provider: QuotaProvider
  accounts: { id: string; label: string; auth: string }[]
  byAccount: Record<string, AccountUsageSummary>
  /** Ask for an account's read once (the cache when fresh, never forced). */
  load: (accountId: string) => void
  onRetry: () => void
  /** The cap the page leads with and dates its resets by. */
  period?: Period
}): ReactElement {
  const now = useNow()

  // Every account's read has been asked once: the cache when it is fresh, a
  // read when it is not. Never forced — that is the Refresh.
  const ids = listed.map((a) => a.id).join('|')
  useEffect(() => {
    for (const { id } of listed) load(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the id list
  }, [provider, ids])

  const accounts = orderAccounts(
    listed.map((a) => ({ ...a, summary: byAccount[a.id] })),
    period
  )
  const failed = accounts.filter((a) => a.summary?.status === 'error')
  const anySession = accounts.some((a) => sessionOf(a).length > 0)

  return (
    <div className="space-y-8">
      <QuotaHeadlines accounts={accounts} now={now} period={period} />
      <SettingsSection
        title={PERIOD_WORDS[period].title}
        description={PERIOD_WORDS[period].description}
      >
        <UsageChart
          provider={provider}
          accounts={accounts}
          pick={weeklyOf}
          primary
          kind={period}
          now={now}
          period={period}
        />
      </SettingsSection>
      {anySession && (
        <SettingsSection
          title="5-hour session"
          description="The rolling block that refills every five hours."
        >
          <UsageChart
            provider={provider}
            accounts={accounts}
            pick={sessionOf}
            primary={false}
            kind="session"
            now={now}
            period={period}
          />
        </SettingsSection>
      )}
      {failed.length > 0 && (
        <div className="space-y-2" data-usage-errors>
          {failed.map((account) => (
            <SettingsCallout
              key={account.id}
              tone="danger"
              title={account.label}
              text={account.summary?.error ?? 'Usage could not be read.'}
              actions={
                <button className="btn-secondary" onClick={onRetry}>
                  Retry
                </button>
              }
            />
          ))}
        </div>
      )}
    </div>
  )
}

/** The Claude accounts, in the Connections page's order. */
function useClaudeAccountList(): { id: string; label: string; auth: string }[] {
  const profiles = useClaudeProfileStore((s) => s.profiles)
  return profiles.map((p: ClaudeProfile) => ({
    id: p.id,
    label: p.label,
    auth: describeClaudeProfileAuth(p)
  }))
}

function useCodexAccountList(): { id: string; label: string; auth: string }[] {
  const accounts = useCodexAccountStore((s) => s.accounts)
  return accounts.map((a: CodexAccount) => ({
    id: a.id,
    label: a.label,
    auth: describeCodexAccountAuth(a)
  }))
}

const ANTIGRAVITY_ACCOUNTS = [{ id: 'default', label: 'Antigravity', auth: 'CLI sign-in' }]
const VIBE_ACCOUNTS = [{ id: 'default', label: 'Vibe', auth: 'CLI sign-in' }]

/** The page's one Refresh, in its header: every account of the provider on
 *  screen read live, and whatever else has already been read (another
 *  provider's accounts, the Pi ranges) with it. A provider never looked at is
 *  not started for it — a Codex read is a process. Beside it, how old the
 *  numbers on screen are, so a refresh is seen to have happened. */
export function UsageRefresh(): ReactElement {
  const tool = useUsageNavigation((s) => s.provider) ?? 'claude'
  const claude = useClaudeProfileStore((s) => s.profiles)
  const codex = useCodexAccountStore((s) => s.accounts)
  const claudeUsage = useClaudeAccountsUsage((s) => s.byAccount)
  const codexUsage = useCodexAccountsUsage((s) => s.byAccount)
  const antigravity = useAntigravityUsageStore()
  const vibe = useVibeUsageStore()
  const [busy, setBusy] = useState(false)
  const now = useNow(15_000)

  const seen = (usage: Record<string, AccountUsageSummary>, id: string): boolean =>
    usage[id] != null && usage[id].status !== 'idle'
  const refresh = (): void => {
    setBusy(true)
    void refreshAllUsage(
      claude.map((p) => p.id).filter((id) => tool === 'claude' || seen(claudeUsage, id)),
      codex.map((a) => a.id).filter((id) => tool === 'codex' || seen(codexUsage, id)),
      tool === 'antigravity' || antigravity.status !== 'idle',
      tool === 'vibe' || vibe.status !== 'idle'
    ).finally(() => setBusy(false))
  }

  const visible =
    tool === 'claude'
      ? claude.map((p) => claudeUsage[p.id])
      : tool === 'codex'
        ? codex.map((a) => codexUsage[a.id])
        : tool === 'antigravity'
          ? [summarize(antigravity)]
          : tool === 'vibe'
            ? [summarize(vibe)]
            : []
  const reads = visible
    .map((s) => s?.fetchedAt)
    .filter((at): at is number => typeof at === 'number')
  const spinning = busy || visible.some((s) => s?.refreshing)
  const age = reads.length > 0 ? formatAge(Math.min(...reads), now) : null

  return (
    <div className="flex items-center gap-2" data-usage-refresh>
      {age && (
        <span className="text-xs text-text-tertiary tabular-nums" data-usage-age>
          {spinning ? 'Reading…' : `Updated ${age}`}
        </span>
      )}
      <button
        onClick={refresh}
        disabled={spinning}
        className="btn-secondary"
        aria-label="Refresh usage"
        title="Read every account again now"
      >
        <ArrowPathIcon className={`w-3.5 h-3.5 ${spinning ? 'animate-spin' : ''}`} />
        Refresh
      </button>
    </div>
  )
}

/** What a row's billing means, said under its name (PRDCT-4551). */
const BILLING_WORDS: Record<HarnessUsageBilling, string> = {
  plan: 'Coding plan: billed by the plan, not per token',
  local: 'Local model: nothing billed',
  payPerUse: 'Pay per use: the cost the harness computed',
  signIn: 'No cost said: not known to be billed per use (a plan, another provider, or a mix)'
}

/** A row's description: the sign-in says it is the sign-in, then its billing. */
function billingWords(row: {
  connectionId: string | null
  billing: HarnessUsageBilling
  other?: boolean
}): string {
  // "Other sessions" (PRDCT-4551): what it is, in one plain sentence.
  if (row.other) return OTHER_SESSIONS_WORDS
  return row.connectionId === null
    ? `The harness's own sign-in, on no stored connection. ${BILLING_WORDS[row.billing]}`
    : BILLING_WORDS[row.billing]
}

/**
 * Pi's or OpenCode's page (PRDCT-4551): each stored connection that serves
 * it, the harness's own sign-in, then each removed connection with past
 * usage under the label it had; each row its one line and its figures, over
 * the range picked. Read from the harnesses' own records on the machine that
 * runs the tabs.
 */
function HarnessUsagePage({ harness }: { harness: UsageHarness }): ReactElement {
  const [range, setRange] = useState<HarnessUsageRange>('today')
  const entry = useHarnessUsage(LOCAL_SERVER_ID, range)
  useEffect(() => {
    void ensureHarnessUsage(LOCAL_SERVER_ID, range)
  }, [range])
  const number = (value: number): string => new Intl.NumberFormat().format(value)
  const rows = (entry?.view?.rows ?? []).filter((row) => row.harness === harness)
  const unavailable = entry?.view?.unavailable.find((u) => u.harness === harness)
  const name = USAGE_PROVIDER_LABELS[harness]
  return (
    <>
      <div className="settings-row">
        <div className="segmented">
          {(
            [
              ['today', 'Today'],
              ['7d', '7d'],
              ['30d', '30d'],
              ['all', 'All']
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              className="segmented-item"
              data-active={range === id ? 'true' : undefined}
              onClick={() => setRange(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {unavailable && <SettingsCallout inset text={unavailable.reason} />}
      {/* The host still reads this harness (OpenCode's first read): the rows
          below are what it had, and they fill in. */}
      {entry?.view?.reading?.includes(harness) && (
        <SettingsRow label={`Reading ${name}'s records…`} />
      )}
      {entry?.status === 'error' && !entry.view ? (
        <SettingsCallout
          inset
          tone="danger"
          text={`${name} usage could not be read.`}
          actions={
            <button
              className="btn-secondary"
              onClick={() => void ensureHarnessUsage(LOCAL_SERVER_ID, range, { force: true })}
            >
              Retry
            </button>
          }
        />
      ) : !entry?.view ? (
        <SettingsRow label={`Reading ${name}'s records…`} />
      ) : (
        rows.map((row) => {
          const figures: [string, string][] = [
            ['Requests', number(row.requests)],
            ['Sessions', number(row.sessions)],
            ['Input', number(row.input)],
            ['Output', number(row.output)],
            ['Cache read', number(row.cacheRead)],
            ['Cache write', number(row.cacheWrite)],
            ['Total tokens', number(row.totalTokens)],
            // A cost only where it is billed per use (`billsPerUse`).
            ...(billsPerUse(row.billing)
              ? ([['Cost', `$${row.cost.toFixed(4)}`]] as [string, string][])
              : [])
          ]
          return (
            <div
              key={`${row.connectionId ?? (row.other ? 'other' : 'sign-in')}`}
              data-harness-usage-row={row.connectionId ?? (row.other ? 'other' : 'sign-in')}
              data-removed={row.removed ? 'true' : undefined}
            >
              <SettingsRow
                label={row.removed ? `${row.label} (removed)` : row.label}
                description={billingWords(row)}
              >
                <span className="settings-row-value" data-harness-usage-line>
                  {harnessUsageText(row, row.billing, range)}
                </span>
              </SettingsRow>
              <div className="px-3.5 pb-3 grid grid-cols-4 gap-x-4 gap-y-1">
                {figures.map(([label, value]) => (
                  <span key={label} className="text-xs text-text-tertiary tabular-nums">
                    {label} <span className="text-text-secondary">{value}</span>
                  </span>
                ))}
              </div>
            </div>
          )
        })
      )}
    </>
  )
}

/** Usage limits content — embedded in the settings page's Usage section. */
export function UsagePanel(): ReactElement {
  const tool = useUsageNavigation((s) => s.provider) ?? 'claude'
  const setTool = useUsageNavigation((s) => s.select)
  const claude = useClaudeAccountList()
  const codex = useCodexAccountList()
  const claudeByAccount = useClaudeAccountsUsage((s) => s.byAccount)
  const codexByAccount = useCodexAccountsUsage((s) => s.byAccount)
  const antigravity = useAntigravityUsageStore()
  const vibe = useVibeUsageStore()
  const retry = (provider: QuotaProvider): void => {
    if (provider === 'antigravity') {
      void antigravity.load({ force: true })
      return
    }
    if (provider === 'vibe') {
      void vibe.load({ force: true })
      return
    }
    void refreshAllUsage(
      provider === 'claude' ? claude.map((a) => a.id) : [],
      provider === 'codex' ? codex.map((a) => a.id) : []
    )
  }

  return (
    <div className="space-y-6" data-usage-provider={tool}>
      <ToolToggle tool={tool} onChange={setTool} />
      {tool === 'claude' ? (
        <QuotaOverview
          provider="claude"
          accounts={claude}
          byAccount={claudeByAccount}
          load={(id) => void claudeUsageStore(id).getState().load()}
          onRetry={() => retry('claude')}
        />
      ) : tool === 'codex' ? (
        <QuotaOverview
          provider="codex"
          accounts={codex}
          byAccount={codexByAccount}
          load={(id) => void codexUsageStore(id).getState().load()}
          onRetry={() => retry('codex')}
        />
      ) : tool === 'antigravity' ? (
        <QuotaOverview
          provider="antigravity"
          accounts={ANTIGRAVITY_ACCOUNTS}
          byAccount={{ default: summarize(antigravity) }}
          load={() => void antigravity.load()}
          onRetry={() => retry('antigravity')}
        />
      ) : tool === 'vibe' ? (
        <QuotaOverview
          provider="vibe"
          accounts={VIBE_ACCOUNTS}
          byAccount={{ default: summarize(vibe) }}
          load={() => void vibe.load()}
          onRetry={() => retry('vibe')}
          period="monthly"
        />
      ) : (
        <div className="settings-card">
          <HarnessUsagePage key={tool} harness={tool} />
        </div>
      )}
    </div>
  )
}
