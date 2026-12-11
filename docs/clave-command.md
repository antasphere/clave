# The `clave` command

`clave` sets a Clave server's workspaces and Claude accounts from a shell: a provisioning script, an agent, or a person on a machine with no window to click in. It talks to the server over the same HTTP API the app's settings use, with the bearer token the server keeps in its data folder, so it works on a Mac running the app and on a server running the daemon alike.

```sh
clave workspace add <dir> [--key <key>] [--name <name>] [--profile <file>] [--account <label>]
clave workspace list
clave account add <label>          # the token on stdin; the same label replaces its token
clave account list                 # never a token
clave account rm <label>
clave status                       # which server answers, its version
```

Every command takes `--json` (one JSON object on stdout, below) and `--data-dir <dir>` (the server's data folder, below). `clave --help` prints the list.

## Where it lives

- **On a Mac**, the app writes `~/.local/bin/clave` at each start (a packaged app only, never a development build). The file is a short shell launcher that runs the script bundled in the app on the app's own runtime, so the Mac needs no Node of its own; it follows the app when the app moves or updates. When `~/.local/bin` is not on your PATH, add it (`export PATH="$HOME/.local/bin:$PATH"` in `~/.zprofile`), or run the bundled script by its absolute path:

  ```sh
  ELECTRON_RUN_AS_NODE=1 /Applications/Clave.app/Contents/MacOS/Clave /Applications/Clave.app/Contents/Resources/cli/clave.mjs status
  ```

- **On a server**, `scripts/install-server.sh` writes `~/.local/bin/clave` after each install or update that leaves the service running. That launcher runs `scripts/clave.mjs` of the running release (`~/.local/lib/clave-server/current`) on the Node the service runs on, with `CLAVE_DATA_DIR` set to the install's data folder, so it reaches that server without searching. The script warns when `~/.local/bin` is not on the PATH.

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

## Exit codes and errors

- `0` done.
- `1` refused: the server is not found, the server refused, or the command refused (an ambiguous label, an empty stdin). One sentence on stderr.
- `2` usage: an unknown command or option, a missing argument. The sentence and the usage on stderr.

A token never appears in an argument, on stdout or stderr, or in an error: a sentence of the server's that quoted it is printed with `[the token]` in its place.

## `--json`

One object on one line of stdout; stderr may still carry the sentences above. `server` is `{ "kind": "daemon" | "app" | "given", "dataDir", "url" }` (`given` for `--data-dir` or `CLAVE_DATA_DIR`).

- `workspace add`: `{ "ok": true, "server", "created": bool, "accountChanged": bool, "workspace": { "id", "key", "name", "rootDir", "profileFile", "claudeAccount" } }` (`accountChanged` true when the add replaced the account of a folder already registered)
- `workspace list`: `{ "ok": true, "server", "workspaces": [ { "id", "key", "name", "rootDir", "profileFile", "claudeAccount" } ] }` (`key` and `claudeAccount` null when none)
- `account add`: `{ "ok": true, "server", "created": bool, "account": { "id", "label", "hasToken": true }, "firstRead": { "ok": bool, "error"?: string } }`
- `account list`: `{ "ok": true, "server", "accounts": [ { "id", "label", "hasToken", "tokenInvalid" } ] }` (the Default machine login not listed)
- `account rm`: `{ "ok": true, "server", "removed": { "id", "label" } }`
- `status`: `{ "ok": true, "server", "version": string | null, "name": string | null }`
- any refusal or usage error: `{ "ok": false, "error": "<the sentence>" }` on stdout, the same sentence on stderr, exit 1 or 2.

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

The script is `scripts/clave.mjs`: one Node file with no dependency, tested by `scripts/clave.test.mjs`.
