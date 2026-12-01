/** How much of the discussed action the message quotes; the agent has the rest in its own turn. */
const ACTION_QUOTE_LIMIT = 200;

/**
 * The user's next message after they discuss an approval, which the provider only declined; it
 * names the action, so two discussions stay distinct.
 *
 * @example
 * approvalDiscussMessage({ action: "rm -rf build", feedback: "Is it tracked?" });
 */
export function approvalDiscussMessage(input: {
  /** The command or action that was asked for, such as the approval's prompt. */
  readonly action: string | undefined;
  readonly feedback: string | undefined;
}): string {
  const action = input.action?.trim().replace(/\s+/g, " ");
  const quoted = !action
    ? "that tool call"
    : `\`${action.length > ACTION_QUOTE_LIMIT ? `${action.slice(0, ACTION_QUOTE_LIMIT - 1)}…` : action}\``;
  const note = input.feedback?.trim();
  const explain = note
    ? "say what it does and why you need it, and answer my note below"
    : "say what it does and why you need it";
  const ask = `I declined ${quoted} only to discuss it, not to refuse it, so you may call it again. In your reply, ${explain}. Then make the same call again in that reply, so the approval prompt comes back to me. Don't ask me in text whether to go ahead.`;
  return note ? `${ask}\n\n${note}` : ask;
}
