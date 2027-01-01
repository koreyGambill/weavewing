# Permission modes

Permission modes control when an agent needs your approval to act. Choose a mode in the message
composer; it applies to that thread. A new thread names its mode under the composer. In a thread
on your default mode, open the model picker and choose **Permissions** at its bottom, or press
`mod+shift+a`. A thread on another mode shows the mode next to the model.

Set the default for new threads in **Settings → Threads → New threads → Permissions**.
Projects can override the environment default. New threads use this setting rather than the
mode of the thread you were viewing. The initial default is **Full access**; existing threads
and modes you choose in a draft keep their permissions.

Before your very first message, a notice by the message box explains Full access. **Ask me first**
sets that thread, every other thread without a message and the default for new threads to
**Supervised**, on each connected computer. A project with its own permission keeps it. If a computer
could not be changed, a message names it, and you can try again while that chat stays open.
**Keep** changes nothing. Cursor and agents from the ACP Registry decide by themselves when to ask,
so they get no such choice. The notice does not come back after your answer or your first message, and it does not appear when
you already have threads, chose another default, may not change settings or have a managed policy
for permissions.

| Mode                  | Behavior                                                                              |
| --------------------- | ------------------------------------------------------------------------------------- |
| **Supervised**        | Requests approval for commands and file changes.                                      |
| **Auto-accept edits** | Approves file edits automatically; other actions can still require approval.          |
| **Auto**              | Uses the provider's automatic review to approve routine actions and ask about others. |
| **Full access**       | Allows commands and edits without approval prompts.                                   |

An administrator can cap the modes available on a machine with a
[managed policy](./managed-policy.md#permission-modes); modes above the cap show who manages them.

Approve or reject requests in the conversation to let the agent continue. Permission modes do
not prevent the agent from asking questions about the task. Subagent approval requests appear in
the parent conversation with the subagent's name, so you can respond without switching threads.

Each request shows what the agent wants to run, the reason it gave, and any warning from the
provider. Choose **Discuss** to ask about it before deciding, with an optional question: the
action does not run, the agent finishes its turn, and then your question arrives as your next
message, so the agent explains the action and asks again if it still needs it. The card reads
**Discussing** until the agent asks again or finishes its reply. Claude, Codex, Antigravity and other
ACP agents that can decline once offer **Discuss**.

A request can also offer to allow more than itself, and the card says what each choice covers:

- **Always allow this command** allows the same text in the same folder, compared exactly. An extra
  space or a variable in front makes it a different command. The command can still do something else
  next time, for example when it runs a script that has changed since.
- **Allow all commands** allows every command of the agent that asked. File changes, network requests and each
  other tool have a choice of their own.

Both end with a restart, when the next turn starts with other permissions or in or out of Plan mode, or
after about 30 minutes without activity. A change you take back before the next turn ends nothing.
They belong to the agent that asked: a subagent's never covers its parent or another subagent. What
runs because of one reads **Allowed by your earlier choice** in the conversation. Codex repeats a
single command itself, so those runs carry no such note.

| Agent                                                   | This command                         | Everything of a kind                             |
| ------------------------------------------------------- | ------------------------------------ | ------------------------------------------------ |
| Claude                                                  | Yes                                  | Commands, file changes, each other tool          |
| Codex                                                   | Yes, remembered by Codex itself      | Commands, file changes, network requests         |
| OpenCode                                                | Yes                                  | Commands                                         |
| Pi                                                      | The same request, whatever it is for | No                                               |
| Grok, Kiro, Antigravity, fx, Muse, and other ACP agents | No                                   | Only the agent's own choice, where it offers one |
| Cursor                                                  | Does not ask                         | Does not ask                                     |

Claude's own suggestions, such as a folder, a command pattern or a website, can no longer be taken
over from the card; add them to your Claude settings instead.

Codex may remember a single command past a permission change. **Allow all commands** also answers Codex when
it asks to run a failed command again outside its sandbox. For the agents that offer only their own
choice, the agent decides what it covers and for how long.

If your agent's own settings have rules that always ask, what they do here depends on the agent:

- **Claude:** a request it reports as caused by one of your ask rules offers no standing choice, and
  nothing you allowed earlier answers it. The same goes for a command it reports as made of several
  parts, because Claude does not say whether a rule covers one of them. **Allow all commands** can still
  cover a command your rules ask about, because Claude does not notice a rule inside `bash -c`, for
  example. A Claude Code older than 2.1.150 may not report your rules at all, so it gets no standing
  choice.
- **Codex:** a command that one of your `prompt` rules caused offers no standing choice, and nothing
  you allowed earlier in Weavewing answers it. Codex does not notice a rule inside `bash -c` either,
  so **Allow all commands** covers such a command.
- **OpenCode:** it never says which requests your settings asked for, so **Allow all commands** covers
  those too, and there is no such choice for file changes and other tools.

**Always allow this command** covers exactly the text you approved, even if one of your rules applies
to it and the agent did not say so. It is missing when the command changes the folder itself or runs
outside the thread's folder. A command you allowed can still reach files elsewhere.

Even after you allowed everything of a kind, Claude asks when it gives a reason to, such as a path
outside the thread's folder, and for every request from a connected app. Codex asks before it types
into a program that is already running.

Sending a message to steer or restart the agent declines the request it is waiting on, so Weavewing
asks first. Choose **Send and decline**, **Queue message** to keep the request waiting and send when
the turn ends, or **Answer tool call** to go back with your draft kept. A message you queue is sent
without asking. A subagent with its own thread keeps its request when you message the parent.

## Claude's own subagents

An agent file, such as one in a project's `.claude/agents` folder, can give a Claude subagent a permission
mode of its own. Where that mode asks less than a thread in **Supervised** or **Auto-accept edits**, the
thread wins: Weavewing asks before what the subagent's mode would let through. It then asks even for what
your own Claude settings allow, and each time anew. Only Claude's tools for reading and searching files
stay silent, as long as they stay in the thread's folder; every command asks, also one that only reads. In
**Auto** and **Full access**, the agent file's mode applies.

In a thread that never asks, such as some automations run in, the call is refused instead, even where one
of your allow rules permits it to the thread itself.

A skill can bring commands of its own that run as it loads. Weavewing asks before such a subagent loads a
skill or starts another agent, but the card does not show those commands. It does not ask about a skill
that an agent file loads from the start. For an agent the thread starts directly, the commands of such a
skill are judged in the thread's own mode.

## Plan mode with Claude

An agent or a scheduled task can start a Claude thread in Plan mode, and Claude can switch to it by
itself. Claude is then told to investigate and to propose a plan. That is an instruction, not a lock:
the thread's permission mode still decides what asks you first.

- **Supervised** and **Auto-accept edits:** Claude asks before every command it does not recognize as
  only reading, and before it changes a file.
- **Auto** and **Full access:** Claude's own check judges each command. What it finds harmless runs
  without asking, even if it changes something. What it stops does not run, and after several stops in a
  row Claude asks you. If that check is unavailable, or Claude switched to Plan mode by itself in
  **Full access**, Claude asks instead. Claude also asks before it changes a file with its own tools.

With every permission mode, Claude writes its own plan file without asking. Commands that your own or the
project's Claude settings allow can run without asking here too, but file changes still ask. While
Claude's own check is active, it ignores very broad allow rules.

A message you send from the web view ends Plan mode. While Claude still works in the background, Plan mode
can be switched neither on nor off, just like the permission mode: wait for the work to finish, or press
**Stop**. Your message is sent all the same, and the thread stays in Plan mode. A scheduled task that
continues an existing thread runs with that thread's permission mode and Plan mode, not with its own.
Its page under **Automations** names the ones its runs have.

When Plan mode ends, the thread's own permission mode applies again. That Claude asks in **Supervised**
and **Auto-accept edits** depends on a setting of Claude Code. A Claude Code too old to have its own check
(2.1.80, for example) asks in Plan mode with every permission mode.

## Stricter permissions while work continues

A subagent or background command keeps the permissions it started with. While one still runs, Claude and
Codex threads refuse a stricter permission mode, and Plan mode: wait for the work to finish, or press
**Stop**, then try again. On Codex you can still choose a wider mode in the meantime; it applies from the
next turn.

On Codex, Stop may not reach the following work. The message then suggests a restart of Weavewing instead:

- a subagent from before a restart that Weavewing can no longer identify, and what it started
- a command left over from a failed turn or a failed Stop, until a later Stop ends it
- a subagent's own subagent, once everything above it has finished

Once a stricter permission mode is set, earlier Codex subagents follow it too when they get new work.
They keep it when you widen the mode again, so an earlier subagent can still ask.

A Codex subagent from before a restart asks for approval like any other when the agent gives it new work. If
Weavewing can't tell which subagent asks, it refuses. While the agent that leads it is working, a line in that
thread says what was asked.

Codex gives Plan mode to the main agent only. Its subagents, earlier and new ones, work with the thread's
permission mode. If you switch Codex to Plan mode while it is answering, that answer goes on as before, and
Plan mode applies from the next turn.

## Provider differences

Providers enforce permissions differently. Some read-only actions can proceed in **Supervised**.
**Auto** uses automatic review on Codex, Claude, Cursor, Grok, and fx; providers without an equivalent,
including OpenCode and Antigravity, fall back to asking. On Grok, commands its review blocks come
to you for approval. On fx, prompts it still sends also come to you.

Muse Code offers only **Supervised** and **Full access**. A Muse thread already set to another mode
runs in **Supervised**.

Weavewing offers no **Auto-accept edits** or **Full access** for fx. An fx thread already set to either runs in
**Supervised**.

Grok offers no **Auto-accept edits**. A Grok thread already set to it runs in **Supervised**. Grok
file-change approvals offer **Allow all edits this session**. Its command approvals have no
session-wide choice, because Grok would remember that command for the whole project.

ACP Registry agents run their own tools in their own mode; Weavewing answers their approval requests
by the permission mode. See [ACP Registry permissions](./providers-acp.md#permissions-and-terminals).

Claude can still ask in **Full access** when its settings disable bypass permissions or require
approval for an action. Dangerous-removal safety checks in bypass mode reject the command with
the original warning. Claude can use a safe rewrite when the warning supplies one; otherwise it
continues without the removal and tells you what it skipped.
While a Claude approval is pending, sending a text reply and choosing **Send and decline** declines
that request and gives your text as feedback directly to the agent that asked, including a subagent.
Other pending requests stay unanswered.

Codex asks before its first computer-use action in a thread, in every mode including **Full
access**. Choose **Allow any app this session** to let it control any app Codex permits for the rest of the
session without asking again. If nobody answers, Codex stops waiting after a few minutes and the
action fails; the prompt then closes and can no longer be answered.

Antigravity can still send native approval requests in **Full access**. It only offers remembered
approvals for actions that support them.

Kiro offers only **Supervised** and **Full access**. In **Supervised** Kiro also asks you to
review a turn's file changes. See [Kiro permissions](./providers-kiro.md#permission-modes).

To see what you approved before, and why you were asked, open
**Answered approvals** in [Collaboration](./reviews.md).

See the [provider guides](./install.md#providers) for setup and provider-specific limits.

## When the settings file can't be read

If you edit the server's `settings.json` by hand and make a mistake, Weavewing never falls back to
**Full access**. It shows a notice that names the file, and leaves the file as it is. The apps show
one for every connected computer, such as WSL; on a phone it stands above your threads. The same
happens when Weavewing isn't allowed to read the file.

- While the server runs, your last settings keep applying, and no change to them can be saved. The
  same goes if the file is deleted.
- After a restart, new threads and automations start in **Supervised**, and agents can't use the
  browser or devices. Existing threads, and automations that continue in them, keep their mode. All
  other settings are at their defaults, so accounts you switched off can be used again.

Repair the file, or put it back, and choose **Check again**. If there is no file when Weavewing
starts, it uses its defaults, as in a new installation.
