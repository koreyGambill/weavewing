/** How long an idle provider session keeps its process, and with it what the user allowed for it. */
export const PROVIDER_SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * When a grant kept in the agent's process ends, for the approval card. `end` follows "until".
 * Background work keeps an idle process longer, so the pause is a minimum.
 */
export function sessionGrantLasts(end = "the agent's process ends"): string {
  const minutes = Math.round(PROVIDER_SESSION_IDLE_TIMEOUT_MS / 60_000);
  return `Lasts until ${end}, for example after a restart or at least about ${minutes} minutes without activity.`;
}
