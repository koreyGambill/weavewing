# Permission modes

Permission modes control when an agent needs your approval to act. Choose a mode in the message
composer; it applies to that thread. A new thread names its mode under the composer. In a thread
on your default mode, open the model picker and choose **Permissions** at its bottom, or press
`mod+shift+a`. A thread on another mode shows the mode next to the model.

Set the default for new threads in **Settings → Threads → New threads → Permissions**.
Projects can override the environment default. New threads use this setting rather than the
mode of the thread you were viewing. The initial default is **Full access**; existing threads
and modes you choose in a draft keep their permissions.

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

**Always allow this session** covers more than the one request. For Claude, Codex and Pi, the card says
what it allows and when that ends. For Claude, it is the rule Claude suggests, or every use of the tool when it
suggests none. For Codex, it is every command, or every file change, in that thread. The permission
ends with the agent's process, for example after a restart or a longer pause. Changing the thread's
permissions ends Codex's sooner, but Codex may still repeat exactly what you allowed. Other ACP agents
offer **Always allow** only when they support it, and decide themselves what it covers and for how long.
Afterwards the request reads **Always allowed** in the conversation; hover or open it to see what it
covers.

Sending a message to steer or restart the agent declines the request it is waiting on, so Weavewing
asks first. Choose **Send and decline**, **Queue message** to keep the request waiting and send when
the turn ends, or **Answer tool call** to go back with your draft kept. A message you queue is sent
without asking. A subagent with its own thread keeps its request when you message the parent.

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
