# Workspaces: added by the server, paired by a key

A workspace is a root folder registered on a Clave server, the one inside the app
or a daemon. Since PRDCT-5822 the server adds it itself, through one command, and
every client goes through it: the window's Add button, the Servers page's add on a
connected server, and a script calling the server's API.

## One command: `AddWorkspace`

`POST /workspaces/add` (`addWorkspace` in `@clave/contract/settings`, the typed
client's `api.settings.workspaces.add(input, origin?)`) takes `rootDir`, and
optionally `key`, `name`, `profileFile` and `origin` (the window key of a window
that asks; a script leaves it out). The server:

- resolves the root to its real path in the case the disk stores it (so a link to a
  registered root, or the same folder typed in another case on a case-insensitive
  disk, is that root), and refuses a relative path (`not-absolute`), the root of
  the disk (`too-broad`) or a path that is not a folder on its disk (`not-a-folder`);
- answers a root already registered as that workspace, `created: false`, without
  writing anything; when that workspace has no key yet and a key is given, the key
  is written on it;
- refuses a root inside another workspace or holding one (`overlap`);
- checks the key (below) and refuses one that names another root (`key-taken`) or
  differs from the root's own or the profile's (`key-mismatch`);
- mints the id, names the workspace after its folder unless a name is given, trusts
  the root for its `.clave` files as a folder the person picked, and tells every
  window (`workspaces.state_changed`, its `origin` the asking window, or null).

The answer is `{ ok: true, created, workspace, workspaces, pins, revision, instance }`,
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

## Pairing on a key

A laptop's workspace and a server's workspace carrying the same key are proposed as
a pair first, with no git remote read; the git origin of each root proposes the
others, as before. The person still confirms; a declined or recorded pairing is not
proposed again, and a Mac workspace pairs with one workspace per server
(`proposePairings` in `src/renderer/src/lib/workspace-pairing.ts`).
