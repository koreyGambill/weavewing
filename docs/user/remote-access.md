# Remote access

Connect a phone, browser, or another desktop app to Weavewing running on a different
machine. That machine must stay running and reachable while you work.

Weavewing pairs directly: over your local network or Tailscale
([Pair over a LAN or private network](#pair-over-a-lan-or-private-network)), over
[SSH](#desktop-managed-ssh), or, from the desktop app, through
[tailcat](#tailcat) when the two machines share no network.

## Pair over a LAN or private network

Use direct pairing when the other device can reach the host's network address.

Every way into a machine is listed under **Settings → Environments → Remote
access**: **Allow remote devices**, **Tailscale HTTPS**, **Tailcat** and
**Tailnet pairing**. The first row shows which routes are on. With more than one
machine, choose which one the section shows.

On a desktop host, enable **Allow remote devices** there, then create a pairing
link. Changing **Allow remote devices** restarts the desktop app. You can turn it
off in the same place.

To pair a phone, tablet or browser, open **Pair a device or add a computer** on the
same page and choose **A phone, tablet or browser**. The next step asks where the
device will connect from: **The same network**, **My tailnet** or **Anywhere**
(Tailcat). A route that is off can be turned on from that step. The link and QR
code then use the route you chose. If you choose nothing, they use the first
route another device can open, and Tailcat when it is the only one. A link is
never made for an address only this computer can open.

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

The command says where to use each link it prints. All of them carry the same
one-time code, so use only one:

- **A web browser**: open the `http` link in the browser you want to connect.
- **An app window**: paste the link into that window, under **Settings →
  Environments → Pair a device or add a computer**, then **Another computer** and
  **Link or address**. This is the sure way to connect one particular window when
  several are open.
- **The installed desktop app**: open the `weave://pair` link.
- **A phone**: scan the QR code, or paste the link under **Settings →
  Environments**. The code is printed only when the address can be reached from
  another device; `127.0.0.1` reaches only the computer the server runs on.

Opening a link does not connect anything by itself. The page or app first names the
window and the computer it is about to connect, and the code is used only when you
press **Connect** or **Confirm**. If a link opens in the wrong window, close or cancel it
and use the same link in the right one.

A `weave://pair` link can also hold a Tailcat address, which may belong to a different
computer. The desktop app names it, and asks again before using it if the link's first
address does not answer.

A development server prints two addresses, because its web address works in a
browser but refuses the desktop app. Paste the first one, the server's own address,
into an app window on the same computer. It prints no `weave://` link, because that
would open the installed app instead of your development window.

If connecting fails, the message says why:

- **This code did not work**: it was already used, has expired, or was mistyped. Run
  `weavewing pair` again for a new one.
- **Could not reach** the address: check that the server is running and that this device
  can open the address. The code has not been used, so you can try again.
- **It does not let this app call it**: the address is running but refuses this app, as
  a development server's web address does. Paste the link printed for an app window
  instead. The code has not been used.

If your HTTPS endpoint uses a certificate from your own certificate authority,
install that CA on Android as a **CA certificate** in its security settings; the
Android app then trusts it.

Pairing authorizes that device for future connections. Use a fresh one-time link
for each new device; you do not need the original token to reconnect. A link
created in Settings can be copied only while the window that created it stays
open. If you close it, create another link to share.

### Pair a phone with trusted computers

In **Settings → Environments → Pair a device or add a computer**, choose **A phone,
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
URL, or SSH. Tailscale shares its `100.64.0.0/10` address range with
other VPNs such as Cloudflare WARP, so an address in that range shows as VPN
unless the machine confirms it is on Tailscale. To add a route, choose **Add
route** in the machine's route list.
A pairing link for a saved machine is refused when it comes from an address
that machine does not have yet; add that address with **Add route** instead.
Pairing again over an address the machine already has still works. A new route
is placed by speed, in that order, and you can reorder routes at any time.

While connected through a paired address, Weavewing also learns the
machine's current LAN and Tailscale addresses and adds them as routes. When the
machine's LAN address changes, for example after it joins another Wi-Fi network,
the learned route follows it. The machine must allow network access for its LAN
address to be learned: **Allow remote devices** in Settings → Environments → Remote access in the desktop app, or the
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
choose **Edit**.

Each time Weavewing connects to a saved machine, it also asks for a proof that only the server you
paired with can make. The result is below the routes on web and desktop, and in the machine's
connection details on mobile:

- **Your paired server last answered a check 5 minutes ago.** It was reachable then. Something in
  between can pass the check on, so this does not say that nobody else sees the connection.
- **On December 29, something else may have answered at this address.** Another program or machine
  may be using it. Check the address, and that your server is running there, before you pair again:
  pairing gives a one-time code to whatever answers.

A check without an answer is not shown. When the machine proves itself, Weavewing signs in without
sending the saved sign-in. When it does not, or runs an older version, Weavewing for now only notes
the result and sends the saved sign-in as before.

Open **Permissions** next to **Routes** in web or desktop, or **Your permissions**
in the mobile route details, to see what your current connection can do on that
environment. For a remote environment, this is in its route details. Permissions
shown there apply only to the route marked **In use**; other routes are not
checked, and each may grant different permissions.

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
HTTPS** in **Settings → Environments → Remote access**. Turn it off there to
remove that route. While **Allow remote devices** and **Tailscale HTTPS** are both
off, the row says whether Tailscale is running on the computer; turn on **Allow
remote devices** to use its address and to set up HTTPS.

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

### Tailcat

[tailcat](https://github.com/tailscale/tailcat) carries connections over
Tailscale's relays, upgrading to a direct path when it can, with no tailnet and
no account. Use it when the desktop or iPhone app has to reach a machine from
any network. Weavewing bundles tailcat in the desktop app, the iPhone and iPad
app, and the command-line download.
Tailcat is a fallback: a machine's LAN, Tailscale, and SSH routes are still
tried first.

To turn it on for a command-line host, run:

```bash
weavewing connect
```

It prints a pairing link and QR code that carry the machine's tailcat address.
The choice is saved, so the server starts tailcat again after a restart, and a
running server picks it up without one. `weavewing status` shows whether
tailcat is on and running, and `weavewing connect --off` turns it off. In the
desktop or web app, use **Tailcat** in **Settings → Environments → Remote
access**; the row shows whether tailcat is running. When you pair a device,
choose **Anywhere**, or choose **Tailcat (any network)** under **Reach this
machine via** on a link you already made. A link also carries the tailcat
address when tailcat is the machine's only working route. Otherwise only those
choices and `weavewing connect` share it. You can keep **Allow remote devices**
off on the host.

The desktop and iOS apps pair through tailcat when you give them a Tailcat
link. An app already paired over another route learns the tailcat route
the next time it connects and can use it when other routes fail. Connection
details show it as **Tailcat fallback**. The address stays the same across restarts. On an
iPhone, a tailcat connection survives a quick switch to another app; once iOS
suspends Weavewing, it closes, and the app reconnects when you return to it.

The tailcat address works like a key to the machine's port: anyone who has it
can reach the server, although they still need a pairing code or a signed-in
session. Share links that carry it only with devices you trust. If an address
leaks, run `weavewing connect --rotate`. The machine gets a new address and the
old one stops working. A desktop that also reaches the machine another way
learns the new address on its next connect; one that reached it only through
tailcat must pair again. The Android and browser apps can't use tailcat routes
yet.

### Pair from your tailnet without copying codes

Each machine can serve a pairing page to your own Tailscale devices. Turn on
**Tailnet pairing** in **Settings → Environments → Remote access** for every machine you want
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
page is not served over Tailscale HTTPS or a LAN address. A server finds others on ports 3773 and
3774 and its own port; other ports go in `tailnetConnect.discoveryPorts` in its
`settings.json`.

### Connect to a Windows desktop's WSL environment

Windows and WSL are separate environments with their own projects, threads, and
pairing links. In the Windows desktop app, open **Settings → Environments →
Pair a device or add a computer**, choose a phone, tablet or browser, pick the WSL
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

In the desktop app, open **Settings → Environments → Pair a device or add a
computer**, choose **Another computer** and **SSH**, and enter a host or SSH alias
such as `user@example.com`. Weavewing starts or reuses a server there and opens
the port forward for you. Projects, provider
credentials, and agent work stay on the remote machine.

If the Weavewing desktop app is open on that computer, the connection uses the
app's server and installs nothing. Otherwise the remote
host must be Linux or an Apple Silicon Mac with `curl` or `wget`, `tar`,
`sha256sum` or `shasum`, and [provider setup](./install.md#providers). The
first launch downloads the server matching your app's version to
`~/.weave/runtime` on the host, so it takes longer than later ones.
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

Revoking a session also closes its open connections, live pictures and speech included. If the
running server doesn't answer or is older, the command says that a connection may still be open and
fails. Some things last a little longer: a link to a file that the device already holds works for up
to an hour, a link to upload one for up to ten minutes, and a transfer that has started finishes. A
phone's picture on another computer can stay until that computer is connected again; if it isn't
within ten minutes, the server gives up and notes it in its log.

Antigravity's Google sign-in finishes with a pasted code, so it works from any device; see
[Antigravity sign-in](./providers-antigravity.md#sign-in).

## Browser on a remote environment

Browser tabs belong to the environment, so you and your agents see the same
tabs from any device. The desktop app shows its own environment's tabs
directly. Every other device, and the desktop app for other environments,
streams them from the host. Agents keep using them while no device is
connected, and `localhost` addresses reach servers on the host.

The first tab downloads a headless Chrome, about 120 MB, into the Weave home. It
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

To stop listing ports, set `WEAVE_PORT_DISCOVERY=0` in the environment that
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
as root. If your Weave server runs as root, run it as a nonroot user to keep
sandboxing enabled. `weavewing browser setup` does not fix this root restriction.

If you need to run as root, or cannot enable the sandbox on your host, set
`WEAVE_SERVER_BROWSER_SANDBOX=0` in the **Weave server's environment** and restart
the server. This disables Chrome's sandbox. For a manual launch:

```sh
WEAVE_SERVER_BROWSER_SANDBOX=0 weavewing serve
```

For a systemd service, add `Environment=WEAVE_SERVER_BROWSER_SANDBOX=0` under
`[Service]` in its configuration, run `sudo systemctl daemon-reload`, then restart
your Weave service. Setting the variable in an agent's terminal does not change the
environment of an already running Weave server.

## Connect an outside agent

Claude Code, Codex, ChatGPT and other agents Weavewing did not start can drive
threads on an environment through its MCP server. See
[outside agents](./outside-agents.md) for setup.

## Link another environment

Link two machines, such as your laptop and a VPS, and agents on one can work on
the other: launch, message, wait on and stop its threads, answer their
questions, and manage its queues, projects and automations.

Linked environments is a beta. Turn it on for both machines in **Settings →
Labs**; on mobile, **Settings → Labs** lists each connected machine. While it is
off on either machine, agents start nothing over a link between them. A task
already running on the other machine still finishes, and if that machine has it
off, its result arrives once it is back on.

Open **Settings → Environments** on a device that reaches both machines.
**Who can reach what** has one square for each direction, such as from your
laptop to the VPS. Click a square to see both directions, then pick **Post to channels**, **View only**,
**Ask before changes**, **Full access** or **No access**. Lowering or removing
access applies at once. A new link or a higher level first says what will
happen; this app then gets a pairing code from the receiving machine and links
again with it. That takes full access to both machines from this app. A lock on a
column means this app does not have full access to that machine; change it from
a device that does. **Pair a device or add a computer → Another computer** links a
new machine both ways in one step.

Without full access to the receiving machine, create a link there under
**Settings → Environments → Pair a device or add a computer** and use its code from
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
- **Post to channels** lets agents from this machine post to the channels you name
  there, with `weave_channel_post` and its `environmentId`, and do nothing else.
  Use it to keep two machines apart, such as work and personal, while one tells
  the other what happened. Changing the channels on that line links again with a
  new code. The receiving machine also lists each Post to channels sign-in on its own
  row, where its channels change in place and the next post uses them. Its posts
  carry this machine's name there, and that machine's agents treat them as
  untrusted. A pasted code for this level must be a `FEEDS-` code from the
  receiving machine.
- Linking again, from any app, the command line or an agent's link card, first
  ends the earlier link there, at the addresses that link already uses; a new
  address never receives its credential. If none of those addresses answers, or
  the other machine cannot end it, nothing changes. If ending it works but the
  new link then fails, there is no link until you link again with a new code.
- Threads a link starts are marked **From** and this machine's name there.
- A full-access link works there like that machine's own agents. Below full
  access, the link's agents can change only threads it started, not that
  machine's own threads, projects or settings, and they skip its project setup
  scripts.
- The link shows up in the other machine's access list in **Settings →
  Environments**. Remove it there to end it.
- **No access** on a square ends the link and forgets it on the linking side.
  Forgetting a link also ends its sign-in on the other machine when that machine
  answers.
  When a server on this computer gives up its own access to another machine, the
  app asks first, because getting it back needs approval on that machine, or SSH.
- If a linked machine was set up anew and so counts as a new one, link it again. Until then its
  agents' messages arrive without a sender, and threads cannot move over the link.
- Once the other machine refuses the link, after a removal, its square shows it
  as refused, even though that machine still answers.
- A link stays signed in while its agents use it, and expires after 30 days
  without use. A link that is expired, refused or about to expire says so in
  words on its row in the **Environment map**, and the map's tab for each server
  it joins carries a warning dot. Select Renew on that row, or beside the pair
  in **Trusted together**, to link again with a new pairing code. Renewing an
  expired or refused link asks first, because it gives the access back. A Post
  to channels link renews by saving its channels again under **Post to channels**.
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

Open the thread menu, the paper-airplane menu or **Location** below the composer.
Choose **Continue on another machine**. Pick a linked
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
answer them as before. Over a link below full access, the destination takes
nothing on the other machine's word. Your messages arrive as from an unknown
sender, and questions you answered or snoozed are open again. Tasks you closed
stay closed but no longer count as closed by you. Every brief and decision says
first that nobody confirmed it, and the agent is told that nothing from before
the move approves anything. What you had answered, noted or decided stays
readable. The text for helpers is marked too. A brief or decision too long for
its mark loses its middle, and the thread's notes keep all of it. Those notes
begin with a line that says they came with the move. A link whose URL names a different pull request than it
claims stays behind, and the destination says how many. The thread stays open
on the source when its records change while they are sent, or when the
destination already holds other records for it. Message attachments and turn checkpoints stay on the source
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
  The source checkout is left exactly as it was. Ignored folders such as `.weave/`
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
  `~/.xwing/evidence/`. Legacy `~/evidence/` folders and older `WEAVEEVIDENCE1`
  archives are no longer transferred; upgrade both machines and run `xwing env migrate`
  before handoff. A project folder the thread only read stays behind.
  Files the destination already has are kept as they are. Database copies
  (`*.sqlite*`, `*.db`, `*-wal`, `*-shm`), app builds (`*.ipa`, `*.dmg`,
  `*.app`, `*.apk`, `*.aab`), files that usually hold credentials (`.env`,
  `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `*.p12`, `.npmrc`,
  `.netrc`), `.git` and `.weave` folders, files over 25 MiB and anything past
  10,000 files stay behind, and the destination thread counts them. Symlinks
  are never followed (except verified Xwing `<env>/.evidence` aliases), and a
  file with more than one name (a hard link) stays behind.
- **Scratch folder (`.scratch/`).** When the thread ran inside an Xwing
  environment, its env-local `<env>/.scratch/` directory is copied into
  `<dest-env>/.scratch/` once the destination environment is bound, using the
  same safety boundaries as evidence: real directory only (symlinks and hard
  links are never followed), no secrets, no databases, no app builds, no `.git`
  or `.weave` folders, up to 25 MiB per file and 10,000 files, and never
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
an agent's `weave_thread_transfer` handoff accepts `contextCarry` for the same choices or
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

On supported machines, the transferred thread brings along its goals, parent
arcs and recorded decisions. These are independent copies. Later edits
stay on the machine where you make them.

Questions keep their link to a goal or arc that moves with the thread.
If that work is paused, its questions stay out of the agent’s restored context
until you resume it. Questions arrive without a tag if the linked work stays
behind or either machine runs an older version without this feature.

A workspace handoff checks linked project files and Markdown artifacts against
the originals before restoring their links and saved summaries. An external
Markdown file can travel as a private, read-only copy of up to 32 KiB. This
requires a full-access link, permission to read the original on the source
and a destination Codex thread with full read access. The copy works offline
and does not follow later edits to the original.

If an attachment cannot be verified, the source thread stays open. Check the
handoff notice before continuing. **Conversation only** omits document links
and their saved summaries, even when an artifact travels with the conversation.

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
`weave_xwing_environment_pull` call for each of the first five whose ids are plain
letters, digits, `-` and `_`.

### Pull an Xwing environment from another machine

An agent can copy an active Xwing environment from a linked machine to this one
with `weave_xwing_environment_pull`. Pulling copies every repository in the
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
`weave_xwing_environment_select`. If the target environment on the source machine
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
environment there, an agent calls `weave_xwing_environment_list` with that
machine's `environmentId` and no project.

When the files cannot go, the dialog says **Conversation only** and why before
you continue: the link is not paired with full access, the destination runs an
older version, does not use Xwing environments, or has Git older than 2.48, the
checkout has no Git remote, or the work holds Git LFS files or submodule
changes. You can then continue with
the conversation alone. An agent's `weave_thread_transfer` handoff is refused for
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
`weave_thread_transfer` with `action: "handoff"`, the other machine as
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
your current phone session signed in. Unused pairing links keep working.
The **Unused pairing links** list shows each link's permissions and age, and
**Revoke** there stops new pairings with that link.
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

When a server takes a device's access away, that device shows **Access removed**
the next time it connects. The threads, lists and settings it saved from the
server stay until you choose **Delete saved data** there. The server
stays listed, so **Pair again** still works. Unsent drafts, queued messages, review
comments and sign-ins in the desktop app's built-in browser stay unless you choose to delete
them too. Tab names, tile themes and checklist starters stay until you remove the
server. A device that never connects again keeps its copy, so revoking access
to a lost device does not erase it. The button also does not cover the page a
server serves itself: clear that site's data in the browser instead.

A desktop app with **Local environment** off manages a background service on the
same machine the same way.

A session with an open connection stays listed after its access credential
expires.

To choose a token's permissions, pass `--scope` once for each scope you want:

```sh
weavewing pair --scope orchestration:read --scope filesystem:read
```

The selected scopes replace the default permissions. The same option works with
`weavewing auth pairing create` and `weavewing auth session issue`; each command's
`--help` lists the available scopes. Without `--scope`, pairing tokens and issued
bearer sessions get every permission, including managing access.
A terminal or a full-access agent on the host can reach those as well, so a
client that should not manage access also needs to go without `terminal:operate`
and `orchestration:operate`.

To change an existing client's permissions, create a fresh pairing link with the
scopes it needs. In a browser opened directly on the environment, open that link
to replace the browser's current grant. On mobile, use **Add environment** with
the fresh link or code; in web or desktop, use **Settings → Environments →
Pair a device or add a computer → Another computer**. Pairing the same environment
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

`channels:post` is not offered here: a Post to channels code also needs its name
and channels, so use `weavewing auth pairing create --label <name> --feed <channel>`.
See [Coordinate with someone else's agents](./outside-agents.md#coordinate-with-someone-elses-agents).

Settings changes, provider management, environment maintenance, and access
management can each be granted separately. New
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

Treat pairing URLs and authorization codes as passwords. Do not include them in
screenshots, logs, or bug reports.

## Using the Desktop App as a Remote Only

If a computer should only drive work running elsewhere, turn off its local environment. In the
desktop app, open **Settings → Environments** and switch off **Local
environment**. Weavewing restarts without a local server: no local agents or terminals run, WSL
backends stay off, and other devices can no longer connect to this computer. Your projects,
history, and saved connections are kept, and you keep working through pairing or SSH.
If a [background service](./background-service.md) on this computer uses the same Weave home, the
app still treats it as this computer: **Open in** and file reveal for its projects run here,
whichever connection you reach it through.

Switch **Local environment** back on in the same place to restart with your previous local
settings.
