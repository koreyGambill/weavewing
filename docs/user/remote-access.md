# Remote access

Connect a phone, browser, or another desktop app to Weavewing running on a different
machine. That machine must stay running and reachable while you work.

Weavewing pairs directly: over your local network or Tailscale
([Pair over a LAN or private network](#pair-over-a-lan-or-private-network)), or over
[SSH](#desktop-managed-ssh). Upstream T3 Code also offers a hosted service,
[T3 Connect](#t3-connect), that Weavewing releases do not include.

## Pair over a LAN or private network

Use direct pairing when the other device can reach the host's network address.

On a desktop host, open **Settings → Privacy**, enable **Allow remote devices**,
then create a pairing link using an address the other device can reach. Changing
**Allow remote devices** restarts the desktop app. You can turn it off in the same place.

For a command-line host, choose the local network in `weavewing up`, or run:

```bash
weavewing up --lan
```

For a server in a terminal, run `weavewing serve --lan`. Either way, Weavewing then
accepts connections from your local network and tailnet, so a pairing code is
all that keeps other devices on them out.

If a server is already running, generate a fresh link without restarting it:

```bash
weavewing pair
```

Scan the QR code on your phone or paste the pairing URL into the receiving app:
on web and desktop, **Settings → Environments → Connect a device or computer**,
then **Another computer** and **Link or address**; on mobile, **Settings →
Environments**. A loopback address such as `127.0.0.1` reaches only the device
opening the link.

On a computer with the desktop app, you can open the printed `t3code://pair`
app link instead. The desktop app asks you to confirm the server address, then
adds it.

If your HTTPS endpoint uses a certificate from your own certificate authority,
install that CA on Android as a **CA certificate** in its security settings; the
Android app then trusts it.

Pairing authorizes that device for future connections. Use a fresh one-time link
for each new device; you do not need the original token to reconnect. A link
created in Settings can be copied only while the window that created it stays
open. If you close it, create another link to share.

### Pair a phone with trusted computers

In **Settings → Environments → Connect a device or computer**, choose **A phone,
tablet or browser**. Choose the first computer and the permissions for this phone,
then select any additional computers under **Pair with trusted computers too**.
The list uses **Trusted together** and shows computers where this app can create
a pairing grant and has a shareable address. All computers in the invitation
must share one trusted group and permit the phone's selected permissions.

Scan the QR code in the phone's **Add environment** screen, or paste the pairing
invitation into **Address**. Check the computer names and addresses, then tap
**Pair computers**. Each computer issues its own one-time grant and can revoke
the phone's access independently. A computer already saved on the phone keeps
its existing grant.

The invitation screen shows when the first of its grants expires and hides the
invitation at that point. **Revoke all** asks each computer to cancel its unused
grant. If a computer reports that it had no unused grant left, the screen names
it. That grant may already have been used to pair a device, and revoking a grant
does not sign that device out. To check or remove a device's access, open
**Settings → Environments** from a connection that can view and manage access
on those computers. If a revoke request fails, the screen names the computer and
offers a retry.

### Reach one machine several ways

A machine can have more than one route: LAN, Tailscale, another VPN, a public
URL, SSH, or T3 Connect. Tailscale shares its `100.64.0.0/10` address range with
other VPNs such as Cloudflare WARP, so an address in that range shows as VPN
unless the machine confirms it is on Tailscale. To add a route, choose **Add
route** in the machine's route list, or next to it in the T3 Connect list.
A pairing link for a saved machine is refused when it comes from an address
that machine does not have yet; add that address with **Add route** instead.
Pairing again over an address the machine already has still works. A new route
is placed by speed, in that order, and you can reorder routes at any time.

While connected through T3 Connect or a paired address, Weavewing also learns the
machine's current LAN and Tailscale addresses and adds them as routes, so
pairing once through T3 Connect is enough to use the LAN at home. When the
machine's LAN address changes, for example after it joins another Wi-Fi network,
the learned route follows it. The machine must allow network access for its LAN
address to be learned: **Allow remote devices** in Settings → Privacy in the desktop app, or the
[local network](./background-service.md#local-network-access) choice in `weavewing up`.
You can reorder a learned route, but not remove it; it
goes away with the route it was learned through, or when the machine stops
reporting that address.

Weavewing connects over the first route that answers. Away from home, a LAN
address that does not answer is checked briefly and skipped. It is only tried
again, after the other routes, if none of them connect. While connected over a
later route, Weavewing checks the earlier ones when your network changes, when you
return to the app, and every minute, and moves back as soon as one works.

On web and desktop, select the route count under the machine's name in
**Settings → Environments** to see its routes. Drag a route to change the order,
or remove it. On mobile, open the machine under **Settings → Environments** and
choose **Edit**. Signing out of T3 Connect removes only that route; a machine
you can still reach another way stays saved.

Open **Permissions** next to **Routes** in web or desktop, or **Your permissions**
in the mobile route details, to see what your current connection can do on that
environment. For a remote environment, this is in its route details. Permissions
shown there apply only to the route marked **In use**; other routes are not
checked. Direct pairing and T3 Connect have separate sessions and may grant
different permissions.

### Choose a preferred machine

On web and desktop, **Settings → Environments → Preferred machine** sets where new
work starts when you have not picked a machine: threads without a project, the default
copy of a project that exists on several machines, and the first choice when adding a
project. **Automatic** keeps the app's own server first. A machine you pick wins, a new
thread in the current project stays on that project's machine, and existing threads
never move. If the preferred machine is offline, Weavewing asks you to choose another
instead of starting the work elsewhere. The choice is saved separately in each client;
mobile keeps its own selection.

### Balance new threads across machines

Auto balance is off by default. On web and desktop, enable it in
**Settings → Environments → Load balancing** to automatically choose a machine for
new threads in projects grouped across connected environments. The section
appears once two or more machines are switched on.
Each machine starts at **Normal**. Choose **Prefer** to favor it when it has CPU and
memory available, **Less often** to reduce its share, or **Manual only** to exclude
it from automatic selection. These are preferences, not fixed traffic percentages.
Preferences are saved separately in each client.

The composer checks eligible machines when choosing a draft's environment, then keeps
that choice stable. Choose **Auto balance** again to check current resources, or choose
a specific machine to override it. Choosing a branch or worktree also keeps the draft
on that machine. Existing threads stay where they started. If resource checks are
unavailable or all eligible machines are full, choose a machine manually to continue.
Mobile keeps its manual environment selection.

### Tailscale HTTPS

Join both devices to the same tailnet. In the desktop app, enable **Tailscale
HTTPS** in **Settings → Privacy**. Turn it off there to remove that route.

Your tailnet needs MagicDNS and HTTPS certificates enabled; see
[Tailscale's HTTPS setup](https://tailscale.com/docs/how-to/set-up-https-certificates).
On Linux, Weavewing also needs permission to manage Tailscale; see
[operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)
for non-root users. If any of these is missing, Weavewing still starts but can't
add the HTTPS route.

To start a command-line server with Tailscale HTTPS:

```bash
weavewing serve --tailscale-serve
```

For an already-running server:

```bash
weavewing pair --tailscale
```

The pairing link uses an address such as `https://machine.tailnet.ts.net/`.
The mapping created by `pair --tailscale` persists across restarts. Remove its
default-port mapping with:

```bash
tailscale serve --https=443 --set-path=/ off
```

If that port is already in use, choose another with
`--tailscale-serve-port`. See `weavewing pair --help` for other pairing options.

### Pair from your tailnet without copying codes

Each machine can serve a pairing page to your own Tailscale devices. Turn on
**Tailnet pairing** in **Settings → Privacy** for every machine you want
to reach. On your phone or laptop, open and bookmark
`http://<tailnet-ip>:<port>/tailnet`, for example
`http://100.101.102.103:3773/tailnet`. The full MagicDNS name, such as
`http://desk.tailnet-name.ts.net:3773/tailnet`, also works; the short name does
not. The page lists that server and the
Weavewing servers it finds on your other online machines; tap **Pair** on one, then
**Create pairing link**.

If your phone is already connected to a machine with Tailnet pairing enabled
and has a direct Tailscale route to it, open **Settings → Environments → Add environment → Find computers on Tailscale**
to reach this page.

The link works once and expires in five minutes. In the
mobile app, copy it, then paste it into **Address** under **Add environment**.
On a computer, **Open in Weavewing desktop** adds it directly, and the QR code
works from another device's **Add environment** scanner.

Each server asks Tailscale who the device is. By default only the Tailscale
login that owns that machine can pair; list other logins under **Allowed
Tailscale logins**. A machine logged in to Tailscale with a tag belongs to no
person, so on it you must list the allowed logins before anyone can pair.
Tagged devices and devices shared from another tailnet can never pair, and a
machine cannot pair with itself this way. Use the plain tailnet address: the
page is not served over Tailscale HTTPS, T3 Connect, or a LAN address. A server finds others on ports 3773 and
3774 and its own port; other ports go in `tailnetConnect.discoveryPorts` in its
`settings.json`.

### Connect to a Windows desktop's WSL environment

Windows and WSL are separate environments with their own projects, threads, and
pairing links. In the Windows desktop app, open **Settings → Environments →
Connect a device or computer**, choose a phone, tablet or browser, pick the WSL
server under **It may use**, and create a link. Choose its Tailscale address.
On the other laptop or phone, add that link as described in
[Pair over a LAN or private network](#pair-over-a-lan-or-private-network). Both
devices must be connected to the same Tailscale network.

The WSL environment keeps the port it first started on, so saved links keep
working after the desktop app restarts, including when you switch between
running WSL beside Windows and running WSL only. The Windows startup scan leaves
that port free even when WSL is disabled. If another program holds it while
running WSL beside Windows, stop that program, then select **Retry WSL backend**
in **Settings → Environments**. WSL tries the same port while the Windows
backend keeps running. In WSL-only mode, free the port and restart the app.
To let WSL choose a new port, quit the desktop app, remove `wslBackendPort` from
`desktop-settings.json` in the Windows `userdata` folder, and pair your devices
again. Linked environments follow WSL to its new port if it lands within a few
ports of the old one, so they need no new link.

Use the WSL environment's port and pairing link. A link for Windows connects to
Windows even when both environments run on the same computer. Windows' Tailscale
HTTPS setting exposes the Windows environment, so that HTTPS address may lead to
Windows rather than WSL. Plain HTTP pairing works in the desktop and mobile apps
or a browser opened directly on the WSL server. The hosted app requires HTTPS.

If no Tailscale address is offered or it does not answer from the other device,
check WSL networking and the Windows firewall. A `127.0.0.1` address works only
on the host computer.

### Hosted web app

Upstream T3 Code hosts a web app at [app.t3.codes](https://app.t3.codes). It needs an HTTPS endpoint. It connects directly
to your server; a hosted pairing link does not make an unreachable backend
reachable or convert HTTP to HTTPS.

For a plain HTTP LAN endpoint, use the direct pairing URL in a browser that can
open it, or pair from the desktop app. On mobile, an IP address entered without a
scheme uses HTTP, so include `https://` when your server uses HTTPS.

## Desktop-managed SSH

In the desktop app, open **Settings → Environments → Connect a device or
computer**, choose **Another computer** and **SSH**, and enter a host or SSH alias
such as `user@example.com`. Weavewing starts or reuses a server there and opens
the port forward for you. Projects, provider
credentials, and agent work stay on the remote machine.

If the Weavewing desktop app is open on that computer, the connection uses the
app's server and installs nothing. Otherwise the remote
host must be Linux or an Apple Silicon Mac with `curl` or `wget`, `tar`,
`sha256sum` or `shasum`, and [provider setup](./install.md#providers). The
first launch downloads the server matching your app's version to
`~/.t3/runtime` on the host, so it takes longer than later ones.
Provider CLIs must be on the `PATH` of a non-interactive login shell there;
check with:

```bash
ssh user@example.com 'sh -lc "command -v claude codex"'
```

If SSH reconnecting fails after an app update, retry the launch once. Removing
the connection stops a server that Weavewing launched; a server that was already
running is left alone.

Each desktop app keeps one session on the host for its SSH connection and reuses
it when it reconnects. Remove sessions you no longer use from the host's access
list: expand it under **Settings → Environments**. On a headless host, use
`weavewing auth session list` and `weavewing auth session revoke <id>`. A desktop that can
still sign in over SSH pairs again on its next connect.

Antigravity's Google sign-in finishes with a pasted code, so it works from any device; see
[Antigravity sign-in](./providers-antigravity.md#sign-in).

## Browser on a remote environment

Browser tabs belong to the environment, so you and your agents see the same
tabs from any device. The desktop app shows its own environment's tabs
directly. Every other device, and the desktop app for other environments,
streams them from the host. Agents keep using them while no device is
connected, and `localhost` addresses reach servers on the host.

The first tab downloads a headless Chrome, about 120 MB, into the T3 home. It
is the same browser [HTML renders](html-renders.md) use, so a host downloads it
only once. Some Linux hosts need [setup](#browser-host-setup) before it can
start.

Agent tabs have separate storage and share a Chromium process. Take control before
typing into an agent's tab, then release control when you want the agent to
continue. Read-only connections can watch without changing the page.

While you have control, the tab works with your device: text the page copies or
cuts goes to your clipboard, a file picker on the page opens your device's
picker, and a finished download is offered for you to save. Popups such as
sign-in windows open as their own tabs. Downloads stay on the host until the
tab closes. Audio does not play on your device.

On a phone, tap the floating preview's corner dot to show its controls, then
**Pop into separate window** to keep watching in picture-in-picture over other
apps.

### Local servers

The browser lists ports held by processes your terminals and agents started.
Weavewing reads which process holds each port and never connects to it, so a
listed port opens as `http://localhost:<port>` and might not be a web page. For
an HTTPS server or a specific path, set the **Preview URL** on the project
script that starts it; Weavewing checks that address and opens it as written.

To stop listing ports, set `T3CODE_PORT_DISCOVERY=0` in the environment that
starts the Weavewing server, such as
[`service.env`](./background-service.md#configure-the-service-environment) for
the background service, and restart it. Script preview URLs still appear.

### Browser host setup

macOS, Windows, and Linux desktops run the browser as is. Some Linux hosts need
one-time setup: Ubuntu 23.10 and later block the sandbox the browser runs in,
and minimal images and containers lack libraries it loads. When that happens,
the server says so at startup, and browser tabs and HTML previews show the
command to run on the host:

```sh
sudo weavewing browser setup
```

The server shows the exact line for how you started it, and keeps your `PATH`
when you started it with `npx` and Node is installed only for your user. Where `weavewing` is not on your `PATH`, such as with only the
desktop app installed, it names the full path of the app's own launcher instead. It allows Chrome's sandbox with an AppArmor profile and installs
any missing libraries and system fonts with apt; pages that load without text
can mean the host has no fonts. It is safe to run again, and each run reloads
the AppArmor profile: run it again if the browser reports a blocked sandbox on a
host restored from an image or snapshot, where the profile can be on disk
without being loaded. Without `sudo`, it only reports what it would change.

The browser runs in Chrome's sandbox by default. Chrome cannot start that sandbox
as root. If your T3 server runs as root, run it as a nonroot user to keep
sandboxing enabled. `weavewing browser setup` does not fix this root restriction.

If you need to run as root, or cannot enable the sandbox on your host, set
`T3CODE_SERVER_BROWSER_SANDBOX=0` in the **T3 server's environment** and restart
the server. This disables Chrome's sandbox. For a manual launch:

```sh
T3CODE_SERVER_BROWSER_SANDBOX=0 t3 serve
```

For a systemd service, add `Environment=T3CODE_SERVER_BROWSER_SANDBOX=0` under
`[Service]` in its configuration, run `sudo systemctl daemon-reload`, then restart
your T3 service. Setting the variable in an agent's terminal does not change the
environment of an already running T3 server.

## Connect an outside agent

Claude Code, Codex, ChatGPT and other agents Weavewing did not start can drive
threads on an environment through its MCP server. See
[outside agents](./outside-agents.md) for setup.

## Link another environment

Link two machines, such as your laptop and a VPS, and agents on one can work on
the other: launch, message, wait on and stop its threads, answer their
questions, and manage its queues, projects and scheduled tasks.

Linked environments is a beta. Turn it on for both machines in **Settings →
Labs**; on mobile, **Settings → Labs** lists each connected machine. While it is
off on either machine, agents start nothing over a link between them. A task
already running on the other machine still finishes, and if that machine has it
off, its result arrives once it is back on.

Open **Settings → Environments** on a device that reaches both machines.
**Who can reach what** has one square for each direction, such as from your
laptop to the VPS. Click a square to see both directions, then pick **View only**,
**Ask before changes**, **Full access** or **No access**. Lowering or removing
access applies at once. A new link or a higher level first says what will
happen; this app then gets a pairing code from the receiving machine and links
again with it. That takes full access to both machines from this app. A lock on a
column means this app does not have full access to that machine; change it from
a device that does. **Connect a device or computer → Another computer** links a
new machine both ways in one step.

Without full access to the receiving machine, create a link there under
**Settings → Environments → Connect a device or computer** and use its code from
a terminal: `weavewing environment link <address> --pairing-code <code> --access <mode>`.

Machines with Full access to each other in both directions are listed under
**Trusted together**. Lowering any one of those links takes that machine off the
list. **No path** means the receiving machine has no address the other one can
reach, for example a server this app reaches only over SSH.

You can also ask an agent to link a machine by name, such as "delegate this to
my vps". It shows a card in the thread where you pick the machine the same way
and the access, then approve. An address the agent gives that this app does
not know for one of your machines also needs a pasted code. Paste one only for
an address you trust: the code is sent there.

- The access you pick is the most agents from this machine may do there. An
  agent also never gets more there than its own mode here.
- Threads a link starts are marked **From** and this machine's name there.
- A full-access link works there like that machine's own agents. Below full
  access, the link's agents can change only threads it started, not that
  machine's own threads, projects or settings, and they skip its project setup
  scripts.
- The link shows up in the other machine's access list in **Settings →
  Environments**. Remove it there to end it. Linking again replaces this
  machine's previous session there.
- **No access** on a square ends the link and forgets it on the linking side.
  When a server on this computer gives up its own access to another machine, the
  app asks first, because getting it back needs approval on that machine, or SSH.
- Once the other machine refuses the link, after a removal, its square shows it
  as refused, even though that machine still answers.
- Links last 30 days. Pick a level again on an expired or refused link to renew
  it with a new pairing code.
- When the other machine stops answering at a link's address, the link looks for
  it on ports within 8 of that address on the same host. This covers a desktop
  app's server or WSL environment that came back on another port after a
  restart or reinstall. The link sends its
  credential only to a port that answers as the same environment, and keeps
  that address from then on. When no port answers, the agent's error names the
  address it tried.

An agent can also hand a task to a linked machine with `delegate_task`: it runs
there as an ordinary thread, in the project with the same repository (or the
one `target.projectId` names), and this thread wakes with its result when it
ends, as for any delegated task. It keeps following the task across restarts.
If the other machine revokes the link, or the link is removed here, the task
fails with that reason.

### Continue a thread on another machine

Open the thread's menu and choose **Continue on another machine**. Pick a linked
machine with write access. The destination opens the user and assistant
messages in a fresh session in its project for the same repository. The thread
keeps its provider and model when the destination has that provider set up,
signed in and turned on for the project; otherwise it takes the project's
default provider, then the machine's. When none of those can run it, the
handoff is refused with the reason for each. It keeps its runtime mode, such as
full access, unless the destination project's default runtime mode or the
link's access is narrower; then it takes the narrowest, and the destination
thread says so. The thread's own records go with
the messages: its question cards, answered and open, with their Q-numbers, its
checklist, every version of its artifacts, its notes, and the pull requests
linked to it, as links. Open questions stay open on the destination, where you
answer them as before. A link whose URL names a different pull request than it
claims stays behind, and the destination says how many. The thread stays open
on the source when its records change while they are sent, or when the
destination already holds other records for it. Attachments and turn checkpoints stay on the source
machine. A thread with more than 12,500 messages, more than 16 MiB of message
text, more than 64 MiB of tool output or more than 64 MiB of records is too
large to hand off.

When the destination has no project for the repository, it adds one before the
source stops or sends anything, as long as the link is paired with full access:

- A Git checkout of the same repository at `~/code/<repository>` becomes the
  project. **Settings → Threads → Add project starts in** on the destination
  replaces `~/code` when it is set.
- When that folder does not exist, the destination clones the repository's
  origin with its own Git credentials, then adds it. It clones only an `https`,
  `ssh` or `user@host:path` origin, gives up after 10 minutes, and moves the
  clone into place only once it is complete and is the same repository, so the
  folder never holds part of a clone. The dialog says it may be preparing the
  project, because a first clone can take minutes.
- A folder there that holds anything else, such as another repository or files
  that are not a checkout, is left as it is, and the handoff is refused with
  the folder's path.

Over a link below full access, add the project on the destination first.

A handoff, a delegated task or an Xwing pull finds the other machine's project
by repository only when that machine names a fork by its own origin. An older
version can match a fork to its upstream or to another fork, so it is refused
with "Update Weavewing on <machine> first." Naming the destination project
still works. Update both machines before relying on this: a machine that asks
checks the other one's version, but an older machine that asks does not, and
can still pick the wrong project when it names one for a handoff or task.

Over a link paired with full access, the thread's work goes with it:

- **The branch.** Commits the source's origin does not have travel over the
  link, and nothing is pushed. The destination checks the branch out in a new
  Xwing environment. When it already has a branch of that name, the work lands
  on `<branch>-from-<machine>-<commit>` instead, and the thread says so. A
  thread on the project's default branch in the main checkout gets a new branch.
- **Uncommitted edits.** They arrive as uncommitted edits in the new checkout.
  The source checkout is left exactly as it was. Ignored folders such as `.t3/`
  stay behind.
- **Evidence folders.** Each `~/.xwing/evidence/projects/<project>/<work>/` or
  `~/.xwing/evidence/envs/<session-id>/` folder the thread's edits or commands
  wrote to is copied to the destination once the checkout is in place, along
  with the thread's own Xwing environment `.evidence` folder when it ran inside
  one. Environment-owned evidence from the thread's own environment (and from
  carried sibling environments) is remapped into the new destination
  environment's `~/.xwing/evidence/envs/<dest-session-id>/` folder so it appears
  directly under `<dest-env>/.evidence`. Project evidence and evidence belonging
  to other unowned environments keep their source paths under
  `~/.xwing/evidence/`. Legacy `~/evidence/` folders and older `T3EVIDENCE1`
  archives are no longer transferred; upgrade both machines and run `xwing env migrate`
  before handoff. A project folder the thread only read stays behind.
  Files the destination already has are kept as they are. Database copies
  (`*.sqlite*`, `*.db`, `*-wal`, `*-shm`), app builds (`*.ipa`, `*.dmg`,
  `*.app`, `*.apk`, `*.aab`), files that usually hold credentials (`.env`,
  `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `*.p12`, `.npmrc`,
  `.netrc`), `.git` and `.t3` folders, files over 25 MiB and anything past
  10,000 files stay behind, and the destination thread counts them. Symlinks
  are never followed (except verified Xwing `<env>/.evidence` aliases), and a
  file with more than one name (a hard link) stays behind.
- **Scratch folder (`.scratch/`).** When the thread ran inside an Xwing
  environment, its env-local `<env>/.scratch/` directory is copied into
  `<dest-env>/.scratch/` once the destination environment is bound, using the
  same safety boundaries as evidence: real directory only (symlinks and hard
  links are never followed), no secrets, no databases, no app builds, no `.git`
  or `.t3` folders, up to 25 MiB per file and 10,000 files, and never
  overwriting existing files on the destination.

- **Context carry and the Claude or Codex session.** **Context carry** in the dialog uses the same
  four choices as provider and folder moves: **Whole conversation** (the default), **Messages
  first**, **Summary**, and **Recent**. With **Whole conversation**, the thread's native Claude or
  Codex session goes too when files travel, so its next turn resumes with the earlier tool calls
  and reasoning instead of starting fresh from the message text. The destination writes it into its
  own Claude or Codex home under the new checkout, and runs it on the same provider instance when
  it has a usable one, otherwise the project's default or the first usable instance of that
  provider. Only the conversation goes: the session runs under the destination's own model,
  permissions and instructions, in the new checkout, and the source's settings, modes, tool lists
  and workspace folders are left out.

  The session goes only while its provider process is not running on the source. When no turn is
  running, the handoff closes the process the provider keeps open between turns, as Claude Code
  does, then carries the session. A session over 100 MiB, or with a file over 64 MiB, stays behind,
  as do one whose provider process another thread is using, one with a rollback or rewind it has
  not taken yet, one that changes while its files are sent, and a forked Codex session. A rewind's
  summary of the turns it removed always goes with the message text. When the session stays behind
  or cannot be restored, for example because the destination already has a session with that id,
  its files did not arrive, or it has no usable instance of that provider, the destination thread
  continues from the saved conversation text (carrying **Whole conversation** by default, which you
  can still adjust before sending) and says why. If the restored session is gone when the next turn
  starts, that turn gets the message text instead. Other providers always continue from the message
  text.

A session transcript holds what the agent read, which can include secrets such as `.env` files or
tokens in command output. It travels only over the link to your own linked machine and lands in
that machine's provider folder. Choose **Messages first**, **Summary**, or **Recent** in **Context
carry** to keep the native session on the source machine and carry that choice on the destination's
first turn (you can also adjust it from the pending handoff row on the destination before sending);
an agent's `t3_thread_transfer` handoff accepts `contextCarry` for the same choices or
`nativeSession: "skip"` to leave the session behind while keeping **Whole conversation** text.

- **Other Xwing environments.** An environment the thread worked in besides its
  own, named by a path in its file changes or commands (including `cd <path>`,
  `git -C <path>` and `env -C <path>`), goes too when it is active and holds
  unpushed commits or uncommitted edits. Each lands in a new Xwing environment
  of its own on the destination, rebuilt as an Xwing pull would (including its
  remapped `.evidence` and env-local `.scratch/`), and no thread is bound to
  it. The source environment is left exactly as it was. Only active
  environments inside `~/.xwing/envs` count (in-place archived environments have
  dehydrated worktrees and stay on the source until restored), and a checkout
  that links out of that folder stays behind. A handoff carries at most 10 such
  environments, each with work in at most 20 repositories, and refuses a thread
  with more before it stops anything. When one does not arrive or land, the
  destination keeps everything else and says why, and the thread stays open on
  the source; continuing it again finishes the rest.

The destination thread's notice lists what came: the branch and where it is
checked out, each other environment and its new path, how many evidence files
(and the new `<dest-env>/.evidence` path when environment-owned evidence was
remapped), how many scratch files and their `<dest-env>/.scratch` path, the
records, and the provider session. It counts the evidence and scratch files
that stayed behind and names the first three. It also names the other Xwing
environments that stay on the source: those with nothing unpushed or
uncommitted, archived ones, and any whose work could not travel. To bring one
over later, ask an agent on the destination to pull it. When the destination
has its own link to the source, the notice also shows a copyable
`t3_xwing_environment_pull` call for each of the first five whose ids are plain
letters, digits, `-` and `_`.

### Pull an Xwing environment from another machine

An agent can copy an active Xwing environment from a linked machine to this one
with `t3_xwing_environment_pull`. Pulling copies every repository in the
environment that has a project on this machine, matched by repository like a
handoff, along with the environment's `.evidence` (remapped into the new
destination environment's `~/.xwing/evidence/envs/<dest-session-id>/`) and
env-local `.scratch/` directory under the same safety filters as a handoff.
Each repository brings its branch, the commits its origin lacks and its
uncommitted edits. They land in one Xwing environment here, with the edits
still uncommitted. Nothing is pushed, and a branch name this machine already
has gets the same `<branch>-from-<machine>-<commit>` name as a handoff. The
other machine's checkout and branch stay as they were; the pull records the
edits there only as a hidden ref, as a handoff does. No thread moves into the
environment until you or an agent picks it, for example with
`t3_xwing_environment_select`. If the target environment on the source machine
is archived in place, its worktrees are dehydrated and cannot be pulled
directly; the refusal says so, and you can restore it on the source machine
first and pull again.

Some repositories are left out, and the result says why for each:

- one with no project on this machine;
- one with several projects here that are separate clones, until you archive
  all but one;
- two or more copies of one repository in the source environment, which would
  share one checkout here.

A pull can also stop partway, for example when Xwing fails to add one
repository. The result lists what landed and what failed, and names the
environment as soon as it exists. Pulling the same environment again finishes
the job in that same environment, found by its id, so renaming it in between
is fine. When that environment has been deleted, the retry says so and pulls
nothing, and the pull after it starts a new environment; when it is archived,
restore it first.

On a retry, a repository that already landed still counts as pulled only while
its checkout is on the pulled branch and holds exactly the pulled work. One
that has changed since is reported and left as it is. Each repository that has
not landed yet is checked out, or its edits are restored into a checkout an
earlier attempt made. A checkout that already holds other work is never
overwritten. The result then says to save any local edits there, delete that
environment here and pull again. Once a pull finishes, the next pull of the
same environment makes a new environment.

This machine fetches the work over its own link, so it needs a link to the
other machine paired with full access, and both machines need a version that
can pull. A link only in the other direction is not enough. To find an
environment there, an agent calls `t3_xwing_environment_list` with that
machine's `environmentId` and no project.

When the files cannot go, the dialog says **Conversation only** and why before
you continue: the link is not paired with full access, the destination runs an
older version, does not use Xwing environments, or has Git older than 2.48, the
checkout has no Git remote, or the work holds Git LFS files or submodule
changes. You can then continue with
the conversation alone. An agent's `t3_thread_transfer` handoff is refused for
the same reasons unless it passes `workspace: "skip"`.

A thread that is still working, waiting on an approval or question, or running
background work or subagents offers **Stop and continue** instead. The other
machine first confirms it can take the conversation, so a handoff it would
refuse stops nothing. Then the thread stops, dismissing any question left
over from an earlier turn, and uses Force stop on the same turn when Stop does
not end it within 10 seconds. The thread stays where it is, and the dialog says
why, when it changes while the other machine checks it, when a new turn starts
during the stop, or when it still does not stop. The other machine must run a
version with this check.

A thread with a queued message you sent cannot move until you send or remove
that message. The dialog says so and leaves the machines disabled. Queued
notifications, such as a finished task's result, do not block it: Stop cancels
them with the rest of the work.

The source moves to Archived after the destination saves the conversation and
confirms it checked out the files that were sent. When the checkout fails, the
destination keeps the conversation and says what went wrong, and the source
stays open with its files; continuing again resumes the checkout on the same
destination thread. Once the destination has checked out the files, it refuses
a later handoff of the same conversation with changed files or evidence, so
newer work is never left behind on an archived thread.
Open the archived thread to see where it went, or restore it to continue the
original thread. To bring newer messages back, use **Continue on another
machine** on the destination thread and pick the original machine. That needs a
link in the other direction.

### Pull a thread to this machine

An agent on this machine can bring a thread over from a linked machine, for
example when you ask it to "pull my reconnect thread from the PC". It calls
`t3_thread_transfer` with `action: "handoff"`, the other machine as
`environmentId` and this machine as `destination`. The other machine then hands
the thread off exactly as **Continue on another machine** does there, with the
same checks, the same **Stop and continue** behavior, and the same archive once
this machine confirms what arrived.

- The other machine sends a pulled thread only to the machine that asked: the
  environment that machine declared when it linked, which the link records. A
  request cannot name another destination. The declaration itself is not
  checked, so link only machines you trust.
- Asking needs this machine's link to the other one paired with full access.
  The thread then travels over the other machine's link back to this one, so
  that link must exist too, with full access for the files to come along.

## Manage or revoke access

**Settings → Environments** lists who comes in to each server, the pairing
links it has handed out, and what it reaches elsewhere. With full access to a
server, remove a device or link there, or revoke an unused pairing link to
prevent new pairings. On mobile, open an environment, choose **Show clients and
links** under **Clients with access**, and tap **Revoke** on another client; it must
pair again to reconnect. On a direct bearer connection, **Sign out everyone
else…** below the list ends every other session on that server and keeps
your current phone session signed in. It removes trust for other T3 Connect
devices. Pending Connect requests from other devices are canceled. While **Require approval for new devices** is off, a T3 Connect
device can sign straight back in. Ordinary unused pairing links keep working.
The **Unused pairing links** list shows each link's permissions and age, and
**Revoke** there stops new pairings with that link. Manage new T3 Connect requests
in the approval prompt.
**Create pairing code** there issues a one-time code from your phone. The default
is **View only**. **Full access** is available when your connection holds all
standard permissions. Tap **Copy code** to put it on the clipboard. On the other
device, enter it in **Add environment** along with an address that device can
reach. An unused code remains valid until it expires or you revoke it in
**Unused pairing links**, even after you leave the code screen.
**Devices** lists your phones, browsers and outside agents
with the servers each one uses. A device keeps the level it paired with; pair it
again to change it. Command-line management is available through
`weavewing auth --help`.

A desktop app with **Local environment** off manages a background service on the
same machine the same way. Its T3 Connect link is under **Settings → Privacy**.

A session with an open connection stays listed after its access credential
expires.

To choose a token's permissions, pass `--scope` once for each scope you want:

```sh
weavewing pair --scope orchestration:read --scope relay:read
```

The selected scopes replace the default permissions. The same option works with
`weavewing auth pairing create` and `weavewing auth session issue`; each command's
`--help` lists the available scopes. Without `--scope`, pairing tokens and issued
bearer sessions get every permission, including managing access and T3 Connect.
A terminal or a full-access agent on the host can reach those as well, so a
client that should not manage access also needs to go without `terminal:operate`
and `orchestration:operate`.

To change an existing client's permissions, create a fresh pairing link with the
scopes it needs. In a browser opened directly on the environment, open that link
to replace the browser's current grant. On mobile, use **Add environment** with
the fresh link or code; in web or desktop, use **Settings → Environments →
Connect a device or computer → Another computer**. Pairing the same environment
replaces its saved grant. Reconnecting alone does not change
permissions.

Grouping checkouts does not combine their permissions. Shared project settings
require `orchestration:operate` on every member environment; actions on one
checkout use that checkout's permissions.

`source-control:write` covers direct Git and pull request changes made from the
client: pushing, switching or creating branches, cloning, and removing
worktrees. It does not restrict what a task does. Starting a task in a new
worktree still creates that branch and worktree with `orchestration:operate`,
and the agent it runs can use Git however the environment allows.

Settings changes, provider management, environment maintenance, access
management, and T3 Connect management can each be granted separately. New
pairings without `--scope` include all of them. Existing clients keep the
permissions they paired with and can stay connected after an update, but newly
separated features may require pairing again with the permissions they need.
Older clients may show controls that the server denies. Create a fresh pairing
link to change a client's permissions.

`filesystem:read` allows browsing host files, opening workspace files, and viewing
local changes. Add `filesystem:write` to allow editing files or saving plans to
the workspace. These scopes control direct file access from the client. Editing
files outside the workspace through a grant also requires `terminal:operate`,
because shell and git configuration files can run commands. A client without it
cannot create or remove grants, or save through a grant another client created.

In a build configured for T3 Connect, to remove an environment from it, open your account menu's **T3 Connect**
page, or **Settings → T3 Connect** on mobile, and choose **Deregister**. This
revokes its cloud access and frees its host space even when the environment is
offline or has been wiped. When T3 Connect rejects a host's link, the host
shows that it was removed from T3 Connect. To link it again, turn on
**T3 Connect** in **Settings → Privacy** on a desktop host, or run
`weavewing connect link` on a command-line host and then restart Weavewing there. A
command-line host that released its tunnel when it last stopped may link itself
again on its next start; run `weavewing connect unlink` on that host to keep it off.
Removing an environment from a device's connection settings only forgets it on
that device and doesn't change your T3 Connect account. A device keeps a saved
environment after it's deregistered until you remove it from that device.

When idle tunnel cleanup is enabled, T3 Connect removes a linked environment's
tunnel after it stays offline for several minutes. The environment stays linked
and keeps the same address. When the host starts again or wakes, T3 Connect
creates a replacement tunnel on its own. You do not need to pair again. Cleanup
usually runs five to ten minutes after the tunnel goes down.

T3 Connect also removes the tunnel of an environment running an older version of
Weavewing once it has been offline for seven days. That environment shows a message
asking you to update. Start Weavewing on that computer and update it to the latest
version; it reconnects at the same address without pairing again.

On a command-line host, `weavewing connect unlink` disables exposure while retaining
your login; `weavewing connect logout` also clears that login. Background-service
[removal](./background-service.md#manage-the-service) is separate.

Treat pairing URLs and authorization codes as passwords. Do not include them in
screenshots, logs, or bug reports.

## T3 Connect

T3 Connect is upstream T3 Code's hosted service. It works only in a build configured
for it; Weavewing releases are not, and `weavewing up --connect` reports that T3 Connect is
unavailable in this build. The rest of this section describes upstream's service.

T3 Connect makes an environment available to your other devices without setting
up router forwarding. In the desktop app on the host, open **Settings →
Privacy**, sign in, and enable **T3 Connect** for that environment.

For a command-line host, run upstream T3 Code's `t3` command, not the one from
Weavewing Releases:

```bash
t3 up
```

It asks how your other devices reach the machine: T3 Connect, the local network,
or both. Choose T3 Connect and follow the sign-in instructions. It then runs
T3 Code as a [background service](./background-service.md).
`t3 connect` is the same as `t3 up --connect`. Run `t3 up` again to change your
choice, and `t3 status` to see it.

Instead of the background service, you can keep the desktop app running with
its local environment enabled. Closing the desktop app's last window stops its
local server. Saving your sign-in alone does not start a server or make the
machine reachable.

On your other device, sign in to the same T3 Connect account and choose the
environment. On upstream's hosted web app (app.t3.codes) home page with no computer added yet, signing
in adds compatible computers linked to your account. Over SSH, the CLI prints a
browser link and a short code. Open the link on any device, confirm the code
matches, and approve. The CLI continues on its own, so you do not need to forward
an OAuth callback port.

T3 Connect renews access credentials when needed without disconnecting a healthy
connection. Pull request diffs and provider settings keep working after the
previous credential expires. A failed renewal affects that request; it does not
disconnect an otherwise healthy conversation.

### Approve new devices

By default, any device signed in to your T3 Connect account can open a linked
machine. To require approval instead, turn on **Require approval for new
devices** with the T3 Connect settings in **Settings → Privacy** on the
host, or when you first set up T3 Connect. Then someone who takes over your T3
Connect account cannot reach the machine from a new device without your
approval. Review the devices that are already approved, described below.

A new device waits and shows a code such as `K7QM-2XFD`. Approve it from a
device that is already connected, using the prompt or **Settings → Privacy**.
Check that the code matches the one on the waiting device. On a
headless host, run `t3 auth connect-device list` and then
`t3 auth connect-device approve K7QM-2XFD`. A request expires after 10 minutes,
and the device asks again when it retries. Deny keeps that device out until its
request expires.

Each device is approved once. Revoke it from **T3 Connect devices** in the same
settings page, or with `t3 auth connect-device revoke <code>`. With approval on,
it has to ask again. With approval off, it can connect again on its own, so
revoking in the app offers to turn approval on first. Devices that connected through T3 Connect while approval was off stay
approved and appear in that list for you to review. A device that has not
connected since you updated T3 Code asks for approval like a new one. Older apps
cannot show the code, so update them before you turn approval on.

### Scripts and agents

`t3 up` asks nothing when you name a choice: `--connect`, `--lan`, or their
`--no-` forms. Choices you do not name keep their settings, and `--yes` takes
the defaults. Without a terminal:

- T3 Connect sign-in prints a URL and a code. Approve it on any device.
- A needed restart runs without asking, and stops running agent turns.
- With nothing set up and no choice named, `t3 up` stops and names the flags.

`t3 status --json` prints the settings. `t3 up --help` lists every flag with
examples.

### More machines with T3 Chat

Each T3 Connect account can link up to 3 machines. Phones and browsers do not
count. A paid T3 Chat plan, which upstream sells, raises the limit to 10 machines with Pro, or 100 with
Premier.

To link T3 Chat, open your account menu on the web or desktop app, go to
**T3 Chat**, and select **Link T3 Chat**. Sign in to T3 Chat in the window that
opens and approve. The new limit applies the next time you add a machine. If you
cancel or downgrade T3 Chat, machines you already linked stay linked, but you
cannot add more until you are under the limit again.

## T3 Connect troubleshooting

In a build configured for T3 Connect, when a T3 Connect connection fails, see
[T3 Connect troubleshooting](./t3-connect-troubleshooting.md). It explains each
error, where the problem is, and how to fix it.

## Using the Desktop App as a Remote Only

If a computer should only drive work running elsewhere, turn off its local environment. In the
desktop app, open **Settings → Environments** and switch off **Local
environment**. Weavewing restarts without a local server: no local agents or terminals run, WSL
backends stay off, and other devices can no longer connect to this computer. Your projects,
history, and saved connections are kept, and you keep working through pairing, T3 Connect, or SSH.
If a [background service](./background-service.md) on this computer uses the same T3 home, the
app still treats it as this computer: **Open in** and file reveal for its projects run here,
whichever connection you reach it through.

Switch **Local environment** back on in the same place to restart with your previous local
settings.
