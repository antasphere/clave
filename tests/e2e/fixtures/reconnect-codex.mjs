// A stand-in for Codex's app server, spoken to on stdio by the real Codex
// adapter, for the reconnect spec (PRDCT-5397): it answers the adapter's
// requests and runs each turn it is given the way the real one does, started,
// one answer, completed, a beat apart, so the tab's state goes from working to
// rest on the server; a message that says `[slow]` is answered after four
// seconds, long enough for the spec to cut the window's connection under the
// turn. It makes no network call and runs no model.
import { createInterface } from 'node:readline'

const THREAD = 'reconnect-thread'
const send = (frame) => process.stdout.write(JSON.stringify(frame) + '\n')
let turns = 0
createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line)
  if (frame.id === undefined || !frame.method) return
  if (frame.method === 'thread/start' || frame.method === 'thread/resume')
    return send({ id: frame.id, result: { thread: { id: THREAD }, model: 'gpt-fixture' } })
  if (frame.method === 'turn/start') {
    const turnId = `reconnect-turn-${++turns}`
    const text = (frame.params?.input ?? [])
      .filter((item) => item.type === 'text')
      .map((item) => item.text)
      .join('\n')
    send({ id: frame.id, result: { turn: { id: turnId, status: 'inProgress' } } })
    send({ method: 'turn/started', params: { threadId: THREAD, turn: { id: turnId } } })
    setTimeout(
      () => {
        send({
          method: 'item/completed',
          params: {
            threadId: THREAD,
            turnId,
            item: { type: 'agentMessage', id: `${turnId}-answer`, text: `Answered: ${text}` }
          }
        })
        send({
          method: 'turn/completed',
          params: { threadId: THREAD, turn: { id: turnId, status: 'completed' } }
        })
      },
      text.includes('[slow]') ? 4_000 : 300
    )
    return
  }
  send({ id: frame.id, result: frame.method === 'model/list' ? { data: [] } : {} })
})
