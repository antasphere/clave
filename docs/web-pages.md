# Web pages: a real browser beside a tab, or on a group

In a tab running inside Clave, ask the agent:

> Show me the app here.

The agent calls `clave_set_session_view` with the address the app is served at. The page shows beside the tab's chat or terminal, where an [artefact](artefacts.md) shows, as a small browser: back, forward and reload in its bar, and Home, Open in browser and Copy address in its menu. It never covers the conversation. The bar's X hides the page without taking it off the tab; the page icon on the tab's row, or the chip in the tab's own header, brings it back. A tab that has both a page and artefacts lists them in the bar's title, and the latest one shown is the one the panel shows: an artefact the agent opens comes in front of the page, a page the agent attaches (again at the same address included) comes in front of the artefact, and a pick in the list is the person's. The window's Back and Forward put back the one of the two that showed, as they do for an artefact.

`clave_set_group_view` attaches a page to a group: a click on the group shows it in the main pane instead of the tiled sessions, under the same bar, and `clave_add_group_terminal` keeps the command that serves it one click away.

This works the same whether the tab runs on this Mac or on a [Clave server](server-install.md) the Mac is attached to, and the address may be the server's own: `http://localhost:3000` of an app a tab runs there shows in the window with no tunnel.

## A page or an artefact

- A **page** is something served at an http address: a dev server, a dashboard, a docs site. Clave shows it and does nothing else to it.
- An **artefact** is an HTML file or a folder the agent wrote: `clave_open_artefact`. Clave serves it itself, reloads it on every edit and keeps a version per turn ([artefacts.md](artefacts.md)).

On a server the page tools take an http(s) address only. A file on the server's disk is not a page a window can load; the tool says so and names `clave_open_artefact`.

## Where a link goes

The pane is a browser for the page it was given, and one rule decides each navigation (`src/shared/view-navigation.ts`, wired in `src/main/view-guests.ts`):

- **Stays in the pane:** the page's own site, and anything on the local machine (a sibling page on another port).
- **A redirect is followed in the pane**, wherever it leads, as a browser follows it. A sign-in that passes through another site and comes back therefore works, and its cookies land in the pane's own profile. So does a home that answers with a redirect: http to https, a short address to the real one.
- **The site a redirect led to is browsed like the home:** a link to one of its own pages stays in the pane, and so does a link back to the page's own site.
- **Opens the system browser:** a link to any other site than the one the pane is on, and anything a page opens in a new window. That is where the reader's bookmarks and sign-ins are. A redirect therefore takes the pane to one more site, never to the whole web.
- **Goes nowhere:** any address that is not http(s), a file of another folder, https on a server's loopback, and a new window asked for on the server's own address while the pane is on a page that is not the server's.

The pane's home is the address it was mounted on, noted when the guest attaches. It was once read from the guest's history, which a first load does not have: a page on another host whose first answer was a redirect went to the system browser and the pane waited for ever. When the home answers with a redirect, the address it lands on is home too: Home in the menu is greyed there, and loads the declared address again from anywhere else.

## A server's own address, from another machine

`localhost` in a window means the Mac. For a tab on a server, the app is on the server's `localhost`, which the Mac cannot reach by that name. Clave does not rename the page or rewrite what it sends. It gives the page a browser profile in which `localhost` IS the server's:

```
the pane's guest, in the browser profile of that server (one per server, kept on disk)
        │  every request to a loopback address goes to the profile's proxy
        ▼
a proxy on the Mac's own loopback, one per server                 (Electron main)
        │  <server>/forward/<lease>/…  behind the server's token
        ▼
the app, on the server's own loopback
```

So the address in the pane is the app's own, `http://localhost:3000/`, and the app receives the request its own browser would send. That is what makes a real app work and not only a static page:

- **Its address.** The app sees its own `Host` and `Origin`. A POST it checks by origin passes, a redirect to its own address stays in the pane, and so does a link written with the full address.
- **Its cookies.** A sign-in cookie is kept, `Secure` and `__Host-` cookies included (a browser treats `localhost` as a secure address), and sent back on the next request. They live in the server's profile, so they survive a reload and a restart of Clave, as does the page's local storage: the address never changes.
- **Its streams.** A WebSocket (hot reload) and a server-sent event stream pass in both directions, frame by frame.
- **Its policy.** A page that forbids framing and carries a strict content policy renders: the pane is a top-level browser view, not a frame, and no address in the policy had to change.
- **Its other ports.** An app whose page calls an API on another port of the same machine has that port carried too, once the page names it (below).

Its limits, each said in the pane or by the tool:

- `https` on a server's loopback is not carried. The road relays requests; it is not an encrypted tunnel to the app's own certificate. Serve the app over http, which a browser already treats as secure on `localhost`.
- "Open in browser" is not offered for a server's own address: the Mac's browser would open the Mac's `localhost`.
- A page on any other address (a public site, a name on the network) is loaded by the Mac itself, in the profile every other view uses, exactly as before. From a server's page, a plain `http` resource of another machine is fetched by the Mac too, never by the server; a plain `ws://` socket to another machine is refused (`wss://` is untouched).
- Both ends carry it: a window on this version attached to a server on an older one says, in the pane, that the server cannot show its own localhost yet and must be updated. It never shows such a page as "down", and starts nothing.

The pane's permissions are a local page's: the server's own localhost page may ask for the microphone, as a page this Mac serves may, since it is the same kind of page (one an agent attached, on the person's own machine).

One rule decides which road a page takes, and it does not depend on where the server is: **a loopback page of a connected server's tab is fetched by that server**, whether the server runs on another machine or on the same Mac as the window. A tab of the server inside the app loads its page directly, since that server is the app.

## Who may reach what

The proxy is a way from a window into the local services of a server, and the page it carries was started by an agent. Four rules bound it; each has a test that fails when its guard is removed (unit tests for the rules a function decides, the end-to-end spec for the two that only a real browser shows: the gate wired on the profile, and the profile's proxy rule).

| Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Where                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Only a pane whose page is a loopback http address of a connected server uses that server's profile. Any other page stays in the ordinary profile, where `localhost` is the Mac's and no proxy exists.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `SessionViewPanel.tsx`, `GroupViewPanel.tsx`, `fleet-identity.ts`                           |
| In a server's profile, a request to a loopback address is let through only from the top page or from a frame that is itself a loopback page. What a frame of another site, a sandboxed frame or a `data:` page inside the pane asks of the server's loopback (a fetch, an image, a script, a socket, a frame of its own) is stopped before it leaves the window, and the proxy refuses a request whose `Origin` is not a loopback one. One opaque origin passes: the `null` a browser sends on the same-origin form of a page that says `Referrer-Policy: no-referrer` (a sign-in form, often), and only with the browser's own `sec-fetch-site: same-origin`, a header a page's script cannot set and that a sandboxed or foreign frame never gets. | `src/shared/server-page-gate.ts`, `src/main/forwards/server-profiles.ts`, `server-pages.ts` |
| The server leases only the loopback ports its own records name as pages: a tab's page, a group's view, a group terminal's declared address, and the extra `ports` such a page names. Any other port is refused by the server, whoever asks: a database console or another session's dev server is not reachable because a page linked to it.                                                                                                                                                                                                                                                                                                                                                                                                         | `packages/server/src/forward/allowed-ports.ts`, `loopback-holds.ts`                         |
| The proxy answers Clave's windows alone. It listens on the Mac's loopback, and a request is relayed only when it carries a secret that main adds to the requests of that profile; another process of the Mac, or a page in a browser, gets a 403. The secret is added to plain http only, which in that profile always goes to the proxy, so it never leaves the machine.                                                                                                                                                                                                                                                                                                                                                                            | `server-pages.ts`, `server-profiles.ts`                                                     |

Three things this does not stop, on purpose, and what bounds them:

- A frame of another site inside the server's page can send ITSELF to a server address, as it can to `localhost` in any browser. It reaches only a port the server already shows as a page, and cannot read the answer.
- A site the server's page redirects to (a sign-in elsewhere) is shown in the pane, as the top page, in the server's profile. Its scripts are another site's: what they ask of the server's loopback is stopped by the second rule. Like the frame above, it can send the pane itself to a server address, as any site can send a browser to `localhost`; it reaches only a port the server already shows as a page.
- A request with no frame to be judged by is judged by the referrer it sends, and one that sends none is let through. That is a service worker or a shared worker, a worker that asks for `no-referrer` itself, and a frame that went away before its request was read. It is let through because the server's own app may say `Referrer-Policy: no-referrer` (a common hardening default) and its worker would otherwise be cut off with nothing on screen to say why. What such a request of another site gains is a read it cannot see the answer of, on a port the server already shows; a write carries its `Origin`, which the proxy refuses.

And what the artefact's road already held still holds: the server's route sits inside its token check; a lease is 128 random bits and names a port of the server's own loopback, never a host; the path is passed on untouched; the page never sees the server's token. A lease is held for ninety seconds and renewed while the page is used, so a Mac that disappears leaves nothing open, and taking a page off a tab closes its port within thirty seconds (the server's next sweep, or the next request for a lease, whichever comes first). A stream or a socket already open on it is not cut: it ends when the page that opened it goes.

The server's hop marks every answer it relays for a page (`x-clave-forward-page`), which is how the Mac's hop tells an app's own `401` (a sign-in wall, an API saying "not signed in": the page's to read) from the server's refusal of the Mac's saved token (the pane's to explain).

Cookies are the one thing this road carries that the artefact's does not. They are safe to carry here because the profile is the server's alone: a cookie an app set on the server's `localhost` is never sent to a page of the Mac's own `localhost`, or to another server's.

### A second port

A page's scripts often call an API on another port. Name it when the page is attached:

```
clave_set_session_view({ sessionId: "mine", url: "http://localhost:5173", ports: [3001] })
```

The page's own port never needs naming. A port named this way is carried for as long as the page is attached. A link from one attached page to another (a wave's page linking its lanes' pages, each on its own port) needs nothing: each is a page of its own tab.

## Checks

```sh
npx vitest run packages/server/src/forward src/main/forwards src/shared/server-page-gate.test.ts src/main/mcp/view-tools.test.ts
node tests/e2e/run.mjs fleet-web-page
```

`src/main/forwards/server-page-chain.test.ts` puts every real hop in a row under plain Node (the proxy, the typed client's hold, the embedded server's route in page mode, the holds) in front of the fixture app, and plays the browser's part by hand.

The end-to-end spec runs a daemon and a hidden app, has a tab of the daemon attach the fixture app of `tests/e2e/fixtures/page-app.mjs` through the server's own agent tools, and plays the sign-in, the checked POST, the socket, the stream, the second port and each refusal in the pane.
