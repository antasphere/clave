#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type -- executable runtime check */
/**
 * Does a stop in a Claude chat leave the background agents running? (PRDCT-5691)
 *
 * Runs the installed Claude Code the way a chat tab does (headless, stream-json
 * in and out, its input left open), has it start one background agent that
 * writes a story of some 600 words with no tool and ends it on a marker, and
 * two seconds after the agent starts sends the stop the Claude adapter sends
 * on Escape and on the Interrupt button (`src/main/sessions/adapters/
 * claude-adapter.ts`: the initialize declares `perTaskStopAffordance`, the
 * interrupt carries `spare_background_tasks`; keep the two bodies below in
 * step with it). Exits 0 when the turn stopped and the agent still wrote its
 * marker and completed, 1 when the agent's task reads `stopped`, 2 when the
 * run proves nothing (no agent, a turn or an agent already over at the stop,
 * an agent that ended some other way).
 *
 *   node scripts/check-interrupt-spares-agents.mjs [--plain] [--model <id>] [--trace]
 *
 * `--plain` sends the bare initialize and interrupt Clave sent before this
 * change, and must exit 1: that is how to see this check can fail. Both flags
 * are Claude Code's, and `spare_background_tasks` is marked internal there,
 * so run this when Claude Code releases a version (2.1.335 passed on
 * 3 December 2026). It spends a few thousand tokens of Haiku on the machine's
 * own Claude login (the shell's, never a tab's account); never run it from the
 * test suite. The agent writes rather than sleeps: the CLI's Bash refuses a
 * long `sleep`, and an agent told to run one ended at once or worked around it.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'

const args = process.argv.slice(2)
const plain = args.includes('--plain')
// Every frame but the token stream, one line each, to read a run that proves nothing.
const trace = args.includes('--trace')
const model = args.includes('--model')
  ? args[args.indexOf('--model') + 1]
  : 'claude-haiku-4-5-20251001'
const MARKER = 'SPARED-AGENT-DONE'
const PROMPT =
  'Do exactly this, in this order. 1) Call the Agent tool once with run_in_background set to true, ' +
  "subagent_type general-purpose, model haiku, description 'writer', and prompt: " +
  "'Without using any tool, write a story of about 600 words about a lighthouse keeper, " +
  `then end your reply with the line ${MARKER}.' ` +
  '2) Right after launching it, without waiting for it, write the numbers from one to five hundred ' +
  'in English words, one per line.'
// The two bodies the Claude adapter sends (claude-adapter.ts, `initialize`
// and the interrupt branch of `write`).
const INITIALIZE = plain
  ? { subtype: 'initialize' }
  : { subtype: 'initialize', perTaskStopAffordance: true }
const INTERRUPT = plain
  ? { subtype: 'interrupt' }
  : { subtype: 'interrupt', spare_background_tasks: true }

const cwd = mkdtempSync(path.join(os.tmpdir(), 'clave-interrupt-check-'))
const cli = spawn(
  'claude',
  [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--safe-mode',
    '--no-session-persistence',
    '--model',
    model,
    '--allowedTools',
    'Agent'
  ],
  { cwd, stdio: ['pipe', 'pipe', 'inherit'] }
)
const t0 = Date.now()
const at = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`
const send = (frame) => cli.stdin.write(`${JSON.stringify(frame)}\n`)
/** The text blocks of an answer: the main conversation's, or with `parent`
 *  set, a subagent's own (the CLI forwards them under the call that started
 *  it). A call's input never counts, and the Agent call carries the marker. */
const said = (frame) =>
  frame.type === 'assistant'
    ? (frame.message?.content ?? []).filter((b) => b?.type === 'text').map((b) => b.text ?? '')
    : []
let agentTask = null
let stoppedAt = null
let markerAfterStop = false
let turnRunning = false
let turnEndedBeforeStop = false
let verdict = null

function finish(code, line) {
  if (verdict !== null) return
  verdict = code
  console.log(`${at()} ${line}`)
  try {
    cli.stdin.end()
  } catch {
    /* already closed */
  }
  setTimeout(() => cli.kill('SIGTERM'), 3000).unref()
}

cli.on('exit', () => {
  rmSync(cwd, { recursive: true, force: true })
  if (verdict === null) {
    verdict = 2
    console.log(`${at()} INCONCLUSIVE: the CLI exited before a verdict`)
  }
  process.exit(verdict)
})

readline.createInterface({ input: cli.stdout }).on('line', (line) => {
  let frame
  try {
    frame = JSON.parse(line)
  } catch {
    return
  }
  if (frame.type === 'stream_event') return
  if (trace) {
    const words = said(frame).join(' ').replace(/\s+/g, ' ').slice(-80)
    const result = typeof frame.result === 'string' ? frame.result.slice(0, 80) : ''
    const parent = frame.parent_tool_use_id ? ` parent=${frame.parent_tool_use_id}` : ''
    console.log(
      `${at()} . ${frame.type}/${frame.subtype ?? ''} ${frame.task_id ?? ''} ${frame.status ?? ''}${parent} ${words || result}`
    )
  }
  if (frame.type === 'system' && frame.subtype === 'init') turnRunning = true
  if (frame.type === 'result') {
    turnRunning = false
    if (agentTask && stoppedAt === null) turnEndedBeforeStop = true
  }
  // The agent's own words: its marker before the stop proves nothing.
  if (frame.parent_tool_use_id && said(frame).some((text) => text.includes(MARKER))) {
    if (stoppedAt === null) finish(2, 'INCONCLUSIVE: the agent was done before the stop')
    else markerAfterStop = true
  }
  if (frame.type === 'system' && frame.subtype === 'task_started' && !agentTask) {
    if (frame.task_type && frame.task_type !== 'local_agent') return
    agentTask = frame.task_id
    console.log(`${at()} background agent started: ${agentTask}`)
    setTimeout(() => {
      if (verdict !== null) return
      if (turnEndedBeforeStop || !turnRunning) {
        finish(2, 'INCONCLUSIVE: the turn had ended before the stop; run it again')
        return
      }
      stoppedAt = at()
      console.log(`${stoppedAt} stop sent: ${JSON.stringify(INTERRUPT)}`)
      send({ type: 'control_request', request_id: 'check-stop', request: INTERRUPT })
    }, 2000)
  }
  if (
    frame.type === 'system' &&
    frame.subtype === 'task_notification' &&
    frame.task_id === agentTask
  ) {
    if (['stopped', 'killed'].includes(frame.status))
      finish(1, `RED: the stop ended the background agent too (its task reads "${frame.status}")`)
    else if (stoppedAt === null) finish(2, 'INCONCLUSIVE: the agent was done before the stop')
    else if (frame.status === 'completed' && markerAfterStop)
      finish(
        0,
        `GREEN: the turn stopped at ${stoppedAt}, and the agent wrote its marker and completed`
      )
    else finish(2, `INCONCLUSIVE: the agent ended "${frame.status}" without its marker`)
  }
})

setTimeout(() => {
  if (!agentTask) finish(2, 'INCONCLUSIVE: no background agent started within 60 s')
}, 60_000).unref()
setTimeout(() => finish(2, 'INCONCLUSIVE: no verdict within 120 s'), 120_000).unref()

console.log(`${at()} ${plain ? 'plain stop (expected RED)' : 'Clave’s stop'} on ${model}`)
send({ type: 'control_request', request_id: 'check-init', request: INITIALIZE })
send({ type: 'user', message: { role: 'user', content: PROMPT } })
