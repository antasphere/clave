import type {
  AgentState,
  Session,
  SessionStream,
  Transport,
  SessionInput,
  ModelOption,
  CommandOption,
  HistoryItem,
  SessionControl
} from '../../shared/session-model'

export type SpawnSpec = Session & { options?: unknown }
export interface SessionHandle {
  id: string
}
export interface SessionAdapterEvents {
  stream: SessionStream
  exit: number
  state: AgentState
}
export type Unsubscribe = () => void

/** Adapters own provider processes; the manager owns records and consumers. */
export interface SessionAdapter {
  readonly id: string
  readonly provider: string
  readonly transports: readonly Transport[]
  /** True when the adapter hands the provider image content directly; absent
   *  or false, an attached image can only go as a file reference. */
  readonly images?: boolean
  /** Dynamic per-session capabilities (e.g. negotiated via ACP `initialize`).
   *  Overrides the static `images` flag when present. */
  capabilities?(handle: SessionHandle): { images: boolean }
  spawn(spec: SpawnSpec): Promise<SessionHandle>
  attach(sessionId: string): Promise<SessionHandle>
  /** Called after consumer listeners are bound; completed once, retried if it throws. */
  ready?(handle: SessionHandle): void
  /** Identified messages resolve only once provider input is acknowledged. */
  write(handle: SessionHandle, input: Uint8Array | SessionInput): void | Promise<void>
  /** The models this session may switch to; absent when the provider has none to offer. */
  models?(handle: SessionHandle): Promise<ModelOption[]>
  /** A resumed conversation's past, oldest first: what was said BEFORE this
   *  process, and nothing the adapter says itself. The session's timeline
   *  freezes it as its prefix when the session is made ready and orders every
   *  event emitted after it, heard by a view or not, so an event kept here AND
   *  said live stands twice in the conversation (a start notice did,
   *  PRDCT-4664). Absent when the adapter replays nothing. */
  history?(handle: SessionHandle): HistoryItem[]
  /** The commands the composer offers under "/"; absent when the provider has none. */
  commands?(handle: SessionHandle): Promise<CommandOption[]>
  /** Send the provider one control request from the closed set; absent when it takes none. */
  control?(handle: SessionHandle, request: SessionControl): Promise<Record<string, unknown>>
  resize?(handle: SessionHandle, cols: number, rows: number): void
  kill(handle: SessionHandle): void | Promise<void>
  on<K extends keyof SessionAdapterEvents>(
    handle: SessionHandle,
    event: K,
    callback: (value: SessionAdapterEvents[K]) => void
  ): Unsubscribe
}
