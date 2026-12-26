/** How long an idle provider session keeps its process, and with it what the user allowed for it. */
export const PROVIDER_SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * When a grant kept in the agent's process ends, for the approval card. `earlier` names what else
 * ends it, to follow "until".
 */
export function sessionGrantLasts(earlier?: string): string {
  const minutes = Math.round(PROVIDER_SESSION_IDLE_TIMEOUT_MS / 60_000);
  return `Lasts until ${earlier === undefined ? "" : `${earlier} or `}the agent's process ends, for example after a restart or about ${minutes} minutes without activity.`;
}
