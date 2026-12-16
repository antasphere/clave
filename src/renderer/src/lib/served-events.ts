/**
 * What the window does when the SERVER did something to one of its tabs
 * through an agent tool (wave 4, PRDCT-3377): the facts arrive on the push
 * channel and the store follows, writing nothing back. A rename lands as
 * the record keeps it; a page on a tab's row comes with the session serving
 * it, which joins the store as the hidden half of the tab (and the one it
 * replaces leaves); a message typed into a tab marks its row as a sibling's
 * message does; a tab about to restart on another account is marked so its
 * exit is not announced, and the restart remounts its pane on the new
 * process; a pinned group the server launched is linked to its pin; a tab's
 * work assignment (PRDCT-4123) lands as its record now keeps it, and so
 * does the tab it is nested under (PRDCT-4997), and which projects it works
 * on (PRDCT-5179), and the tab it answers as its opener (PRDCT-5678).
 */
import { useSessionStore } from '../store/session-store'
import { useArtefactStore } from '../store/artefact-store'
import { isRemoteKey } from './fleet-identity'
import { usePinnedStore } from '../store/pinned-store'
import { useWorkspaceStore } from '../store/workspace-store'
import { adoptServerStartedTerminals } from './adopt-record'
import { servedRestartApplies } from './restart-ownership'
import { nestApi } from './nest-api'
import { handoverApi } from './handover-api'
import { followOpener } from './mcp-dispatcher'

let started = false

export function initServedToolsEvents(): void {
  if (started) return
  started = true
  const api = window.electronAPI
  if (!api) return
  api.onSessionRenamed?.(({ id, name }) => {
    useSessionStore.getState().applyServedRename(id, name)
  })
  api.onSessionWorkChanged?.(({ id, work }) => useSessionStore.getState().applyServedWork(id, work))
  // PRDCT-5179: which projects a tab works on, as its record now keeps it.
  api.onSessionProjectsRead?.(({ id, projects }) =>
    useSessionStore.getState().applyServedProjects(id, projects)
  )
  // PRDCT-4997: a tab nested under another, or taken out, by anyone (this
  // window, another one, an agent's tool): the link lands as the record keeps
  // it, the rows stay where they are and the nest stays folded.
  nestApi.onNested(({ id, under }) => useSessionStore.getState().applyServedNest(id, under))
  // PRDCT-5678: an opener a handover re-pointed, by anyone: the record's
  // word in the store, and the agent tools' memory of the opens beside it.
  handoverApi.onOpenerChanged(({ id, openedBy }) => {
    useSessionStore.getState().applyServedOpener(id, openedBy)
    followOpener(id, openedBy)
  })
  api.onSessionPageChanged?.(({ id, page, servingSessionId }) => {
    const store = useSessionStore.getState()
    if (!store.sessions.some((s) => s.id === id)) return
    // PRDCT-6508: a page attached shows beside the tab's chat, at once when
    // the tab is on screen, and again when the person had closed it (an agent
    // asked to show it once more attaches the same address); a page detached
    // takes its records with it. The event is an attach or a detach, or this
    // tab's serving terminal started again from its own pane, which shows already.
    if (page) useArtefactStore.getState().showPage(id)
    else useArtefactStore.getState().forgetPage(id)
    // A tab of another server has its page from that server's snapshot
    // (fleet-store), which the same change brings: only the showing is here.
    if (isRemoteKey(id)) return
    store.applyServedPage(
      id,
      page
        ? {
            url: page.url,
            title: page.title,
            command: page.command,
            cwd: page.cwd,
            serverSessionId: servingSessionId
          }
        : null
    )
    // The serving session is hidden: it joins the store from its record,
    // never a row, as a quick-launch terminal the server started does.
    if (servingSessionId && !store.sessions.some((s) => s.id === servingSessionId)) {
      void adoptServerStartedTerminals([servingSessionId])
    }
  })
  api.onSessionTyped?.(({ id, from }) => {
    const store = useSessionStore.getState()
    if (!store.sessions.some((s) => s.id === id)) return
    store.setSessionInjectedFrom(id, from ?? 'another tab')
    if (!store.selectedSessionIds.includes(id)) store.setSessionUnseenActivity(id, true)
  })
  // The model the session runs on, as its provider said it (PRDCT-4256): the
  // record already holds it; the store follows so the sidebar's foot and the
  // row's warning judge the caps by the model the chat is on now.
  api.onSessionModelChanged?.(({ id, model }) => {
    const store = useSessionStore.getState()
    if (store.sessions.some((s) => s.id === id)) store.setSessionModel(id, model)
  })
  // PRDCT-4540: the tab's process went off its connection, or back on it:
  // the header, the foot and the row's menu stop naming it, or name it again.
  api.onSessionConnectionChanged?.(({ id, leftFor }) => {
    const store = useSessionStore.getState()
    if (store.sessions.some((s) => s.id === id)) store.setSessionConnectionLeft(id, leftFor)
  })
  api.onSessionRestarting?.(({ id }) => {
    const store = useSessionStore.getState()
    if (store.sessions.some((s) => s.id === id)) store.setSessionRestarting(id, true)
  })
  api.onSessionRestarted?.(({ id, account, requestId }) => {
    const store = useSessionStore.getState()
    const session = store.sessions.find((s) => s.id === id)
    if (!session) return
    // The window's own switch comes back this way too, beside the answer
    // of its call: whichever arrives second steps aside (`restart-ownership.ts`).
    if (!servedRestartApplies(id, requestId)) return
    store.applySessionRestart(id, {
      ...(account.codexAccountId !== undefined
        ? { codexAccountId: account.codexAccountId, codexAccountLabel: account.codexAccountLabel }
        : {}),
      ...(account.claudeProfileId !== undefined
        ? {
            claudeProfileId: account.claudeProfileId,
            claudeProfileLabel: account.claudeProfileLabel,
            claudeConfigDir: undefined
          }
        : {})
    })
    // The new process starts when its pane measures itself, which a pane
    // off screen never does: kicked at a plain size, as the window's own
    // switch does; a pane on screen refits it at once.
    const current = useSessionStore.getState()
    const onScreen = current.activeView === 'terminals' && current.selectedSessionIds.includes(id)
    if (!onScreen && session.sessionType === 'local') api.startSession(id, 120, 30)
  })
  api.onPinnedGroupLaunched?.(({ pinnedId, groupId, windowKey }) => {
    if (useWorkspaceStore.getState().windowKey !== windowKey) return
    const pins = usePinnedStore.getState()
    if (!pins.pinnedGroups.some((p) => p.id === pinnedId)) return
    pins.setActiveGroupId(pinnedId, groupId)
    pins.setVisible(pinnedId, true)
  })
}
