/** How much of the discussed action the message quotes; the agent has the rest in its own turn. */
const ACTION_QUOTE_LIMIT = 200;

/**
 * The user's message that follows a declined approval the user wants to discuss, for providers
 * told only that the call was declined. It names the action, so two discussions stay distinct.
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
  const ask = `I declined ${quoted} only to discuss it, not to refuse it. Explain what it does and why you need it`;
  const text = input.feedback?.trim();
  return text
    ? `${ask}, answer what I ask below, then request it again.\n\n${text}`
    : `${ask}, then request it again.`;
}
