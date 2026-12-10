# Provider constraints

Orchestration records intent and state without knowing which provider runs a thread. Provider
protocols, account ownership, permissions, and capabilities belong at the
[adapter boundary](../../packages/provider-core/src/server/ProviderAdapter.ts). Normalize there
instead of spreading provider checks through orchestration and clients.

A driver kind identifies an integration; an instance identifies one configuration and account
lifecycle. Route work by instance, so two accounts using the same driver do not share mutable
session or catalog state. For a new driver, start with [adding a provider](./adding-a-provider.md).

## Process and account isolation

The `opencode` driver probes the installed version and runs the 1.x or 2.x runtime. OpenCode's MCP
registrations are directory-scoped, while Weave's MCP connection is thread-scoped, so threads in one
directory must not share one Weave MCP entry.

- **1.x** uses one Weave-managed chat server per thread, so threads cannot replace each other's
  connection. Catalog and text-generation work can share the
  [instance-owned helper](../../packages/provider-opencode/src/server/OpenCodeServerOwner.ts), which closes
  after an idle period. See the [1.x adapter](../../packages/provider-opencode/src/server/adapter.ts).
- **2.x** serves every directory from one
  [server per instance](../../packages/provider-opencode/src/server/v2/OpenCode2Server.ts). Each thread
  registers its own `weave-<thread>` MCP entry, and session permission rules deny every other
  thread's entry. See the [2.x adapter](../../packages/provider-opencode/src/server/v2/adapter.ts).

External OpenCode servers remain externally owned and can require an external restart to pick up
configuration changes. OpenCode stores "always" approval grants for the whole project. Automatic
full-access replies use `once` so they cannot widen a supervised thread's permissions on a shared
server. On 2.x, a session-wide approval also replies `once` and becomes Weave's own rule on that session.

Pi runs the user's own `pi` install in RPC mode and owns native extension, package, and project
trust discovery. Weave injects only its namespaced MCP bridge, so a Pi session behaves as it does in
the Pi TUI. Pi session files back native resume, rollback, and same-instance thread forks.
Forks use Pi's CLI in the destination directory because RPC session switching retains the source
session's cwd. Provider switches still use portable handoff summaries.
See the [adapter](../../packages/provider-pi/src/server/adapter.ts).

A Google-account Antigravity instance without a profile path shares the user's own `agy` sign-in,
as Claude and Codex share `~/.claude` and `~/.codex`: it runs the CLI with `--gemini-dir ~/.gemini`
and the CLI's default app data directory. Weave never writes the CLI's settings or permissions there,
so the CLI's own settings and credential storage apply; sign-in stores the CLI's credential there,
and sessions write their conversations there. Sign-out is not offered for a shared instance,
because it would sign the CLI out too, and instances that share it change credentials one at a
time. Any other sign-in method keeps a private profile, so an API key or project is never paired
with whichever account `~/.gemini` holds; so does the 1.4.5 harness, which cannot use the CLI
sign-in. A private profile is the instance's profile path, or by default the per-instance folder
every instance used before sharing existed. It has the `antigravity-acp` app data directory,
settings written from the instance's sign-in method, and file-based credential storage, since the
native macOS keychain entry would otherwise be shared across instances. The agent resolves its
user-global skill directories under that profile, so the profile links those two directories back
to the user's real `~/.gemini`; MCP servers, hooks, and rules there stay out of it. Both kinds of
launch remove ambient Google credentials from the environment, so an instance cannot silently use
another account or billing project. One resolver gives launch, sign-in and every reader the same
folders. Readers look for a native session in the current profile, then in the per-instance
folder, so work from before an upgrade stays readable. Cleanup removes only sessions whose
recorded workspace is a Weavewing temporary folder.
See [profile isolation](../../apps/server/src/provider/antigravityAuthSupport.ts).

The [Antigravity installer](../../apps/server/src/provider/AntigravityInstallation.ts) outlives
client connections and provider-instance rebuilds. Releases are immutable, with an atomic pointer
selecting the version for new processes. Running processes hold leases on their version. Updates
and removal must respect those leases instead of replacing executables under a running agent.

## Setup must not happen as a health-check side effect

Opening a provider session can start MCP servers, run hooks, or launch a login browser.
[Grok probes](../../packages/provider-grok/src/server/status.ts) avoid authentication and
session creation for this reason. Antigravity likewise reserves authenticated catalog sessions for
explicit setup or model refresh; its status probe resolves the executable and never spawns ACP.

[Antigravity sign-in](../../apps/server/src/provider/AntigravityAuth.ts) belongs to the initiating
Weave auth session. It runs `agy acp --login`, which prints a Google link whose final page shows a
code. The client pastes that code, or the final page's URL, and the server writes it to the CLI's
stdin, so sign-in works from a browser on any device. The CLI owns token exchange and storage, and
Weave confirms access by opening a session afterwards. ACP sessions never authenticate with Google
themselves: authenticating there would open a browser on the environment, so a session without a
sign-in fails as unauthenticated and Settings offers sign-in.

Managed ChatGPT sign-in for a remote environment can finish on a local primary. The
[primary handoff](../../apps/server/src/provider/CodexChatGptHandoff.ts) uses an ephemeral
credential store and the destination's environment ID. It exchanges and verifies the code before
transferring the issued client registration and tokens. Only the destination persists and refreshes
that session; retaining a primary refresh session would race refresh-token rotation. Without a local
primary, the client uses the remote callback completion flow.

Antigravity sign-out of a private profile closes admission to new processes and stops existing processes before clearing account
metadata. Otherwise a helper or resumed session could retain the old account. Cached model lists
do not establish current access, and an authoritative empty catalog must clear the old list.

Antigravity text-generation helpers deny tool requests, but native hooks and MCP configuration can
run before the prompt. They reject profiles with such configuration before launch. Prompt
instructions and tool denial do not create a native sandbox.
See [helper constraints](../../apps/server/src/textGeneration/AntigravityTextGeneration.ts).

## Provider updates run only through the owning installer

A package manager runs only when the resolved executable's path proves it owns the install. Homebrew
and npm are proven by the real path (symlinks followed): a versioned keg or cask under
`brew --prefix`, or `<prefix>/lib/node_modules/<pkg>/` (Windows: the shim beside `node_modules`).
Native installer layouts and the global directories of pnpm, Bun, Yarn, and Vite+ may match on
either the resolved path or its real target, since those installers place real files or their own
symlinks there. Volta is proven by the package's image directory plus either its `volta-shim` link
or, on Windows, the exact cmd or bash forwarding script Volta generates; a custom script that merely
calls `volta run` does not qualify. When nothing is proven, Pi's and Grok's own updaters
(`pi update --self`, `grok update`) run instead, because each detects its installer itself; the
runner's version check catches an updater that exits 0 without updating. Claude, Codex, and OpenCode updaters only act on their own native layout, so
those providers stay manual-only unless that layout is proven. Mise is checked
first, since a `mise x` wrapper can sit at a native installer's path, and `MISE_DATA_DIR` can put
installs anywhere, so `mise which` is asked whenever mise is on `PATH`. Each driver names its fixed
mise tool; mise must resolve the binary and list it in an active install of that tool requested as
`latest`, which gets `mise upgrade <tool>`. Weavewing keeps launching the configured path, so that
path must be a shim or under the tool's `latest` link, which the upgrade repoints: a version
directory (including one `mise activate` put on `PATH`) would keep running the old binary until mise
prunes it. Everything else mise touches (fixed version paths, pinned tools, wrappers, OpenCode 1.x,
whose mise tool crosses into 2.x) stays manual-only, so Weavewing never edits mise config. Nix store installs stay manual-only too, since the store is read-only. `mise latest` supplies the version, because settings such as
`minimum_release_age` can hold mise behind npm. A Grok cask whose Homebrew prefix
cannot be verified also stays manual-only: `grok update` would install a second copy. npm updates pin `--prefix` because the
`npm` on `PATH` can belong to a different Node than the one that owns the provider. Homebrew
compares against `brew info` since casks trail npm by hours; native installs share npm's version
train, so the registry stays authoritative for them. A Chocolatey install of Claude stays
manual-only: its package directory is writable only by administrators, and `claude update` through
the shim installs a native copy elsewhere. The latest version comes from `choco search`, and the
card shows `choco upgrade claude-code` without running it.
See the [resolver](../../apps/server/src/provider/providerMaintenanceRunner.ts).

Ownership is cached per instance and re-read immediately before an update runs. The
[runner](../../apps/server/src/provider/providerMaintenanceRunner.ts) refuses when the lock key
changed since the advisory, and reports success only when the refreshed provider is still installed
with a readable, current version.

## Protocol traps

Codex async questions arrive as notifications and are answered with a new user message. There is
no pending RPC response to send. The
[adapter](../../apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts) persists them as
`user_input_request` turn items and runtime requests with `responseCapability: { type: "message" }`.
Their execution nodes do not block the run. Web, desktop, and mobile use their normal question
panels, and requests remain pending after a turn finishes, a provider exits, or the server restarts.

`runtime-request.respond` reads the persisted request and question item, validates required
answers, and commits the resolution and a user message in one transaction. Repeating the same
command returns its receipt without posting the answer twice. The normal message path starts or
resumes a run, queues behind active work, or steers when the adapter supports it. Blocking questions
retain the provider's live response path. Do not infer that a request has disappeared merely because
it is outside the recent history window.

Native `/goal` state belongs to the provider and is mirrored on the provider thread. Codex starts
the next goal turn on its own milliseconds after the last one completes, so the
[adapter](../../apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts) keeps the run open
and adds that turn to it. One run can therefore own several native turns. `/goal` commands that
start no Codex turn settle on a provider turn without a native ref, which native rollback must
not count. Claude's SDK mode emits no goal events; its adapter reads goal state from the
synthetic command output and Stop hook feedback in the transcript.

Capabilities must describe what the provider can actually do. Antigravity can capture workspace
checkpoints but cannot roll back its conversation. The [checkpoint boundary](./overview.md#turn-completion-and-checkpoints)
therefore rejects revert before touching files. Native permission and question option IDs must
also survive normalization; a display label is not necessarily a valid reply.

## Instruction text after an update

Codex takes Weave's instruction text with every turn, so a thread resumed after an update gets the
new text. Claude Code does not: on every `--resume` it replays the system prompt the session last
built, at its start or its latest compaction, and ignores the append Weave passes.

The [Claude adapter](../../apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts) therefore
records, in the provider thread's native metadata, digests of the append sections the session
holds. The record is server state; the wire projection leaves it out. When a process opens by
resuming, the [comparison](../../apps/server/src/orchestration-v2/Adapters/ClaudeInstructionUpdates.ts)
puts one marked `<system-reminder>` ahead of the next ordinary prompt. The reminder gives added and
changed sections in full and names removed ones. The record moves forward when Claude Code echoes
that prompt or reports that it started, so a lost process sends the notice again rather than
dropping it. Without either signal, the record counts the prompts whose own result completed them
while carrying the notice and assumes delivery after two, so a notice goes out at most twice. The
record follows Claude Code's own behaviour:

- Compaction and `/clear` rebuild the prompt from the running process's append.
- A fork at the head replays its source's prompt and notices.
- A context rewind keeps the turn's prompt and later messages, so it keeps the record.
- A rollback cut or an earlier fork holds an unknown mix of notices, so the rollback or fork
  stores an unknown record at once.
- A session with an unknown record gets the complete current set once, which retires any earlier
  section it does not repeat.

The session importer strips the marked notice from Claude sessions only, and only when the span
from its marker line to its own closing tag is exact, so an imported Claude session does not show
it as the user's text. The context breakdown reports the recorded start append, not the one Weave passed,
and charges the notice to the turn whose prompt carries it. Tool descriptions are not covered: a
tool Claude already loaded keeps its old description, so guidance whose change must reach existing
threads belongs in the instruction text.

## Tool descriptions and the guide

Agents see a tool's description only when its tool is listed, and Claude Code, Codex and
Antigravity defer most tools behind a search, so descriptions must stay short. Longer guidance
lives in the [`guide`](../../apps/server/src/mcp/toolkits/guide/tools.ts) tool, one file per topic
under [`guide/topics`](../../apps/server/src/guide/topics/), and works the same for every provider.
Settings turns each topic off with `disabledGuideTopics`. `guide` then refuses the topic, and it
leaves the tool list once every topic is off. Tool descriptions are fixed when the server
registers them, so a description that names a turned-off topic keeps naming it.

Agents skip a fetch when the task looks easy, so split text by what it decides:

- The description keeps what an agent needs to decide whether to use the tool, and any rule whose
  breach is costly, such as a page that cannot send an answer back.
- The guide holds how to do it well: patterns, layout, worked shapes.
- A tool whose good use depends on a topic names it in one line of its description. Where the tool
  can detect a likely miss, its result names the topic too.

`guide` loads up front in Claude Code (`anthropic/alwaysLoad`), because a deferred guide is two
hops from the task. Its topics still load only on request, so guidance needed on most uses of a
tool belongs in that tool's description. Measure a description or topic change
with the `mcp-tool-use` [evals](../../evals/README.md), including a case where the task looks easy.

## Attachments and stored history

Attachments live outside the project workspace. The
[attachment boundary](../../apps/server/src/orchestration-v2/AttachmentClaims.ts) validates and claims
uploads for a thread; adapters choose native input formats for those environment-local files.
A path in the prompt does not grant filesystem access. Keep provider sandbox and approval rules
in force; copying uploads into the project to bypass them changes that boundary.

File attachments introduced a replay compatibility limit. Image-only clients cannot decode
file-bearing messages, and an image-only server can fail the entire environment's startup when
replaying one such event. Rollouts and downgrades must account for persisted history as well as
current client support.

## Provider diagnostics

Native event logs retain lifecycle events, responses, and failures. Token deltas and duplicate raw
frames are filtered before adapters copy or redact payloads. The filter accepts both legacy native
events and v2 protocol envelopes; decode failures remain visible through diagnostic frames.

Log payloads have a 64 KiB encoded budget. Large or deeply nested payloads become structural
summaries that retain routing identifiers, methods, status, and error fields. Traversal is bounded
before redaction and serialization, so logging a large response does not require several full
copies. These limits apply to diagnostics; provider event handling is unchanged.

Codex resumes with metadata-only reads when it needs a thread's identity and update time. Its
initialization capabilities opt out of `turn/diff/updated`: Weave derives diffs from checkpoints.
The logger filters those notifications before traversal when an older provider still sends them.

Model classification has its own [manifest constraints](./model-manifest.md). Assistant-reference
handling is documented under [citations](./assistant-citations.md).
