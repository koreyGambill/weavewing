# Remote architecture

Each connection joins a client to one environment over HTTP and WebSocket. The
environment owns providers, execution, files, and durable state. Direct access,
Tailscale, and SSH change how the client reaches that server; they do
not introduce another execution model. See
[remote access](../user/remote-access.md) for setup.

## Identity is independent of the route

An environment keeps its ID across server restarts and endpoint changes. Saved
connections are local to a client profile; the server's identity and state are
not. A repository identity can correlate clones across environments, but never
routes work between them. A project and its threads belong to one environment;
an agent reaches another environment's threads only through a peer link.
The canonical key follows the `upstream` remote when one exists, so pull request
features target the repository a fork tracks. A fork also reports its own
`origin`, and clients group and label by that, so a fork never collapses into a
checkout of its upstream.

[Environment ID initialization](../../apps/server/src/environment/ServerEnvironment.ts)
must publish a complete ID atomically. Repair of an empty ID file retains a
recovery file so concurrent or delayed initializers choose the same winner.
Removing that recovery state as ordinary temporary-file cleanup can change the
identity underneath an already-running server.

Advertised endpoints are reachability hints. Only the connecting device can
prove that a route works. In particular, a host's loopback address refers to a
different machine when another device opens it. Endpoint selection must not
silently fall back to loopback when a shareable endpoint is unavailable.

A saved environment holds an ordered list of routes, and the
[driver](../../packages/client-runtime/src/connection/driver.ts) connects over
the first that works. Each direct route is first checked with the public
descriptor, so a saved LAN address that a different machine answers on another
network receives no credential. That check is not proof of a working route:
when every route stays silent, each is still tried. A route that fails to
connect moves on to
the next; only an incompatible server stops the walk, because it is the same
server on every route. While connected over a later route the
[supervisor](../../packages/client-runtime/src/connection/supervisor.ts)
preflights the earlier ones and replaces the session when one would connect.
Preflight includes authorization so a route that answers but rejects this
client never costs a working session; a route that still fails afterwards is
held back for a cooldown so a flaky network cannot bounce the connection.

A connected server reports the LAN and tailnet addresses it is bound to, and the
client saves them as learned routes. A learned route reuses the paired bearer token of
the route it was learned over. A paired token only learns a plain HTTP address off the tailnet
when it was itself paired over plain HTTP, so a token paired over HTTPS never
starts travelling unencrypted. Learned routes the server stops reporting are
dropped, which is how a changed LAN address replaces the old one; routes the
user saved are never touched. The reported addresses are hints like any advertised endpoint, so a
learned route still has to answer as this environment before it is used.

A background service with no configured host is what makes this work for
headless machines. It listens on every IPv4 interface and closes each
connection unless both addresses of the direct peer are loopback, private, or
tailnet IPv4. That keeps a VPS's public address closed, including a cloud VM
whose public address is NATed to a private interface. It is not a firewall:
Tailscale Serve and tailcat reach the server over loopback by design, and a
proxy that rewrites the source address looks private. One listener per address would
miss a DHCP change, and the wildcard keeps the reported addresses current.

Pull request routing trust covers the whole route list. Adding or changing a route
revokes it; reordering does not, because the same addresses remain trusted.

## Tailcat is a remote route that arrives over loopback

[`Tailcat`](../../apps/server/src/tailcat/Tailcat.ts) runs `tailcat serve`
while the `tailcatEnabled` server setting is on, and follows a change to it
without a restart; `weavewing connect` writes that setting through the
settings file the server watches. tailcat accepts WireGuard peers that hold the
server's tailcat address and dials the server on loopback, so a loopback-only
server works and the bind address never widens. A managed policy that
disallows remote clients keeps it off and reports it as disallowed. Releases
build a pinned tailcat from source and bundle it; only a development run falls
back to `tailcat` on PATH.

The address is a bearer secret. It reaches clients only through config sent to
sessions with `access:write` and fragments of links created with **Tailcat
(any network)** or `weavewing connect`. The server skips tailcat’s stderr
because it repeats the address. The key lives in the server's state directory with a region fixed at
creation, so the address, and every saved route to it, survives restarts until
`weavewing connect --rotate` deletes the key. tailcat serves port 80, so a route
does not depend on the server's port.

A loopback peer without a forwarded header is this machine, and auth exempts it
from per-address sign-in backoff and keeps it through a policy that removes
remote clients. tailcat traffic must not get that, so tailcat dials its own
loopback listener,
[`TailcatListener`](../../apps/server/src/tailcat/TailcatListener.ts), which
marks every socket remote (`markRemotePeerSocket`) before handing it to the main
HTTP server. Its failures count toward backoff in one shared bucket, since
tailcat gives no per-peer address, and sessions paired over it record no
address, which the policy treats as remote. The listener caps concurrent
connections and closes one that sends no request head in time, so tailcat
traffic cannot use up the main listener this machine's own clients need.

A client reaches a tailcat route through `TailcatForwarder`. The desktop main
process runs its bundled `tailcat forward` for the renderer and reads the
loopback listener it prints, and the connection then makes the usual descriptor
check and bearer authorization against that listener. The forward is held by
the connection's scope, and main also closes every forward when the window
reloads or closes, whose finalizers never run, and when the app quits. Pairing
links use a loopback URL with the tailcat address in the fragment. The loopback
host tells onboarding to open the Tailcat forward first, since dialing
loopback directly would reach the receiving device. Clients
that cannot run tailcat, the web app and for now the Android app, report the
route as unsupported; unlike other unsupported failures, that one does not end
the route walk, and those clients learn no tailcat routes.

The iOS app links tailcat's Go library instead, through its TailcatKit Swift
wrapper, in the [`weave-tailcat`](../../apps/mobile/modules/weave-tailcat)
module. The module listens on `127.0.0.1` with an ephemeral port and carries
each accepted connection over a tailcat dial to port 80, so the app's HTTP and
WebSocket clients work unchanged. Each forward has its own tailcat client. The
loopback bind keeps other devices out, but iOS does not isolate loopback TCP
between apps, so while a forward is open this device's running apps can reach
it too. They gain only what holding the address gives: pairing and bearer
tokens still apply, and the host treats the traffic as remote. The module
closes every forward when the JavaScript bundle reloads and when the app
terminates. Once the app's background grace runs out it closes them too, and
opens no new ones until the app returns to the foreground: a suspended app can
carry no traffic and can lose its listening socket. A quick app switch keeps
them. `WeaveBackgroundGraceSubscriber` owns that grace as the app's one
background task and announces its end. The module then stops every open
forward's listener before the task ends; a forward still starting stops its
own as soon as it finishes starting. The tailcat clients finish closing
afterwards, which can be after iOS suspends the app. Lifecycle events
change admission synchronously and in order, and both `willEnterForeground`
and `didBecomeActive` reopen it, because the grace can run out between them.
After suspension, the connection runtime's wake-up probe finds the old
loopback origin dead and reconnects through a new forward. Expo's iOS prebuild
builds `CTailcat.xcframework` from the same pinned source as the desktop's
tailcat with tailcat's own `make xcframework`, caches it per user under
`~/Library/Caches/weave/tailcat-ios`, and copies it into the module's ignored
`Vendor` directory; the build needs Go.

## Peer links

A [peer link](../../apps/server/src/peer/PeerLinks.ts) lets one environment's
agents work in another. The linking environment signs in to the other's `/mcp`
as an outside MCP client, with a pairing code from it, and keeps that session's
token in its own secret store. The other environment needs nothing new: it
sees one more OAuth client, lists it in Settings → Environments, and revokes it there.
Unlinking on the linking side only forgets the token.

- **The Linked environments beta (`linkedEnvironmentsEnabled`) gates both
  sides.** Off on the linking side, `PeerLinks.link`, link requests and
  `PeerForwarding.call`/`links` refuse; `readThread`, `waitForThread` and
  `interruptThread` do not, so a remote task already running still completes
  and can still be cancelled. Off on the receiving side, link registrations are
  refused and link sessions get a 403, which the linking side reports as
  retryable so the task's follower waits rather than failing it.
- **A tool runs in a linked environment when its parameters take
  `OrchestratorMcpEnvironmentTarget`** as `environmentId`.
  [`McpToolAccess.toLayer`](../../apps/server/src/mcp/McpToolAccess.ts) sends
  such a call there once the tool's access declaration has checked the caller,
  so a read-only or ended caller is refused before anything is sent. The
  thread or project the call names is checked where it lives. A tool that acts
  as the calling thread itself cannot take a linked environment.
- **Every forwarded call carries the calling agent's modes** in
  `Weave-Mode-Limit`, which the receiving `/mcp` only ever narrows the client's
  approved access with. A plan-mode agent therefore cannot start full-access
  work through a full-access link.
- **A descriptor's environment id filters addresses; it does not prove
  identity.** The token goes only to an address that reports the linked id, so
  a LAN address that now reports another machine's never receives it. Anything can
  report any id, though, so only addresses from the user's client count as a
  machine's. A loopback address names whichever machine opens it, so the
  client offers one only between a desktop app's primary and the local
  backends on its network stack: WSL with mirrored networking, never NAT, whose
  VM has a loopback of its own. Because the id check proves nothing, this
  assumes no other OS user, nor an untrusted process in a mirrored WSL VM, can
  bind the peer's port; a process running as the same user could already read
  the link's token from the secret store. A link made over mirrored loopback
  keeps that stored address, so switching WSL to NAT means forgetting and
  relinking it, after restarting the desktop app, which reads the networking
  mode once per run. An address an agent gives is recorded alone, and
  [`linkRequestTarget`](../../packages/client-runtime/src/linkRequest.ts) names
  a machine for it only when the client already reaches exactly one machine
  there. An address alone never moves an unexpired link to another address.
- **All callers on one side share the link's single session on the other**,
  so idempotency keys are hashed with the caller's namespace before they
  leave. Without that, two agents reusing a key would collide on the far side.
- **A link names only its own threads as a sender or parent.** The receiving side
  compares the environment in `Weave-Sender-Thread`, a sent message's `origin`
  and a launch's `delegatedFrom` with the one the session recorded at linking.
  On a mismatch the claim is dropped: the message shows the paired
  environment's thread if the header names one, otherwise no sender, and a
  handoff is refused. A session that records no environment, from an older
  version, is believed. The recorded id is itself the linking side's declaration,
  except that a link may never declare or name the receiving environment. The
  sending side forwards a claim only about the calling thread itself. A sender
  that says it works for a thread on the receiving side is believed only while
  that thread's own task record names it.
- **A forwarded wait is split into calls of at most 50 s**, because the
  receiving `/mcp` sends nothing while a wait is open and proxies in front of
  it, such as Cloudflare's edge, drop idle requests after about 100 s.

**Work a link paired below full access starts stays within that link.** The
receiving environment knows a session is a peer link because the linking side
registers its OAuth client with the `weave-peer-link` software id, and the
marker is signed into the session. Threads that session launches carry it, with
the access it was paired with, as an immutable `linkOrigin`, and so do the
subagents, forks and `create_threads` they derive. The rules live in
[`mcp/linkOrigin.ts`](../../apps/server/src/mcp/linkOrigin.ts) and run in the
shared access declarations, not tool by tool:

- linked work may change only threads with the same origin, not the user's own
  threads and not another link's;
- it cannot change projects, settings or scheduled tasks, nor use the receiving
  environment's own links;
- its project setup scripts are skipped
  ([`ProjectSetupScriptRunner`](../../apps/server/src/project/ProjectSetupScriptRunner.ts)
  checks every path that runs them).

Reads are not fenced, and a client's own `thread.create` can never carry
`linkOrigin`.

**A delegated task can run in a linked environment.** Its child is then an
ordinary thread there, so the parent here records the task without a child
thread of its own (`remoteChild` instead of `childThreadId`). A follower in
[`RemoteDelegation`](../../apps/server/src/peer/RemoteDelegation.ts) waits on
that thread and completes the task with `delegated_task.remote.complete`. That
internal command reuses the parent half of a local finalize, so the parent
wakes the same way. Open remote tasks are followed again at startup, which is
also what keeps restart recovery from treating them as abandoned provider work.

The parent hears only how a remote task ended. Messages about a task that waits
for an approval or has gone silent
([`DelegatedTaskStallReactor`](../../apps/server/src/orchestration-v2/DelegatedTaskStallReactor.ts))
come from events in the child's thread, which stay on the linked machine, so
they cover local children only.

The link is routing, not isolation: an agent the link starts runs as the
receiving environment's user. **A full-access link is therefore not fenced**:
its agents can already do anything that user can, so the fence would only stop
Weave's own tools. Its work still carries `linkOrigin`, so clients show where it
came from. A stamp without the access, from before it was recorded, is fenced.

## Hosted web is a client

The hosted web app stores its connection catalog in the browser and connects
directly to each environment. It does not proxy traffic or hold server-side
pairing state. Hosting the UI over HTTPS therefore cannot make a plain HTTP LAN
backend accessible from that browser context.

A [hosted pairing URL](../../apps/web/src/hostedPairing.ts) identifies the backend
in its query and carries the pairing secret in its fragment. Fragments stay out
of requests to the hosted origin. The browser exchanges the secret with the
environment and strips it from its history. Moving the token into a query
parameter would disclose it to the wrong origin.

## Access and process ownership are different

Tailscale supplies an endpoint for ordinary pairing, so it needs no separate
environment type. Authentication remains the environment's responsibility for
every route. See [environment authentication](./environment-auth.md).

[Tailnet pairing](../../apps/server/src/tailnet/TailnetConnect.ts) is the one
place Tailscale identity grants anything. `/tailnet/pair` mints an ordinary
pairing link for a caller that `tailscale whois` names from the socket's peer
address, never from headers. That identity is the device's, not the page's:
any website open on the user's phone reaches the server as the phone. So the
[routes](../../apps/server/src/tailnet/http.ts) skip the browser API's wildcard
CORS on every spelling the router matches, and refuse requests whose `Origin` or
`Sec-Fetch-*` headers show another site. Minting takes a POST from the page's own
confirm form; that keeps stray loads from minting, but the same origin's scripts
are trusted either way. The Host must also be an address literal or this node's
full MagicDNS name, against DNS rebinding.
Loopback is refused, which refuses Tailscale Serve too, whose
proxy arrives over loopback. So is the server's own tailnet address, from which
any local process, or under WSL any Windows process, would pass as the owner.
A server mints only for itself; its listing links to the other servers' own
pages. Changing the setting needs `access:write`, the same authority that
creates pairing links.

SSH can launch a server as well as forward a port. Desktop main owns that
lifecycle because it can spawn SSH and handle authentication prompts. The
renderer uses the forwarded endpoint through the shared connection runtime.
[SSH cleanup](../../packages/ssh/src/tunnel.ts) stops a remote server only if the
launcher owns it; a server it discovered already running must survive a client
disconnect. Reconnection restores the forward before opening the application
transport.

Remote servers can outlive several client releases. Clients must use advertised
capabilities and handle their absence, rather than assume their own version
describes the server. Process replacement belongs to the launcher's
[update protocol](./server-updates.md); the connection runtime handles the
resulting disconnect.

### Desktop without a local environment

Desktop normally launches its own primary server, but the desktop setting `localEnvironmentEnabled`
(`apps/desktop/src/settings/DesktopAppSettings.ts`) turns that off. Changing it relaunches the app;
no local state is deleted. On the next start the main process skips port selection, server exposure,
and the primary and WSL backends, and opens the window right away. The renderer sees this through
`desktopBridge.getLocalEnvironmentEnabled()`: `readPrimaryEnvironmentTarget` returns null, so primary
auth and platform-managed discovery are skipped and only saved environments (pairing, SSH)
connect. This is possible because the desktop renderer is not served by the backend: the `weave://`
scheme serves the bundled client from disk (Vite in development) and API traffic always goes to the
environment's own URL.
