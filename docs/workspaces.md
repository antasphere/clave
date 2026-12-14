# Workspaces: added by the server, paired by a key

A workspace is a root folder registered on a Clave server, the one inside the app
or a daemon. Since PRDCT-5822 the server adds it itself, through one command, and
every client goes through it: the window's Add button, the Servers page's add on a
connected server, and a script calling the server's API.

## One command: `AddWorkspace`

`POST /workspaces/add` (`addWorkspace` in `@clave/contract/settings`, the typed
client's `api.settings.workspaces.add(input, origin?)`) takes `rootDir`, and
optionally `key`, `claudeAccount`, `name`, `profileFile` and `origin` (the window
key of a window that asks; a script leaves it out). The server:

- resolves the root to its real path in the case the disk stores it (so a link to a
  registered root, or the same folder typed in another case on a case-insensitive
  disk, is that root), and refuses a relative path (`not-absolute`), the root of
  the disk (`too-broad`) or a path that is not a folder on its disk (`not-a-folder`);
- answers a root already registered as that workspace, `created: false`, without
  writing anything; when that workspace has no key yet and a key is given, the key
  is written on it, and a `claudeAccount` given that differs from the one it names
  replaces it (below);
- refuses a root inside another workspace or holding one (`overlap`);
- checks the key (below) and refuses one that names another root (`key-taken`) or
  differs from the root's own or the profile's (`key-mismatch`);
- checks the Claude account's label (below) and refuses a malformed one
  (`invalid-account`), the machine's own login (`default-account`), one that names
  no Claude account of the server (`unknown-account`) or several (`ambiguous-account`);
- mints the id, names the workspace after its folder unless a name is given, trusts
  the root for its `.clave` files as a folder the person picked, and tells every
  window (`workspaces.state_changed`, its `origin` the asking window, or null).

The answer is `{ ok: true, created, accountChanged, workspace, workspaces, pins, revision, instance }`
(`accountChanged` true when the add replaced the Claude account of a root already
registered, absent from a server released before the field),
the state as the add left it, which a window folds like a change; or
`{ ok: false, reason, message }`, the message one plain sentence a window shows as it
is (Settings, the toolbar's workspace menu and onboarding show it where the add was
asked). A refusal is an answer, never an error.

A server released before the command answers the route with its router's 404
(`WorkspaceAddMissing` in the client). The preload then adds the older way: the
folder checked on the server's disk, the list written against the stamp it read,
the root trusted (`src/preload/workspace-add.ts`). Such a server may drop the key.

## The key

A key is an optional name for the tree a workspace is: `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`,
unique on a server: one key names one workspace there. A second copy of the same tree
on one machine, whose profile carries the same committed key, is refused (`key-taken`):
add it without that profile, or remove the first copy before adding it. A registry write that carries one key twice is refused as
`invalid`, and the key is kept by every write that rewrites the list (a rename, a
reorder, a removal).

When no key is given and a profile file is, the server reads the profile's top-level
`key` (an absolute path, or relative to the root). A profile that cannot be read, whose
top level is not an object or whose `key` is not a string is refused (`invalid-profile`);
a profile that is not strict JSON carries no key, and the add goes on. A key given that differs from the profile's is refused
(`key-mismatch`). Saving a `.clave` file from the app keeps a top-level `key` the file
already carries; the key is a registry hint, never a group field.

A key also places a routine: `runsOn: "workspace:<key>"` runs it on the server holding the
workspace with exactly that key, in a `.clave` file or an add-on
([ADR 0004](adr/0004-routines.md), [add-ons](addons.md)). Give the workspace whose server should
run a project's routines a key such as `tasks.acme`, and an add-on can say
`workspace:tasks.{{slug}}`. A key also says which workspace's toolbar an add-on's pages go
to: an add-on whose `workspace` is `tasks.{{slug}}` puts its toolbar pages on the toolbar of
the workspace keyed `tasks.acme`, and leaves them on the project's row everywhere else
([add-ons](addons.md#pages)).

## Add-ons

A server applies its add-ons ([add-ons](addons.md)) to every `.clave` file it reads, whichever
workspace the file belongs to: a group whose repository matches an add-on gets its pages, its
routines and its words around the root session's prompt, and nothing is written into the
workspace. The groups of a workspace on a connected server get the add-ons of that server.

## The workspace's Claude account

A workspace may name the Claude account its sessions run on (PRDCT-6183): its
`claudeAccount`, the account's **label** as `clave account list` shows it, since a
label travels between machines and an id does not. It is what a server with no
Claude login of its own (a project machine) needs: a session opened there with no
account picked would otherwise run on the machine's own login, which it does not have.
It lives in the workspace registry only, never in a `.clave` file (where `account`
is a session's own field).

- **Setting it:** `clave workspace add <dir> --account <label>` (or the API's
  `claudeAccount`), the same command a provisioning script already runs, safe to run
  twice: on a new folder it is stored, on a folder already registered a different
  label replaces the one stored (`accountChanged: true`) and every window hears the
  change. The label must name exactly one Claude account of that server, matched
  exactly (case-sensitive), and is never `Default`; otherwise the add is refused with
  a sentence the server words, such as "No Claude account is labelled "Build login"
  on this server: add it first (clave account add)." or "2 Claude accounts are
  labelled "Build login": rename one in Clave, then run this again." Not blank, 120
  characters at most, no control character. There is no setting for it in the window
  yet.
- **Where it is used:** wherever a Claude session or a routine starts in that
  workspace with **no account picked**: a window's new tab (Cmd+N, the launcher, a
  pinned group), a window's launch on a server that names no account, the agents'
  `clave_open_session` on both MCP servers, a handover's successor, a pinned group
  opened through the tools, and a routine naming no `account`. `clave_launch_options`
  suggests that account when it knows the caller's workspace, so what it suggests is
  what an open lands on (or says, as the Claude harness's `connectionNote`, the
  sentence such an open is refused with). Claude only: Codex and the other harnesses
  are unchanged.
- **What wins over it:** any explicit pick: the window's account picker, a remembered
  pick, a tool's `account` argument, a routine's `account`, a `.clave` session's
  `account` (except in a server's pinned group opened from this Mac's window, which does
  not read that label, as before: its sessions run on the workspace's account). An
  account named explicitly (a label or an id) wins, whoever names it: that
  is how sessions are spread over accounts on a shared machine. A remembered pick whose
  account no longer exists counts as nothing picked, and the agent button does not replay
  the Claude account a past launch in that workspace went out on (a remembered pick may
  predate the workspace's account): only a person's pick for this launch counts. The
  launcher suggests the workspace's account, and a triage starts on it (on none when its
  label no longer resolves, so the form asks for one). `account: "any"` is not a pick: in
  such a workspace it gets the workspace's account (a routine's, an agent's open, and
  `clave_switch_account`, on a server's tab too, where a tab already on it stays and the
  answer's `reason` says why). A Resume, or a tab restored from its record, keeps the
  account it had. A tab cloned, resumed or restored keeps its source's account, so a tab
  that predates the workspace's account (on `Default`, say) stays there until a person
  moves it from the tab's menu.
- **With "Use the recommended account":** with it on, a `.clave` label is not read, and
  such a session runs on the workspace's account; with it off, a label named explicitly
  wins (a person's pick, an agent's label, a `.clave` label). This holds on both roads,
  the window's pinned groups and a group opened through an agent's tools, in a workspace
  that names an account; in a workspace that names none, the tools road still reads the
  label, as before.
- **Strict:** it is the account of every session and routine started in that
  workspace with nothing picked, and no other. One project's work never runs on
  another project's sign-in. So:
  - **At its limit**, the session runs on it all the same and shows that account's own
    limit message: no rotation to another account, and "Use the recommended account"
    does not replace it. An account holding no sign-in is used too, and shows its own
    sign-in message.
  - **Automatic switching never moves such a session.** At a limit, the account policy
    (automatic or propose) offers it no other account, only its model rung and the move
    to another harness (which a person accepts; it is never taken automatically); only a
    person's pick from the tab's menu, or an account named explicitly to
    `clave_switch_account`, moves it. A tab moved to Claude from another harness lands
    on the workspace's account, or is refused with the sentence below.
  - **A pinned group follows the workspace's account.** A session pinned while on the
    workspace's account is saved with no `account`, so it starts on whatever account
    the workspace names when the group opens, even after the workspace's account was
    changed (`clave workspace add --account`). A saved `account` label that no longer
    resolves counts as nothing named: the session starts on the workspace's account,
    and when that label no longer resolves either, it is refused with the sentence
    below, never started on `Default`. Pins saved before this version carry the
    workspace's label explicitly, so they do not follow a later change of the
    workspace's account: save the group again to make it follow. So does a tab that
    still runs on the old account when its group is pinned after the workspace's
    account was changed (`clave workspace add --account`): it is saved with the old
    label; save the group again once the tab has restarted on the new account.
  - **A label that no longer resolves** (the account renamed or removed, or its label
    now on two accounts) refuses the start, never falling back to `Default` or to
    another account, in one sentence naming the workspace and the label: "The
    workspace "Client A" names the Claude account "Build login", which is no account
    of this machine: add it (clave account add) or name another (clave workspace add
    --account)." or "… which 2 accounts carry: rename one in Clave, then start again."
    A window says it in its launch notice, an agent's open gets it as the tool's
    error, a pinned group's notification says it for the session it held back, and a
    routine's run fails with it (creating such a routine is refused with it too).
- **Not the machine's single account:** a server whose only Claude account is the
  project's does not treat it as its own login. `Default` stays the machine's own
  login, and the workspace names the account. So adding a second account later never
  changes where a workspace's sessions run.

A server released before the field drops it (its contract does not know it), and so
does an older app writing the server's list back, as for the key; `clave workspace add
--account` refuses such a server as too old rather than reporting an account it did not
keep. That server has still registered the folder, with no account: a script treats
the exit 1 as a failure, and updates the server before it runs the command again.

## Pairing on a key

A laptop's workspace and a server's workspace carrying the same key are proposed as
a pair first, with no git remote read; the git origin of each root proposes the
others, as before. The person still confirms; a declined or recorded pairing is not
proposed again, and a Mac workspace pairs with one workspace per server
(`proposePairings` in `src/renderer/src/lib/workspace-pairing.ts`).
