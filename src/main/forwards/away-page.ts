/**
 * What a forwarded page shows while the server behind it cannot show it
 * (PRDCT-4473): one self-contained page, no script and nothing fetched, so
 * it renders whatever else is down. It reloads itself every three seconds
 * and the page comes back on its own once the server does; a refused token
 * is the exception, since no number of reloads will mend it.
 */

export type AwayReason = 'unreachable' | 'refused' | 'gone'

const TITLES: Record<AwayReason, string> = {
  unreachable: 'This page is on a server Clave cannot reach right now.',
  refused: "The server refused this Mac's saved token.",
  gone: 'The server stopped showing this page.'
}

const LINES: Record<AwayReason, string> = {
  unreachable: 'Clave is trying again.',
  refused: 'Enter the token again in Settings, under Servers.',
  gone: 'Clave is trying again.'
}

const escape = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&#39;')

export const awayPage = (reason: AwayReason): string =>
  page(TITLES[reason], LINES[reason], reason !== 'refused')

/** A server's page asked for a loopback port no page of that server names
 *  (PRDCT-4500). No reload: only the agent can make it a page. */
export const notAPageTitle = (label: string): string => `This address is not a page of ${label}.`
export const notAPageLine = (label: string): string =>
  `Only an address a tab or a group of ${label} has as its page shows here. Ask the agent to attach it, or to name the port in its page's ports.`
export const notAPage = (label: string): string =>
  page(notAPageTitle(label), notAPageLine(label), false)

/** The server answered, and has no way to carry a page of its own loopback
 *  (PRDCT-4500): a Clave older than this window's. No reload: an update is
 *  what changes it. */
export const notCarriedTitle = (label: string): string =>
  `${label} cannot show its own localhost here yet.`
export const notCarriedLine = (label: string): string =>
  `Its Clave is older than this window's. Update Clave on ${label}, then reload this page.`
export const notCarried = (label: string): string =>
  page(notCarriedTitle(label), notCarriedLine(label), false)

const page = (title: string, line: string, reload: boolean): string => {
  const refresh = reload ? '<meta http-equiv="refresh" content="3">' : ''
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
${refresh}
<title>${escape(title)}</title>
<style>
  :root { color-scheme: light dark; background: Canvas; color: CanvasText; }
  html, body { height: 100%; margin: 0; }
  body {
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 4px; padding: 24px; box-sizing: border-box; text-align: center;
    font: 13px/1.5 -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  }
  h1 { margin: 0; font-size: 15px; font-weight: 400; }
  p { margin: 0; opacity: 0.65; }
</style>
</head>
<body>
<h1>${escape(title)}</h1>
<p>${escape(line)}</p>
</body>
</html>
`
}
