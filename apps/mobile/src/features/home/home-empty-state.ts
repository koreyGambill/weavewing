import { isWorkspaceCatalogPending, type WorkspaceState } from "../../state/workspaceModel";

export interface HomeEmptyState {
  readonly title: string;
  readonly detail: string;
  readonly loading: boolean;
  readonly showsAddEnvironment: boolean;
  /** A computer is there and loaded, so a first thread can start. */
  readonly showsStartThread: boolean;
}

export function deriveHomeEmptyState(catalogState: WorkspaceState): HomeEmptyState {
  const emptyState = deriveEmptyState(catalogState);
  return {
    ...emptyState,
    showsAddEnvironment: !emptyState.loading && !catalogState.hasReadyEnvironment,
    showsStartThread: !emptyState.loading && catalogState.hasReadyEnvironment,
  };
}

function deriveEmptyState(
  catalogState: WorkspaceState,
): Omit<HomeEmptyState, "showsAddEnvironment" | "showsStartThread"> {
  if (catalogState.isLoadingConnections) {
    return {
      title: "Loading environments",
      detail: "Checking saved environments on this device.",
      loading: true,
    };
  }

  if (!catalogState.hasConnections) {
    return {
      title: "No environments connected",
      detail: "Add an environment to start a thread.",
      loading: false,
    };
  }

  if (
    (catalogState.connectionState === "available" ||
      catalogState.connectionState === "offline" ||
      catalogState.connectionState === "error" ||
      catalogState.connectionState === "session-expired" ||
      catalogState.connectionState === "access-removed" ||
      catalogState.connectionState === "unsupported") &&
    !catalogState.hasLoadedShellSnapshot
  ) {
    return {
      title:
        catalogState.connectionState === "unsupported"
          ? "Client not supported"
          : catalogState.connectionState === "session-expired"
            ? "Session expired"
            : catalogState.connectionState === "access-removed"
              ? "Access removed"
              : "Environment unavailable",
      detail:
        catalogState.connectionError ??
        "The saved environment is offline. Check the URL or start the environment, then retry.",
      loading: false,
    };
  }

  if (isWorkspaceCatalogPending(catalogState)) {
    return {
      title: catalogState.hasReadyEnvironment ? "Loading threads" : "Connecting to environment",
      detail: "Loading threads from the saved environment.",
      loading: true,
    };
  }

  return {
    title: "No threads yet",
    detail: "Start one and say what you want done.",
    loading: false,
  };
}
