import type { SessionRecord } from '../../../preload/index.d'
import { useSessionStore, inActiveWorkspace } from '../store/session-store'
import { useWorkspaceStore } from '../store/workspace-store'
import type { Session, SessionViewConfig } from '../store/session-types'
import { resolveHiddenOwner, serverOwnedStopped } from './boot-adoption'
import { runtimeChoices } from '../../../shared/runtime-choices'

/**
 * Bring one persisted session record back as a live tab in THIS window's
 * store (PRDCT-1703). Shared by two callers:
 *  - boot restore (AppShell): this window's survivors of a previous run;
 *  - re-homing: a session detached from another window that this window
 *    now holds — a closing window's sessions handed to the primary, or a tab
 *    (or a whole group) moved here.
 *
 * Placement is neutral (adoptSessionInPlace): an adopted tab joins the group
 * that already holds it (the restored or handed-over layout) or the top
 * level, never the target window's selected group, and never both.
 * Live tmux survivors reattach to the running process (scrollback intact via
 * the tmux repaint); dead records relaunch fresh in the same cwd (Claude
 * resuming via claudeSessionId); a stopped record a Clave server owns, and a
 * record whose start is refused, come in as stopped tabs (PRDCT-4236). The
 * original session id is preserved (`adoptSessionId`) so MCP addressing,
 * lifecycle-hook status and exchange capture keep working across the move
 * exactly as across an app restart. Returns the session id.
 */
export async function adoptRecord(
  s: SessionRecord,
  activeWorkspaceId: string | null,
  options: { focus?: boolean } = {}
): Promise<string | null> {
  // A stopped record a Clave server owns is a stopped tab here as at boot
  // (PRDCT-4236, round 1 F6): the server refuses to start it on a client's
  // word, and a move must not lose it; a start refused for any other reason
  // leaves a stopped tab too, never nothing.
  const spawned = serverOwnedStopped(s)
    ? { session: sessionFromRecord(s, activeWorkspaceId, null) }
    : ((await spawnFromRecord(s, activeWorkspaceId)) ?? {
        session: sessionFromRecord(s, activeWorkspaceId, null)
      })
  useSessionStore.getState().adoptSessionInPlace(spawned.session, { focus: options.focus === true })
  if (spawned.session.alive) void seedAgentStatesFromKernel([spawned.session.id])
  return spawned.session.id
}

/** How many records a restore reattaches at once (PRDCT-3527). One at a time,
 *  a launch bringing back 118 chats took 20 s on the separate server, each
 *  spawn a round trip; a handful at once keeps the server's queue short
 *  without asking it for a hundred spawns in the same instant. */
export const RESTORE_CONCURRENCY = 6

/**
 * Bring back many records at once, in two beats (PRDCT-3527). First every
 * record is placed in the store as it is written, marked `restoring`: the
 * sidebar shows the person's tabs in their groups at once, before any process
 * is reattached. Then the records are spawned a few at a time, and each tab
 * takes what its spawn answers (alive, the model, the conversation) and loses
 * the mark, so its pane mounts; a record whose spawn the server refuses stays
 * as a STOPPED tab (PRDCT-4236: until then it left the store again, as an
 * adoption that fails always did, and on a Clave server, which refuses to
 * start any stopped record on a client's word, every chat left the sidebar at
 * every boot). A record the server owns and does not run is placed stopped
 * from the start, and no spawn is asked for it (`serverOwnedStopped`). Where
 * a tab lands is the
 * layout's business (`adoptSessionInPlace`), so the order the spawns answer
 * in moves nothing, and a spawn that hangs holds back only itself. The first
 * tab placed takes focus when `focusFirst` says so (the restore's rule: only
 * when nothing is selected yet). One kernel read seeds the agent states once
 * every spawn has answered. Resolves with the ids placed, at once; `attached`
 * resolves with the ids whose spawn succeeded, when all have answered.
 */
export function placeRecords(
  records: SessionRecord[],
  activeWorkspaceId: string | null,
  options: { focusFirst?: boolean; concurrency?: number } = {}
): { placed: string[]; attached: Promise<string[]> } {
  const placed: string[] = []
  // A session the host already runs is placed as it is, settled: there is
  // nothing to spawn, and asking for it again under its id fails as a
  // duplicate, which took the tab out of its group (issue #183).
  const attachedIds: string[] = []
  let focus = options.focusFirst === true
  for (const s of records) {
    if (useSessionStore.getState().sessions.some((existing) => existing.id === s.id)) continue
    const tab =
      s.running === true
        ? sessionOfRecord(s, s.workspaceId ?? activeWorkspaceId ?? undefined)
        : serverOwnedStopped(s)
          ? sessionFromRecord(s, activeWorkspaceId, null)
          : { ...sessionFromRecord(s, activeWorkspaceId, null), restoring: true }
    useSessionStore.getState().adoptSessionInPlace(tab, { focus })
    focus = false
    placed.push(tab.id)
    if (s.running === true) attachedIds.push(s.id)
  }
  const pending = records.filter(
    (s) => s.running !== true && !serverOwnedStopped(s) && placed.includes(s.id)
  )
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < pending.length) {
      const s = pending[next++]
      const spawned = await spawnFromRecord(s, activeWorkspaceId)
      // Closed while it was restoring: the close's kill found no session yet,
      // so the one that just landed is ended here, the way the close would
      // have ended it, record and all (round 1 of the verifier, F2).
      if (spawned && !useSessionStore.getState().sessions.some((t) => t.id === s.id)) {
        void window.electronAPI.killSession(spawned.session.id).catch(() => {})
        continue
      }
      if (spawned && spawned.session.id === s.id) {
        settleRestored(spawned.session)
        attachedIds.push(s.id)
      } else if (spawned) {
        // Answered under another id: the placeholder goes; a session under
        // another id is a tab of its own.
        useSessionStore.getState().removeSessionForRehome(s.id)
        useSessionStore.getState().adoptSessionInPlace(spawned.session)
        attachedIds.push(spawned.session.id)
      } else {
        // Refused (logged by the spawn): the tab stays, stopped, with its
        // name and its place, and Resume is the way back (PRDCT-4236). A
        // start never removes a tab: a tab that vanishes hides the refusal,
        // a stopped tab shows it.
        settleStopped(s.id)
      }
    }
  }
  const lanes = Math.max(1, Math.min(options.concurrency ?? RESTORE_CONCURRENCY, pending.length))
  const attached = Promise.all(Array.from({ length: lanes }, worker)).then(() => {
    void seedAgentStatesFromKernel(attachedIds)
    return attachedIds
  })
  return { placed, attached }
}

/** A restored tab whose start was refused settles as a stopped tab: its row
 *  stays where the restore placed it, its pane mounts when it is shown and
 *  reads the end, and Resume brings it back (PRDCT-4236). */
function settleStopped(id: string): void {
  useSessionStore.setState((state) => ({
    sessions: state.sessions.map((s) =>
      s.id === id && s.restoring ? { ...s, alive: false, restoring: false } : s
    )
  }))
}

/** A restored tab takes what its spawn answered, keeping what the person did
 *  to it meanwhile (a rename, a selection). */
function settleRestored(spawned: Session): void {
  useSessionStore.setState((state) => ({
    sessions: state.sessions.map((s) =>
      s.id === spawned.id && s.restoring
        ? {
            ...s,
            cwd: spawned.cwd,
            folderName: spawned.folderName,
            alive: spawned.alive,
            model: spawned.model,
            claudeSessionId: spawned.claudeSessionId,
            piSessionId: spawned.piSessionId,
            launchProfileId: spawned.launchProfileId,
            piProvider: spawned.piProvider,
            piThinking: spawned.piThinking,
            writingStyle: spawned.writingStyle,
            restoring: false
          }
        : s
    )
  }))
}

/**
 * Paint the state the kernel already holds for sessions this window just took
 * in (PRDCT-3289). A tab built from a record carries no `agentState`, and the
 * terminal hook hears `agent:state` from its binding on; main forwards a word
 * once per change, so a tab adopted while its agent works showed nothing until
 * the agent's next transition. One read of the listed sessions for the ids,
 * and `agentState` seeded on each that still has no word; a word that reached
 * the store live meanwhile is never written over. The chat view does the same
 * for an events session (`views/kernel-state.ts`). A session the kernel holds
 * as `ended` (a chat whose provider exited, still held by the host) comes in
 * ended, the record being the arbiter as in `views/session-end.ts`: taken in
 * from its record it would otherwise read as a usable tab until opened. The
 * answer is a snapshot taken when asked, so the end is applied only to a tab
 * nothing has touched since (the same object): a word or a restart that
 * reached it while the read was on its way is newer, and stands (V1-F3).
 */
export async function seedAgentStatesFromKernel(ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const asked = new Map(
    useSessionStore
      .getState()
      .sessions.filter((s) => ids.includes(s.id))
      .map((s) => [s.id, s])
  )
  const listed = (await window.electronAPI?.sessionsList?.().catch(() => [])) ?? []
  const store = useSessionStore.getState()
  for (const id of ids) {
    const state = listed.find((k) => k.id === id)?.state
    const session = store.sessions.find((s) => s.id === id)
    if (state === 'ended') {
      if (session?.alive && session === asked.get(id)) store.updateSessionAlive(id, false)
      continue
    }
    if (state !== 'idle' && state !== 'working' && state !== 'blocked' && state !== 'done') continue
    if (!session || session.agentState !== undefined) continue
    store.setAgentState(id, state)
  }
}

/**
 * The tab a record stands for: what the spawn answered when there is an
 * answer, else the record as it is written (the placeholder a restore shows
 * while the spawn runs, PRDCT-3527).
 */
function sessionFromRecord(
  s: SessionRecord,
  activeWorkspaceId: string | null,
  info: Awaited<ReturnType<typeof window.electronAPI.spawnSession>> | null
): Session {
  const workspaceId = s.workspaceId ?? activeWorkspaceId ?? undefined
  return {
    id: info?.id ?? s.id,
    cwd: info?.cwd ?? s.cwd,
    folderName: info?.folderName ?? s.folderName,
    name: s.displayName || s.folderName,
    userRenamed: s.userRenamed === true,
    alive: info?.alive ?? false,
    activityStatus: 'idle',
    promptWaiting: null,
    claudeMode: s.claudeMode,
    antigravityMode: s.antigravityMode,
    codexMode: s.codexMode,
    piMode: s.piMode,
    opencodeMode: s.opencodeMode,
    vibeMode: s.vibeMode === true,
    claudeAgentsMode: s.claudeAgentsMode,
    dangerousMode: s.dangerousMode,
    model: info ? info.model : s.model,
    claudeSessionId: info ? info.claudeSessionId : (s.claudeSessionId ?? null),
    piSessionId: info ? info.piSessionId : (s.piSessionId ?? null),
    launchProfileId: info ? info.launchProfileId : s.launchProfileId,
    piProvider: info ? info.piProvider : s.piProvider,
    piThinking: info ? info.piThinking : s.piThinking,
    claudeProfileId: s.claudeProfileId,
    claudeProfileLabel: s.claudeProfileLabel,
    claudeConfigDir: s.configDir,
    codexAccountId: s.codexAccountId,
    codexAccountLabel: s.codexAccountLabel,
    // Lane C of the harness wave (PRDCT-4496): the stored connection a Pi or OpenCode tab runs on; never its value.
    connectionId: s.connectionId,
    connectionLabel: s.connectionLabel,
    // PRDCT-4540: off its connection, as the process last reported.
    ...(s.connectionLeftFor ? { connectionLeftFor: s.connectionLeftFor } : {}),
    // Where the conversation came from (PRDCT-4300), for the first card.
    continuedFrom: s.continuedFrom,
    sessionType: 'local',
    workspaceId,
    view: s.view ? { ...s.view } : undefined,
    // The tab whose agent opened this one: folded under it again, and its
    // "parent" still answers (#259); nested or not (PRDCT-4192).
    spawnedBy: s.spawnedBy,
    openedBy: s.openedBy,
    // Which wave or lane it works on, as its record keeps it (PRDCT-4123).
    work: s.work,
    // Which projects it works on, as Jev last read it (PRDCT-5179).
    projects: s.projects,
    // Never the limit report its record keeps (PRDCT-5399): this Mac's
    // account policy acts on a report as news, moving or proposing at once,
    // and one a quit carried over may be hours old, its reset past, the
    // person's pin and dismissals gone with the window. The server keeps it
    // armed, so the first turn served closes it; the usage poll still tells
    // the policy when the account is out.
    // The writing style its agent was given (PRDCT-5166): the spawn's word
    // when this adoption spawned it, else the record's.
    writingStyle: info ? info.writingStyle : s.writingStyle,
    // A chat that is not running comes back without starting its agent:
    // its pane mounts, and the agent starts, when the tab is first shown.
    ...(s.transport === 'events' && !s.live ? { dormant: true } : {}),
    // The defaults normalizeSession would fill in anyway, spelled out so
    // this is a whole Session both adoption paths can hand around.
    detectedUrl: null,
    serverStatus: null,
    serverCommand: null,
    hasUnseenActivity: false,
    // The plan its agent last wrote (PRDCT-5399), as its record keeps it.
    planFilePath: s.planFilePath ?? null
  }
}

/**
 * Reattach a record's process and build the Session object for it, without
 * touching the store. The half every adoption shares: `adoptRecord` places it
 * as a tab, `adoptHiddenRecord` hangs it back off its owner.
 */
async function spawnFromRecord(
  s: SessionRecord,
  activeWorkspaceId: string | null
): Promise<{ session: Session } | null> {
  const workspaceId = s.workspaceId ?? activeWorkspaceId ?? undefined
  // The host already runs it: there is nothing to reattach (issue #183).
  if (s.running === true) return { session: sessionOfRecord(s, workspaceId) }
  // The mode and the effort the chat was RUNNING in, not only its launch
  // flag (PRDCT-4236): the Resume's own rule, `runtimeChoices`.
  const runtime = runtimeChoices(s)
  try {
    const info = await window.electronAPI.spawnSession(s.cwd, {
      claudeMode: s.claudeMode,
      antigravityMode: s.antigravityMode,
      codexMode: s.codexMode,
      piMode: s.piMode,
      opencodeMode: s.opencodeMode,
      vibeMode: s.vibeMode === true,
      claudeAgentsMode: s.claudeAgentsMode,
      dangerousMode: runtime.dangerousMode,
      ...(runtime.permissionMode ? { permissionMode: runtime.permissionMode } : {}),
      // Antigravity's setting, never a Vibe tab's: Vibe comes back on the
      // mode its record names, through `runtimeChoices` above.
      ...(s.permissionDefault && s.vibeMode !== true
        ? { permissionDefault: s.permissionDefault }
        : {}),
      ...(runtime.allowDangerous ? { allowDangerous: true } : {}),
      ...(runtime.effort ? { effort: runtime.effort } : {}),
      model: s.model,
      // Live survivor: MUST go through tmux to reattach. Dead record: fresh
      // spawn under the current global tmux preference — the name is still
      // offered so a tmux respawn reuses it.
      ...(s.live && s.tmuxName
        ? { tmuxMode: true, adoptTmuxName: s.tmuxName }
        : s.tmuxName
          ? { adoptTmuxName: s.tmuxName }
          : {}),
      // Reuse the original id so lifecycle-hook status routing keeps working.
      adoptSessionId: s.id,
      // Live survivor: reattach (claudeSessionId only drives the badge). Dead
      // record: re-spawn with --resume to reload the prior conversation.
      ...(s.live
        ? { claudeSessionId: s.claudeSessionId, piSessionId: s.piSessionId }
        : s.claudeMode && s.claudeSessionId
          ? { resumeSessionId: s.claudeSessionId }
          : s.piMode && s.piSessionId
            ? { resumeSessionId: s.piSessionId }
            : s.codexMode && s.codexThreadId
              ? { resumeSessionId: s.codexThreadId }
              : // Lane D (PRDCT-4427): an OpenCode chat resumes its session.
                s.opencodeMode && s.opencodeSessionId
                ? { resumeSessionId: s.opencodeSessionId }
                : // An Antigravity chat (or a terminal one moved to) resumes
                  // its conversation.
                  s.antigravityMode && s.antigravitySessionId
                  ? { resumeSessionId: s.antigravitySessionId }
                  : // A Vibe tab resumes its session; main starts it fresh
                    // under that id when the CLI never wrote it.
                    s.vibeMode === true && s.vibeSessionId
                    ? { resumeSessionId: s.vibeSessionId }
                    : {}),
      launchProfileId: s.launchProfileId,
      piProvider: s.piProvider,
      piThinking: s.piThinking,
      configDir: s.configDir,
      claudeProfileId: s.claudeProfileId,
      claudeProfileLabel: s.claudeProfileLabel,
      codexAccountId: s.codexAccountId,
      codexAccountLabel: s.codexAccountLabel,
      // Lane C of the harness wave (PRDCT-4496): the stored connection a Pi or OpenCode tab runs on; never its value.
      connectionId: s.connectionId,
      connectionLabel: s.connectionLabel,
      workspaceId,
      // Carry the ownership forward: an adoption rewrites the record, and a
      // hidden half that came back unstamped would be a tab at the NEXT boot.
      link: s.link,
      // The parent too, so the restored spawn itself carries it: a later
      // account switch respawns from these options (#259, V1-F1).
      spawnedBy: s.spawnedBy,
      openedBy: s.openedBy
    })
    return { session: sessionFromRecord(s, activeWorkspaceId, info) }
  } catch (err) {
    console.error('Failed to adopt session record:', s.tmuxName ?? s.id, err)
    return null
  }
}

/**
 * Bring back a session that is the HIDDEN HALF of something else — a group's
 * quick-launch terminal, a session view's serving process (PRDCT-1756). It
 * joins the store without ever entering the top-level order, and is linked
 * straight back to its owner from the record's own `link`, which is the only
 * copy of that relationship that survives a quit.
 *
 * The owner can legitimately be gone (the group was deleted, the owning tab
 * did not come back). Then the record is DISCARDED — its process stopped and
 * its file removed — never surfaced as a tab (PRDCT-2038, reversing the
 * PRDCT-1756 choice): a deletion now stops the group's terminals itself, so
 * an orphan here is a group that no longer exists, and the record holds
 * nothing that would let the group be rebuilt around it. The rule is
 * `resolveHiddenOwner`, pure and pinned by its tests.
 *
 * Returns the adopted session id, or null when nothing was adopted.
 */
export async function adoptHiddenRecord(
  s: SessionRecord,
  activeWorkspaceId: string | null
): Promise<string | null> {
  const link = s.link
  if (!link || link.kind === 'toolbar') return null
  const state = useSessionStore.getState()
  // The owner has to be there BEFORE the process is reattached: a spawn is
  // slow, and a group deleted meanwhile would leave us linking into nothing.
  const ownerView: SessionViewConfig | null =
    link.kind === 'session-view'
      ? (state.sessions.find((o) => o.id === link.ownerId)?.view ?? null)
      : null
  if (resolveHiddenOwner(link, state) === 'discard') {
    console.warn('[boot] discarding hidden session record with no owner:', s.tmuxName ?? s.id, link)
    void window.electronAPI?.discardSessionRecord?.(s.tmuxName ?? s.id)
    return null
  }

  const spawned = await spawnFromRecord(s, activeWorkspaceId)
  if (!spawned) return null
  const store = useSessionStore.getState()
  store.addHiddenSession(spawned.session)
  // Hidden panes are never measured, so the pty would sit unspawned and the
  // tmux client would never reattach: kick it exactly as the spawn paths do.
  window.electronAPI.startSession(spawned.session.id, 120, 30)
  if (link.kind === 'group-terminal') {
    store.setGroupTerminalSessionId(link.groupId, link.terminalId, spawned.session.id)
  } else if (ownerView && link.kind === 'session-view') {
    store.setSessionView(link.ownerId, { ...ownerView, serverSessionId: spawned.session.id })
  }
  return spawned.session.id
}

/**
 * Adopt records for the given session ids — the re-home path. Fetches those
 * records whatever window they were stamped with (main just detached them
 * from their old window; they are adoptable-live), adopts each into this
 * window (the adoption re-stamps the record to this window), skipping any
 * already in this store, then acknowledges to main so a caller waiting to
 * act on the moved tab here (an MCP move into a group) can proceed.
 */
export async function adoptRehomed(
  ids: string[],
  activeWorkspaceId: string | null,
  focus = false
): Promise<void> {
  if (ids.length === 0) return
  const already = new Set(useSessionStore.getState().sessions.map((s) => s.id))
  const records = (await window.electronAPI?.listSessionRecords?.({ ids }).catch(() => [])) ?? []
  // A deliberate move focuses ONE tab that lands: a group member or a
  // single moved tab, never a quick-launch terminal riding along (the
  // records come back in directory order, which would otherwise put the
  // user on a `sleep 900` pane as often as on the agent). The rest arrive
  // quietly beside it.
  const terminalIds = new Set<string>()
  for (const g of useSessionStore.getState().groups) {
    for (const t of g.terminals) if (t.sessionId) terminalIds.add(t.sessionId)
  }
  const ordered = [...records].sort(
    (a, b) => Number(terminalIds.has(a.id)) - Number(terminalIds.has(b.id))
  )
  let first = true
  for (const r of ordered) {
    if (already.has(r.id)) continue
    const takeFocus = focus && first && !terminalIds.has(r.id)
    const id = await adoptRecord(r, activeWorkspaceId, { focus: takeFocus })
    if (id && takeFocus) first = false
  }
  window.electronAPI?.ackRehomed?.(ids)
}

/**
 * Take in the sessions of quick-launch terminals the SERVER started (an
 * agent's clave_add_group_terminal answered by the server, wave 3): their
 * records exist in main and their processes run, but this window never saw
 * them, since no spawn went through it. They join the store as the hidden
 * half of their group's terminal, from their record alone and WITHOUT a
 * spawn (the process is already bound to this window by main); the layout
 * that named them already links each to its terminal. When the caller says
 * so (an agent's own command, as for a tab), a terminal whose group's
 * workspace is the one on screen is selected, as the window's own launch of
 * a terminal does; a save, a refused save's current layout or a snapshot
 * with no cause selects nothing (PRDCT-3428: a closing window's dev-server
 * pane took the selection on that road). Records main no longer has are
 * skipped.
 */
export async function adoptServerStartedTerminals(
  ids: string[],
  options: { focus?: boolean } = {}
): Promise<void> {
  if (ids.length === 0) return
  const records = (await window.electronAPI?.listSessionRecords?.({ ids }).catch(() => [])) ?? []
  const activeWorkspaceId = useWorkspaceStore.getState().activeWorkspaceId
  for (const record of records) {
    // Only a session main itself runs: a terminal detached from another
    // window on its way here is the re-home's to reattach, and taking it in
    // from the record would leave its process behind and steal the focus the
    // move owes its member.
    if (record.running !== true) continue
    const store = useSessionStore.getState()
    if (store.sessions.some((s) => s.id === record.id)) continue
    const session = sessionOfRecord(record, record.workspaceId ?? activeWorkspaceId ?? undefined)
    store.addHiddenSession(session)
    if (options.focus !== true) continue
    const group = store.groups.find((g) => g.terminals.some((t) => t.sessionId === record.id))
    if (group && inActiveWorkspace(group, activeWorkspaceId)) {
      useSessionStore.setState({ selectedSessionIds: [record.id], focusedSessionId: record.id })
    }
  }
}

/** The tab a record describes, as `spawnFromRecord` builds it after its
 *  spawn, from the record alone: for a process main already runs. A chat the
 *  host holds is alive (registered) whether or not its provider was started;
 *  one whose provider was not started (`live` false) stays dormant, so opening
 *  it is still what starts its agent. */
function sessionOfRecord(s: SessionRecord, workspaceId: string | undefined): Session {
  const chat = s.transport === 'events'
  return {
    id: s.id,
    cwd: s.cwd,
    folderName: s.folderName,
    name: s.displayName || s.folderName,
    userRenamed: s.userRenamed === true,
    alive: chat || s.live !== false,
    ...(chat && !s.live ? { dormant: true } : {}),
    activityStatus: 'idle',
    promptWaiting: null,
    claudeMode: s.claudeMode,
    antigravityMode: s.antigravityMode,
    codexMode: s.codexMode,
    piMode: s.piMode,
    opencodeMode: s.opencodeMode,
    vibeMode: s.vibeMode === true,
    claudeAgentsMode: s.claudeAgentsMode,
    dangerousMode: s.dangerousMode,
    model: s.model,
    claudeSessionId: s.claudeSessionId ?? null,
    piSessionId: s.piSessionId ?? null,
    launchProfileId: s.launchProfileId,
    piProvider: s.piProvider,
    piThinking: s.piThinking,
    claudeProfileId: s.claudeProfileId,
    claudeProfileLabel: s.claudeProfileLabel,
    claudeConfigDir: s.configDir,
    codexAccountId: s.codexAccountId,
    codexAccountLabel: s.codexAccountLabel,
    // Lane C of the harness wave (PRDCT-4496): the stored connection a Pi or OpenCode tab runs on; never its value.
    connectionId: s.connectionId,
    connectionLabel: s.connectionLabel,
    // PRDCT-4540: off its connection, as the process last reported.
    ...(s.connectionLeftFor ? { connectionLeftFor: s.connectionLeftFor } : {}),
    // Where the conversation came from (PRDCT-4300), for the first card.
    continuedFrom: s.continuedFrom,
    sessionType: 'local',
    workspaceId,
    view: s.view ? { ...s.view } : undefined,
    spawnedBy: s.spawnedBy,
    openedBy: s.openedBy,
    work: s.work,
    projects: s.projects,
    // The plan its agent last wrote (PRDCT-5399) is the record's, below;
    // never its limit report, as `sessionFromRecord` says.
    // The writing style its agent was given (PRDCT-5166).
    writingStyle: s.writingStyle,
    detectedUrl: null,
    serverStatus: null,
    serverCommand: null,
    hasUnseenActivity: false,
    planFilePath: s.planFilePath ?? null
  }
}

/**
 * Take in the TABS the SERVER opened (an agent's clave_open_session or
 * clave_launch_group answered by the server, wave 4): their records exist
 * and their processes are bound to this window by main, but no spawn went
 * through this window. They join the store from their record alone, in the
 * place the layout already gave them (never nested by a heuristic), and,
 * when the caller says so (an agent's own placement), the first one takes
 * the selection when it lands in the workspace on screen, as the window's
 * own launch would. Records main no longer has, and a
 * session detached on its way here (the re-home's to reattach), are skipped.
 */
export async function adoptServerStartedSessions(
  ids: string[],
  options: { focus?: boolean } = {}
): Promise<void> {
  if (ids.length === 0) return
  const records = (await window.electronAPI?.listSessionRecords?.({ ids }).catch(() => [])) ?? []
  const activeWorkspaceId = useWorkspaceStore.getState().activeWorkspaceId
  let first = options.focus === true
  const taken: string[] = []
  for (const id of ids) {
    const record = records.find((r) => r.id === id)
    if (!record || record.running !== true) continue
    const store = useSessionStore.getState()
    if (store.sessions.some((s) => s.id === record.id)) continue
    const session = sessionOfRecord(record, record.workspaceId ?? activeWorkspaceId ?? undefined)
    // The terminal serving a tab's page is that tab's, never a row
    // (PRDCT-6699): a layout that still names it hangs it back off its owner.
    const link = record.link
    if (link?.kind === 'session-view') {
      store.addHiddenSession(session)
      // The window's word alone: the record already holds the page.
      const owner = store.sessions.find((o) => o.id === link.ownerId)
      if (owner?.view && !owner.view.serverSessionId)
        store.applyServedPage(link.ownerId, { ...owner.view, serverSessionId: record.id })
      continue
    }
    store.adoptSessionInPlace(session, { focus: first })
    taken.push(record.id)
    first = false
  }
  await seedAgentStatesFromKernel(taken)
}
