/**
 * Where a load of a page's home landed (PRDCT-6510).
 *
 * A home may answer with a redirect: http to https, a short address to the
 * real one, an app to its sign-in. The pane is then "at home" on the address
 * the redirect led to, which is not the address the page was declared at, and
 * a Home button that compares with the declared address alone never greys.
 *
 * The guest tells this record when a load of the home starts (the mount, the
 * Home button), and the next main-frame navigation that commits is where that
 * load landed. A load that fails landed nowhere. Any later navigation is the
 * reader's own and changes nothing.
 */
export interface PageLanding {
  /** A load of the home starts. */
  home: () => void
  /** A main-frame navigation committed at this address. */
  navigated: (url: string) => void
  /** The main-frame load failed. */
  failed: () => void
  /** Where the last load of the home landed, '' when none has yet. */
  readonly at: string
}

export function pageLanding(): PageLanding {
  // A guest is mounted on its home: the first load is a load of the home.
  let homing = true
  let at = ''
  return {
    home: () => {
      homing = true
    },
    navigated: (url) => {
      if (!homing) return
      homing = false
      at = url
    },
    failed: () => {
      homing = false
    },
    get at() {
      return at
    }
  }
}
