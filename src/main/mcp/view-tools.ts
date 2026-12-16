/**
 * The page tools (`clave_set_session_view`, `clave_set_group_view`,
 * `clave_add_group_terminal`) on both MCP servers: the desktop's and a Clave
 * server's own (PRDCT-4513). What both share lives here, with no Electron, so
 * the words and the rules are tested without one: the descriptions, the
 * argument shapes, and the pure checks a server applies to an address and to
 * the extra ports a page names (PRDCT-4500).
 */
import { z } from 'zod'
import { isLoopbackHost, loopbackPortOf } from '@clave/contract/forward'

export const SET_SESSION_VIEW_TOOL = 'clave_set_session_view'
export const SET_GROUP_VIEW_TOOL = 'clave_set_group_view'
export const ADD_GROUP_TERMINAL_TOOL = 'clave_add_group_terminal'

/** When a page fits and when an artefact does: every description says it, so
 *  an agent never serves a file it wrote just to show it. */
const PAGE_OR_ARTEFACT =
  'A page is something SERVED at an http address (a dev server, a dashboard, a docs site). An HTML file or folder you wrote is an artefact: clave_open_artefact (it reloads on every edit, keeps versions, and shows in every window).'

/** What a server's variants add: its own loopback reaches the window (PRDCT-4500). */
const SERVER_LOCAL =
  "The address may be this server's own (http://localhost:<port> of an app a tab runs here): the person's window reaches it through this server with no tunnel, and the app sees its own address, its cookies included. In ports, name the other localhost ports the page's scripts call (an API on another port); a localhost port no page names is not carried. https on localhost is not carried: serve it over http."

const SESSION_VIEW_HEAD =
  '"Show me the app here", "open it in a browser pane", "put the dashboard on this tab": attach a real web page to a tab. A page icon appears on the tab\'s row, and a click on it shows the page in the main pane as a small browser (back, forward, home, reload), while a click on the row itself still shows the terminal or the chat. Attaching never switches what the person is looking at.'

const SESSION_VIEW_TAIL =
  'Pass command (http addresses only) to start a hidden terminal that serves the address now; it never shows in the sidebar, stops with its tab, and its command is the page\'s start action when the address is down. url: null takes the page off and stops that terminal. sessionId "mine" is your own tab.'

export const SET_SESSION_VIEW_DESCRIPTION_DESKTOP = [
  SESSION_VIEW_HEAD,
  'Point it at an http(s) address, or at an absolute .html file path.',
  SESSION_VIEW_TAIL,
  PAGE_OR_ARTEFACT,
  'Returns { sessionId, view }.'
].join(' ')

export const SET_SESSION_VIEW_DESCRIPTION_SERVER = [
  SESSION_VIEW_HEAD,
  'Point it at an http(s) address.',
  SERVER_LOCAL,
  SESSION_VIEW_TAIL,
  PAGE_OR_ARTEFACT,
  'Returns { sessionId, view, shown }.'
].join(' ')

const GROUP_VIEW_HEAD =
  '"Make this the group\'s page", "show the board when I click the group": attach a web page to a group. A click on the group then shows the page in the main pane instead of the tiled sessions.'

const GROUP_VIEW_TAIL =
  'terminalId links the group terminal that serves it (from clave_add_group_terminal), so a down address shows a one-click start. Attaching never switches what the person is looking at: they see the page on their next click of the group. url: null detaches it.'

export const SET_GROUP_VIEW_DESCRIPTION_DESKTOP = [
  GROUP_VIEW_HEAD,
  'Point it at an http(s) address, or at an absolute .html file path.',
  GROUP_VIEW_TAIL,
  PAGE_OR_ARTEFACT,
  'Returns { groupId, view }.'
].join(' ')

export const SET_GROUP_VIEW_DESCRIPTION_SERVER = [
  GROUP_VIEW_HEAD,
  'Point it at an http(s) address.',
  SERVER_LOCAL,
  GROUP_VIEW_TAIL,
  PAGE_OR_ARTEFACT,
  'Returns { groupId, view }.'
].join(' ')

const GROUP_TERMINAL_HEAD =
  '"Keep the dev server one click away", "pin this command to the group": a saved shell command shown as a coloured icon on the group, run again on a click. It launches right away unless launch: false. serverUrl declares the address it serves; with groupView, that address also becomes the group\'s page (as clave_set_group_view with a terminalId).'

const GROUP_TERMINAL_TAIL =
  "A group's routines (the scheduled agent sessions of ADR 0004) are declared in the .clave file alone: this tool adds terminals, never routines. An HTML file you wrote needs no server: open it with clave_open_artefact. Returns { terminalId, groupId, sessionId }."

export const ADD_GROUP_TERMINAL_DESCRIPTION_DESKTOP = [
  GROUP_TERMINAL_HEAD,
  GROUP_TERMINAL_TAIL
].join(' ')

export const ADD_GROUP_TERMINAL_DESCRIPTION_SERVER = [
  GROUP_TERMINAL_HEAD,
  SERVER_LOCAL,
  GROUP_TERMINAL_TAIL
].join(' ')

// ── The argument shapes both servers register ──

const DESKTOP_URL =
  'an http(s) URL (typically a localhost dev server) or an absolute path to an .html file'
const SERVER_URL = "an http(s) URL, this server's own localhost included"

const portsArg = z
  .array(z.number().int().min(1).max(65535))
  .max(16)
  .optional()
  .describe(
    "The other localhost ports the page's scripts call (an API on another port), for a page on localhost"
  )

const groupRefArg = z.string().describe('Target group: a group id, an exact group name, or "mine"')

const sessionViewFields = {
  sessionId: z.string().describe('Target session id, or "mine" for the calling tab'),
  title: z
    .string()
    .optional()
    .describe("Short label shown in the page's header (defaults to the session name)"),
  command: z
    .string()
    .optional()
    .describe(
      'Shell command that serves the URL (e.g. "npm run dev -- --port 4740"). Started hidden at attach; also the start action when the URL is down. http(s) URLs only.'
    ),
  cwd: z
    .string()
    .optional()
    .describe("Working directory for command (defaults to the session's cwd)"),
  ports: portsArg
}

export const SESSION_VIEW_SHAPE_DESKTOP = {
  ...sessionViewFields,
  url: z
    .string()
    .nullable()
    .describe(
      `What the page shows: ${DESKTOP_URL}. null takes the page off and stops its serving terminal.`
    )
}

export const SESSION_VIEW_SHAPE_SERVER = {
  ...sessionViewFields,
  url: z
    .string()
    .nullable()
    .describe(
      `What the page shows: ${SERVER_URL}. null takes the page off and stops its serving terminal.`
    )
}

const groupViewFields = {
  groupId: groupRefArg,
  title: z
    .string()
    .optional()
    .describe("Short label shown in the page's header (defaults to the group name)"),
  terminalId: z
    .string()
    .optional()
    .describe(
      'Id of the group terminal whose command serves this URL: it powers the start action when the URL is down'
    ),
  ports: portsArg
}

export const GROUP_VIEW_SHAPE_DESKTOP = {
  ...groupViewFields,
  url: z.string().nullable().describe(`What the page shows: ${DESKTOP_URL}. null detaches it.`)
}

export const GROUP_VIEW_SHAPE_SERVER = {
  ...groupViewFields,
  url: z.string().nullable().describe(`What the page shows: ${SERVER_URL}. null detaches it.`)
}

const groupTerminalFields = {
  groupId: groupRefArg,
  command: z.string().describe('Shell command this terminal runs, e.g. "npm run dev"'),
  commandMode: z
    .enum(['prefill', 'auto'])
    .default('auto')
    .describe('auto = run the command on launch; prefill = type it but wait for Enter'),
  color: z
    .enum(['black', 'green', 'teal', 'blue', 'purple', 'yellow', 'pink', 'red'])
    .default('green')
    .describe('Icon color'),
  icon: z
    .enum([
      'terminal',
      'fire',
      'bolt',
      'rocket',
      'eye',
      'globe',
      'cube',
      'heart',
      'star',
      'user',
      'shield',
      'wrench',
      'beaker',
      'cpu',
      'signal',
      'bug',
      'sparkles',
      'cloud'
    ])
    .default('terminal')
    .describe('Icon shown on the group'),
  cwd: z.string().optional().describe("Working directory; defaults to the group's directory"),
  groupView: z
    .boolean()
    .optional()
    .describe(
      "Requires serverUrl: also attach that URL as the group's page, with a start action bound to this terminal. Same binding as clave_set_group_view with a terminalId."
    ),
  launch: z
    .boolean()
    .optional()
    .describe('Launch the terminal immediately (default true); false just saves the config'),
  ports: portsArg.describe(
    "With groupView: the other localhost ports the group's page calls (an API on another port)"
  )
}

export const GROUP_TERMINAL_SHAPE_DESKTOP = {
  ...groupTerminalFields,
  serverUrl: z
    .string()
    .optional()
    .describe(
      'Declared dev-server URL (e.g. "http://localhost:3000") for commands that serve one. On toolbar server buttons this enables probe-first "ensure running, then open"; with groupView it becomes the page shown when the user clicks the group.'
    )
}

export const GROUP_TERMINAL_SHAPE_SERVER = {
  ...groupTerminalFields,
  serverUrl: z
    .string()
    .optional()
    .describe(
      'Declared dev-server URL (e.g. "http://localhost:3000") for a command that serves one, this server\'s own localhost included; with groupView it becomes the page shown when the person clicks the group.'
    )
}

// ── The rules, pure ──

export const FILE_ON_SERVER_REFUSAL =
  'A file is not a web page on a server: open it with clave_open_artefact (its folder, or the .html file), which shows in every window attached to this server.'
export const HTTPS_LOOPBACK_REFUSAL =
  'A server-local https address is not carried to the window: serve it over http, or pass an address the window reaches by itself.'
export const NOT_HTTP_REFUSAL = 'url must be an http(s) address.'
export const PORTS_WITHOUT_GROUP_VIEW_REFUSAL =
  "ports goes with groupView: they are the ports of the group's page."
export const PORTS_NOT_LOCAL_REFUSAL = "ports applies to a page on this server's own localhost."

/**
 * The address a page on a server may show, trimmed: an `http:` or `https:`
 * URL. A file path is an artefact's, and `https:` on this machine's loopback
 * is not carried (the two hops relay HTTP, not a TLS tunnel, PRDCT-4500), so
 * each is refused with the words that say what to do instead.
 */
export function serverPageAddress(value: string): string {
  const url = value.trim()
  // A path however it is written (absolute, from the home folder, relative,
  // a file: address), or anything without a scheme that ends as a page file.
  if (/^(\/|~|\.{1,2}\/|file:)/i.test(url) || (!url.includes('://') && /\.html?$/i.test(url)))
    throw new Error(FILE_ON_SERVER_REFUSAL)
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(NOT_HTTP_REFUSAL)
  }
  if (parsed.protocol === 'https:' && isLoopbackHost(parsed.hostname))
    throw new Error(HTTPS_LOOPBACK_REFUSAL)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error(NOT_HTTP_REFUSAL)
  return url
}

/**
 * The extra loopback ports a page names (PRDCT-4500): only a page on this
 * machine's own loopback names any, since a server leases nothing else. The
 * page's own port and the repeats are dropped; none left is no list at all.
 */
export function pagePorts(
  url: string,
  ports: ReadonlyArray<number> | undefined
): number[] | undefined {
  if (!ports || ports.length === 0) return undefined
  const own = loopbackPortOf(url.trim())
  if (own === undefined) throw new Error(PORTS_NOT_LOCAL_REFUSAL)
  const kept: number[] = []
  for (const port of ports) if (port !== own && !kept.includes(port)) kept.push(port)
  return kept.length > 0 ? kept : undefined
}

/** The `ports` of a call that reached a road untyped (a payload relayed to the
 *  served tools): a list of numbers, or nothing. The schema checked it first
 *  on the tool; a payload from elsewhere with anything else is refused. */
export function portsOf(value: unknown): number[] | undefined {
  if (value === undefined || value === null) return undefined
  if (
    !Array.isArray(value) ||
    value.length > 16 ||
    !value.every((v) => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 65535)
  )
    throw new Error('ports must be a list of at most 16 port numbers.')
  return value as number[]
}
