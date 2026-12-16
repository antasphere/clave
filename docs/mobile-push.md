# Push notifications to the phone

The server's notify domain (the APNs and FCM dispatcher, the `/notify/*` routes, `--push-fake`)
is not on this branch: pull request #388 left it out. A server built from this tree sends no
notification. This page describes the contract the phones are built for, and the part of the
server they rely on that is here: the push token a phone registers, and the write ledger that
keeps a message from being sent twice.

The design is the mobile wave's lane B (decisions 9 and 10 of the spec
`knowledge/specs/2026-10-29-mobile-app.md` on clave-os, issue #282): a server tells a paired
phone when an agent needs the person, through APNs for an iPhone and FCM for an Android phone,
with credentials of the team's and through no third-party service.

Code: the contract `packages/contract/src/notify.ts` (the categories, the payload, and the two
owner's routes, which no server here serves), the phone's push token on its device record
(`packages/server/src/devices/`, the seam `push-targets.ts`), and the write ledger
`packages/server/src/sessions/writes.ts`. The phones' decoders are held to the contract by the
vectors in `packages/mobile-native/fixtures/notify.json`.

A paired phone hands its push token to the server with
`POST /devices/me/push-token {token, platform}` and takes it back with
`POST /devices/me/push-token/clear`, both through its device session
([mobile-pairing.md](mobile-pairing.md)). The server keeps the token on the phone's record in
`devices.json` and lists it through the `PushTargets` seam; on this branch nothing reads that
seam, so the token is kept and never used.

## What is sent, and when

The contract names one category per kind of event; a server with the notify domain sends one
notification per event to every push target it holds:

| Category        | When                                                                                                                                                                                                                        | Text                                                                 | Actions                                                                              |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `question`      | a new pending request of kind clarification (the standalone server), or a `permission_request` frame carrying questions (the in-process server)                                                                             | the first question, and how many more (`Which branch? (and 1 more)`) | `reply`, `open` on one free-text question; `open` otherwise                          |
| `permission`    | a new pending request of kind permission, or a `permission_request` frame                                                                                                                                                   | the request's description (the tool's name when it has none)         | `allow`, `deny`, `open` when the options carry an allow and a deny; `open` otherwise |
| `secret`        | a new pending request of kind secret                                                                                                                                                                                        | the request's description: what is asked, never a value              | `open`                                                                               |
| `finished`      | a session's state reaching `done` (the server's own `session.state_changed` event)                                                                                                                                          | `<title> finished`                                                   | `open`                                                                               |
| `failed`        | a fatal `error` frame, or the session's process ending with a code other than 0 that no stop or restart asked for; once per session, until it works again                                                                   | `<title> failed` (never the error's message)                         | `open`                                                                               |
| `account_limit` | a `usage.claude_read` or `usage.codex_read` whose tightest window (the most severe, then the most used: the account pool's rule) has 5 percent or less left, or is called critical; once per account, window and reset time | `<label>: <window> has <n>% left`                                    | `open`                                                                               |
| `test`          | the owner's test send (`POST /notify/test`, not on this branch) only                                                                                                                                                        | `Test notification from <machine> to <device>`                       | `open`                                                                               |

Both apps declare the categories to the platform under `clave.<category>`, with `allow` and
`deny` buttons on `clave.permission`, a `reply` text field on `clave.question`, and a plain tap
as the open everywhere (`apps/mobile-ios/ClaveCore/Sources/ClaveCore/Notifications/Categories.swift`,
`apps/mobile-android/core/notifications/src/main/kotlin/com/clave/core/notifications/Categories.kt`).
Allow and reply need the phone unlocked; deny does not.

## The payload

```json
{
  "category": "question",
  "serverId": "6f1c…",
  "serverName": "Valentins-MacBook-Pro",
  "sessionId": "clave-…",
  "sessionTitle": "Fix the build",
  "workspaceName": "clave-app",
  "requestId": "3a9e…",
  "text": "Which branch do we ship from?",
  "actions": ["reply", "open"]
}
```

- `serverName` is the machine's hostname, `.local` dropped. `serverId` is the server's own
  id, the one its push channel's welcome names.
- `sessionId` and `sessionTitle` are empty strings on an `account_limit` and a `test`, which
  are about no conversation. `workspaceName` is the registered workspace the session's
  folder belongs to, else the folder's name; absent when the folder is unknown.
- `requestId` is the id the phone resolves the request with on that server: the pending
  request's id (`POST /requests/resolve`) on a server with a requests service, the frame's
  id (`POST /sessions/write`, a `permission_response`) on the in-process server.
- The keys are closed (`NOTIFICATION_PAYLOAD_KEYS`): a transport serialises exactly these.
  No token, no path to a credential, no answer of a question, no environment variable's
  value, no secret's value, no error message, ever.

The action category reaches each platform where its app reads it: iOS as `aps.category`,
Android as `categoryId` in FCM's `data` map, beside every payload field as a string (the
closed keys of `NOTIFICATION_DATA_KEYS`).

## Nothing is sent twice

The seam `seam-write-status.md` of 29 October 2026, shared with the phone (lanes C and D),
is the definition; this is the server's side of it.

A `user_message` written to `POST /sessions/write` may carry `clientMessageId`, 8 to 64
characters of letters, digits, dot, underscore, colon and dash, minted by the client. The
server keeps a **ledger per session**, persisted under `write-ledger/` in its data
directory and complete for the session's life: every id ever received is kept with its
status, nothing is evicted. Two phases are written before the provider is touched:
`received` when the write arrives, before the session is even checked, then `dispatched`
immediately before the message is handed to the provider; then `accepted` with when the
provider took it, or `rejected` with a short reason (never the message's text). A phase
that cannot be persisted refuses the write, so an entry exists only once it is on disk.

The write answers `{ "status": "accepted", "at": <when> }`. A second write with an
accepted id answers the first result and writes nothing; with a pending id (received or
dispatched) it answers `{ "status": "pending" }` and writes nothing; with a rejected id it
is refused (`SessionWriteRefused`) with the recorded reason, so a resend takes a new id;
with an unknown id it is refused as `SessionWriteUnknown` and writes nothing, so a resend
is always a new id and always the person's. An id the ledger does not hold is a first write only when the ledger is complete and the acknowledged write history does not contain it. Otherwise it is refused as unknown.

`GET /sessions/writes?id=<session>&clientMessageId=<id>` answers `{ status, at?, reason? }`,
from the ledger alone, whether or not the session still runs:

| Status     | Meaning                                                                                                                                                 | The phone (the seam's table)                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `accepted` | the provider took it (the ledger holds it, or the server's own history of writes carries the id); `at` is when                                          | clears the draft                                           |
| `pending`  | received, not settled yet                                                                                                                               | asks again with backoff, at most 60 s                      |
| `rejected` | the provider refused it, or the server restarted before the dispatch (`server restarted before dispatch`)                                               | keeps the draft, shows the reason; a resend mints a new id |
| `absent`   | the ledger is intact and complete and never saw the id: the write never arrived. Never decided from a history page, a retention limit or a partial read | completes the same send with the same id, once             |
| `unknown`  | the ledger is missing, unreadable or incomplete, or the server stopped between the dispatch and the provider's answer                                   | sends nothing by itself; the person decides, with a new id |

**The server's own history of writes** is the second file (`<session>.history.json`, beside the
ledger): every `user_message` carrying an id is recorded as it passes on the session's
stream, from where the sessions live and independently of the write's handler, on the
in-process server and the standalone server alike. It is the durable evidence that
settles a `dispatched` entry as `accepted` after a restart. Recovery at boot preserves
uncertainty: an entry left at `dispatched` becomes `unknown` unless that history carries
the id; an entry left at `received` was provably never handed to the provider and becomes
`rejected`; nothing is resent by the server, ever. A crash between the dispatch and the
provider's acknowledgement is therefore an `unknown`, by design. A ledger file that cannot
be read is put aside and started again marked incomplete: an id it does not hold then reads
`unknown`, never `absent`.

The first upgrade initializes the host's existing saved and live session identities before
opening the API, only when neither the ledger directory nor `write-ledger-activation.json`
exists. The activation record lives outside the ledger directory and is written first.
A later missing or corrupt ledger, a missing whole directory, or a partially completed
activation stays unknown and is never migrated again. An unknown arbitrary session is not
initialized by this migration. This keeps an existing desktop conversation usable on its
first phone connection without treating lost delivery records as a fresh conversation.

After activation, only a lifecycle creating a new session identity initializes an empty complete ledger.
Restoring an identity never does. A missing ledger is unknown even if a surviving history
contains other ids. If the whole ledger is incomplete, unknown ids are refused, including
new ids: restore the ledger or start a new session before sending more identified messages.
A history-proven accepted id still returns its original result without dispatch.

Identified Codex writes wait for the turn/start or turn/steer acknowledgement before emitting
the user-message evidence. Identified Claude writes wait for the stdin write callback.
A lost transport acknowledgement stays unknown and never authorizes a retry of that id.
Messages without a client id retain their existing behavior.

The reproducible `mobile-notify/write-once` fixture dispatches the same identified message
twice through `WriteSession`, then checks one provider-port write and persisted status over HTTP.
Run `CLAVE_E2E_NS=mobile-b npx vitest run packages/server/src/sessions/writes.fixtures.test.ts`.
It retains a receipt under `/tmp/mobile-b/write-fixture-*/receipt.json`; this isolated fixture
uses a recording session port, no real provider. Remove only that run directory to clean up.

The status query and repeated-write admission share one acceptance rule. A recorded first
accepted result keeps its original timestamp. Otherwise durable acknowledged history settles
received, rejected or unknown records as accepted, including a crash after the history write
but before the primary ledger update. Replayed evidence never replaces the first result.

A message with no id is written every time, as before, and answers `accepted`.

## Verification

- `npx vitest run packages/server/src/sessions/writes.test.ts src/main/server/session-events.test.ts packages/contract/src/sessions.test.ts`:
  the write ledger (the two phases, the five statuses, the second write on every state, the
  recovery rules on what a previous process left, the file storage surviving a restart), the
  status query, and the main-process observation of identified messages.
- `npx vitest run packages/server/src/devices/devices.test.ts -t "push token"`: the push token
  a phone sets and clears, as the `PushTargets` seam lists it.
- `npx vitest run packages/mobile-native/vectors.test.ts`: the notify vectors the phones decode,
  exported again from the contract.
- Nothing in any test reaches Apple or Google.

## Not in this change

The notify domain itself: the dispatcher, the APNs and FCM transports, their credentials under
the server's data directory, the recording fake and `--push-fake`, the owner's
`GET /notify/status` and `POST /notify/test`, and the main-process seam that feeds the
dispatcher. A delivery by APNs or FCM to a real phone is NOT RUN.
