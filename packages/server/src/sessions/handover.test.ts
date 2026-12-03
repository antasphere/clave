import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkChange } from '@clave/contract/work-rules'
import { startEmbedded, type EmbeddedServer } from '../embedded'
import { FakeSource, Peer, aSession } from '../test-support'

/**
 * A tab hands over to a successor (PRDCT-5678): `HandOverSession` applies the
 * rule over the records the host keeps, answers the plan, and tells every
 * peer on the push channel what the host wrote, in its order: the work, the
 * names, the nest links, the openers. A refusal is the rule's own words, and
 * nothing is said; a handover already made says nothing either.
 * `PreviewHandOver` reads what a successor not opened yet will inherit.
 */
let server: EmbeddedServer
let source: FakeSource
const headers = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json'
})
const post = (path: string, body: unknown): Promise<Response> =>
  fetch(`${server.url}${path}`, {
    method: 'POST',
    headers: headers(server.token),
    body: JSON.stringify(body)
  })
const get = (path: string): Promise<Response> =>
  fetch(`${server.url}${path}`, { headers: headers(server.token) })
const pushUrl = (): string => `${server.url.replace(/^http/, 'ws')}/push`

async function welcomed(): Promise<Peer> {
  const peer = new Peer(pushUrl())
  await peer.opened
  peer.send({ _tag: 'hello', token: server.token, client: 'test' })
  expect(await peer.next()).toMatchObject({ _tag: 'welcome' })
  return peer
}
const eventOf = async (peer: Peer): Promise<unknown> => {
  const frame = await peer.next()
  expect(frame._tag).toBe('event')
  return (frame as { event: unknown }).event
}

const OPENER = '11111111-1111-4111-8111-111111111111'
const FROM = '22222222-2222-4222-8222-222222222222'
const TO = '33333333-3333-4333-8333-333333333333'
const HELPER = '44444444-4444-4444-8444-444444444444'
const NAME = 'Lane · Invoice export'
const handOver = (body: unknown): Promise<Response> => post('/sessions/hand-over', body)

beforeEach(async () => {
  source = new FakeSource(aSession(OPENER), aSession(FROM), aSession(TO), aSession(HELPER))
  source.sessions.set(FROM, { ...aSession(FROM), title: NAME })
  source.sessions.set(TO, { ...aSession(TO), title: 'New tab' })
  source.sessions.set(HELPER, { ...aSession(HELPER), title: 'Verifier' })
  source.openers.set(FROM, OPENER)
  source.openers.set(HELPER, FROM)
  source.nested.set(HELPER, FROM)
  server = await startEmbedded({ ports: { sessions: source }, helloTimeoutMs: 500 })
})
afterEach(async () => {
  await server.stop()
})

describe('a handover through the server', () => {
  it('writes the fold, answers the plan, and tells the peers each fact in order, once', async () => {
    const peer = await welcomed()
    const response = await handOver({ from: FROM, to: TO })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      from: FROM,
      to: TO,
      kind: 'fold',
      name: NAME,
      changed: true,
      renamed: [
        { id: FROM, name: `(1/2) ${NAME}` },
        { id: TO, name: NAME }
      ],
      nested: [
        { id: HELPER, under: TO },
        { id: FROM, under: TO }
      ],
      openers: [
        { id: TO, openedBy: OPENER },
        { id: HELPER, openedBy: TO }
      ],
      work: [],
      fold: [FROM, HELPER],
      placeSuccessor: 'before'
    })
    expect(await eventOf(peer)).toEqual({
      _tag: 'session.renamed',
      id: FROM,
      name: `(1/2) ${NAME}`
    })
    expect(await eventOf(peer)).toEqual({ _tag: 'session.renamed', id: TO, name: NAME })
    expect(await eventOf(peer)).toEqual({ _tag: 'session.nested', id: HELPER, under: TO })
    expect(await eventOf(peer)).toEqual({ _tag: 'session.nested', id: FROM, under: TO })
    expect(await eventOf(peer)).toEqual({
      _tag: 'session.opener_changed',
      id: TO,
      openedBy: OPENER
    })
    expect(await eventOf(peer)).toEqual({
      _tag: 'session.opener_changed',
      id: HELPER,
      openedBy: TO
    })
    expect(await peer.silence()).toBe(true)
    expect(source.nested.get(FROM)).toBe(TO)
    expect(source.openers.get(TO)).toBe(OPENER)

    // The same call again: made already, nothing written, nothing told.
    const again = await handOver({ from: FROM, to: TO })
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ changed: false, renamed: [], nested: [] })
    expect(await peer.silence()).toBe(true)
    peer.ws.close()
  })

  it('transfers a role: the work first, then the names', async () => {
    const lead: WorkChange = {
      type: 'assign',
      work: { unit: 'stable-wave/lane-a', kind: 'lane', label: 'Lane A', role: 'lead' }
    }
    expect((await post('/sessions/work', { id: FROM, change: lead })).status).toBe(200)
    const peer = await welcomed()
    const response = await handOver({ from: FROM, to: TO, name: 'Lane · CSV export' })
    expect(response.status).toBe(200)
    const plan = (await response.json()) as { kind: string; work: Array<{ id: string }> }
    expect(plan.kind).toBe('role')
    expect(plan.work.map((u) => u.id)).toEqual([TO, FROM])
    expect(await eventOf(peer)).toMatchObject({ _tag: 'session.work_changed', id: TO })
    expect(await eventOf(peer)).toMatchObject({ _tag: 'session.work_changed', id: FROM })
    expect(await eventOf(peer)).toEqual({
      _tag: 'session.renamed',
      id: FROM,
      name: '(1/2) Lane · CSV export'
    })
    expect(await eventOf(peer)).toEqual({
      _tag: 'session.renamed',
      id: TO,
      name: 'Lane · CSV export'
    })
    expect(await eventOf(peer)).toEqual({
      _tag: 'session.opener_changed',
      id: TO,
      openedBy: OPENER
    })
    expect(await eventOf(peer)).toEqual({
      _tag: 'session.opener_changed',
      id: HELPER,
      openedBy: TO
    })
    expect(await peer.silence()).toBe(true)
    expect(source.works.get(TO)?.standing).toBe('current')
    peer.ws.close()
  })

  it('a refusal is the declared failure in the rule’s words, and no event', async () => {
    const peer = await welcomed()
    const response = await handOver({ from: FROM, to: FROM })
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({
      _tag: 'HandoverRefused',
      id: FROM,
      message: 'A tab cannot hand over to itself'
    })
    expect(source.nested.get(FROM)).toBeUndefined()
    expect(await peer.silence()).toBe(true)
    peer.ws.close()
  })

  it('an unknown id is the not-found about that id, and no event', async () => {
    const peer = await welcomed()
    const ghost = '77777777-7777-4777-8777-777777777777'
    const response = await handOver({ from: FROM, to: ghost })
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ _tag: 'SessionNotFound', id: ghost })
    expect(source.sessions.get(FROM)?.title).toBe(NAME)
    expect(await peer.silence()).toBe(true)
    peer.ws.close()
  })

  it('a rename of the successor renames the chain, told after the tab’s own name', async () => {
    expect((await handOver({ from: FROM, to: TO })).status).toBe(200)
    const peer = await welcomed()
    const response = await post('/sessions/rename', { id: TO, name: 'Lane · Ledger' })
    expect(response.status).toBe(200)
    expect(await eventOf(peer)).toEqual({ _tag: 'session.renamed', id: TO, name: 'Lane · Ledger' })
    expect(await eventOf(peer)).toEqual({
      _tag: 'session.renamed',
      id: FROM,
      name: '(1/2) Lane · Ledger'
    })
    expect(await peer.silence()).toBe(true)
    expect(source.sessions.get(FROM)?.title).toBe('(1/2) Lane · Ledger')
    // The helper the fold moved is no session of the chain.
    expect(source.sessions.get(HELPER)?.title).toBe('Verifier')
    peer.ws.close()
  })
})

describe('a person’s rename kept on the record (PRDCT-5678)', () => {
  it('tells one rename per session of the chain, and nothing for the tab itself', async () => {
    expect((await handOver({ from: FROM, to: TO })).status).toBe(200)
    const peer = await welcomed()
    const kept = await post('/sessions/keep-on-record', {
      id: TO,
      name: { displayName: 'Lane · Ledger', userRenamed: true }
    })
    expect(kept.status).toBe(204)
    expect(await eventOf(peer)).toEqual({
      _tag: 'session.renamed',
      id: FROM,
      name: '(1/2) Lane · Ledger'
    })
    expect(await peer.silence()).toBe(true)
    // An automatic title over a name a rename gave is dropped: it carries
    // nothing and tells nothing.
    const auto = await post('/sessions/keep-on-record', {
      id: TO,
      name: { displayName: 'Auto title', userRenamed: false }
    })
    expect(auto.status).toBe(204)
    expect(await peer.silence()).toBe(true)
    // The reset a `/clear` makes puts the folder's name back: the chain
    // follows it, and is told.
    const reset = await post('/sessions/keep-on-record', {
      id: TO,
      name: { displayName: null, userRenamed: false }
    })
    expect(reset.status).toBe(204)
    expect(await eventOf(peer)).toEqual({ _tag: 'session.renamed', id: FROM, name: '(1/2) work' })
    expect(await peer.silence()).toBe(true)
    peer.ws.close()
  })
})

describe('the preview of a successor not opened yet', () => {
  it('answers what it will inherit, and refuses on the holder’s side', async () => {
    const response = await get(`/sessions/hand-over/preview?from=${FROM}`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      name: NAME,
      under: null,
      openedBy: OPENER,
      workspaceId: null,
      kind: 'fold',
      // The launch the host read off the record, on the wire (PRDCT-5678).
      launch: { cwd: '/work', mode: 'echo' }
    })
    source.sessions.set(FROM, { ...aSession(FROM), title: `(1/2) ${NAME}` })
    source.nested.set(FROM, TO)
    source.sessions.set(TO, { ...aSession(TO), title: NAME })
    const refused = await get(`/sessions/hand-over/preview?from=${FROM}`)
    expect(refused.status).toBe(422)
    expect(await refused.json()).toEqual({
      _tag: 'HandoverRefused',
      id: FROM,
      message: `That tab already handed over: "${NAME}" (${TO}) holds its role now. Hand over from that tab`
    })
  })
})
