import { create } from 'zustand'

const SWITCHER_KEY = 'clave-group-switcher-shown'

interface SidebarPrefsState {
  /** The group switcher under the launcher (All, the group search, a chip per group, the
   *  `+`). Off unless turned on in Appearance: the session list is the sidebar's room. */
  groupSwitcherShown: boolean
  setGroupSwitcherShown: (shown: boolean) => void
  /** Cmd+F with the switcher off shows it for one search: held until its field is left
   *  empty. Never saved. */
  searchRevealed: boolean
  setSearchRevealed: (revealed: boolean) => void
}

export const useSidebarPrefsStore = create<SidebarPrefsState>((set) => ({
  groupSwitcherShown: localStorage.getItem(SWITCHER_KEY) === 'true',
  setGroupSwitcherShown: (shown) => {
    localStorage.setItem(SWITCHER_KEY, String(shown))
    set({ groupSwitcherShown: shown })
  },
  searchRevealed: false,
  setSearchRevealed: (revealed) => set({ searchRevealed: revealed })
}))

declare global {
  interface Window {
    __claveSidebarPrefsStoreForTests?: typeof useSidebarPrefsStore
  }
}

if (typeof window !== 'undefined' && window.__claveTestMode) {
  window.__claveSidebarPrefsStoreForTests = useSidebarPrefsStore
}
