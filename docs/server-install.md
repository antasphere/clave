# Running Clave on a server

A Clave server is the standalone daemon of [server-daemon.md](server-daemon.md). It runs on another machine, such as a Linux VPS, a home server or a Mac mini, and it owns its sessions, sidebar and history there. Your Mac connects to it, disconnects and reconnects without stopping anything. Agents run on the server, under the account of the user who installed it, with that user's repositories, `claude` / `codex` logins and git credentials.

`scripts/install-server.sh` installs that server as a service of the current user and updates it later. It runs on Linux with systemd and on macOS with launchd. Releases from 3.0.0-beta.6 onward have the server mode.

## Before you start

On the server, as the user who will run it (not root):

- **Node 22 or newer, git and a C toolchain**: on Debian (12 or newer) or Ubuntu, `sudo apt install git build-essential python3` plus Node from [nodesource](https://github.com/nodesource/distributions) or nvm. On macOS, the Xcode command line tools. Debian 12 needs a release newer than v3.1.0-beta.10: up to that one, the build stops on its gcc 12 (use Debian 13, or `--ref dev`).
- **The agents you want to run**, installed and logged in: `claude`, `codex`, `gh`, plus your repositories cloned.
- **A private way in from your Mac.** The server speaks plain HTTP with a bearer token, so never expose it on the public internet. Use one of these:
  - **Tailscale**: install it on both machines. The script listens on the server's Tailscale address when it finds one.
  - **SSH tunnel**: the server listens on loopback only, and your Mac reaches it through `ssh -N -L 43127:127.0.0.1:43127 you@server`.
- On Linux, **log in over SSH as that user** (not through `su` or `sudo -u`), so that the systemd user manager is there.

## Install

```sh
curl -fsSLo ~/install-server.sh https://raw.githubusercontent.com/antasphere/clave/dev/scripts/install-server.sh
bash ~/install-server.sh
```

The script:

1. picks the newest Clave release (pre-releases included), clones it under `~/.local/lib/clave-server/releases/<commit>` and builds it there (`npm ci`, `npm run build`; a few minutes, and about 1.5 GB per release);
2. writes the service: `~/.config/systemd/user/clave-server.service` on Linux (with lingering turned on, so it keeps running after you log out), or `~/Library/LaunchAgents/com.antasphere.clave-server.plist` on macOS;
3. starts it, checks that it answers, and prints its address and the command that shows its token.

Its options (`bash ~/install-server.sh --help` lists them). They are saved once a run with them has the server answering, and every later run reuses them:

| Option          | Default                                   | Meaning                                                                                                                                |
| --------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `--ref`         | `latest`                                  | `latest` (newest release, pre-releases included), `stable`, or a tag or branch such as `v3.0.0-beta.6`                                 |
| `--host`        | `auto`                                    | `auto` uses the Tailscale address when Tailscale is up, else `127.0.0.1`. Also `tailscale`, `loopback`, or an address. Never `0.0.0.0` |
| `--port`        | `43127`                                   | Port to listen on                                                                                                                      |
| `--data-dir`    | `~/.local/share/clave-server`             | The server's private data: identity, token, history, encrypted settings                                                                |
| `--path`        | the PATH of the shell running the script  | The PATH the agents get, after Node's own directory, so run the first install from a login shell that finds `claude` and `codex`       |
| `--token-file`  | none                                      | Provision the token from a 0600 file instead of generating one                                                                         |
| `--name`        | `clave-server`                            | Service name, for several servers on one machine                                                                                       |
| `--server-name` | this machine's hostname, first label only | The server's own name, what a `.clave` routine's `"server"` field names it by. Letters, digits, `.`, `_` and `-`, up to 63             |
| `--repo`        | `https://github.com/antasphere/clave.git` | Where to clone from, for a fork                                                                                                        |
| `--force`       |                                           | Rebuild and restart even when nothing changed                                                                                          |
| `--no-service`  |                                           | Build, switch the release and write the `clave` command; print the command that starts the server, for your own supervisor             |

The agents get that PATH through a login shell, which reads `~/.profile` (or `~/.zprofile`) and never `~/.bashrc`, so a `claude` or `codex` added to PATH only in `~/.bashrc` is not found and its sessions end with "command not found". Every run checks this and names the agent it cannot find, with the `--path` to run again with.

A `.clave` routine names the server that runs it by that name (`"server": "MacStudio"`), so give a machine whose hostname is not the name you want to write in the file a `--server-name`; the create-workspace skill's "Routines" section has the rest.

`auto` is decided once and saved as what it found (`tailscale` or `loopback`). A later run on a machine whose Tailscale is down then fails, rather than moving the server to loopback without telling you.

### From the Mac itself

On a Mac that runs the Clave app, Settings → **Servers** → **This Mac as a server** → **Run Clave as a server on this Mac** runs this script for you. It listens on the Mac's Tailscale address when Tailscale is up (read from the Tailscale app's own binary, so the `tailscale` command need not be on your PATH), on `127.0.0.1` otherwise; the page follows the script's phases, adds the server to that Mac's own list, offers its token with **Copy token** (never shown on screen), and then says the address and whether the service runs. Running it again updates the server. The script needs `node`, `git` and `npm` on your login shell's PATH, as above.

### A Mac at home, set up from your laptop

A Mac mini kept at home can be set up almost entirely over SSH from the laptop you work on. Done this way on 15 November 2026 (3.0.0-beta.23, upgraded to beta.24 by the app the same day).

At the Mac, once:

1. A user account of its own for the server (an administrator), logged in. Bluetooth pairings are the machine's, so a keyboard and a mouse paired from another account keep working.
2. System Settings → General → Sharing: **Remote Login** on for that user.
3. The Tailscale app signed in to the same tailnet as the laptop, with **Launch at login** on.
4. Users & Groups → **Automatically log in as** that user (it needs FileVault off: the launchd agent runs only while the user is logged in), and sleep off (`pmset -g` shows `sleep 0`).

From the laptop, with `Host mac-mini` in `~/.ssh/config` pointing at the Mac's tailnet name:

1. `ssh-copy-id mac-mini`, the one time the Mac's password is typed.
2. When Homebrew was installed by another account, it refuses to install for this one (`/opt/homebrew is not writable`): `ssh -t mac-mini 'sudo chown -R <user> /opt/homebrew'`.
3. The agents and CLIs: `brew install gh`, `npm install -g @openai/codex`, `curl -fsSL https://claude.ai/install.sh | bash`. Put `~/.local/bin` (and any other directory a CLI lands in) on the PATH in `~/.zprofile` before installing the server: the script records the login shell's PATH for the agents.
4. The Tailscale app puts no `tailscale` command on the PATH (PRDCT-4581), so the script cannot see Tailscale and `auto` falls back to `127.0.0.1`. A symlink to the app's binary does not work (it stops on "The current bundleIdentifier is unknown to the registry"); a wrapper does:

   ```sh
   printf '#!/bin/sh\nexec /Applications/Tailscale.app/Contents/MacOS/Tailscale "$@"\n' > ~/.local/bin/tailscale
   chmod +x ~/.local/bin/tailscale
   ```

   Then install with `--host tailscale`, which fails rather than falling back when Tailscale is down: `bash ~/install-server.sh --host tailscale --server-name mac-mini`.

5. The sign-ins, run in one SSH session (`ssh -t mac-mini`), each finished in the laptop's browser: `gh auth login --git-protocol ssh --web` (it generates the Mac's SSH key and uploads it), `codex login --device-auth` (turn on device code authorization in ChatGPT's Settings → Security first, or the page refuses the code), `claude auth login`. These become the server's default Claude and Codex accounts. Over SSH, gh cannot reach the keychain and keeps its token in `~/.config/gh/hosts.yml`.
6. The token, straight to the laptop's clipboard without showing it: `ssh mac-mini 'node -e "process.stdout.write(require(process.env.HOME + \"/.local/share/clave-server/daemon/identity.json\").token)"' | pbcopy`. Add the server as below, then empty the clipboard.
7. Settings → General → Workspaces → **Add**, the server, then its folder: a server's tabs show only in one of its workspaces, so a session opened on a server with none appears in no sidebar.

The address is the Mac's tailnet address, so the laptop reaches it from any network with Tailscale on; Tailscale goes direct when it can and through its relay otherwise.

A session opened while the server upgrades ends when the upgrade restarts it (PRDCT-4582), even though the upgrade waited for idle agents before it began building: open the first session after the Servers page says the server runs the app's version.

## In a container

A container has no service manager, so the script's service has nowhere to go: the container image builds the release itself, and the daemon is the container's own process. A container image that builds the server does what the script's build does, at the release tag it names:

```dockerfile
RUN git clone --depth 1 --branch v3.1.0 https://github.com/antasphere/clave.git /opt/clave-server \
 && cd /opt/clave-server \
 && ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --no-audit --no-fund \
 && npm run build
```

It needs what [Before you start](#before-you-start) lists, inside the image: Node 22 or newer, git, a C toolchain and python3 for the build, the agents, and a user other than root to run the server and the agents as.

The container then starts the daemon of [server-daemon.md](server-daemon.md) directly:

```sh
node /opt/clave-server/out/main/server-entry.js --daemon \
  --data-dir "$HOME/.local/share/clave-server" \
  --host "$(hostname -i | awk '{print $1}')" --port 43127 \
  --terminal-process /opt/clave-server/out/main/terminal-process.js \
  --node "$(command -v node)" \
  --app-version 3.1.0 \
  --container
```

- **The address.** The daemon refuses a wildcard address, and a port the host publishes does not reach the container's loopback. So it listens on the container's own address, what `hostname -i` prints (for example `172.17.0.2`), and the host publishes that port on its own loopback only: `docker run -p 127.0.0.1:43127:43127 …`. The Mac then reaches it through an SSH tunnel to the host, as above (`ssh -N -L 43127:127.0.0.1:43127 you@host`), at `http://127.0.0.1:43127`.
- **The data folder is the volume.** Mount a volume on the data folder (or on the whole home, which also keeps the agents' logins and the repositories): the identity and its token, the history and the encrypted settings outlive the container, so a new container is the same server to every Mac.
- **The `clave` command.** The script writes the [`clave` command](clave-command.md) for an install it makes; an image writes its own, the same five lines, aimed at the built release and at the data folder:

  ```sh
  #!/bin/sh
  # clave-launcher: written by the image; it runs the Clave server's clave command.
  [ -n "${CLAVE_DATA_DIR:-}" ] || CLAVE_DATA_DIR="$HOME/.local/share/clave-server"
  export CLAVE_DATA_DIR
  exec node /opt/clave-server/scripts/clave.mjs "$@"
  ```

  Copied to `/usr/local/bin/clave` with mode 0755, it lets a provisioning script run `clave workspace add` and `clave account add` inside the container.

- **Upgrades are a new image.** `--container` tells the daemon it runs in a container; it also knows it when `/.dockerenv` or `/run/.containerenv` exists. A server in a container never upgrades from the Mac, even one the script installed there with `--no-service`: its Servers page says "This server does not upgrade from the Mac: runs in a container: upgrade it by building a new image", with no command to run on the server. (A container that runs systemd is the exception: it is a machine like any other, and the script installs and upgrades the service there.) Build the image at the new tag (and the new `--app-version`), stop the old container, and start a new one on the same volume.
- **One volume, one running server.** While a server runs, it listens on a socket in its data folder, `daemon/beacons/`. A second container started on the same volume, by mistake or as a second replica, finds that socket answering and refuses to start ("Another daemon already owns or is claiming this data directory"). Each container's process ids are its own, so the socket is what the two can both check.
- **An unclean stop does not block the next start.** A container killed without a clean stop (`docker kill`, `docker rm -f`, an out-of-memory kill) leaves the daemon's lease in the data folder. The kernel closes its socket the instant the process dies, so the next container on the volume starts at once, with nothing to wait out and nothing to remove (see [server-daemon.md](server-daemon.md#credentials-and-recovery)).
- **After upgrading from 3.1.0-beta.10 or older.** A server of those releases records neither the socket nor its start time. If a container running one was killed rather than stopped, the first start of the new image may be refused with "Another daemon already owns or is claiming this data directory". In that case, with no container running on the volume, remove `daemon/process.json` and `daemon/process-claims/` once (never `daemon/identity.json`). Every later start needs nothing.

## Connect your Mac

1. On the server, print the token: `node -p 'require(process.env.HOME + "/.local/share/clave-server/daemon/identity.json").token'`. Treat it like a password: paste it into Clave and nowhere else (not a chat, a ticket or a commit).
2. In Clave on your Mac, open Settings → **Servers** (the Clave group of the settings sidebar) and add the server: a name, the address the script printed (for example `http://100.101.102.103:43127`, or `http://127.0.0.1:43127` through the SSH tunnel), and the token. With Tailscale on the Mac, **Scan Tailscale** under Add a server lists your tailnet's machines, marks the ones answering as a Clave server on port 43127, and fills the name and the address when you pick one; the token is still pasted by hand.
3. When you open a session, choose that server. The folder picker then browses the server's disk, and the server's sessions show its name in the sidebar.

The Servers page shows each server's version next to its state, and under it what the server is about: its workspaces, the accounts its agents run on, its launch profiles, its usage and its activity, each opening the full page with that server picked. When the app updates, its servers follow it: see below.

## The server's accounts and agents

The Agents group of the settings sidebar (Agents, Accounts, Usage, Activity) shows one machine at a time: **This Mac**, or a saved server, picked at the top of the group. With a server picked, Agents shows and edits its launch profiles, Usage reads its accounts' limits on the server, and Activity says that a server running on its own keeps no activity record. The Preferences stay the Mac's.

Accounts are read-only from a Mac: an account is signed in where its login runs. On the server, from the installed release, `node ~/.local/lib/clave-server/current/scripts/server-accounts.mjs` sets them, the secret always on its input and never in an argument:

```sh
claude setup-token | node ~/.local/lib/clave-server/current/scripts/server-accounts.mjs claude add "Studio login"
node ~/.local/lib/clave-server/current/scripts/server-accounts.mjs claude list
node ~/.local/lib/clave-server/current/scripts/server-accounts.mjs codex add-key "Billing key" < key.txt
```

`claude set-token <account-id>` stores a new token on an existing account, `codex list` lists the Codex accounts, and `--data-dir` names a server installed elsewhere than the default. The Mac's pages follow the server as it changes.

The install also writes `~/.local/bin/clave`, the [`clave` command](clave-command.md): the same accounts by label, and the server's workspaces, for scripts and agents (`--json`, the token on stdin):

```sh
claude setup-token | clave account add "Studio login"
clave workspace add ~/work/acme --key acme
```

## Update

### From your Mac

When the app on your Mac updates (Settings → Software Update), every connected server installed by this script from a release tag upgrades itself to the same version, with no click:

- the Mac sees that the server's version is older than its own and asks it to upgrade to exactly its version. The server then waits until none of its agents has worked for a minute, and runs this script again with `--ref v<version>`, so it builds beside the running release, restarts on the new one and goes back to the previous one when that does not answer, as described below;
- Settings → Servers says where each server stands: "Upgrading to 3.0.0-beta.8 once no agent is working", "Upgrading to 3.0.0-beta.8…", or "Upgrade to 3.0.0-beta.8 failed:" when the build failed or the new release did not answer. The Mac says what failed (for example "The server could not find the release 3.0.0-beta.8.", or "The upgrade failed while installing dependencies." when the script stopped without saying why) in a sentence of its own, then the exit code and where the full log is. The server tells it only values from fixed lists: the code the script wrote where it failed and the phase it was in (resolving the release, cloning, installing dependencies, building, setting up or restarting the service, waiting for it to answer, going back), from `<data-dir>/upgrade/install-status`, a file named by `CLAVE_INSTALL_STATUS_FILE` that the script never passes to the commands it runs. No text from the run leaves the server, neither the script's messages nor what git, npm or the build print: the details are in the log on the server. The server keeps running in that case, and the Mac does not try that version again on its own;
- **Upgrade now** starts the upgrade without waiting for idle, after warning that the running sessions end (they come back as ended tabs to Resume). It is also the way to try again after a failure;
- the run's output goes to `<data-dir>/upgrade/upgrade.log` on the server (`~/.local/share/clave-server/upgrade/upgrade.log` by default), and the script is run from a copy beside it. On Linux the run is a transient unit of your systemd user manager (`systemd-run --user`), outside the server's own service, so stopping the service does not stop the upgrade; on macOS it runs in a process group of its own;
- the saved `--ref` becomes the version the Mac asked for, so a later plain run stays on it;
- a server is never downgraded: one newer than the app says "Newer than this app" and is left as it is. One installed from a branch or a custom ref (`--ref dev`) is left alone too ("Installed from dev; upgrade it on the server"). A development build of the app never asks a server to upgrade.

**Servers from before this** (3.0.0-beta.6 and 3.0.0-beta.7) cannot be asked. The Servers page shows "Older Clave server: run this on the server" with the command to run there once, for example `bash ~/install-server.sh --ref v3.0.0-beta.8`. From then on the server follows the app on its own. A server started some other way than by this script shows the same command, which installs it with the script so the Mac can keep it on its version; one in a container shows no command, since a new image upgrades it ([In a container](#in-a-container)). The first run of a newer script also rewrites the service once (it now passes the release's version and how it was installed), so that run restarts the server even when the release has not changed.

### By hand

Run the script again:

```sh
bash ~/install-server.sh
```

It reuses the saved options, and `--ref` and the others still change them. When the release has not moved and the service is unchanged, it leaves the running server alone. Otherwise it builds the new release beside the running one and then:

- **restarts the server**: running sessions end and come back as ended tabs, which you Resume from the Mac; a terminal comes back as a new shell. So update when no agent is in the middle of something;
- checks that the server answers, and when it does not within a minute **goes back to how it ran before**: the previous release, the previous service and the previous options. The run then exits non-zero and saves nothing, so the next plain run stays on what worked;
- keeps the new and the previous release in `~/.local/lib/clave-server`, and deletes the older ones.

The script does not update on a timer on its own, because every update restarts the server and ends the agents running on it. If you schedule it, pick an hour when nothing runs, and give the job a PATH where `node` is found. Releases that ship the script also have a copy at `~/.local/lib/clave-server/current/scripts/install-server.sh`.

## Operate

|        | Linux                                      | macOS                                                                                       |
| ------ | ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Status | `systemctl --user status clave-server`     | `launchctl print gui/$(id -u)/com.antasphere.clave-server`                                  |
| Logs   | `journalctl --user -u clave-server -n 100` | `tail -n 100 ~/Library/Logs/clave-server.log`                                               |
| Stop   | `systemctl --user stop clave-server`       | `launchctl bootout gui/$(id -u)/com.antasphere.clave-server`                                |
| Start  | `systemctl --user start clave-server`      | `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.antasphere.clave-server.plist` |

- **Back up the whole data directory**, identity and `secrets/` together: on Linux, settings secrets are encrypted with `secrets/master.key`, which has to travel with them. Keep the identity across upgrades and your Macs keep recognising the server.
- **Rotating the token**: stop the service, replace the token in `daemon/identity.json` (keep its `serverId` and its 0600 mode), start it, and update the token in each Mac's Servers panel.
- **A headless Mac** runs the launchd agent only while its user is logged in, so turn on automatic login.
- **Uninstall**: stop and disable the service, then delete its unit or plist, `~/.local/lib/clave-server` and `~/.config/clave-server`. Delete the data directory only if you do not need its history.

How the daemon owns its sessions, recovers from crashes and shares requests across Macs is in [server-daemon.md](server-daemon.md) and [server-requests.md](server-requests.md).
