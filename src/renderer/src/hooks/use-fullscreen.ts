import { useSyncExternalStore } from 'react'

/**
 * Whether THIS window is in macOS fullscreen.
 *
 * The one thing it is for: in fullscreen the traffic lights are gone, so chrome
 * that was holding clearance for them is holding a hole. Read it through
 * `useTrafficLights()` rather than directly — fullscreen is only half of that
 * question, since Windows and Linux never put the buttons over our content at
 * all. Asked once on mount (a window can be restored straight into fullscreen,
 * and the event only fires on a change) and then kept by the main-process
 * event, which is sent to one window rather than broadcast — fullscreen is a
 * window's state, not the app's, and two windows are rarely in the same one.
 */
export function useFullScreen(): boolean {
  return useSyncExternalStore(subscribe, () => fullScreen)
}

/* ONE answer for the window, shared by every reader. Each reader used to ask on its own
   mount and start from `false` until main answered: a strip mounted in fullscreen (the
   sidebar swapping to Settings) drew the traffic lights' clearance for a frame, and the
   mark jumped right and back. Asked once, kept by the event, read at once by a reader
   mounted later. */
let fullScreen = false
let started = false
const listeners = new Set<() => void>()

function set(value: boolean): void {
  if (value === fullScreen) return
  fullScreen = value
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  if (!started) {
    started = true
    void window.electronAPI?.windowIsFullScreen?.().then(set)
    window.electronAPI?.onWindowFullScreenChanged?.(set)
  }
  listeners.add(listener)
  return () => listeners.delete(listener)
}
