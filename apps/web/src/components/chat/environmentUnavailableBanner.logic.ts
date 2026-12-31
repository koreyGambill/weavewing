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
  starting?: { readonly messagesLoaded: boolean },
): EnvironmentUnavailableBanner {
  if (starting) {
    return {
      variant: "warning",
      title: `${label} is starting`,
      description: starting.messagesLoaded
        ? "Keep the app open, and messages go out once it's ready."
        : "This thread loads when it's ready.",
      action: null,
    };
  }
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
  if (phase === "connecting") {
    return {
      variant: "warning",
      title: `Connecting to ${label}`,
      description: null,
      action: null,
    };
  }
  const reconnecting = phase === "reconnecting";
  return {
    variant: phase === "error" ? "error" : "warning",
    title: `${label} is ${reconnecting ? "reconnecting" : "offline"}`,
    description: null,
    action: reconnecting ? "retry" : "reconnect",
  };
}
