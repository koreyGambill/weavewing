import * as Dialog from "../components/ui/Dialog";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { runAtomCommand } from "@weave/client-runtime/state/runtime";

import {
  confirmWithCurrentCounts,
  type ServerDataCounts,
  undeletedText,
} from "@weave/client-runtime/connection";
import { removeEnvironmentText } from "../features/connection/environmentDataTexts";
import { countPullRequestReviewDrafts } from "../features/pull-requests/usePullRequestReviewDraft";
import { useConnectionController } from "../features/connection/useConnectionController";
import { useRetryEnvironment } from "../features/connection/useRetryEnvironment";
import { environmentPresentations } from "./presentation";
import { useWorkspaceConnectionState, useWorkspaceEnvironments } from "./workspace";
import type { SavedRemoteConnection } from "../lib/connection";
import { appAtomRegistry } from "./atom-registry";
import type { ConnectedEnvironmentSummary, EnvironmentRuntimeState } from "./remote-runtime-types";
import { environmentSession } from "./session";
import { threadOutboxManager } from "./thread-outbox";
import { hasUndeletedAttachmentFiles } from "./undeleted-attachment-files";
import { countUnsentDrafts, waitForComposerDraftsLoaded } from "./use-composer-drafts";
import { environmentCatalog } from "../connection/catalog";
import { environmentLabelsAtom } from "./environment-labels";
import { createRemoteEnvironmentProjectionAtoms } from "./remote-environment-projections";
import { serverEnvironment } from "./server";
import { connectPairingUrl as connectPairingUrlCommand } from "../connection/onboarding";

const connectionPairingUrlAtom = Atom.make("").pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:connection-pairing-url"),
);

const pendingConnectionErrorAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:pending-connection-error"),
);

export function setPendingConnectionError(message: string | null): void {
  appAtomRegistry.set(pendingConnectionErrorAtom, message);
}

export interface PairingOutcome {
  readonly ok: boolean;
  /** Shown beside the pairing form; null when the failure got its own dialog. */
  readonly error: string | null;
}

async function readUnsent(environmentId: EnvironmentId): Promise<ServerDataCounts["unsent"]> {
  try {
    await waitForComposerDraftsLoaded();
    if (!(await threadOutboxManager.load())) return null;
    return {
      drafts: countUnsentDrafts(environmentId),
      queued: Object.values(appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom))
        .flat()
        .filter((message) => message.environmentId === environmentId).length,
      reviews: await countPullRequestReviewDrafts(environmentId),
    };
  } catch {
    return null;
  }
}

export interface SavedServerData extends ServerDataCounts {
  /** Whether this device keeps anything of the server, unsent or not. */
  readonly any: boolean;
}

/** Reads how much this device keeps of a server, as it is now. */
export async function readSavedServerData(environmentId: EnvironmentId): Promise<SavedServerData> {
  const [unsent, filesLeft, result] = await Promise.all([
    readUnsent(environmentId),
    hasUndeletedAttachmentFiles(environmentId).catch(() => true),
    runAtomCommand(appAtomRegistry, environmentCatalog.readSavedCopy, environmentId, {
      label: "saved copy read",
      reportFailure: false,
    }),
  ]);
  // A copy that cannot be read may still be there.
  const copy = AsyncResult.isSuccess(result) ? result.value : { threads: 0, any: true };
  return {
    threads: copy.threads,
    unsent,
    any:
      copy.any ||
      filesLeft ||
      unsent === null ||
      unsent.drafts + unsent.queued + unsent.reviews > 0,
  };
}

/** Pairs with the environment behind a pairing link and saves it. */
export async function pairEnvironment(
  pairingUrl: string,
  expectedEnvironmentId?: EnvironmentId,
  knownAddressOnly?: true,
): Promise<PairingOutcome> {
  const result = await runAtomCommand(
    appAtomRegistry,
    connectPairingUrlCommand,
    {
      pairingUrl,
      ...(expectedEnvironmentId === undefined ? {} : { expectedEnvironmentId }),
      ...(knownAddressOnly === undefined ? {} : { knownAddressOnly }),
    },
    { reportFailure: false },
  );
  if (AsyncResult.isSuccess(result)) {
    appAtomRegistry.set(connectionPairingUrlAtom, "");
    return { ok: true, error: null };
  }
  const error = Cause.squash(result.cause);
  const message = error instanceof Error ? error.message : "Failed to pair with the environment.";
  if (
    error !== null &&
    typeof error === "object" &&
    "reason" in error &&
    error.reason === "unsupported"
  ) {
    Dialog.alert("Client not supported", message);
    return { ok: false, error: null };
  }
  return { ok: false, error: message };
}

const remoteEnvironmentProjections = createRemoteEnvironmentProjectionAtoms({
  presentationAtom: environmentPresentations.presentationAtom,
  preparedConnectionAtom: environmentSession.preparedConnectionValueAtom,
  serverConfigAtom: serverEnvironment.configValueAtom,
  labelsAtom: environmentLabelsAtom,
});

export const environmentConnectedAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(remoteEnvironmentProjections.runtimeStateAtom(environmentId))?.connectionState ===
      "connected",
  ).pipe(Atom.withLabel(`mobile:environment-connected:${environmentId}`)),
);

const EMPTY_SAVED_CONNECTION_ATOM = Atom.make<SavedRemoteConnection | null>(null).pipe(
  Atom.withLabel("mobile:saved-connection:empty"),
);

const EMPTY_RUNTIME_STATE_ATOM = Atom.make<EnvironmentRuntimeState | null>(null).pipe(
  Atom.withLabel("mobile:environment-runtime-state:empty"),
);

export const savedConnectionsByIdAtom = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  return Object.fromEntries(
    [...catalog.entries.keys()].flatMap((environmentId) => {
      const connection = get(remoteEnvironmentProjections.savedConnectionAtom(environmentId));
      return connection === null ? [] : [[environmentId, connection]];
    }),
  ) as Record<EnvironmentId, SavedRemoteConnection>;
}).pipe(Atom.withLabel("mobile:saved-connections-by-id"));

export function useSavedRemoteConnections() {
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const savedConnectionsById = useAtomValue(savedConnectionsByIdAtom);

  return {
    isLoadingSavedConnection: !catalog.isReady,
    savedConnectionsById,
  };
}

export function useSavedRemoteConnection(
  environmentId: EnvironmentId | null,
): SavedRemoteConnection | null {
  return useAtomValue(
    environmentId === null
      ? EMPTY_SAVED_CONNECTION_ATOM
      : remoteEnvironmentProjections.savedConnectionAtom(environmentId),
  );
}

export function useRemoteEnvironmentRuntime(
  environmentId: EnvironmentId | null,
): EnvironmentRuntimeState | null {
  return useAtomValue(
    environmentId === null
      ? EMPTY_RUNTIME_STATE_ATOM
      : remoteEnvironmentProjections.runtimeStateAtom(environmentId),
  );
}

export function useRemoteConnectionStatus() {
  const state = useWorkspaceConnectionState();
  const connectedEnvironments: ReadonlyArray<ConnectedEnvironmentSummary> =
    useWorkspaceEnvironments();
  const pendingConnectionError = useAtomValue(pendingConnectionErrorAtom);

  return {
    connectedEnvironments,
    connectionState: state.connectionState,
    connectionError: pendingConnectionError ?? state.connectionError,
  };
}

export function useRemoteConnections() {
  const controller = useConnectionController();
  const connectionPairingUrl = useAtomValue(connectionPairingUrlAtom);
  const { connectedEnvironments, connectionError, connectionState } = useRemoteConnectionStatus();

  const onChangeConnectionPairingUrl = (pairingUrl: string) => {
    appAtomRegistry.set(connectionPairingUrlAtom, pairingUrl);
  };

  const onConnectPress = (
    pairingUrl?: string,
    expectedEnvironmentId?: EnvironmentId,
    knownAddressOnly?: true,
  ) => pairEnvironment(pairingUrl ?? connectionPairingUrl, expectedEnvironmentId, knownAddressOnly);

  const onReconnectEnvironment = useRetryEnvironment();
  const onSetEnvironmentEnabled = (environmentId: EnvironmentId, enabled: boolean) =>
    controller.setEnvironmentEnabled(environmentId, enabled);
  const onUpdateEnvironment = (
    environmentId: EnvironmentId,
    updates: { readonly label: string; readonly displayUrl: string },
  ) => controller.updateEnvironment(environmentId, updates);

  const onRemoveEnvironmentPress = (environmentId: EnvironmentId, onRemoved?: () => void) => {
    const environment = connectedEnvironments.find(
      (candidate) => candidate.environmentId === environmentId,
    );
    if (!environment) {
      return;
    }
    const ask = (counts: ServerDataCounts, grew: boolean) =>
      new Promise<true | null>((resolve) =>
        Dialog.alert(
          "Remove from this device?",
          removeEnvironmentText(environment.environmentLabel, counts, grew),
          [
            { text: "Cancel", style: "cancel", onPress: () => resolve(null) },
            { text: "Remove", style: "destructive", onPress: () => resolve(true) },
          ],
        ),
      );
    void confirmWithCurrentCounts(() => readSavedServerData(environmentId), ask).then(
      async (confirmed) => {
        if (confirmed === null) return;
        const result = await controller.removeEnvironment(environmentId);
        if (!AsyncResult.isSuccess(result)) return;
        onRemoved?.();
        if (result.value.length > 0)
          Dialog.alert(
            "Could not delete everything",
            `${undeletedText(result.value)} The app tries again when it next starts.`,
          );
      },
    );
  };

  return {
    connectionPairingUrl,
    connectionState,
    connectionError,
    connectedEnvironments,
    connectedEnvironmentCount: connectedEnvironments.length,
    onChangeConnectionPairingUrl,
    onConnectPress,
    onReconnectEnvironment,
    onSetEnvironmentEnabled,
    onUpdateEnvironment,
    onRemoveEnvironmentPress,
  };
}
