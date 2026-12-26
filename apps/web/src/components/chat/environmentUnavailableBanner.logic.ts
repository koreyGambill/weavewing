import type { EnvironmentConnectionPhase } from "@weave/client-runtime/connection";

export interface EnvironmentUnavailableBanner {
  readonly variant: "error" | "warning";
  readonly title: string;
  /** Replaces the connection diagnosis headline when the state already says what to do. */
  readonly description: string | null;
  readonly action: "pair-again" | "retry" | "reconnect" | null;
}

/** What the composer says about the thread's environment while it cannot be used. */
export function environmentUnavailableBanner(
  label: string,
  phase: EnvironmentConnectionPhase,
): EnvironmentUnavailableBanner {
  if (phase === "session-expired") {
    return {
      variant: "error",
      title: `Session with ${label} expired`,
      description: "Pair this device again to reconnect.",
      action: "pair-again",
    };
  }
  if (phase === "access-removed") {
    return {
      variant: "error",
      title: `This device's access to ${label} was removed`,
      description: "Pair it again with a new code to reconnect.",
      action: "pair-again",
    };
  }
  const reconnecting = phase === "connecting" || phase === "reconnecting";
  return {
    variant: phase === "error" ? "error" : "warning",
    title: `${label} is ${reconnecting ? "reconnecting" : "offline"}`,
    description: null,
    action: phase === "connecting" ? null : reconnecting ? "retry" : "reconnect",
  };
}
