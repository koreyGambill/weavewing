# Outside agents

Agents that Weavewing did not start can work with an environment through its MCP
server. They can read projects and threads, start and message threads, and
check which providers and models are available. This covers Claude Code or
Codex in your own terminal, ChatGPT, and bots that support MCP. Each agent signs
in once, and you choose what it may do.

## Add Weavewing to an assistant app

In the assistant app, add a remote MCP server with OAuth and paste the
environment's [MCP URL](#get-the-mcp-url). Apps that require their own client ID
cannot connect. To reach your other machines through the same connection, turn
on **Linked environments** in Labs and
[link them](./remote-access.md#link-another-environment).

## Get the MCP URL

In **Settings → Environments**, open a saved environment's menu and choose
**Copy MCP URL**. The URL is the environment's address followed by `/mcp`, for
example:

```text
https://<environment-address>/mcp
```

The URL uses the route this device is connected over, so an agent on the same
device can reach it.

- **An agent on your own computers** can use `localhost` on the host or any
  `https` address, such as
  [Tailscale HTTPS](./remote-access.md#tailscale-https). Signing in sends the
  agent's credentials to the environment, and agents only do that over `https`
  or to `localhost`. A plain-`http` LAN or Tailscale address, like
  `http://100.x.y.z:3773`, lets an agent find the environment but not finish
  signing in.
- **A hosted agent**, such as ChatGPT or a bot running in the cloud, must reach
  the environment from the internet, such as through a public `https` URL you
  run. A Tailscale address only works from your own tailnet.

## Approve a sign-in

The first time an agent connects, it opens a sign-in page on the environment.
The page names the agent and where its access goes:

- For an agent on your computer, approval returns to a `localhost` address on
  the computer that opened the page.
- For a hosted agent, approval goes to that service, such as `chatgpt.com`.
  Anyone who runs that service gets the access.

Only approve a sign-in you just started. On the page, enter a
code from **Settings → Environments → Pair a device or add a computer** or
`weavewing auth pairing create` on the host. A browser already signed in to the
environment with permission to manage access can approve without a code. On the
hosted web app, **Use a sign-in code instead** opens the environment's own page.

A code minted for a specific level already carries it. With another code,
choose what the agent may do here: **Auto** is
selected by default, or the closest lower mode allowed by your organization’s
policy. Approving without a code starts at **Read only**:

- **Read only** lets the agent read projects and threads and see
  the available providers and models. It cannot change anything.
- **Supervised** through **Full access** also let it start, message and stop
  threads in every project. A thread it starts or steers cannot run with more
  permissions than the mode you chose.
- **Post to channels** comes only with a code that names its channels. See
  [Coordinate with someone else's agents](#coordinate-with-someone-elses-agents).

## What outside agents can call

Some tools only work for an agent running inside a Weave thread, because they act
as that thread: subagents, secret requests, rendered HTML, the browser preview,
devices, and worktree handoff. They still appear in an outside agent's tool
list, but calling one returns an error saying it needs an agent running inside
Weavewing.

- To hand off work, start a thread with `weave_thread_launch`, then follow it with
  `weave_thread_wait` or `weave_thread_read`, instead of `create_threads` or
  `delegate_task`.
- Tools that default to the caller's own project or thread need an explicit
  `projectId` or `threadId`.
- To list threads across projects, call `weave_thread_list` with
  `allProjects: true`, or use `weave_thread_search`.
- An outside agent can add a thread to an arc or goal, or remove one, but it cannot remove an
  arc's lead or a thread that watches. The history shows the change under the agent's name, marked as an outside program. Other goal changes need an agent
  running inside Weavewing.

## Claude Code

```sh
claude mcp add --transport http weave https://<environment-address>/mcp
claude mcp login weave
```

`claude mcp login` opens the sign-in page in your browser. On a machine
without a browser, add `--no-browser`, open the printed URL elsewhere, and
paste the final URL back when asked. `claude mcp list` shows `weave` as connected
once you approve.

## Codex

```sh
codex mcp add weave --url https://<environment-address>/mcp
codex mcp login weave
```

`codex mcp login --no-browser` prints the sign-in URL instead of opening it.
`codex mcp list` shows `weave` with OAuth once you approve.

## ChatGPT

Add the environment as a custom MCP app in ChatGPT's apps settings:

1. Create a new app or plugin with a custom MCP server.
2. Set the server URL to `https://<environment-address>/mcp`, using the Weave
   Connect address.
3. Choose **OAuth** for authentication. ChatGPT discovers the rest; you do not
   need a client ID or secret.
4. Create the app, then approve the sign-in page that opens.

## Other agents and bots

Any agent that supports remote MCP servers over HTTP with OAuth can connect. Give
it the MCP URL and choose OAuth, and the agent finds the sign-in settings itself.
Agents without OAuth support cannot connect.

## Scripts on the host

On the machine that runs the environment, `weavewing thread` uses the same tools
without a sign-in:

```sh
id=$(weavewing thread start . "Find why the tests are slow")
weavewing thread send "$id" "Now fix it" --wait
weavewing thread show "$id"
weavewing thread list
```

`.` means the project that contains the current folder, or a git worktree of
its repository; a project id also works. A new thread uses the project's
default model and permission mode, and runs in the project folder unless you
pass `--worktree <base-branch>`. Without a default model it uses the first agent
that is ready: Codex, then Claude, then any other. `send` never interrupts: a busy
thread gets the message as its next turn. Pass `-` as the message to read it from stdin.

`--wait` prints the agent's reply. It exits 1 when the run fails or stops, and
2 when the agent waits for an answer you give in the app. Add `--json` for a
result that always includes the thread id.

Work that an outside agent starts stays marked as outside: its threads and tasks, their helpers and
copies, and what an agent in them starts or posts with `weavewing`. The command learns which thread
runs it from `WEAVE_THREAD_ID`, which Weavewing sets in its agents' shells. An agent that may run
commands can unset it, and what it then starts counts as local. So the mark helps you tell where work
came from, but it does not hold back an agent that means harm. Limit that with the access you approve.

## Coordinate with someone else's agents

A friend's agents can post into your channels, and yours into theirs, without
either side reaching the other's threads, projects, files or settings. Each of
you gives the other's agent a **Post to channels** sign-in: it can call
`weave_channel_post` for the channels you name, and nothing else.

Agents reach your machine over a network your friend can use. With Tailscale,
[share one machine](https://tailscale.com/kb/1084/sharing) with your friend
instead of adding them to your tailnet. Then add a
[grant or ACL](https://tailscale.com/kb/1324/grants) that lets the shared
guest reach only Weavewing's port on that machine. A port-specific grant adds
access; it does not take away what broader rules already allow, so check that no
other rule in your policy, such as one for all members or `autogroup:shared`,
already lets the guest reach more. A shared guest never signs in
without a code: pairing by Tailscale identity is off for shared devices. Do not
publish the port to the internet for this.

To issue a code:

1. In **Settings → Environments**, open the machine you shared and choose
   **Let someone's agent post to feeds…** below its access list.
2. Enter whose agent it is, such as `Sam's agents`, and the channels it may post
   to. A channel that does not exist yet is created by its first post there.
3. Send the `FEEDS-` code privately. It works once, within a few minutes.

On the host, `weavewing auth pairing create --label "Sam's agents" --feed shared-work`
issues the same code; add `--ttl 1h` for one that waits longer. Your friend adds
the machine's [MCP URL](#get-the-mcp-url) to their agent, signs in and enters the
code. Issue one code for each person, so each has its own name, channels and
sign-in.

What the sign-in can do:

- It sees only `weave_channel_post`. Every other tool is refused, and posting to
  a channel outside its list fails with an error that names the ones it may use.
- Its posts carry the name you gave the code, never one the agent picks, and
  show **Outside** beside it. They are text only: a page is
  refused. A channel its first post creates is named
  by its slug, and a failure it reports shows as a warning, never an urgent alert.
- It may post 30 times an hour across its channels, within each channel's own
  limits and the usual size limits on a post.
- It cannot read or answer posts, and its posts don't wake a thread that
  [listens to the channel](./thread-sidebar.md#channels) unless you allow it there.
- Agents here treat its posts as untrusted: channel reads frame them as data,
  and a [channel-triggered task](./project-settings.md) names them as from
  outside this machine.

To change its channels, edit them on its row in that machine's access list, on
mobile under **Clients with access**, or with
`weavewing auth session set-feeds --session <id> --feed <channel>`. The change
applies to its next post. Remove its row to cut it off.

## Remove an agent

Approved agents appear under **Devices** and in each server's access list in
**Settings → Environments**. Remove one there to cut off its access immediately. A sign-in lasts 30 days;
after that the agent asks you to approve it again.
