/** How long an idle provider session keeps its process, and with it what the user allowed for it. */
export const PROVIDER_SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

const pause = `about ${Math.round(PROVIDER_SESSION_IDLE_TIMEOUT_MS / 60_000)} minutes without activity`;

/** When what Weavewing itself remembers for an agent ends. */
export const STANDING_APPROVAL_LASTS = `Ends with a restart, when the next turn starts with other permissions, or after ${pause}.`;

/** The same for a command the agent's own process remembers, which no permission change reaches. */
export const nativeApprovalLasts = (agent: string) =>
  `${STANDING_APPROVAL_LASTS} ${agent} repeats this command itself, without a note in the chat, and may remember it past a permission change.`;
