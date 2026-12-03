// A local stand-in for `claude -p --input-format stream-json` on a fleet
// daemon that answers the settings requests the way Claude Code 2.1.333 does
// (measured by the lane on 1 December 2026, PRDCT-5505). It never calls a
// provider. It keeps the model and the effort the session runs at:
//
// - the effort is CLAUDE_CODE_EFFORT_LEVEL when set (the CLI runs at it
//   whatever its flag says), else the LAST `--effort` of its argv, else
//   `medium`; `apply_flag_settings` with `settings.effortLevel` answers
//   success ALWAYS, and applies the level only when it is `low`, `medium` or
//   `high` and the variable is not set (a `max` is acknowledged, not applied);
// - the model is the last `--model` of its argv, else ANTHROPIC_MODEL, else
//   `claude-sonnet-5-5`; `set_model` refuses a name containing `refused`
//   (`model not available`) and applies any other;
// - `get_settings` answers both as `applied`; `initialize` answers the models
//   the real CLI lists (`initialize-models-2.1.319.json`, so the composer's
//   effort chip has levels to name) and no commands; `set_permission_mode`
//   applies the mode and answers it (`{ mode }`, as the real CLI does), the
//   next turn's init frame reporting it; any other control request is
//   acknowledged.
//
// A user message gets a minimal turn, replayed from the recorded real one
// (`real-turn.ndjson`) as `claude-stream-stub.mjs` answers it. It records, in
// its working directory, one line per process
// (`claude-settings-stub-processes.jsonl`: pid, argv and the value of
// CLAUDE_CODE_EFFORT_LEVEL, null when unset) and one line per stdin frame
// (`claude-settings-stub-input.jsonl`: pid, frame).
import { appendFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const argv = process.argv.slice(2)
// The title one-shot (`claude -p --model haiku`, no stream input): a title, nothing recorded.
if (argv.includes('-p') && !argv.includes('--input-format')) {
  process.stdin.resume()
  process.stdin.on('end', () => {
    process.stdout.write('claude stub title\n')
    process.exit(0)
  })
} else {
  const recorded = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../src/main/sessions/fixtures/claude-stream'
  )
  const frames = readFileSync(path.join(recorded, 'real-turn.ndjson'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  const models = JSON.parse(
    readFileSync(path.join(recorded, 'initialize-models-2.1.319.json'), 'utf8')
  )
  /** The value after the LAST occurrence of a flag, as the CLI reads it. */
  const last = (flag) => {
    const at = argv.lastIndexOf(flag)
    return at < 0 ? undefined : argv[at + 1]
  }
  const sessionId = last('--resume') ?? last('--session-id')
  // The real CLI refuses `default` on its command line (the running name;
  // `manual` is the flag's), and so does the stub.
  const launched = last('--permission-mode')
  if (launched === 'default') {
    process.stderr.write('error: invalid --permission-mode default (use manual)\n')
    process.exit(2)
  }
  let mode = (launched === 'manual' ? 'default' : launched) ?? 'default'
  const variable = process.env.CLAUDE_CODE_EFFORT_LEVEL || undefined
  let effort = variable ?? last('--effort') ?? 'medium'
  let model = last('--model') ?? (process.env.ANTHROPIC_MODEL || undefined) ?? 'claude-sonnet-5-5'
  const log = (file, value) =>
    appendFileSync(path.join(process.cwd(), file), JSON.stringify(value) + '\n', { mode: 0o600 })
  log('claude-settings-stub-processes.jsonl', {
    pid: process.pid,
    argv,
    effortVariable: process.env.CLAUDE_CODE_EFFORT_LEVEL ?? null
  })
  const emit = (frame) => process.stdout.write(JSON.stringify(frame) + '\n')
  const succeed = (requestId, response = {}) =>
    emit({
      type: 'control_response',
      response: { subtype: 'success', request_id: requestId, response }
    })
  const refuse = (requestId, error) =>
    emit({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error } })
  const control = (requestId, request) => {
    switch (request?.subtype) {
      case 'initialize':
        return succeed(requestId, { models, commands: [] })
      case 'get_settings':
        return succeed(requestId, { applied: { model, effort } })
      case 'apply_flag_settings': {
        const level = request.settings?.effortLevel
        if (variable === undefined && ['low', 'medium', 'high'].includes(level)) effort = level
        return succeed(requestId)
      }
      case 'set_model':
        if (typeof request.model === 'string' && request.model.includes('refused'))
          return refuse(requestId, 'model not available')
        model = request.model ?? 'claude-sonnet-5-5'
        return succeed(requestId)
      case 'set_permission_mode':
        if (typeof request.mode === 'string') mode = request.mode
        return succeed(requestId, { mode })
      default:
        return succeed(requestId)
    }
  }
  const text = (content) =>
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map((c) => c?.text ?? '').join('')
        : ''
  createInterface({ input: process.stdin }).on('line', (line) => {
    let input
    try {
      input = JSON.parse(line)
    } catch {
      return
    }
    log('claude-settings-stub-input.jsonl', { pid: process.pid, frame: input })
    if (input.type === 'control_request') return control(input.request_id, input.request)
    if (input.type !== 'user') return
    const said = text(input.message?.content)
    for (const frame of frames) {
      const copy = structuredClone(frame)
      if (copy.session_id) copy.session_id = sessionId
      if (copy.type === 'system' && copy.subtype === 'init') {
        copy.permissionMode = mode
        copy.model = model
      }
      if (copy.type === 'assistant')
        copy.message.content = [{ type: 'text', text: `stub heard: ${said}` }]
      if (copy.type === 'stream_event' && copy.event?.delta?.type === 'text_delta')
        copy.event.delta.text = `stub heard: ${said}`
      emit(copy)
    }
  })
  process.on('SIGTERM', () => process.exit(0))
  setInterval(() => {}, 1000)
}
