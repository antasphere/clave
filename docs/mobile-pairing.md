# Pairing a phone with a Clave server

A Clave server admits a phone as its owner's and nobody else's (the spec
"Clave on the phone" on clave-os, decision 3; issue #281). The server already
knows its owner: the Antasphere account signed in on it (`docs/antasphere-account.md`).
A phone signed in with the same account proves it is that person's once, asks
to pair, waits for the owner's word on the Mac, and from then on holds a
credential of the server's own, the device session, kept to what a phone does.

Code: the wire contract in `packages/contract/src/devices.ts`; the domain in
`packages/server/src/devices/` (the port, the identity token, the store, the
pairings, the scope, the service, the handlers, the events, lane B's seam
`push-targets.ts`); the token check in `packages/server/src/auth.ts` and the
push handshake in `packages/server/src/push/`; the typed client in
`packages/client/src/devices.ts`; the entries' wiring in
`src/main/server/devices-port.ts` (both entries) and `devices-shell.ts` (the
Mac); the owner's word in `scripts/phone-pairing.mjs`. The desktop has no
pairing page on this branch: Settings → Mobile
(`src/renderer/src/components/settings/MobileSettings.tsx`) holds the relay
address alone ([mobile-relay.md](mobile-relay.md)).

## The flow

1. **The phone signs in at the hub** as a native client of its own (its own
   dynamic registration, so its own client id) and holds an ID token: RS256,
   `aud` the phone's client id, `sub` the person.
2. **The phone asks**: `POST /devices/pair` with the ID token, the client id
   it registered, and how it names itself (`{name, platform: 'ios'|'android',
   appVersion}`). No bearer: the proof is in the body. The server checks the
   owner is signed in (before it fetches anything), then the token: a compact
   JWS signed RS256 or ES256 with a key the hub publishes (read through
   `/.well-known/openid-configuration` and the `jwks_uri` on the issuer's
   origin, cached a day, read again at most once a minute on an unknown
   `kid`), `iss` the configured issuer (`CLAVE_ANTASPHERE_ISSUER`, the hub by
   default, the same rule as the account manager), `exp` and `nbf` with 60 s
   of skew, `aud` the client id sent (a string or a list holding it), `azp`
   that client id when present, and `sub` the owner's subject. A refusal
   names the check (`DevicePairingRefused`, 422) and never the token; a
   server with no login answers `CapabilityUnavailable`. The answer is
   `{pairingId, expiresAt}`: a pairing that waits ten minutes. Nothing on
   this branch shows a Mac notification for it.
3. **The owner decides** on the Mac with `node scripts/phone-pairing.mjs`:
   `--list` shows the phones asking and the phones paired, `--approve
   <pairing-id>` (with `--expect-name <name>` to hold it to the phone's name)
   or `--refuse <pairing-id>` answers one. The script reads the server's own
   token from the local `clave-server.json` and sends it to the loopback
   address alone. Nothing is issued before the approval.
4. **The phone reads the answer**: `GET /devices/pair?id=` answers `{status}`
   (`pending`, `approved`, `refused`, `expired`); on `approved` the answer
   carries `deviceSession: {token, deviceId, serverId, serverName}` exactly
   once, consumed by that read. The token is 32 random bytes in hex; the
   server keeps its SHA-256 and nothing else. An unknown or forgotten pairing
   reads `expired`; a settled one stays readable until its ten minutes end.
5. **From then on** the phone presents the token as a bearer on the API and
   in the push channel's `hello` frame (its `token` field; the server tells
   the two credentials apart by hash). Every call records the phone's
   last-seen time, at most once a minute.
6. **Revoked** with the same script (`--revoke <device-id>`), or by
   `POST /devices/revoke`: the next call is refused (401), its sockets are
   closed with code 4011, the record is gone.

Pending pairings live in memory: a server restart drops them and the phone
asks again. At most 32 wait at once; the next is told to try later (`busy`).

A phone is bound to the account that approved it (PRDCT-4448). While another
account, or none, is signed in on the server, its calls answer 403 with a
sentence that says so and its sockets close with code 1013; the same account
signing back in lets it in again with no new pairing. A record bound to no
account (one paired before the binding) admits nobody, and the phone pairs
again.

## The routes

| Call | Who | Answer |
| --- | --- | --- |
| `POST /devices/pair` | anybody (16 KiB at most) | `{pairingId, expiresAt}`, or 422 `DevicePairingRefused {check}` / `CapabilityUnavailable` |
| `GET /devices/pair?id=` | anybody | `{status, deviceSession?}` |
| `GET /devices` | the owner | `{revision, devices[], pending[]}` |
| `POST /devices/approve {pairingId}` | the owner | the device; 422 `DevicePairingNotFound` |
| `POST /devices/refuse {pairingId}` | the owner | 204; 422 `DevicePairingNotFound` |
| `POST /devices/revoke {deviceId}` | the owner | 204; 422 `DeviceNotFound` |
| `GET /devices/me` | a phone | its record; 422 `DeviceSessionRequired` for the owner's token |
| `POST /devices/me/push-token {token, platform}` | a phone | 204 |
| `POST /devices/me/push-token/clear` | a phone | 204 |
| `GET /devices/relay` | the owner | `{url}` (empty when none) |
| `POST /devices/relay {url}` | the owner | `{url}` normalized; 422 `RelayAddressInvalid` |

The event `devices.changed {revision}` goes to every attached client on every
change (a phone asking, approved, refused, revoked, seen, its push token set
or cleared, the relay address); a client re-lists. A phone asking is also
`devices.pairing_requested {pairingId, name, platform}`, published to every
attached client; nothing in the Mac app acts on it on this branch, and a
phone's socket never hears it.

## The scope

A device session is an **allowlist** (`packages/server/src/devices/scope.ts`):
`GET` on `/sessions`, `/sessions/by-id`, `/sessions/models`, `/sessions/commands`,
`/sessions/capabilities`, `/sessions/history`, `/sessions/timeline`,
`/sessions/writes`, `/requests/pending`, `/launch-profiles`, `/workspaces`,
`/devices/me`, the reads of [mobile-server-reads.md](mobile-server-reads.md)
(`/sidebar/overview`, `/accounts/claude`, `/accounts/codex`,
`/usage/claude/snapshot`, `/usage/codex/snapshot`, `/server/info`) and anything
under `/files/`;
`POST` on `/sessions/start`, `/sessions/stop`, `/sessions/write`,
`/sessions/resize`, `/sessions/view`, `/sessions/restart`, `/requests/resolve`,
`/devices/me/push-token`, `/devices/me/push-token/clear` and exactly
`/files/attachments/prepare`. Attachment preparation uses the existing file
service, its 7 MiB request bound and 5 MiB transfer schema. It does not grant
`/files/write`, `/files/upload`, `/files/create` or `/files/mkdir`. Every other route,
the test fixture route `/e2e/evaluate`, the logins and the Antasphere account,
the clients (and the saved server connections behind them), the plugins, the
sidebar's layouts and every edit of them, the git panel, the server's other
routes, the owner-only device routes and every write to the settings included,
answers 403 `{error: "Forbidden", message: "A phone may not do this."}`. The
owner's token keeps everything it had.
`packages/mobile-native/fixtures/routes.json` carries the same two lists for
the native apps (`scope`), exported from `scope.ts` and held in step by the
vectors test.

On the push channel a phone's socket is admitted with no `Origin` or a
loopback `Origin` (the native phones send none). Any other `Origin` keeps its
403. A phone's socket hears the `session.*` events, `requests.changed`,
`devices.changed`, `workspaces.state_changed`, the `usage.*` reads and
`sidebar.overview_changed`, and none of the desktop's view request frames.

## The store

`devices.json` under the server's settings storage (the app's user data in
process, `--data-dir` for the standalone server), mode 0600, replaced whole:

```json
{ "v": 1, "devices": [ { "id": "dev-…", "name": "…", "platform": "ios", "appVersion": "…",
  "createdAt": 0, "lastSeenAt": null, "tokenHash": "<sha256 hex>",
  "owner": "<the approving account's subject>", "push": null } ] }
```

A document that cannot be read admits no phone and is never written over.
The push token, set by the phone through its session, is what lane B's
`PushTargets` port lists (`devicesPushTargets(store)`: `list()` every device
with a token, `forget(deviceId, token)` clears it when it is still that one).
This branch has no notifier reading that port: the tokens are only kept with
the records ([mobile-push.md](mobile-push.md)).

## Settings → Mobile

On this branch the page holds the relay address alone, bound to the preference
`mobileRelayUrl` (`preferences.json`, an https origin, plain http only to a
loopback address, or empty; the relay client reads it, the server validates
it), and the relay client's state. It lists no phone and answers no pairing:
the owner does that with `scripts/phone-pairing.mjs`. The bridge offers
`mobileRelayRead`, `mobileRelaySet` and `mobileRelayStatus`, routed to the
server alone. [mobile-relay.md](mobile-relay.md) describes the page.

## Pairing in development

1. Start the built app with `--user-data-dir=<isolated-dir>`, sign in with your Antasphere account under
   Settings → Accounts. Against a local test issuer, start the fixture
   provider (`tests/e2e/fixtures/oidc-provider.mjs`) and name it to the app
   and to the server through `CLAVE_ANTASPHERE_ISSUER=http://127.0.0.1:<port>`.
2. Obtain an ID token for the phone's own client: register a native client at
   the issuer (`POST <issuer>/api/v1/auth/oauth2/register` at the hub, `/register`
   on the fixture), run the code flow with PKCE under a custom-scheme redirect,
   exchange the code. `packages/server/src/devices/devices.test.ts` does it in
   a dozen lines against the fixture (`mintIdToken`).
3. `POST <server>/devices/pair` with `{idToken, clientId, device}`; the server's
   address is in `clave-server.json` under the user data (in process) or on
   the standalone's stdout.
4. Approve the phone with `node scripts/phone-pairing.mjs --approve <pairingId>`
   (`--discovery <path>` names the `clave-server.json` of an isolated user data
   directory), then `GET /devices/pair?id=<pairingId>` once: the device session
   is in the answer and nowhere else.
5. Call the API with `Authorization: Bearer <token>`, or open `ws://<server>/push`
   and send `{"_tag":"hello","token":"<token>"}`.

## Verification

- `npx vitest run packages/server/src/push/device-replay.test.ts` checks that
  reconnecting phones never receive pending desktop view requests or private
  events, while desktop clients still receive them, and that a phone whose
  account left between its check and its welcome is closed.
- `npx vitest run packages/server/src/devices`: the identity token against
  the local provider (valid; another subject; another issuer; another
  audience; expired; tampered signature and body; no owner login; ES256; an
  unknown `kid` read again once; the day's cache), the store's persistence
  and its hashing, the pairing desk against a clock, and the whole domain
  through a running server (the lifecycle, every refused route, the push
  handshake's origins, the revocation closing the socket, the push token on
  lane B's seam, the relay address, the binding to the approving account).
- `npx vitest run packages/server/src/native-phone.test.ts`: the pairing
  routes without a bearer, at the paths and in the shapes the phones decode.
- `npx vitest run scripts/phone-pairing.test.mjs`: the owner's script and its
  checks.
