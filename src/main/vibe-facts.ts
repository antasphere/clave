/**
 * What Clave asks Mistral Vibe with no conversation open: the models its
 * account offers and how much of the plan is used. The CLI lists neither
 * (vibe 3.2.7 has no command for them), so both are read from a session of
 * its protocol binary that never runs a turn: `vibe-acp` opens one, the
 * answer names the models with the thinking levels of each, `_account/read`
 * says the plan's budget, and the session is deleted by Vibe's own method.
 * No prompt is sent, so nothing is spent; Clave never touches the credential.
 *
 * No Electron here, and the protocol adapter and the login shell's
 * environment are loaded on first use: the settings source imports this at
 * boot and its graph must not reach the terminal backend
 * (`settings/boot-graph.test.ts`).
 */
import { existsSync, lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ModelOption } from '../shared/session-model'
import { vibeAcpProgram, vibeSessionDir } from '../shared/vibe'
import { findExecutable } from './shell-launch'
import { launchProfileManager } from './launch-profile-manager'
import { vibeHome } from './vibe-cli'
import {
  AccountUsageManager,
  type UsageError,
  type UsageLimits,
  type UsageWindow
} from './usage-manager'

/** The whole read: a process start, a session opened and deleted (six
 *  seconds measured on a loaded machine). */
const TIMEOUT_MS = 30_000
const SIGN_IN = 'Sign in to Vibe to see its usage: run vibe --setup in a terminal.'
const NOT_INSTALLED = 'Mistral Vibe is not installed on this machine.'
const UNREACHED = 'Could not read Vibe usage. Check your connection, then retry.'
const UNREAD = "Vibe could not read the plan's usage this time. Retry in a moment."
/** The protocol's code for a request refused for lack of a sign-in. */
const ACP_AUTH_REQUIRED = -32000

interface ReadOptions {
  /** The login shell's environment when omitted. */
  env?: Record<string, string>
  /** The protocol binary: `vibe-acp`, or the one beside the profile's `vibe`. */
  command?: string
}

/** Why a read gave nothing: the binary is not there, Vibe has no sign-in, or
 *  it did not answer. */
export class VibeReadError extends Error {
  constructor(
    readonly kind: 'missing' | 'sign-in' | 'failed',
    message: string
  ) {
    super(message)
  }
}

export interface VibeFacts {
  /** The models of the account, each with its own thinking levels. */
  models: ModelOption[]
  /** `_account/read`'s answer, undefined when Vibe refused it. */
  account: unknown
}

/** An empty folder of this process's own: Vibe reads project configuration
 *  from where it runs, and the temp folder of a shared machine is anybody's.
 *  Made again when the system reaped it. */
let privateCwd: string | undefined
function ownFolder(): string {
  if (!privateCwd || !existsSync(privateCwd))
    privateCwd = mkdtempSync(join(tmpdir(), 'clave-vibe-'))
  return privateCwd
}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Whether a folder holds nothing but what a session that never ran leaves:
 *  folders, and Vibe's empty key file. A link, or any other file, is somebody
 *  else's. */
function onlyStub(dir: string): boolean {
  for (const name of readdirSync(dir)) {
    const entry = join(dir, name)
    const stat = lstatSync(entry)
    if (stat.isDirectory()) {
      if (!onlyStub(entry)) return false
    } else if (!stat.isFile() || name !== '.install-keys.json' || stat.size > 2) return false
  }
  return true
}

/**
 * The folder a read leaves behind, removed. vibe-acp 3.2.7 writes one per
 * session when it opens it (`logs/session/plugins/data/<id>`: an empty key
 * file and an empty folder), and neither its close nor its delete takes it
 * away (measured on 19 December 2026), so a read every few minutes would
 * fill the person's Vibe home with empty folders. Only the folder of the
 * session this process opened and deleted, only while it holds nothing but
 * that stub, and never one whose session Vibe wrote: anything else stays.
 */
export function removeReadStub(home: string, sessionId: string): boolean {
  if (!SESSION_ID.test(sessionId)) return false
  try {
    if (existsSync(vibeSessionDir(home, sessionId))) return false
    const dir = join(home, 'logs', 'session', 'plugins', 'data', sessionId)
    if (!lstatSync(dir).isDirectory() || !onlyStub(dir)) return false
    rmSync(dir, { recursive: true })
    return true
  } catch {
    return false
  }
}

/** One read: the models and the account, from a session that is opened,
 *  asked and deleted. Rejects with a `VibeReadError`. */
export async function readVibeFacts(options: ReadOptions = {}): Promise<VibeFacts> {
  const env = options.env ?? (await import('./sessions/adapters/pty-backend')).getLoginShellEnv()
  const command = options.command ?? 'vibe-acp'
  // Windows resolves the name itself: the lookup reads POSIX paths only.
  const file = process.platform === 'win32' ? command : findExecutable(command, env.PATH)
  if (!file) throw new VibeReadError('missing', NOT_INSTALLED)
  const { withThrowawaySession, acpModelOptions } = await import('./sessions/adapters/acp-adapter')
  const { AcpRpcError } = await import('./sessions/adapters/acp-client')
  let opened: string | undefined
  try {
    return await withThrowawaySession(
      { command: [file], env },
      ownFolder(),
      async (session) => {
        opened = session.sessionId
        const models = acpModelOptions(session.opened.configOptions)
        // The budget is one read more on the same session; a Vibe that
        // refuses it still listed its models.
        const account = await session
          .request('_account/read', { sessionId: session.sessionId })
          .catch(() => undefined)
        await session.request('_session/delete', { sessionId: session.sessionId }).catch(() => {})
        return { models, account }
      },
      TIMEOUT_MS
    )
  } catch (error) {
    if (error instanceof VibeReadError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new VibeReadError('missing', NOT_INSTALLED)
    if (error instanceof AcpRpcError && error.code === ACP_AUTH_REQUIRED)
      throw new VibeReadError('sign-in', SIGN_IN)
    throw new VibeReadError('failed', error instanceof Error ? error.message : String(error))
  } finally {
    if (opened) removeReadStub(vibeHome(env), opened)
  }
}

/** The protocol binary of the profile a launch would resolve, as the chat
 *  runs it. */
export function vibeAcpCommand(): string {
  try {
    return vibeAcpProgram(launchProfileManager.resolve('vibe').command[0])
  } catch {
    // A default naming a profile that is gone: the launch says so, a read need not.
    return 'vibe-acp'
  }
}

/** A read serves the launcher's list and the usage line alike, and both ask
 *  at the same moments (a menu opens, a turn ends): one process for the two,
 *  and for whoever asks within the minute. A read that failed is not kept:
 *  each asker has its own clock for that. */
const SHARED_MS = 60_000
let shared: { at: number; facts: Promise<VibeFacts> } | undefined
export function vibeFacts(
  read: () => Promise<VibeFacts> = () => readVibeFacts({ command: vibeAcpCommand() })
): Promise<VibeFacts> {
  if (shared && Date.now() - shared.at < SHARED_MS) return shared.facts
  const facts = read()
  const mine = { at: Date.now(), facts }
  shared = mine
  facts.catch(() => {
    if (shared === mine) shared = undefined
  })
  return facts
}
/** Test seam: forget the shared read. */
export function resetVibeFacts(): void {
  shared = undefined
}

/** The models, each with its levels. Rejects when none can be read. */
export async function listVibeModels(
  read: () => Promise<VibeFacts> = vibeFacts
): Promise<ModelOption[]> {
  const { models } = await read()
  if (models.length === 0) throw new Error('Vibe could not list its models')
  return models
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

/**
 * `_account/read`'s answer (vibe-acp 3.2.7) as the plan's one window: the
 * monthly allowance (`budget.usagePercentage`, a percentage already, and
 * `budget.resetAt`). Past 100 % a plan with pay-as-you-go keeps running and
 * bills the rest (`budget.paygEnabled`), which the window's label says.
 *
 * With no budget, what is said follows Vibe's own rule for its `/usage`
 * (`acp/commands/controller.py`), since the same answer has several causes:
 *  - no key, or one that was refused: the sign-in, an error;
 *  - no plan named: nothing to show, and why (a plan and a Mistral model);
 *  - an API key or a Codestral key: billed per use, no plan usage;
 *  - `unavailable` with a plan: the model Vibe starts on is not one of
 *    Mistral's, and its plan counts those alone. A retry changes nothing;
 *  - a Team plan: its usage is the admin's to see;
 *  - any other plan that is ready: Vibe could not read the usage this time
 *    (its billing read failed or came late). That is an error with a retry,
 *    never a fact about the plan: Vibe answers a plan with no allowance the
 *    same way, and Clave cannot tell them apart.
 */
export function normalizeVibeLimits(value: unknown, now = Date.now()): UsageLimits | UsageError {
  const account = record(value)
  const status = account.status
  // An answer that names none of Vibe's four states says nothing to read.
  if (!['ready', 'unavailable', 'missing_key', 'unauthorized'].includes(status as string))
    return { error: UNREACHED }
  const plan = record(account.plan)
  const named = (word: unknown): string => (typeof word === 'string' ? word.trim() : '')
  const title = named(plan.title) || named(plan.name)
  const budget = record(account.budget)
  const used = budget.usagePercentage
  if (typeof used === 'number' && Number.isFinite(used)) {
    const resetsAt = typeof budget.resetAt === 'string' ? Date.parse(budget.resetAt) : NaN
    const billed = budget.paygEnabled === true ? ' (pay-as-you-go past it)' : ''
    const window: UsageWindow = {
      key: 'vibe-monthly',
      label: `${title ? `Monthly · ${title}` : 'Monthly'}${billed}`,
      kind: 'monthly',
      scope: null,
      usedPercentage: Math.max(0, Math.min(100, used)),
      resetsAt: Number.isFinite(resetsAt) ? resetsAt : null,
      severity: null
    }
    return { windows: [window], fetchedAt: now }
  }
  if (status === 'missing_key' || status === 'unauthorized') return { error: SIGN_IN }
  const nothing = (message: string): UsageLimits => ({ windows: [], fetchedAt: now, message })
  if (account.plan === null || account.plan === undefined || typeof account.plan !== 'object')
    return nothing('Vibe has no plan usage to show: it needs a Vibe plan and a Mistral model.')
  if (plan.kind === 'api')
    return nothing('Vibe is using an API key, billed per use. Plan limits do not apply.')
  if (plan.kind === 'mistral_code')
    return nothing('A Codestral key has no Vibe plan usage to show.')
  if (status === 'unavailable')
    return nothing(
      'Vibe counts plan usage for Mistral models only. Set a Mistral model as its default to see it.'
    )
  if ([plan.name, plan.title].some((word) => named(word).toUpperCase() === 'TEAM'))
    return nothing("Vibe could not read the Team plan's usage. Its admin can see it.")
  return { error: UNREAD }
}

/** The plan's limits, from the shared read. A read that gave an error is
 *  not shared on: whoever asks next (the page's Retry) reads again. */
export async function readVibeLimits(
  read: () => Promise<VibeFacts> = vibeFacts,
  forget: () => void = resetVibeFacts
): Promise<UsageLimits | UsageError> {
  try {
    const { account } = await read()
    const limits = account === undefined ? { error: UNREACHED } : normalizeVibeLimits(account)
    if ('error' in limits) forget()
    return limits
  } catch (error) {
    if (error instanceof VibeReadError && error.kind !== 'failed') return { error: error.message }
    return { error: UNREACHED }
  }
}

export const VIBE_ACCOUNT_ID = 'default'

/** One account, the CLI's own sign-in. No clock of its own: each read is a
 *  process, so it is read when a window looks, at most every five minutes
 *  unless forced. */
export const vibeUsageManager = new AccountUsageManager(
  {
    ids: () => [VIBE_ACCOUNT_ID],
    exists: (id) => id === VIBE_ACCOUNT_ID,
    read: () => readVibeLimits()
  },
  VIBE_ACCOUNT_ID
)
