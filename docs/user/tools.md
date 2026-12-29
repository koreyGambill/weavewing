# Skills and MCP servers

**Settings → Tools** controls what agents can use on an environment: the skills they load and the
MCP servers Weavewing gives them. Pick a project in the settings crumb to change them for that
project only. Changes apply when an agent session next starts; use **Restart agent session** in the
command palette to pick them up in an open thread.

## Skills

The **Skills** tab lists every skill the environment's agents find, grouped by where it lives: the
selected project, your personal folders (such as `~/.agents/skills` and `~/.claude/skills`), and
plugins. A skill is listed once even when several folders or agents have it.

Turning a skill off removes it from the composer's skill menu and hides it from Claude, Codex and
OpenCode sessions. Other providers may still use the skill. A skill switched off in the agent's own settings shows as
off and can't be turned on here.

With a project selected, a switch overrides the environment for that project only: you can turn a
skill off for one project, or back on where the environment has it off.

## MCP servers

The **MCP servers** tab lists servers Weavewing adds to supported agent sessions, next to its own
`weave` server and the servers each agent already loads from its own config, which keep working
unchanged. Weavewing never edits those config files.

**Add server** takes a command (such as `npx -y @playwright/mcp`) or a URL. Pasting the JSON
snippet from a server's documentation fills in the form. Literal environment and header values
are stored in the environment's secret store. Leave a saved secret field empty to keep its value.
Use the unlocked input for a reference such as `${API_TOKEN}`. Adding or editing a server
needs permission to manage providers, because a server runs on the environment for every agent.

A URL server that asks you to sign in in a browser shows **Sign in** on its row. Weavewing opens
the server's sign-in page and keeps the result on the environment, so one sign-in covers every
agent it starts there. Agents reach the server through Weavewing and never see the token, and
Weavewing renews it when it runs out. **Sign out** forgets it. Open threads pick up either change
after **Restart agent session**. The server has to support OAuth with dynamic client registration, and
its sign-in addresses have to use `https`, or `http` on the same computer. For one that doesn't, add
its token as an `Authorization` header instead. Signing in needs permission to manage providers.

**Test connection** in a server's menu connects from the environment the way an agent would, with
the saved secrets and any sign-in, and reports how many tools the server lists or why it could not
connect. A command server is started for the test and stopped after it. It works on a server
that is switched off, and needs permission to manage providers.

With a project selected, servers you add belong to that project. Giving one the same name as an
environment server replaces it for the project, which is how to point a project at a different
account. Inherited servers can be switched off for the project without removing them elsewhere.

Claude, Codex, Cursor, OpenCode, Grok and other ACP agents get these servers. ACP agents that don't
support URL servers only get command servers. Pi and Muse aren't supported yet. OpenCode 1
connections using an external server URL don't receive these servers: that server retains dynamic
configuration after the Weave session ends. Configure MCP in that external server directly.

## For one thread

Open **Tools** in the composer on web or desktop, or the thread's settings on mobile. Switch a
server or skill and choose **Restart agent session**. The thread follows environment and project defaults for
entries you leave alone. Weave's own MCP server stays available. A delegated child in the same
environment inherits its parent's switches. An automation that starts a new thread uses its
project's current defaults.

## Ask an agent to add a server

An agent in a full-access thread can add an MCP server to that thread's project. URL and command
servers need your approval on the question card before the agent can save them. Once you approve
the server, the agent can retry the same change. For credentials, use the private card from `request_secret`.
Credentials saved through the card live in the environment's secret store.
