# The `clave` command

`clave` sets a Clave server's workspaces, Claude accounts and add-ons from a shell: a provisioning script, an agent, or a person on a machine with no window to click in. It talks to the server over the same HTTP API the app's settings use, with the bearer token the server keeps in its data folder, so it works on a Mac running the app and on a server running the daemon alike. On the other side, `clave server` saves a remote server in the Clave app of the computer you run it on, as Settings → Servers does ([below](#saving-a-remote-server-in-the-app)).

```sh
clave workspace add <dir> [--key <key>] [--name <name>] [--profile <file>] [--account <label>]
clave workspace list
clave account add <label>          # the token on stdin; the same label replaces its token
clave account list                 # never a token
clave account rm <label>
clave status                       # which server answers, its version
clave addon add <file>             # read on this machine; adding it trusts it; the same id replaces it
clave addon list
clave addon rm <id>
clave server add <name> --url <address>   # the token on stdin; the same name replaces its address and token
clave server list                  # the servers saved in the app, and those queued for it; never a token
clave server rm <name>
```

Every command takes `--json` (one JSON object on stdout, below) and `--data-dir <dir>` (the server's data folder, below; for `clave server`, the app's). `clave --help` prints the list.

## Where it lives

- **On a Mac**, the app writes `~/.local/bin/clave` at each start (a packaged app only, never a development build). The file is a short shell launcher that runs the script bundled in the app on the app's own runtime, so the Mac needs no Node of its own; it follows the app when the app moves or updates. When `~/.local/bin` is not on your PATH, add it (`export PATH="$HOME/.local/bin:$PATH"` in `~/.zprofile`), or run the bundled script by its absolute path:

  ```sh
  ELECTRON_RUN_AS_NODE=1 /Applications/Clave.app/Contents/MacOS/Clave /Applications/Clave.app/Contents/Resources/cli/clave.mjs status
  ```

- **On a server**, `scripts/install-server.sh` writes `~/.local/bin/clave` after each install or update that leaves the service running. That launcher runs `scripts/clave.mjs` of the running release (`~/.local/lib/clave-server/current`) on the Node the service runs on, with `CLAVE_DATA_DIR` set to the install's data folder, so it reaches that server without searching. The script warns when `~/.local/bin` is not on the PATH.
- **On a server started by hand**, `install-server.sh --no-service` writes the same launcher, aimed at the release it built and at its data folder, and names it after the command that starts the server (`The clave command: /home/me/.local/bin/clave`). A server built some other way, such as a container image that builds the server, writes its own: the same five lines, aimed at its build and its data folder ([server-install.md](server-install.md#in-a-container)):

  ```sh
  #!/bin/sh
  # clave-launcher: written by the image; it runs the Clave server's clave command.
  [ -n "${CLAVE_DATA_DIR:-}" ] || CLAVE_DATA_DIR="$HOME/.local/share/clave-server"
  export CLAVE_DATA_DIR
  exec node /opt/clave-server/scripts/clave.mjs "$@"
  ```

A launcher carries a marker line beginning `# clave-launcher:`. A file at `~/.local/bin/clave` without one is yours and is never written over; remove it (or put your own first on the PATH) to have Clave's. The app rewrites only its own launcher, so on a Mac where `install-server.sh` installed a daemon, the install's launcher stays, aimed at that daemon. An install under another `--name` writes a launcher only where there is none, and the default install replaces any launcher of Clave's.

## Which server

With `--data-dir <dir>`, the command reads `<dir>/clave-server.json` and uses the server it names, without searching. `CLAVE_DATA_DIR` in the environment does the same (the server install's launcher sets it); `--data-dir` wins over it.

Without either, it looks in two data folders:

- the daemon's default, `~/.local/share/clave-server` (`install-server.sh`'s default);
- the app's own, `~/Library/Application Support/Clave` on a Mac, `$XDG_CONFIG_HOME/Clave` (or `~/.config/Clave`) elsewhere. A file there that says its server did not start (`"ok": false`) does not count.

A folder counts only when its `clave-server.json` names an address and a token and the server there answers `GET /server/info` within two seconds. One answers: the command uses it and says so on stderr, `Using the Clave server of the daemon (<dataDir>).` or `Using the Clave server of the Clave app (<dataDir>).` Both answer: it refuses, asking for `--data-dir`, unless both name the same address and token (an app attached to the local daemon), which is one server, taken as the daemon's. None answers: it refuses.

## The commands

**`workspace add <dir>`** registers a folder as a workspace of the server. `<dir>` and `--profile <file>` are resolved from the folder you run the command in, and sent as absolute paths. `--key` is a stable name a script finds the workspace by (letters, digits, `.`, `_`, `-`, up to 128, starting with a letter or a digit), unique on the server; without it, the server reads the profile `.clave` file's top-level `key`. The server decides: it checks the folder, refuses one inside or around a registered workspace, a key already on another folder, and a key that differs from the one the folder or its profile carries. The same folder again is answered as it stands (`created: false`), so running the command twice is safe. A server from before this command is refused with ``This Clave server is too old for `clave workspace add`: update it.``

`--account <label>` names the Claude account the workspace's sessions run on when none is picked ([Workspaces](workspaces.md#the-workspaces-claude-account)): the label of exactly one Claude account of that server, matched exactly, never `Default`. On a new folder it is stored; on a folder already registered a different label replaces the one stored (`accountChanged: true`), and the same label again changes nothing. A label naming no account or several is refused in the server's sentence. The account is strict: a session or routine started there with nothing picked runs on it even at its limit, never on another account, and a label that later stops resolving (the account renamed or removed) refuses the start in one sentence naming the workspace and the label, so one project's work never runs on another project's sign-in. A server that adds the folder but does not keep the account (released before it) is refused with ``This Clave server is too old for `clave workspace add --account`: update it.``; the folder is then registered without an account.

```sh
claude setup-token | clave account add "Build login"
clave workspace add ~/work/acme --key acme --account "Build login"
```

**`workspace list`** lists the server's workspaces: id, key, name, folder and Claude account, `-` where there is none.

**`account add <label>`** reads a Claude setup token (`claude setup-token`) from stdin, never from an argument, and stores it on the account with that label: added when there is none (`created: true`), its token replaced when there is one (`created: false`). A token the server refuses leaves nothing behind: an account just added is removed again, an existing one keeps the token it had. Two accounts with the same label are refused as ambiguous (rename one in Clave), and so is the label `Default`, the machine's own login, which is not an account a script manages. The token stored, the server reads the account's limits with it once; that read failing is reported (`firstRead`) but is not a refusal.

```sh
claude setup-token | clave account add "Studio login"
clave account add "Studio login" < token.txt
```

**`account list`** lists the Claude accounts, without the machine's own login and never with a token. **`account rm <label>`** removes the account with that label; an absent label is a refusal.

**`status`** says which server answers and its version.

## Add-ons

An add-on is one JSON file that brings pages, routines and prompt words to every project of the server it matches ([add-ons](addons.md)). **Adding one is the act of trusting it**: its page builds and its routines then run on that server, for every project it matches, without the review a `.clave` file goes through. Add only a file you have read, or one from someone you trust.

**`addon add <file>`** reads the file on the machine you run the command on (resolved from your folder) and sends its text and its absolute path to the server, which checks it and keeps it. The same id again replaces the add-on and says what it replaced. A file the server refuses is refused in its sentence, which names the field (`match.key: …`). **`addon list`** lists the add-ons, one line each. **`addon rm <id>`** removes one (`addon remove` is the same verb); an id that is not added is a refusal. A server from before add-ons is refused with ``This Clave server is too old for `clave addon add`: update it.`` (`list`, `rm` alike).

```sh
$ clave addon add ./tasks.json
added tasks 1.0.0 0123456789ab
$ clave addon add ./tasks.json
replaced tasks 1.1.0 4f2a9c01d7e3 (was 1.0.0 0123456789ab)
$ clave addon list
tasks 1.1.0 4f2a9c01d7e3 2 pages · 1 routines
$ clave addon rm tasks
removed tasks
```

The hash is the first 12 characters of the sha256 of the text added.

## Saving a remote server in the app

`clave server add` does from a shell what Settings → Servers does by hand: it saves a Clave server running elsewhere (a rented machine, a container) in the Clave app of this computer, which then connects to it. It is a building block for scripts, so it assumes nothing about where the address and the token come from:

- a provisioning script that fetches a project machine's address and token, then pipes the token in;
- a private network where only the machine's address changes: the same command with the new address and the same token replaces the saved address.

```sh
printf %s "$TOKEN" | clave server add "Build box" --url http://203.0.113.10:43127 --json
clave server list
clave server rm "Build box"
```

**On a Mac or Linux.** On Windows the three commands refuse (`clave server is not served on Windows yet: add the server in the Clave app, Settings → Servers.`, exit 1): add the server by hand there. On Linux, a script reaching the computer over SSH should pass `--data-dir` explicitly: its shell may see another `XDG_CONFIG_HOME` than the desktop session, a snap install keeps its data under `~/snap/`, and a shell that is not a login shell may not have `~/.local/bin` (where `clave` is installed) on its `PATH`. A computer running only the Clave server, without the app, has no app to save into: these commands refuse there.

**Which app.** `--data-dir <dir>` names the app's data folder; without it, the app's default one: `~/Library/Application Support/Clave` on a Mac, `$XDG_CONFIG_HOME/Clave` (or `~/.config/Clave`) elsewhere. The stable app and a beta share that folder, so there is one. `CLAVE_DATA_DIR` is ignored here: on a server install it names the daemon's folder, not an app's. A folder that does not exist is refused (`No Clave app data at <dir>: open the Clave app once on this computer, or name its data folder with --data-dir.`), and so is a folder the app never ran in, one that holds none of `Local State` (which the app's engine writes at its first start), `server-inbox` or `server-connections.json` (`<dir> is not a Clave app's data folder (…)`): a token is never queued where no app will take it. A script that opens the app and saves a server straight away waits until `server-inbox/app.json` exists (the app writes it when it is ready to take requests) before calling `clave server add`: until the app's first start has got that far, its folder may not hold any of the three yet. These commands never call a server: every answer names the app's folder instead.

**What is checked before anything is written**, the rules of the app's own settings: the name is trimmed, 1 to 120 characters, with no control character; the address is `http` or `https` with a host and nothing else (no credentials, no path, no query, no fragment), a bare `host:port` taking `http://`, and the origin is what is saved; the token is read from stdin, trimmed, refused empty, at most 8192 characters with no control character.

**The inbox.** The app seals each token with the computer's own encryption, which only the app can use, so the command never saves anything itself: it writes a request into `<app data>/server-inbox/` (a folder only you can read, created `0700`; a link or a folder of another user is refused), each request a file of its own, readable by you only (`0600`), written whole. The app takes the requests one at a time, oldest first: it deletes the file, before saving, saves the server through its own settings and writes a result without the token, then takes the next one. Requests the app has not taken yet stay on disk, so they are not lost if the app quits in the middle.

- **The app is running** (`server-inbox/app.json` names a live process): it takes the request at once, the command waits for its answer (up to 20 seconds) and reports it. The window shows the new server without a restart.
- **The app is closed**, or it has not taken the request after 20 seconds: the command exits 0 and says the request is queued: `Queued for the Clave app (<dataDir>): it adds <name> when it next starts. Until then the token waits in <file>, readable by you only.` (for a running app that has not taken it yet, perhaps still on an earlier request: `… the app is running but has not taken the request yet (it may be waiting on an earlier one); it adds <name> when it does. …`, and `app.running` is `true`). The token stays on disk, in the app's data folder, until the app takes it.
- **The app took the request but has not answered after 20 seconds** (its first save can wait on the computer's keychain prompt): the command waits up to two minutes more. If no answer comes, it exits 1 (`The Clave app (<dataDir>) took the request for <name> but did not answer: run clave server list to see whether it was done.`). It never says a request is queued once the request has left the inbox.

The same name again replaces the address and the token of the saved server, and connects it again if it was disconnected; a queued request for a name is replaced by the next one for that name. A command still waiting on the replaced request exits 1 and says so (`A newer clave server add for "<name>" replaced this request: …`). Two saved servers with the same name are refused as ambiguous: rename one in Settings → Servers.

**`server list`** lists the saved servers (`id`, `name`, `url`, `enabled`, never a token or anything else of the saved document) and the requests still queued (`name`, `op`, `url`, `queuedAt`, `ageSeconds`). It also lists what the app refused while nobody waited, for example a request queued for a closed app and refused at its start (`refused`: `name`, `op`, `error`, `refusedAt`, `ageSeconds`). A refusal stays listed for a week, or until the next `server add` or `server rm` for that name clears it. A refusal less than two minutes and twenty seconds old is not cleared, because a command may still be waiting to read it. **`server rm <name>`** withdraws the queued requests for that name (a command still waiting on one exits 1 and says so), then removes the saved server through the app (at once when it runs, at its next start otherwise); a name neither saved nor queued is refused (`No server named "<name>" in the Clave app (<dataDir>).`).

Any of the three deletes the results and half-written files of the inbox once they are an hour old (a command that stopped waiting never read its result). An unread refusal is kept for a week.

## Exit codes and errors

- `0` done (for `clave server`, a queued request is done too: `queued: true`, the app closed or not yet taking it).
- `1` refused: the server or the app's data folder is not found, the server or the app refused, or the command refused (an ambiguous label, an invalid address, an empty stdin). One sentence on stderr.
- `2` usage: an unknown command or option, a missing argument (`--url` for `server add`). The sentence and the usage on stderr.

A token never appears in an argument, on stdout or stderr, or in an error: a sentence of the server's that quoted it is printed with `[the token]` in its place.

## `--json`

One object on one line of stdout; stderr may still carry the sentences above. `server` is `{ "kind": "daemon" | "app" | "given", "dataDir", "url" }` (`given` for `--data-dir` or `CLAVE_DATA_DIR`).

- `workspace add`: `{ "ok": true, "server", "created": bool, "accountChanged": bool, "workspace": { "id", "key", "name", "rootDir", "profileFile", "claudeAccount" } }` (`accountChanged` true when the add replaced the account of a folder already registered)
- `workspace list`: `{ "ok": true, "server", "workspaces": [ { "id", "key", "name", "rootDir", "profileFile", "claudeAccount" } ] }` (`key` and `claudeAccount` null when none)
- `account add`: `{ "ok": true, "server", "created": bool, "account": { "id", "label", "hasToken": true }, "firstRead": { "ok": bool, "error"?: string } }`
- `account list`: `{ "ok": true, "server", "accounts": [ { "id", "label", "hasToken", "tokenInvalid" } ] }` (the Default machine login not listed)
- `account rm`: `{ "ok": true, "server", "removed": { "id", "label" } }`
- `status`: `{ "ok": true, "server", "version": string | null, "name": string | null }`
- `addon add`: `{ "ok": true, "server", "id", "name", "version", "sha256", "replaced": bool, "previousSha256"?, "previousVersion"? }` (the last two when it replaced one); a refusal of the file also carries `"reason": "refused"` and `"field"`, the field the server named
- `addon list`: `{ "ok": true, "server", "addons": [ { "id", "name", "version", "sha256", "addedAt", "source", "pages", "routines" } ] }` (`pages` and `routines` are counts)
- `addon rm`: `{ "ok": true, "server", "removed": true }`; an id that is not added is a refusal with `"reason": "not-found"`

The `server` verbs answer `app` (`{ "dataDir", "running": bool }`) where the others answer `server`:

- `server add`: `{ "ok": true, "app", "queued": false, "created": bool, "server": { "id", "name", "url", "enabled" } }` when the app took it, `{ "ok": true, "app", "queued": true, "server": { "name", "url" } }` when it waits for the app
- `server list`: `{ "ok": true, "app", "servers": [ { "id", "name", "url", "enabled" } ], "queued": [ { "name", "op": "add" | "remove", "url": string | null, "queuedAt", "ageSeconds" } ], "refused": [ { "name", "op", "error", "refusedAt", "ageSeconds" } ] }`
- `server rm`: `{ "ok": true, "app", "queued": bool, "dequeued": <queued requests dropped>, "server": { "id", "name", "url", "enabled" } }` when the app removed it, `"server": { "name" }` when the removal waits for the app or only queued requests were dropped
- any refusal or usage error: `{ "ok": false, "error": "<the sentence>" }` on stdout, the same sentence on stderr, exit 1 or 2. A `server` refusal a script may want to tell apart without reading the sentence also carries `reason`: `"refused"` (the app refused it: fix the request, retrying the same one will not help), `"withdrawn"` (a newer `server add` or a `server rm` for that name replaced it: the newer one decides), `"unanswered"` (the app took it but did not answer within two minutes and twenty seconds: run `server list` before retrying), `"no-app-data"` (no app's data folder there), `"not-found"` (`server rm` of a name neither saved nor queued: already gone, for a cleanup script). Other refusals (an invalid name, address or token, Windows, an inbox that is not the user's own folder) carry none: fix the call.

Two narrow timing cases end in the right state but say otherwise for an instant: a `server rm` for a name the app is just then saving from the queue can answer `No server named …` (run it again), and a `server add` can answer `queued: true` just as the app takes the request (`server list` shows it saved a moment later).

For example, on a Mac where the command found the daemon by searching:

```sh
$ clave workspace add ~/work/acme --key acme --json
{"ok":true,"server":{"kind":"daemon","dataDir":"/home/me/.local/share/clave-server","url":"http://127.0.0.1:43127"},"created":true,"accountChanged":false,"workspace":{"id":"…","key":"acme","name":"Acme","rootDir":"/home/me/work/acme","profileFile":null,"claudeAccount":null}}
```

On a server installed by `install-server.sh`, its launcher sets `CLAVE_DATA_DIR`, so the command does not search and `kind` reads `"given"`:

```sh
$ clave workspace add ~/work/acme --key acme --json
{"ok":true,"server":{"kind":"given","dataDir":"/home/me/.local/share/clave-server","url":"http://127.0.0.1:43127"},"created":true,"accountChanged":false,"workspace":{"id":"…","key":"acme","name":"Acme","rootDir":"/home/me/work/acme","profileFile":null,"claudeAccount":null}}
```

The script is `scripts/clave.mjs`: one Node file with no dependency, tested by `scripts/clave.test.mjs`. The app's side of the inbox is `src/main/server-connections/inbox.ts`.
