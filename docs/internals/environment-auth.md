# Environment authentication

The environment issues its own sessions and enforces their capabilities.

## Authority survives transport changes

Pairing delegates a set of scopes. Exchanging a bootstrap credential can narrow
that grant but cannot widen it. The default grant includes access
management: `terminal:operate` is a shell as the server's user and
`orchestration:operate` can start a full-access agent, and either can mint a
session with every scope through `weavewing auth session issue`, so withholding
management from the default would not be a boundary. A narrower client gets
explicit scopes. Creating another pairing link requires both `access:write` and
every scope being delegated. The
[auth handlers](../../apps/server/src/auth/http.ts) enforce this at issuance;
client labels and device metadata have no authorization role.

An approval is answered only by a person's paired client, and so is a question
whose answer can allow something (`onlyUser`): the dialogs of Pi extensions and
the forms that reach Weavewing through an ACP agent. A token from
`weavewing auth session issue` belongs to a program, so the server refuses its
answer, as it refuses an agent's. This keeps programs apart from people by the
session's subject and is not a boundary against a program with a shell:
`--subject` with any other value makes the token count as a person's client, and
so does pairing. A token with `orchestration:operate` can also raise a thread to
full access, which closes its waiting approval and lets the turn continue
without asking.

The access read model contains pairing metadata, never recoverable pairing
secrets. Only the creation response returns the raw credential. Otherwise read
access to the connections list would become a way to acquire another client's
authority.

Browser cookies, bearer tokens, and DPoP tokens adapt the same scoped session
model. DPoP binds a token to a client's proof key; an invalid proof must fail
rather than fall back to bearer authentication. The OAuth token-exchange
vocabulary gives these grants a familiar meaning.

### A server can prove that it issued a sign-in

A bearer token is a readable description and a signature only its server can compute.
`POST /api/auth/server-proof` takes the description, a random nonce, the versions the client offers
and a check value that only the token's holder can make. The server computes the signature again,
verifies that check value, and answers with its own nonce and a check value of its own. Both are
HMACs keyed with the signature. Each starts with its own label, so neither passes as the other, and
covers the versions, the environment id, the description and the nonces.
[serverProof](../../packages/shared/src/serverProof.ts) holds the format for both sides.

[ServerProofs](../../apps/server/src/auth/ServerProofs.ts) verifies the question before it reads the
database and refuses every bad one alike. It limits questions per address, apart from the count of
failed sign-ins, and writes nothing. Its nonce is signed with a key that each start makes anew, so
it recognizes its own later without having kept it. Whether the session is active, expired, revoked
or unknown is inside the check value and not stated beside it. Cookies, socket tickets and sign-ins
bound to a device key cannot be asked about.

A server has to keep answering version 1. Clients that shipped with it ask with nothing newer, and
the announced version means that one and every version below it.

Refused questions are counted per address; all local programs, and proxies that send no forwarded
address, share one count. Questions from a sign-in's holder are counted per sign-in instead, so no
other program can hold off a sign-in that waits for an answer.

### A proof can stand in for the sign-in

A client with a token can use the server's answer instead of sending the token. A use names its
purpose, and each answer works once per purpose, within a minute, on the process that gave it:

| Purpose | Sent as                             | Covers                                                  |
| ------- | ----------------------------------- | ------------------------------------------------------- |
| Token   | `POST /api/auth/server-proof/token` | nothing more                                            |
| Socket  | `wsProof` in the address, GET only  | RPC or media, method, path, and query without the proof |
| Request | `Authorization: WeaveProof …`       | method, path with query, and the body's size and hash   |

The token (`Authorization: WeaveAccess …`) lasts three minutes and opens only the endpoints listed in
[http.ts](../../apps/server/src/auth/http.ts): reading threads and projects, and speech to text.
The list says what is allowed, so a new endpoint is closed to it until somebody decides otherwise.
The question to ask is whether a caller can make it write, run a prompt or a command, now or later,
or reach past this server for something the caller names. Changing a project is not on the list,
because a project's scripts run commands later. Polishing a dictation runs the caller's
instructions, and a diff can come from any repository the host account sees. The token buys no
socket ticket.

A request's proof carries the size and hash of its body. The server checks the proof first, then
reads no more than that size and compares, so a proven body may be larger than the limit before
sign-in. Reading uses up the request's stream: a route that passes a body on takes it from
`provenRequestBody`. A proof in the address says nothing about a body, so it opens only GET.

[serverProof.test.ts](../../packages/shared/src/serverProof.test.ts) holds the complete text of every
use of version 1. Released clients send those texts, so a change to them needs a new version.

Path and query are covered as the client sent them, without scheme and host, which proxies change.
A server from before this ignores a proof and may use a cookie beside it, so a client sends one only
where `serverProofSignIn` is announced.

Every proof is checked against the session's row like the sign-in itself, so revoking, expiry and
extension work the same, and MCP clients stay limited to `/mcp`. `stale_proof` means that a proof
came late, twice or from before a restart, and `proof_required` that the token does not reach that
far. Clients that do not declare them get `invalid_credential`. Neither counts as a failed sign-in. A wrong check value does.

An open socket lasts as long as its session, whatever opened it.

The proof says that the issuing server is reachable. It does not say that nothing sits between it
and the client, and it does not encrypt.

### MCP clients are a separate audience

Agents Weavewing did not launch sign in to `/mcp` through a narrow OAuth
authorization-code server ([McpOAuth](../../apps/server/src/auth/McpOAuth.ts)).
It accepts loopback redirect URIs for agents on the user's machine and any
HTTPS redirect for hosted agents (ChatGPT, bots). An HTTPS redirect means a
link someone else sends the owner can deliver access to that someone, so the
approval page names the host access goes to and approving stays the owner's
call. Every client is public and proves itself with PKCE; a client that asks
for a secret is registered without one. Client registration is stateless, so an unauthenticated caller cannot grow server
state. Approval spends a one-time pairing code, or uses a browser session with
`access:write`.

The user grants either read-only access or a runtime-mode ceiling, not a
scope list: MCP tools are all orchestration, and `orchestration:operate`
alone would let an agent start a thread in full access and act through it.
The result is an ordinary session with subject `mcp-client`. A read-only
grant holds `orchestration:read` alone. On `/mcp` it passes only tools
declared as reads in [McpToolAccess](../../apps/server/src/mcp/McpToolAccess.ts),
where every tool must declare who may call it to compile. Any other grant adds
`orchestration:operate` and a signed ceiling. Only `/mcp` accepts these sessions. Every other HTTP and WebSocket
path rejects that subject, because the RPC surface would let the agent act
above its ceiling. Inside MCP the credential sets the limits and tool
parameters only pick targets; see
[threadAccess](../../apps/server/src/mcp/threadAccess.ts).

These clients have no calling thread, so `/mcp` does not offer them tools that
act as one, such as `request_secret` or `delegate_task`. Hiding is only
discovery: the handlers still refuse such a call with
`thread_credential_required`. A secret card belongs to a thread's run, so an
outside agent that needs a secret starts a thread and lets that agent ask.

Issuer and resource URLs come from the request's Host and
`X-Forwarded-Proto`, so one server answers over loopback, Tailscale Serve and a
public proxy. A proxy that rewrites Host or drops the protocol header
breaks sign-in.

Bearer and DPoP clients obtain short-lived WebSocket tickets through authenticated
HTTP so long-lived tokens stay out of socket URLs. A ticket names the route it
opens: the RPC socket, or the media routes (device hub, preview stream), which
share one ticket across `<img>`, `EventSource` and several sockets. A DPoP
client's RPC ticket is bound to its proof key and the upgrade carries a fresh
proof in the `dpop` query parameter, since a WebSocket cannot set headers; a
ticket captured on a plain HTTP LAN route is useless without the key, and the
proof's `jti` is consumed like any other. Media tickets stay bearer because each
media request would need its own proof. Clients that predate this mint unbound
tickets that open either route. Browser sessions can authenticate the upgrade
with their cookie. A successful handshake grants no
extra authority: [every RPC declares a required
scope](../../apps/server/src/auth/RpcAuthorization.ts), and the WebSocket RPC
group's `RpcScopeAuthorization` middleware checks it before any handler runs.

Scope changes must not prevent older clients from connecting. Token exchange
intersects recognized requests with the pairing grant; retired and unknown names
are dropped. A request with no granted scopes fails before consuming the link.
Stored credentials are never expanded when scopes split.

Auth responses keep `scopes` within the original wire vocabulary and include
`permissions` for the exact grant. New clients use `permissions` when present,
even if empty. Older servers omit it, so clients use legacy parent checks for
features those servers already support. These client checks never change server
authorization. Permission errors likewise retain a legacy `requiredScope` and
add the exact `requiredPermission`, so a denied RPC stays decodable by old clients.
Unknown response permissions are ignored; grant inputs stay strict.

Desktop restarts forget the previous local bearer token, so its reusable
bootstrap grant replaces earlier sessions for the same subject and method.
Revocation and insertion share a [database
transaction](../../apps/server/src/persistence/AuthSessions.ts); a failed
replacement must leave the old credential usable. Pairing and browser sessions
do not follow this replacement rule.

A bearer session exchanged from a pairing code, and the session of a peer link
that names its environment, expire when idle, not at a fixed date:
[each successful verify](../../apps/server/src/auth/SessionStore.ts) moves the
expiry to then plus the session's issued lifetime, writing at most once a day.
For these sessions the database row holds the expiry and the token's signed
`exp` only records the first one, so verification enforces the row's expiry, and
the extending update itself refuses a revoked or expired row so a revocation
always wins. A stolen token that keeps being used stays valid until it is
removed. Browser cookies, DPoP tokens, CLI-issued tokens, ordinary MCP sign-ins,
and sessions exchanged from the desktop or startup bootstrap or the reusable dev
credential keep the fixed lifetime they were issued with. Sessions stored before
this rule were flagged by subject alone, so a token issued by hand with a
pairing-code or peer-link subject before then also extends. The linking side moves
a link's stored expiry the same way after each call the peer accepts, so it does
not call a link expired while the peer still honors it.

A rejected credential answers `auth_invalid`. Its reason is
`expired_credential` only when the credential is authentic (its signature
verifies, or it is the reusable dev credential), its session row exists, the
session is not revoked, and the session's expiry has passed;
[SessionStore](../../apps/server/src/auth/SessionStore.ts) checks expiry after
the unknown and revoked checks, so a revoked session never reads as expired.
Its reason is `revoked_credential` only when an authentic credential's session was
revoked while it still worked, and not because a new sign-in replaced it. Signing
in again revokes the old session and ends its expiry at the same moment, and
signing out other clients also stamps sessions that had already expired; neither
means someone removed the device. A revoked session still counts toward the
sign-in backoff. Everything else, including a malformed, forged or wrongly signed
token, an unknown or replaced session, and an expired WebSocket ticket, reads
`invalid_credential`, so a caller without a genuine token learns nothing new.
On the WebSocket upgrade the same rule applies to a bearer or cookie credential
and to a ticket whose session has expired; the ticket's own short expiry stays
`invalid_credential`. Older clients cannot decode the newer reasons, so the server
sends each only to clients that declare `expiredCredentialReason` or
`revokedCredentialReason` (see
[connection runtime](connection-runtime.md#older-clients-decode-strictly)).

### Reusable dev credential

Web development environments can accept one `WEAVE_DEV_AUTH_TOKEN` across
worktrees and ports on one hostname. The token and startup URLs that contain it
grant administrative access. Desktop and non-development servers ignore it. See
the [development runbook](../operations/development.md#reusable-dev-credential)
for setup.

Each environment hashes the value and seeds its own database record at startup.
Environments do not share SQLite data, signing keys, environment IDs, session
records, pairing grants, or revocation state. Local revocation persists after
restart and does not affect another worktree. Removing or rotating the value
and restarting invalidates the old credential and its WebSocket tickets.

Normal credentials keep precedence. A rejected normal credential never falls
back to the reusable credential. OAuth exchanges create ordinary local bearer
or DPoP children with normal expiry and revocation. The reusable cookie expires
after 30 days.

## The environment is the filesystem boundary

Projects are organizational boundaries, not filesystem sandboxes.
`filesystem:read` permits reading files the server account can read, including
absolute paths outside a project. This lets clients display artifacts that an
agent writes in a temporary directory. Relative paths and writes still follow
the [workspace path rules](../../apps/server/src/workspace/WorkspaceFileSystem.ts).

Signed asset URLs are bearer credentials. A URL for media on the host grants
access to one canonical file and its device/inode identity, not its containing directory.
[Asset access](../../apps/server/src/assets/AssetAccess.ts) rechecks the opened
file's identity when serving it, so atomic replacement requires a new URL while
editing the same file in place does not. An HTML file authorized this way cannot
load sibling assets; directory-scoped workspace previews are a separate grant.
Clients should share the authored file reference so they do not disclose the
temporary URL's credential. `filesystem:read` is checked when the URL is minted,
not when it is served: a URL issued before the grant was revoked keeps working
until it expires, and it is not bound to the session that minted it.

Host videos can change in place. Their [HTTP
responses](../../apps/server/src/http.ts) omit cache validators because file
metadata cannot prove byte-for-byte identity for `If-Range`. Adding weak
validators would turn native-player seeks into full downloads.
