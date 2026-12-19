import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { reduceConversation, type Action, type Conversation } from './reducer'
import { makePresentationSchedule, unfinishedTextOnly } from './presentation-policy'

/** Keep hidden presentation frozen and coalesce unfinished assistant text at
 * a bounded cadence. The caller still reduces every event and reports live
 * metadata. Controls, other entries and completed text never wait for a timer.
 * Revealing uses the current value in that render, without an effect or replay.
 * State, rather than a ref written during render, keeps aborted renders from
 * replacing the snapshot of what the reader actually saw. */
export function usePresentation(value: Conversation, visible: boolean): Conversation {
  const [presented, setPresented] = useState(() => value)
  const [wasVisible, setWasVisible] = useState(visible)
  const [schedule] = useState(() => makePresentationSchedule<Conversation>(setPresented))
  const immediate = visible && (!wasVisible || !unfinishedTextOnly(presented, value))
  if (wasVisible !== visible) setWasVisible(visible)
  if (immediate && presented !== value) setPresented(value)
  useLayoutEffect(() => {
    if (!visible) schedule.cancel()
    else if (immediate || presented === value) schedule.commit(value)
    else schedule.offer(value)
  }, [value, visible, immediate, presented, schedule])
  useLayoutEffect(() => () => schedule.cancel(), [schedule])
  return immediate ? value : presented
}

export interface ThrottledSnapshot {
  conversation: Conversation
  presentation: Conversation
}

export interface ThrottledConversationStore {
  subscribe: (listener: () => void) => () => void
  /** Pure, side-effect-free snapshot read for `useSyncExternalStore`. Never
   *  mutates committed visibility or frozen presentation so aborted/concurrent
   *  renders cannot corrupt store state. */
  read: (visible: boolean) => ThrottledSnapshot
  getLatest: () => Conversation
  dispatch: (action: Action) => void
  /** Commit visibility transitions after React commits a render. */
  syncVisible: (visible: boolean) => void
  /** Cancel any pending presentation timer without clearing active listeners
   *  (StrictMode and state-preserving remounts keep subscriptions attached). */
  cancelPending: () => void
}

export function createThrottledConversationStore(
  initial: Conversation,
  initialVisible: boolean,
  now: () => number = () => performance.now()
): ThrottledConversationStore {
  let latest = initial
  let committed = initial
  let frozenPresentation = initial
  let committedVisible = initialVisible
  let snapshot: ThrottledSnapshot = { conversation: initial, presentation: initial }
  let revealSnapshot: ThrottledSnapshot | null = null
  let hiddenSnapshot: ThrottledSnapshot | null = null
  const listeners = new Set<() => void>()

  const notify = (): void => {
    for (const listener of listeners) listener()
  }

  const updateSnapshot = (
    nextConversation: Conversation,
    nextPresentation: Conversation,
    reuse?: ThrottledSnapshot | null
  ): void => {
    if (snapshot.conversation === nextConversation && snapshot.presentation === nextPresentation) {
      return
    }
    if (
      reuse &&
      reuse.conversation === nextConversation &&
      reuse.presentation === nextPresentation
    ) {
      snapshot = reuse
      return
    }
    snapshot = { conversation: nextConversation, presentation: nextPresentation }
  }

  const schedule = makePresentationSchedule<Conversation>((next) => {
    committed = next
    if (committedVisible) frozenPresentation = next
    updateSnapshot(committed, committedVisible ? committed : frozenPresentation)
    notify()
  }, now)

  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    read: (visible) => {
      if (visible === committedVisible) return snapshot
      if (visible) {
        if (snapshot.conversation === latest && snapshot.presentation === latest) return snapshot
        // Pure reveal derivation: shows `latest` immediately on the reveal
        // render without mutating `committedVisible`/`committed`/`frozenPresentation`.
        if (!revealSnapshot || revealSnapshot.conversation !== latest) {
          revealSnapshot = { conversation: latest, presentation: latest }
        }
        return revealSnapshot
      }
      if (snapshot.conversation === committed && snapshot.presentation === frozenPresentation) {
        return snapshot
      }
      // Pure hide derivation: keeps the last visible presentation frozen
      // without mutating `committedVisible`.
      if (
        !hiddenSnapshot ||
        hiddenSnapshot.conversation !== committed ||
        hiddenSnapshot.presentation !== frozenPresentation
      ) {
        hiddenSnapshot = { conversation: committed, presentation: frozenPresentation }
      }
      return hiddenSnapshot
    },
    getLatest: () => latest,
    dispatch: (action) => {
      const next = reduceConversation(latest, action)
      if (next === latest) return
      latest = next
      if (unfinishedTextOnly(committed, next)) {
        if (committedVisible) schedule.offer(next)
        return
      }
      schedule.commit(next)
      committed = next
      if (committedVisible) frozenPresentation = next
      updateSnapshot(committed, committedVisible ? committed : frozenPresentation)
      notify()
    },
    syncVisible: (visible) => {
      const revealed = visible && !committedVisible
      committedVisible = visible
      if (!visible) {
        schedule.cancel()
        updateSnapshot(committed, frozenPresentation, hiddenSnapshot)
        return
      }
      if (revealed) {
        committed = latest
        frozenPresentation = latest
        updateSnapshot(latest, latest, revealSnapshot)
        schedule.commit(latest)
        return
      }
      if (committed === latest) schedule.commit(committed)
      else schedule.offer(latest)
    },
    cancelPending: () => {
      schedule.cancel()
    }
  }
}

/** Reduce every conversation action synchronously into an instance-local store
 *  while coalescing React renders for append-only unfinished assistant text:
 *  - While hidden, unfinished text deltas trigger zero React renders and
 *    `presentation` stays frozen at the last visible snapshot (non-text events
 *    still update `conversation` so live metadata/state callbacks stay instant).
 *  - While visible, unfinished text deltas render on the bounded presentation
 *    cadence (150ms) without double-throttling.
 *  - Revealing catches up synchronously in that render with zero effect/replay. */
export function useThrottledConversation(
  initial: () => Conversation,
  visible: boolean
): {
  conversation: Conversation
  presentation: Conversation
  dispatch: (action: Action) => void
  getLatest: () => Conversation
} {
  const [store] = useState(() => createThrottledConversationStore(initial(), visible))
  const getSnapshot = useCallback(() => store.read(visible), [store, visible])
  const snapshot = useSyncExternalStore(store.subscribe, getSnapshot)

  useLayoutEffect(() => {
    store.syncVisible(visible)
  }, [store, visible])
  useLayoutEffect(() => () => store.cancelPending(), [store])

  return {
    conversation: snapshot.conversation,
    presentation: snapshot.presentation,
    dispatch: store.dispatch,
    getLatest: store.getLatest
  }
}
