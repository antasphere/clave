// A local stand-in for `claude -p --input-format stream-json` on a Clave
// server whose account runs out and comes back (PRDCT-5399). While a file
// named `out` sits in its working directory, it answers the next message the
// way the real CLI did on 2026-09-26 (`claude-limit-stub.mjs`): the synthetic
// "out of usage credits" reply, then it ends with 143. Otherwise it answers
// each message as a turn the account served, after the milliseconds a file
// named `delay` holds. It never calls a provider.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'

const LIMIT_REPLY =
  "You're out of usage credits. Switch to another model, or manage usage credits at claude.ai/settings/usage?from=cc_cli_limit_message, to continue."
const argv = process.argv.slice(2)
if (argv.includes('-p') && !argv.includes('--input-format')) {
  // The title helper: one line, then done.
  process.stdin.resume()
  process.stdin.on('end', () => {
    process.stdout.write('reconnect stub title\n')
    process.exit(0)
  })
} else {
  const after = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined)
  const sessionId = after('--resume') ?? after('--session-id')
  const control = (name) => path.join(process.cwd(), name)
  const emit = (frame) => process.stdout.write(JSON.stringify(frame) + '\n')
  createInterface({ input: process.stdin }).on('line', (line) => {
    let input
    try {
      input = JSON.parse(line)
    } catch {
      return
    }
    if (input.type === 'control_request') {
      emit({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: input.request_id,
          response: input.request?.subtype === 'initialize' ? { models: [], commands: [] } : {}
        }
      })
      return
    }
    if (input.type !== 'user') return
    emit({ type: 'system', subtype: 'init', session_id: sessionId, model: 'stub' })
    if (existsSync(control('out'))) {
      const message = {
        model: '<synthetic>',
        role: 'assistant',
        content: [{ type: 'text', text: LIMIT_REPLY }]
      }
      emit({ type: 'assistant', message, session_id: sessionId })
      emit({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
      setTimeout(() => process.exit(143), 300)
      return
    }
    const delay = existsSync(control('delay'))
      ? Number(readFileSync(control('delay'), 'utf8')) || 0
      : 0
    setTimeout(() => {
      const message = {
        model: 'claude-opus-5-5',
        role: 'assistant',
        content: [{ type: 'text', text: 'served again' }]
      }
      emit({ type: 'assistant', message, session_id: sessionId })
      emit({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId })
    }, delay)
  })
  process.on('SIGTERM', () => process.exit(0))
  setInterval(() => {}, 1000)
}
