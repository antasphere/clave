import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { ROUTINE_TOOLS_INSTRUCTION } from './routine-tools'

/**
 * The host truncates MCP server instructions at ~2048 characters, silently:
 * no error, no marker in the app, just tools that agents never learn about.
 * Measured 2026-09-08 with a 4242-char block, cut mid-word at 2047 — half the
 * tools (clave_open_side_panel, clave_notify, clave_request_secret,
 * clave_offer_copy) were unreachable from the instructions for months.
 *
 * 2000 leaves headroom for a host that counts bytes rather than code points.
 */
const BUDGET = 2000

function instructions(): string {
  const src = readFileSync(join(__dirname, 'mcp-server.ts'), 'utf8')
  const match = src.match(/const INSTRUCTIONS = `([\s\S]*?)`\n/)
  if (!match) throw new Error('INSTRUCTIONS block not found in mcp-server.ts')
  return match[1]
}

describe('MCP server instructions', () => {
  it('fits inside the host truncation budget', () => {
    const text = instructions()
    expect(text.length).toBeLessThanOrEqual(BUDGET)
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(2048)
  })

  it("sends every question through the form, never the agent's own question tool (PRDCT-4322)", () => {
    const text = instructions()
    expect(text).toMatch(/any question or value -> clave_request_input/)
    expect(text).toMatch(/Never ask in prose or with your own question tool\./)
  })

  it('names the handover in one clause on the Mac and on a server (PRDCT-5678)', () => {
    expect(instructions()).toMatch(/handover: "mine" opens your successor/)
    expect(readFileSync(join(__dirname, 'standalone-mcp.ts'), 'utf8')).toContain(
      'to hand your role to a successor, clave_open_session with handover'
    )
  })

  it("tells a server's agents the same: every question through the form (PRDCT-4322)", () => {
    const src = readFileSync(join(__dirname, 'standalone-mcp.ts'), 'utf8')
    const at = src.indexOf("'Your Clave tools run on this server")
    expect(at).toBeGreaterThanOrEqual(0)
    const head = src.slice(at, src.indexOf('\n', at))
    expect(head).toMatch(
      /every question, value, choice, file or link to open with clave_request_input/
    )
    expect(head).toMatch(/never with your own question tool/)
  })

  it('names the side panel early enough to survive any plausible cut', () => {
    // Whatever else gets trimmed, the tool users ask for by name ("open the
    // panel") must sit in the first quarter of the block.
    const at = instructions().indexOf('clave_open_side_panel')
    expect(at).toBeGreaterThanOrEqual(0)
    expect(at).toBeLessThan(BUDGET / 2)
  })

  it('says how an HTML artefact is made and shown, beside the side panel (PRDCT-4263, PRDCT-4472)', () => {
    // Every session learns it here or nowhere: a folder with index.html,
    // opened once with clave_open_artefact, then edited; the page reloads
    // and keeps the versions. The side panel is Markdown and email only.
    const text = instructions()
    const panel = text.split('\n').find((l) => l.includes('clave_open_side_panel')) ?? ''
    expect(panel).not.toMatch(/HTML/)
    const line = text.split('\n').find((l) => l.includes('clave_open_artefact')) ?? ''
    expect(line).toContain('folder with index.html')
    expect(line).toContain('ONCE')
    expect(line).toMatch(/reloads itself/)
    expect(line).toMatch(/version per turn/)
  })

  it("names the workspace's brand before a page is made, in the words the budget leaves (PRDCT-6496)", () => {
    // The Mac's block had two characters left: the clause is short here, and
    // clave_open_artefact's description carries the whole sentence.
    const line =
      instructions()
        .split('\n')
        .find((l) => l.includes('clave_open_artefact')) ?? ''
    expect(line).toMatch(/Its look, first: slideless brand pull\.$/)
    expect(readFileSync(join(__dirname, 'standalone-mcp.ts'), 'utf8')).toContain(
      'Before you make one: slideless brand pull, its AGENT.md gives the look and the format.'
    )
  })

  it("holds a server's block under the budget, and names clave_open_artefact (PRDCT-4472)", () => {
    const src = readFileSync(join(__dirname, 'standalone-mcp.ts'), 'utf8')
    const at = src.indexOf("'Your Clave tools run on this server")
    const line = src.slice(at, src.indexOf('\n', at))
    const literal = line.match(/^'((?:[^'\\]|\\.)*)' \+$/)
    expect(literal).not.toBeNull()
    expect(src.slice(src.indexOf('\n', at) + 1)).toMatch(
      /^\s*ROUTINE_TOOLS_INSTRUCTION\.slice\(2\)\n/
    )
    const block = literal![1]!.replace(/\\(.)/g, '$1') + ROUTINE_TOOLS_INSTRUCTION.slice(2)
    expect(block.length).toBeLessThanOrEqual(BUDGET)
    expect(block).toMatch(
      /clave_open_artefact with its folder \(index\.html inside\): open it ONCE/
    )
  })

  it('registers clave_launch_options on the Mac, routed to the launchOptions command (PRDCT-4485)', () => {
    const src = readFileSync(join(__dirname, 'mcp-server.ts'), 'utf8')
    const at = src.indexOf("server.registerTool(\n    'clave_launch_options',")
    expect(at).toBeGreaterThanOrEqual(0)
    const block = src.slice(at, src.indexOf('\n  )\n', at))
    expect(block).toContain('description: LAUNCH_OPTIONS_DESCRIPTION')
    expect(block).toContain("run('launchOptions', { ...args, callerSessionId })")
    expect(src).toMatch(
      /const LAUNCH_OPTIONS_DESCRIPTION =\n {2}"Before opening a tab, or when asked which harness, model or connection has room: lists, for this machine \(or for a connected server with server\)/
    )
    expect(src).toContain(
      "whether each is exhausted for the default model (defaultModel, the model a tab opens on when none is passed; launcherModel is the one the launcher's row would pass)"
    )
    expect(src).toMatch(
      /Pass what you read to clave_open_session as mode, model, account and profile\."/
    )
    // PRDCT-4551: what it answers per connection and per sign-in, on both roads.
    const USAGE_WORDS =
      'a stored connection of Pi or OpenCode carries usedToday (what its own tabs used today: line, requests, tokens, and cost, null where it is not billed per use), and Pi and OpenCode carry signInUsedToday (the same for the tabs Clave started on no connection, never sessions started outside Clave)'
    expect(src).toContain(USAGE_WORDS)
    expect(readFileSync(join(__dirname, 'standalone-mcp.ts'), 'utf8')).toContain(USAGE_WORDS)
  })

  // An argument the schema does not name is stripped before the handler,
  // in silence: the handover's two reach the road only if declared here.
  it('declares handover on clave_open_session and sessionId on clave_hand_over, in the shared words (PRDCT-5678)', () => {
    const src = readFileSync(join(__dirname, 'mcp-server.ts'), 'utf8')
    const tool = (name: string): string => {
      const at = src.indexOf(`server.registerTool(\n    '${name}',`)
      expect(at).toBeGreaterThanOrEqual(0)
      return src.slice(at, src.indexOf('\n  )\n', at))
    }
    const open = tool('clave_open_session')
    expect(open).toContain(
      'handover: z.string().min(1).max(256).optional().describe(HANDOVER_ARG_DESCRIPTION)'
    )
    expect(open).toContain("run('openSession', { ...args, callerSessionId })")
    const handOver = tool('clave_hand_over')
    expect(handOver).toContain('description: HAND_OVER_DESCRIPTION')
    expect(handOver).toContain('to: z.string().optional().describe(HAND_OVER_TO_DESCRIPTION)')
    expect(readFileSync(join(__dirname, 'standalone-mcp.ts'), 'utf8')).toContain(
      'to: z.string().optional().describe(HAND_OVER_TO_DESCRIPTION)'
    )
    expect(handOver).toMatch(/sessionId: z\s*\.string\(\)\s*\.optional\(\)/)
    expect(handOver).toContain("run('handOver', { ...args, callerSessionId })")
    expect(tool('clave_set_work')).toContain('description: SET_WORK_DESCRIPTION')
  })

  // The handover writes the successor's opener; main's link to the caller
  // after an open is never written over it (PRDCT-5678).
  it('never links a successor to the caller after an open with handover', () => {
    const src = readFileSync(join(__dirname, 'mcp-server.ts'), 'utf8')
    const at = src.indexOf("if (typeof childId === 'string') setParent(childId, callerSessionId)")
    expect(at).toBeGreaterThanOrEqual(0)
    const guard = src.slice(src.lastIndexOf('if (', src.lastIndexOf('const childId', at)), at)
    expect(guard).toContain("command === 'openSession'")
    expect(guard).toContain("typeof p.handover !== 'string'")
    // The window road gets the arguments as the tool read them: handover and
    // sessionId reach the window untouched.
    expect(src).toContain('result = await callRenderer<unknown>(command, p, win)')
    expect(src).not.toMatch(/delete p\.(handover|sessionId)/)
  })
})
