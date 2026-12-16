# Add-ons: one file that equips every project of a server

An add-on is one JSON file a tool ships so that every project that uses the tool
gets the same pages, routines and prompt words in Clave, without anyone editing
the project's own `.clave` file. It is added to a Clave server once
(`clave addon add tasks.json`, [the command](clave-command.md)), and from then on
the server applies it to every `.clave` it reads whose repository the add-on
matches (PRDCT-6246).

**Adding an add-on is the act of trusting it.** Its page builds and its routines
run on that server, for every project it matches, without the review an untrusted
`.clave` file goes through (the trust seam is `WorkspaceFiles.read`, which applies
the add-ons after the review of the file itself). Add a file you have read, or one
from someone you trust; remove it with `clave addon rm <id>`.

## The file

```json
{
  "$schema": "clave-addon/1.0",
  "id": "tasks",
  "name": "Tasks",
  "version": "1.0.0",
  "match": { "file": "manifest.yaml", "key": "project" },
  "workspace": "tasks.{{slug}}",
  "prompt": {
    "before": "This session belongs to the project {{slug}}.",
    "after": "Wait for my request."
  },
  "pages": [
    {
      "id": "board",
      "title": "Board",
      "icon": "bolt",
      "color": "purple",
      "build": "tasks page build board {{slug}} --out {{page_dir}}",
      "watch": ["{{record_path}}/knowledge/board"],
      "placement": "toolbar"
    }
  ],
  "routines": [
    {
      "name": "Tasks brain · {{slug}}",
      "for": "project",
      "runsOn": "workspace:tasks.{{slug}}",
      "paused": true,
      "schedule": "0 6 * * *",
      "prompt": "/tasks:brain {{slug}}"
    },
    {
      "name": "Tasks capture",
      "for": "machine",
      "runsOn": "every",
      "schedule": "0 5 * * *",
      "prompt": "/tasks:capture"
    }
  ],
  "terminals": []
}
```

| Field                           | What it is                                                                                                                                                                                                                                                            |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$schema`                       | `clave-addon/1.0`, exactly.                                                                                                                                                                                                                                           |
| `id`                            | `^[a-z][a-z0-9-]{0,62}$`. Adding a file with an id already added replaces that add-on (the answer says `replaced`, with the previous version and digest).                                                                                                             |
| `name`, `version`               | Shown by `clave addon list`; any non-empty text.                                                                                                                                                                                                                      |
| `match.file`                    | A path relative to the project's repository, never leaving it (no `..`, not absolute).                                                                                                                                                                                |
| `match.key`                     | A top-level key of that file whose value is the project's **slug** (`^[a-z0-9][a-z0-9-]{0,62}$`).                                                                                                                                                                     |
| `workspace`                     | Optional: the key of the workspace that IS the matched project. It must hold `{{slug}}`, its one token (`tasks.{{slug}}`): a constant would name one workspace for every project. With the slug put in it must be a workspace key ([the key](workspaces.md#the-key)). |
| `prompt.before`, `prompt.after` | Optional text put before and after the root session's prompt.                                                                                                                                                                                                         |
| `pages[]`                       | The pages (below). Ids unique in the file.                                                                                                                                                                                                                            |
| `pages[].placement`             | Optional: `toolbar` (the toolbar of the workspace `workspace` names; refused in a file without `workspace`) or `group` (the project's row, the default).                                                                                                              |
| `pages[].variants`              | Optional: a command that prints the page's variants as JSON ([Variants](#variants)). A page with `build` only, and an add-on's page only.                                                                                                                             |
| `routines[]`                    | The routines (below). Names unique in the file, case aside.                                                                                                                                                                                                           |
| `terminals[]`                   | Reserved: read and kept, never applied in this version.                                                                                                                                                                                                               |

A file the server refuses is refused with the field and the reason
(`pages[0].icon: is not one of …`, `match.file: must stay inside the repository`).
The server keeps the file at `<server data>/addons/<id>.json` with its digest
(sha256 of the text as added), the time it was added and the path it came from.
It keeps it twice: as the server read it that day, and as it was written. Every
start reads the written text again while it is still the one the digest names, so
a field the server learnt in an upgrade is there without adding the file again. An
add-on added before the written text was kept (3.1.0-beta.13 or older) stays as it
was read: add its file once more after the upgrade.

## The match

The repository of a `.clave` file is the folder holding its `.clave/` folder
(`<repo>/.clave/workspaces/default.clave`, `<repo>/.clave/workspace.clave`), else the
file's own folder. An add-on applies to every group of a file whose repository holds
`match.file` with a top-level `match.key` whose value is a slug. The file is read as
YAML's top level, the way the Exos CLI reads a manifest (`project: acme`, quoted or not,
a trailing `# comment` ignored, the text inside quotes kept as it is, so `" acme "` is
no slug); a nested key, a list, a block or a file written as JSON is no value. A
missing file, a missing key or a value that is not a slug is no match, and nothing
is said: most repositories are not the tool's.

## Tokens

| Token              | Value                          | Where                           |
| ------------------ | ------------------------------ | ------------------------------- |
| `{{slug}}`         | The value `match.key` read     | prompt, pages, project routines |
| `{{record_path}}`  | The repository's absolute path | prompt, pages, project routines |
| `{{project_path}}` | The group's own folder (`cwd`) | prompt, pages, project routines |
| `{{page_dir}}`     | The page's output folder       | a page's `build` only           |

A page's `variants` command takes the three project tokens and never `{{page_dir}}`: a
list is printed, it has no folder.

In a page's `build`, which runs in a shell, every token's value is put in for you as
one quoted word of that shell: `--out {{page_dir}}` reaches the command as one
argument even when the server's data folder is `~/Library/Application Support/clave`,
and nothing in a value (a space, a `$`, a quote) is read by the shell. On macOS and
Linux the word is single-quoted. On Windows, where the shell is cmd.exe, it is
double-quoted, and a value holding a `"`, `%`, `!`, `^` or a line break, which cmd.exe
reads even inside quotes, is refused: the page fails with a line naming the token and
the character, and its build never runs. So is a value ending in a backslash (a record
at a drive root, `C:\`), since `"C:\"` escapes its own closing quote there. Never quote
a token in the file (`--out "{{page_dir}}"` would hand the command the quotes): a token
inside quotes is refused, the add-on file when it is added and the page of a `.clave`
group when it is read. Quotes are read as a POSIX shell reads them, so a backslash
escapes inside double quotes and nothing does inside single ones; a token next to an
escaped quote outside any quoting (`\"{{page_dir}}\"`) is refused too. In every other
field (the prompt, `watch`, `folder`, a routine) a token is its plain value.

A routine's own `params` keys stay its `{{param}}`, substituted into its prompt as in
a `.clave` routine. Any other token is refused when the file is added. A machine
routine (`for: "machine"`) runs once per server, for no project: it takes no project
token, and one that names one is refused.

## What a matched group gets

The server applies the add-ons on every read of a `.clave` file, after the trust
review, and writes nothing into the project folder. The read answer carries, per
group:

- `addons`: `[{ id, slug, recordPath, workspace? }]`, one per add-on that applies,
  `workspace` the file's with the slug put in (`tasks.acme`);
- `pages`: the group's own pages first, then each add-on's, in add-on id order and
  declaration order. A group's own page wins over an add-on's with the same id; of two
  add-ons with a page of the same id the first by add-on id wins, and the other is
  dropped with a line in the server's log. Every page carries its `key` (below), and
  an add-on's its `source` (`addon:tasks`) and, when it says so, `placement: "toolbar"`.
  The server decides nothing about where a page shows: the window does;
- the root session's (else the first session's) `launchPrompt`: the add-ons'
  `before` texts, the session's prompt, their `after` texts, joined by blank lines.
  The window launches the session with it, and the group's `+` too; the prompt the
  file says is kept apart, so pinning or saving the group never writes the add-on's
  words into the file.

Adding or removing an add-on tells every window as if each watched `.clave` file
had changed: the groups pick up their pages and prompts at once.

## Pages

A page is a button: its icon in its colour, its title as the tooltip. Where it shows
(PRDCT-6340):

- **On the toolbar of the project's workspace, once.** A page declared
  `placement: "toolbar"`, in an add-on that names the project's `workspace`, is a button
  of the toolbar of the workspace whose key is that name (`tasks.acme`), at the size of
  the toolbar's terminals, one button per page whatever number of groups the project's
  file holds. It is not on the project's row there.
- **On the project's row everywhere else.** In a workspace with another key, or with
  none (a machine holding many projects in one workspace), the same page stays a button
  of the project's group row in the sidebar: a toolbar never grows a button per project.
  A page with no placement (or `group`) is always a row button, and so is a `.clave`
  group's own page (and on the toolbar for a `toolbar` group, as its terminals are).
- **A discovered project's `toolbar` group** follows the same rule: its terminals and
  pages are on the toolbar of the workspace an add-on names for it, and not on the
  toolbar of every workspace that discovers the project. A repository no add-on names a
  workspace for, and a workspace's own file, keep their toolbar groups everywhere.

A click shows the page over the whole pane, in the layer a group's view uses, the
sidebar staying, in the artefact panel's bar: the page's icon and title, « Building… »
or « Last build failed » beside them, then « Build again » and « Hide page » (the way
back to the sessions). The last four pages opened in the window stay mounted while
another thing is on screen, so leaving a page and coming back finds it where it was,
never loaded again; a change of workspace keeps them (each holds its server's preview,
which is why there are four at most), and a page no pin carries any more (its add-on
removed, its file gone) is let go. A click on a group that has pages, no `view` and no
`groupView` terminal opens its first row page.

A page is `build` (a shell command that writes the page into `$PAGE_DIR`, the
`{{page_dir}}` token) or `folder` (a folder served as it is), never both, with an
optional `watch` list of files or folders. `icon` and `color` take the terminals'
names ([the skill](../plugin/skills/create-workspace/SKILL.md)); a colour may also be
`#rrggbb`. A `.clave` group may declare `pages` of its own with the same fields
([the `.clave` field](../plugin/skills/create-workspace/SKILL.md)); the trust review of
an untrusted `.clave` file lists every page it would show (a `folder` page included) and
names each page's `build` among the commands it would run, and "Open safely" drops the
group's pages, like its routines. A `folder` page, a file's or an add-on's, is served
only when its real path (links followed) is inside the file's repository or the
group's folder; one pointing elsewhere is dropped with a line in the server's log.

The server builds and serves every page, wherever the window is:

- **Where.** Each page's output folder is
  `<server data>/pages/<add-on id, or "file">/<slug and a short hash of the record's folder, or a short hash of the .clave path and group>/<page id>/`
  (the record's folder is in it so that two checkouts of one record on one server are two pages, each built from its own;
  the folder as its path is written, so one checkout reached through a link is a second page of the same record),
  and that path, relative to `pages/`, is the page's `key`: a window names a page by
  its key alone and never hands the server a command. The definition is written
  beside it (`<key>.json`), and the build's log too (`<key>.log`, its last 200 lines).
- **When.** A `build` page builds at its first open in the server's run. After that
  only what someone looks at is built again: once the changes of what it `watch`es
  have been quiet for two seconds, a page a window holds right now (shown, or kept mounted) builds
  again; any other page opened in this run is only marked stale, its dot lit, and
  builds when it is next opened. A page never opened since the server started is left
  alone and builds at its first open. A machine with many projects watches every
  page, and a sync that writes every record must not start a build per project. One build of a page runs at a time; a rebuild asked during one runs once
  after it. The changes heard while the page's own build runs, and for one second
  after it ends, are the build's own writes and are ignored, so a build that writes
  into a folder it watches never loops. A `folder` page watches its folder.
- **How.** The command runs in a shell, in the repository for an add-on's page and
  in the group's folder for the group's own, with `PAGE_DIR` set, and `PAGE_VARIANT`
  set to the variant's id (empty for the page itself, [Variants](#variants)); it is
  stopped after 120 seconds. Folders are watched recursively. **A watched path that does not exist
  yet is looked for again every 30 seconds** and watched from the moment it appears
  (its appearance counts as a change): a watch on its parent would hear every
  sibling's change, so the page waits a little longer for a folder nobody has made.
- **Shown.** While a build runs the page keeps its last render (or says
  "Building…" with the log's last lines when there is none yet); a failed build shows
  its log and a retry. The folder is served by the artefacts' preview
  ([artefacts](artefacts.md)): the same holds, times and forwarder leases, so a page
  of a connected server is framed through this Mac's forward, and the frame reloads
  when the folder changes.
- **The dot.** Every page the server knows is watched from the moment a read
  resolved it. A page opened in this run whose sources or folder changed while it
  was not on screen carries a dot on its button until it is opened again; a page
  never opened since the server started has no dot (there is nothing to compare
  with).

### Variants

An add-on's page may offer variants (PRDCT-6489): the same page drawn for one of
several things, a cycle or a reader, chosen from its button. The page says `variants`,
a command that prints the list. The window draws a small arrow right after such a
page's button. A click on the button opens the page as before; a click on the arrow
asks the server for the list, then and only then, and shows it as a menu. The list is
asked at every open and kept nowhere between two.

The command runs in a shell, in the repository, as a build does, with neither
`PAGE_DIR` nor `PAGE_VARIANT`, and prints one JSON object:

```json
{
  "variants": [
    { "id": "02", "label": "Cycle 02 · at the gate" },
    { "id": "01", "label": "Cycle 01 · closed" }
  ],
  "current": "02"
}
```

An `id` matches `^[a-z0-9][a-z0-9.-]{0,62}$` and a `label` is a text that is not
blank. An entry that breaks either is dropped, and so is a second entry with an id
already listed. A label is cut at 120 characters and the list at 200 entries, in the
order given. `current`, optional, is the id the page itself shows when no variant is
chosen: the menu marks it with a check. A command that exits with an error, prints more
than 512 KB or runs past 15 seconds is refused with a line saying why, and the menu
shows that line; a list that is not this shape is refused too. An empty list reads
« Nothing to choose yet ».

A variant chosen is a page of its own. Its key is the page's, a `~` and its id
(`tasks/acme-1a2b3c4d/sync~02`), its folder `<page id>~<variant id>` beside the
page's. It is built only once chosen, by the page's same `build`, with `PAGE_VARIANT`
set to its id; the page itself builds with `PAGE_VARIANT` empty. It shares the page's
`watch`, and is watched, built again and kept mounted like any page. Its bar reads the
page's title and the variant's label (`Sync · Cycle 02 · at the gate`), and the
page's button reads pressed while it is on screen; a click on the button then shows the
page itself. Listing builds nothing and holds nothing. A `.clave` group's own page has
no variants: a `variants` written there is not read.

## Routines

An add-on's routines have the fields of a `.clave` routine
([ADR 0004](adr/0004-routines.md)) and two more:

- `for`: `"project"` (the default) declares the routine once per matched project, its
  tokens substituted, its `cwd` the repository unless it says otherwise, its key
  `addon:<id>/<slug>::<name>`; `"machine"` declares it once per server, its `cwd` the
  home folder unless set, its key `addon:<id>::<name>`.
- `paused` (default `false`): a paused routine is listed with its next time and never
  fires until a person resumes it (the toolbar's Pause and Resume, or
  `clave_routine_pause`). The person's word is kept by key in the server's routine
  store and outlives a re-add of the add-on; a later version that says
  `paused: false` unpauses the routine unless a person paused it. Run now works on a
  paused add-on routine.

`runsOn` is required. Besides a server's name and `every`, it may be
`workspace:<key>`: the server holding the registered workspace with exactly that key
([workspaces](workspaces.md#the-key)), case-sensitive; a malformed key makes the
routine invalid. A routine that names no `report` gets the built-in report page. The
routines show in the toolbar and in `clave_routine_list` with `source: "addon:tasks"`.

An add-on's routine is listed only by the server that runs it (PRDCT-6340): a server
holding the add-on that reads a project whose routine is placed on another machine's
workspace does not declare it, so a window connected to many servers sees it once, in
the section of the server that runs it. A routine written in a `.clave` file and placed
elsewhere is still listed, « placed elsewhere », by every server that reads the file: a
person wrote it there.

## Versions

- **A Clave older than add-ons** has no `clave addon` command (it answers
  `Unknown command: run clave --help for the list.`), and its reader builds a group field
  by field, so a `.clave` file's `pages` are not read: the group opens without them.
  When that older app SAVES the file (a group edited, a pin), it writes the group back
  from its own fields, and the file's own `pages` are gone from disk, for every machine
  sharing the repository: update Clave before a `.clave` file declares pages of its own.
  Pages an add-on declares are not in the file, so they are never lost this way.
- **`workspace` and `placement`** (PRDCT-6340) are optional fields of `clave-addon/1.0`.
  A Clave older than them adds such a file, ignores both, and shows every page as a
  button of its project's row, as before.
- **`variants`** (PRDCT-6489) is an optional field of `clave-addon/1.0`. A Clave older
  than it adds such a file, ignores the field, and shows the page with no arrow, its
  build run with no `PAGE_VARIANT`, which a tool must read as « the page itself ».
- **An add-on file of another version** is refused when it is added. `parseAddon`
  answers the field `$schema` with the reason `must be "clave-addon/1.0"`, and
  `clave addon add` prints `$schema: must be "clave-addon/1.0".`
- **An app and its server.** The add-ons live on the server, and the server that reads
  a group's `.clave` file is the one that applies them: its read answer carries the
  pages, the add-ons and the wrapped prompt, and its routine service runs the add-on's
  routines whatever app is connected. An app reads that answer with its own schema,
  which drops the fields it does not know, so an older app on a newer server shows
  what its own code knows how to draw: no page buttons, and the root session started
  with the file's own prompt.

## The API

| Route                 | Body                  | Answer                                                                                                                         |
| --------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `POST /addons/add`    | `{ content, source }` | `{ id, name, version, sha256, replaced, previousSha256?, previousVersion? }`, or the `AddonRefused` error `{ message, field }` |
| `GET /addons`         |                       | `{ addons: [{ id, name, version, sha256, addedAt, source, pages, routines }] }`                                                |
| `POST /addons/remove` | `{ id }`              | `{ removed }`                                                                                                                  |
| `POST /pages/hold`    | `{ key, holdId? }`    | `{ holdId, state, preview: { lease, url, ttlMs } \| null }`                                                                    |
| `POST /pages/release` | `{ key, holdId }`     |                                                                                                                                |
| `POST /pages/rebuild` | `{ key }`             | the page's state                                                                                                               |
| `GET /pages/state`    | `{ key }`             | `{ key, phase, rendered, log, changedAt, error }`                                                                              |
| `GET /pages/variants` | `{ key }`             | `{ variants: [{ id, label, key }], current }`, each `key` the variant's own page key                                           |

A page's change is pushed to every client as `page.changed { key, state, updated }`.
