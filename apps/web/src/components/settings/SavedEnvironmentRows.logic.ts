import type { EnvironmentConnectionPresentation } from "@weave/client-runtime/connection";

export interface SavedBackendStatus {
  readonly text: string;
  readonly tone: "muted" | "error";
  /** Only new credentials reconnect it, so the row offers pairing again. */
  readonly pairAgain?: true;
  /** Someone took this device's access away, so the row offers to delete what it saved. */
  readonly deleteData?: true;
}

export function savedBackendStatus(environment: {
  readonly entry: { readonly enabled: boolean };
  readonly connection: EnvironmentConnectionPresentation;
}): SavedBackendStatus {
  if (!environment.entry.enabled && environment.connection.phase !== "unsupported")
    return { text: "Off", tone: "muted" };
  const { connection } = environment;
  switch (connection.phase) {
    case "connected":
      return { text: "Connected", tone: "muted" };
    case "connecting":
      return { text: "Connecting", tone: "muted" };
    case "reconnecting":
      return {
        text: connection.error ? `Reconnecting: ${connection.error}` : "Reconnecting",
        tone: "error",
      };
    case "unsupported":
      return { text: "Client not supported", tone: "muted" };
    case "session-expired":
      return { text: "Session expired", tone: "error", pairAgain: true };
    case "access-removed":
      return { text: "Access removed", tone: "error", pairAgain: true, deleteData: true };
    case "error":
      return {
        text: connection.error ? `Connection failed: ${connection.error}` : "Connection failed",
        tone: "error",
      };
    case "offline":
      return { text: "Offline", tone: "muted" };
    case "available":
      return { text: "Not connected", tone: "muted" };
  }
}
