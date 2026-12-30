# Connection runtime

Web, the desktop renderer, and mobile share one connection owner per environment
in `packages/client-runtime`. Platform code supplies storage, credentials, network
signals, and application lifecycle events. React views consume the runtime.
Keeping retries and session lifetime here prevents competing reconnect loops when
several views need the same environment.

## One transport retry owner

The [supervisor](../../packages/client-runtime/src/connection/supervisor.ts) owns
transport retry policy; resolving an endpoint and opening an RPC session are single
attempts. Ordinary transient failures use jittered backoff capped at 5 seconds.
Device approval polls every 4 seconds for 10 minutes, then backs off up to
5 minutes. Offline states and authentication failures wait for a wakeup.

Foregrounding, a network change, an explicit retry, and an offline report can
probe the established session. A unary request followed by 1.5 seconds without
an inbound message triggers a probe with a 15-second deadline. Its reply can
queue behind a large response on the same socket.

The OS can kill a suspended socket without a close event. Wakeup, retry, and
offline probes can ask the host for its public descriptor after 500 ms. A
failed host check repeats after one second because the pooled connection can
also be stale. If the host answers while the socket stays silent, the
supervisor replaces the socket even while the network reports offline. Remote
routes allow 2.5 seconds from the start of the check because a live socket can
stall after a lost packet.

Probe deadlines cover cases where the host check also goes unanswered. The
web and desktop foreground probe skips the fresh request because a busy host
can answer it before a queued probe. On mobile resume, a probe still unanswered
after 150 ms starts a replacement connection beside the live session. The
supervisor cancels the replacement if the live socket answers first. A long
suspension also shortens the probe deadline and restarts an in-flight connection
attempt.

The [registry](../../packages/client-runtime/src/connection/registry.ts) scopes
connections by environment. An involuntary disconnect retains the registration
and cached data. Explicit removal closes the scope and clears credentials,
projections, and platform-owned state such as drafts.

## HTTP authorization

RPC sessions authenticate at socket upgrade, while HTTP requests need current
credentials from the
[authorization service](../../packages/client-runtime/src/authorization/service.ts).
Replacing a healthy socket for HTTP renewal would interrupt conversations and
change the transport generation without a transport failure. Refresh failure
belongs to the HTTP operation.

A refused credential blocks the connection until new credentials arrive. An
expired session has its own blocked reason, `session-expired`, which clients
show as "Session expired" with an action to pair again. `access-removed`, shown as
"Access removed" with the same action, means someone removed this device's
session. Every other refusal is `authentication`. Pairing again replaces the
stored credential and retries any of them at once.

An environment with several routes can hold an older token on one of them, so
`access-removed` stands only when every usable route gave it. Any other refusal
wins over it, and a route that could not be reached leaves the attempt
retrying. A saved plain HTTP address can be answered by another machine, so
treat the state as something to show, never as a reason to delete saved data.

The server closes a socket when its session is revoked or expires. When a DPoP
access token is about to expire, the driver renews a live socket's token in its
last minute. The server then moves the socket to the newer session for the same
DPoP key, subject, and scopes
([`SessionStore.awaitInvalidation`](../../apps/server/src/auth/SessionStore.ts)).
If renewal fails, the socket closes at expiry and the supervisor reconnects.

Session listings must retain unrevoked connected sessions after credential expiry
so an open connection does not disappear from connection management. This does
not extend the credential's lifetime. New HTTP requests and socket upgrades still
require valid credentials.

## Transport health and data freshness are separate

A socket opening is insufficient evidence that the environment is usable. The
[RPC session](../../packages/client-runtime/src/rpc/session.ts) waits for the
initial server configuration before becoming ready. Shell and thread data then
have their own synchronization state. A failed shell subscription can coexist
with a healthy connection; labeling that state "reconnecting" promises a
transport retry that will never happen.

Cached projections remain readable offline. They must neither imply a live
connection nor overwrite newer live data during a reconnect. Loading and
resuming snapshots belongs to the shared state services, so every view agrees
on which data is current.

The shell snapshot loads over HTTP, which needs only the prepared connection, so
the [shell state](../../packages/client-runtime/src/state/shell.ts) can ask for
it before the socket and the config are ready. Two constraints follow. The live
config stays the authority: rows loaded early for a build or with omissions that
it does not confirm are replaced, never resumed. And an HTTP answer must never
land on rows the socket has moved on: the subscription waits for the answer, and
when held rows can resume, it ends the request 3 seconds after the socket is
ready. A proxy that drops `/api` without an answer then does not hold the
connect for the HTTP timeout.

An open thread with a saved copy is asked for as soon as the socket is open, before
the config arrives. Every other socket subscription and command, sending messages
included, waits for the config. `mayAskBeforeConfig` in
[model.ts](../../packages/client-runtime/src/connection/model.ts) decides it by two
conditions: the public descriptor, read over HTTP before the socket opens, named this
environment, and the socket goes to the same scheme, host and port. Saved tokens, SSH,
tailcat, the local desktop server and web sessions all read that descriptor, so they
qualify; a socket at another address waits. The descriptor identifies an environment; it
does not authenticate it. This check therefore only decides timing and must not be used
to grant access. Beside each sign-in with a saved token, the client also asks for a
[proof](./environment-auth.md#a-server-can-prove-that-it-issued-a-sign-in) and records the
result on the device ([serverProofs](../../packages/client-runtime/src/connection/serverProofs.ts)).
Only a complete answer with a wrong check value counts
as a mismatch; anything else is no answer. Each server has a record of its own, apart from the
saved connections.

Where the server announces `serverProofSignIn`, the proof replaces the token
([proofSignIn](../../packages/client-runtime/src/authorization/proofSignIn.ts)): one question before
connecting opens the socket and gets the three-minute token for web requests. A request that token
does not open is proven on its own, and the client learns from the server's refusal which those are.
Results are only recorded so far. When a question fails, the client sends the saved token as before,
and asks no more for a minute, so that no request waits for each question. A connection whose first
question fails uses the saved token until it reconnects. Older servers get the token beside the
check, which nothing waits for.

#### Where the saved token is still sent

Each time counts under its reason in the server's record (`savedSignIn`), apart from how the question
went: a server can prove itself and still get the token afterwards.

Counts are a lower bound, and a missing reason does not prove that a path is unused. They are saved at
a reason's first time and then at most every ten seconds, so a restart can lose the last few. Two
windows that save at once can lose one window's, and an older app drops them all when it saves.
Whatever answers at the address can also choose its reason: hiding that it takes proofs looks like an
older server, and staying silent like a slow network. **No check may block before this list is
empty**, or each remaining line has an answer of its own.

| Where                                                                      | Reason          |
| -------------------------------------------------------------------------- | --------------- |
| Socket ticket or web request, after the server did not prove itself        | `question`      |
| The same, after it did, but the step to the web token failed               | `token`         |
| Web request within a minute after either                                   | `pause`         |
| The same, when the proof says that the session ended; it meets that error  | `ended`         |
| Web request whose fresh proof was refused as late twice                    | `stale`         |
| Web request with an address or a body that cannot be signed, such as forms | `unprovable`    |
| Socket ticket, after a socket with a proof did not open                    | `socket`        |
| Session read through the desktop over SSH, when no proof read it           | `ssh`           |
| Socket ticket or SSH session, for a server that does not announce proofs   | `no-capability` |
| Second ticket request, to a server without ticket audiences                | `second-ticket` |
| Web request on a connection that began with the saved token                | `connection`    |

An SSH session that no proof read can also have the reason `question` or `ended`.

After each socket with a proof that did not open, one socket opens with a ticket. That is one ticket
per failed attempt, not one overall: while nothing opens, proof and ticket take turns, for each
address and each window. Checking for a better route also prepares a ticket. `socket` counts attempts
that the app ended itself as well, such as on a timeout or a change of route.

To close before blocking, although it sends no saved token: the updater for outdated servers opens a
socket of its own, and has no other way when its proof is refused.

These send a token without any check, so no record counts them: the local desktop server, linked
environments and the command line. Web sessions with a cookie are not checked either.

A question may take two seconds. Slow connections reach that limit in ordinary use and count as
`question`, so blocking needs another try or a longer limit first. Repeated `refused` and
`unanswered` results are saved once a day and count too low; use the reasons above to decide.

Nothing the server answers early is applied until the supervisor
publishes the session, and a connection that fails first is withdrawn with its answers.

Each environment synchronizes at its own time, so a thread list that follows every
snapshot moves once per environment on each cold start and resume. Mobile lists read
[steady shells](../../packages/client-runtime/src/state/steadyShells.ts): an
environment's rows stay as shown until its connection's server snapshot arrives,
it is synchronized, or it disconnects, and environments that get there within two
seconds of each other show together. Only an environment that is connected or on
its first attempt, and still owes its snapshot, is waited for; a retry can take
minutes. A move in a list is refused while its rows wait, because its plan would
use order keys the server may have replaced. Every other row action looks up the
live row before it reads thread state, so an undo plan or a guard never uses a held
row. The hold stops only changes the user
did not cause: a command that moves or removes a row (settle, snooze, pin, archive,
delete, and their reverses) makes that environment's rows follow the live snapshot
until it is live. Point reads (a
thread's own shell, route checks) keep the live snapshot, where a row the server just
sent must not look missing. The decision reads the snapshot's own sequence: a second
atom derived from the same shell state can be one update behind the rows. The mobile
splash screen also waits, for a bounded time, until every enabled environment has
read its cached shell and Home's list has laid out those rows, so the first frame
holds all cached rows.

Shell snapshots can leave rows out when the client asks. Servers that advertise
`shellThreadFamilies` leave out idle subagent children: a child stays while it
has a live or queued run, a pending request or background work, or a subagent
child of its own, so badge and working walks never meet a gap. Servers that also
advertise `shellOlderSettled` keep only the 25 newest settled top-level threads
(and any tied with the 25th, pinned, snoozed, live, or above a kept child); the
snapshot's `olderSettled` names that cut and counts the rest per project. Left-out
rows load on demand and merge behind shell rows
([thread families](../../packages/client-runtime/src/state/threadFamilies.ts)):
the family a thread view or a queued message mounts holds every active thread
sharing the thread's root, so it also brings back an old settled thread opened by
link; the Settled shelf reads pages below the cut; searches return the rows of
older matches. A missing shell row therefore does not prove a thread is gone:
code that deletes data or a worktree on absence must check the family or the
server first.

The Settled count is local Settled rows, minus local rows below the cut, plus the
server's counts
([older settled threads](../../packages/client-runtime/src/state/olderSettledThreads.ts)).
The counts are re-read when a removal or an old row's arrival or change could
move them, so archiving any thread costs one small read. A shelf lists an older
row only above the highest page frontier of the environments that can still
load, so the merged list stays a correct prefix while a page loads. An
environment with no snapshot this session, or a failed page, holds no one back.
On-demand reads wait for the session's first authoritative snapshot
(`generation > 0`), and each is keyed by generation. A resume that skips that
snapshot must still bump `generation` once verified, and may reuse a cached
snapshot only when its omissions match what the session asks for.

[Thread detail](../../packages/client-runtime/src/state/threads.ts) separates
subscription lifetime from cache lifetime. Mounted consumers share one live
stream, which stops when the last consumer unmounts; hidden mounted routes still
count. A registry-local cache retains state and its replay cursor for five idle
minutes so back navigation can resume without another snapshot download.

The desktop app adds one consumer: a
[keep-alive](../../apps/web/src/state/threads.ts) mounts every thread whose
session is starting or running, in each enabled environment. Opening a running
thread then needs no replay. The shell and detail streams are independent, so
the shell can report a stop before the detail loads or catches up. A stopped
thread stays mounted until its own stream is live and shows the stop, and the
stream then closes and saves the settled state.
Web and mobile do not keep threads alive.

Retain state and cursor together only after an update finishes. Cancellation must
not advance the cached cursor beyond the applied data, and an old scope must not
overwrite its successor's cache. Preserve pagination data on reuse, but clear
canceled loading state.

The [RPC boundary](../../packages/client-runtime/src/rpc/client.ts) resolves
requests against the current session at execution time. Durable subscriptions
follow replacement sessions. After a transport failure they wait for the
supervisor; an expected domain failure may resubscribe on the same healthy
session. Reconnection does not automatically replay mutations, whose retry and
idempotency rules belong to the operation.

## Older clients decode strictly

Installed clients, the mobile app above all, stay on older builds for weeks, and
they decode every response with the contracts they shipped with. One enum value
they do not know fails the whole response, and a failed config snapshot leaves the
client reconnecting in a loop. Renaming a wire literal therefore takes three steps:

- Decode the old name with `LiteralsWithLegacy` in
  [`baseSchemas.ts`](../../packages/contracts/src/baseSchemas.ts), so older clients
  can still send it and stored values keep loading.
- Add a capability to the `clientCapabilities` list in
  [`compatibility.ts`](../../packages/client-runtime/src/connection/compatibility.ts),
  or reuse one the change belongs to. Current clients declare every capability
  when they open the socket.
- Map the value back for clients that did not declare it in
  [`clientWireCompat.ts`](../../apps/server/src/clientWireCompat.ts). The map runs on
  encoded responses at the socket, so services and stored data keep the new name.

HTTP auth failures follow the same rule. A client declares its capabilities on
the WebSocket-ticket request with the same `clientCapabilities` query parameter,
and the server maps `expired_credential` and `revoked_credential` back to
`invalid_credential` for a request that did not declare `expiredCredentialReason`
or `revokedCredentialReason`
([`failEnvironmentAuthInvalid`](../../apps/server/src/auth/http.ts)). Other HTTP
requests do not declare it, so their failures keep the older reason.

Prefer refusing an old client to mapping for it. A client sends its
`CLIENT_WIRE_REVISION` on the WebSocket-ticket request, and the server refuses a ticket
below `MINIMUM_CLIENT_WIRE_REVISION`
([`environment.ts`](../../packages/contracts/src/environment.ts)) with a 426 the client
shows as "This app is older than the server. Update it to connect." and does not
retry. For a change older clients cannot decode, raise both numbers to the same new
value instead of adding a capability. Clients built before revisions existed send none
and count as 0; once the minimum passes 0 they get a 401 `invalid_credential`, the
refusal they already stop on, because they cannot decode the 426. The check sits on the
ticket request because a browser cannot read a refused WebSocket upgrade's status, so a
client that skips the ticket, such as the same-origin web app its server serves, is
never refused.

A value with no older equivalent maps to the nearest one the older client already
shows. Removing a key an older client requires is the same problem: keep it on the
wire with `RetiredKey` in `baseSchemas.ts`, which always encodes a fixed value and
ignores it on decode, as `WaitingCounts.qa` and `ScheduledTaskWebhookEndpoint.url` do.

The mappings serve the mobile build shipped before the Weave rename, until a newer
one replaces it. Clients built after the rename decode both names, so a mapping must
not change what they decode: some of them receive the older value on the wire and
decode it back to the current one.
[`clientWireCompat.test.ts`](../../apps/server/src/clientWireCompat.test.ts) holds the
values that mobile build accepts for each mapped field, and fails when one can send a
value outside them.
