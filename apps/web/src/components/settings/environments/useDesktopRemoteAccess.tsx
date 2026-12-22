import { useState } from "react";
import {
  AuthEnvironmentMaintainScope,
  type AdvertisedEndpoint,
  type DesktopServerExposureState,
  managedCapabilityDenial,
} from "@weave/contracts";
import { settlePromise } from "@weave/client-runtime/state/runtime";
import * as Cause from "effect/Cause";

import { APP_BASE_NAME } from "~/branding";
import {
  desktopNetworkAccessStateAtom,
  refreshDesktopNetworkAccessState,
} from "~/state/desktopNetworkAccess";
import { usePrimaryEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { isLocalEnvironmentDisabled } from "../../../localEnvironment";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Spinner } from "../../ui/spinner";
import { stackedThreadToast, toastManager } from "../../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { resolveTailscaleServeBaseUrl } from "../ConnectionsSettings.logic";

const DEFAULT_TAILSCALE_SERVE_PORT = 443;
const EMPTY_ADVERTISED_ENDPOINTS: ReadonlyArray<AdvertisedEndpoint> = [];

/**
 * The desktop app's own network exposure: listening on the network and Tailscale Serve. Both
 * restart the backend this app spawned, so each change is confirmed in a dialog the caller
 * renders from `dialogs`.
 */
export function useDesktopRemoteAccess() {
  const primaryEnvironment = usePrimaryEnvironment();
  const primaryEnvironmentId = primaryEnvironment?.environmentId ?? null;
  const canMaintain = useEnvironmentScope(primaryEnvironmentId, AuthEnvironmentMaintainScope);
  const manageable =
    window.desktopBridge !== undefined &&
    primaryEnvironmentId !== null &&
    !isLocalEnvironmentDisabled() &&
    canMaintain;
  const canMaintainNow = () =>
    window.desktopBridge !== undefined &&
    primaryEnvironmentId !== null &&
    readEnvironmentScope(primaryEnvironmentId, AuthEnvironmentMaintainScope);
  const [desktopServerExposureMutationError, setDesktopServerExposureMutationError] = useState<
    string | null
  >(null);
  const [isUpdatingDesktopServerExposure, setIsUpdatingDesktopServerExposure] = useState(false);
  const [isUpdatingTailscaleServe, setIsUpdatingTailscaleServe] = useState(false);
  const [pendingTailscaleServeEndpoint, setPendingTailscaleServeEndpoint] =
    useState<AdvertisedEndpoint | null>(null);
  const [disableTailscaleServeDialogOpen, setDisableTailscaleServeDialogOpen] = useState(false);
  const [tailscaleServePortInput, setTailscaleServePortInput] = useState(
    String(DEFAULT_TAILSCALE_SERVE_PORT),
  );
  const [pendingDesktopServerExposureMode, setPendingDesktopServerExposureMode] = useState<
    DesktopServerExposureState["mode"] | null
  >(null);
  const managedPolicy = primaryEnvironment?.serverConfig?.managedPolicy;
  // Turning remote access off stays possible; only the way in is managed.
  const remoteClientsDenial = managedCapabilityDenial(managedPolicy, "remoteClients");
  const tailscaleServeDenial =
    remoteClientsDenial ?? managedCapabilityDenial(managedPolicy, "tailscaleServe");
  const desktopNetworkAccess = useEnvironmentQuery(
    manageable ? desktopNetworkAccessStateAtom : null,
  );
  const desktopServerExposureState = desktopNetworkAccess.data?.serverExposureState ?? null;
  const trimmedTailscaleServePortInput = tailscaleServePortInput.trim();
  const parsedTailscaleServePort = Number(trimmedTailscaleServePortInput);
  const isTailscaleServePortValid =
    /^\d+$/u.test(trimmedTailscaleServePortInput) &&
    Number.isInteger(parsedTailscaleServePort) &&
    parsedTailscaleServePort >= 1 &&
    parsedTailscaleServePort <= 65_535;
  const pendingTailscaleServeBaseUrl = resolveTailscaleServeBaseUrl(
    pendingTailscaleServeEndpoint,
    parsedTailscaleServePort,
    isTailscaleServePortValid,
  );

  const handleDesktopServerExposureChange = async (checked: boolean) => {
    if (!canMaintainNow()) return;
    setIsUpdatingDesktopServerExposure(true);
    setDesktopServerExposureMutationError(null);
    try {
      await window.desktopBridge?.setServerExposureMode(
        checked ? "network-accessible" : "local-only",
      );
      refreshDesktopNetworkAccessState();
      setPendingDesktopServerExposureMode(null);
      setIsUpdatingDesktopServerExposure(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to update network exposure.";
      setPendingDesktopServerExposureMode(null);
      setDesktopServerExposureMutationError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not change remote device access",
          description: message,
        }),
      );
      setIsUpdatingDesktopServerExposure(false);
    }
  };

  const handleConfirmDesktopServerExposureChange = () => {
    if (pendingDesktopServerExposureMode === null) return;
    const checked = pendingDesktopServerExposureMode === "network-accessible";
    void handleDesktopServerExposureChange(checked);
  };

  const handleConfirmTailscaleServeSetup = async () => {
    if (!canMaintainNow()) return;
    if (!isTailscaleServePortValid) return;
    setIsUpdatingTailscaleServe(true);
    setDesktopServerExposureMutationError(null);
    const settled = await settlePromise(async () => {
      await window.desktopBridge?.setTailscaleServeEnabled({
        enabled: true,
        port: parsedTailscaleServePort,
      });
      refreshDesktopNetworkAccessState();
      setPendingTailscaleServeEndpoint(null);
    });
    if (settled._tag === "Failure") {
      const error = Cause.squash(settled.cause);
      const message =
        error instanceof Error ? error.message : "Failed to configure Tailscale HTTPS.";
      setDesktopServerExposureMutationError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not set up Tailscale HTTPS",
          description: message,
        }),
      );
    }
    setIsUpdatingTailscaleServe(false);
  };

  const handleStartTailscaleServeSetup = (endpoint: AdvertisedEndpoint) => {
    setTailscaleServePortInput(
      String(desktopServerExposureState?.tailscaleServePort ?? DEFAULT_TAILSCALE_SERVE_PORT),
    );
    setPendingTailscaleServeEndpoint(endpoint);
  };

  const handleConfirmTailscaleServeDisable = async () => {
    if (!canMaintainNow()) return;
    setIsUpdatingTailscaleServe(true);
    setDesktopServerExposureMutationError(null);
    const settled = await settlePromise(async () => {
      await window.desktopBridge?.setTailscaleServeEnabled({
        enabled: false,
        port: desktopServerExposureState?.tailscaleServePort ?? DEFAULT_TAILSCALE_SERVE_PORT,
      });
      refreshDesktopNetworkAccessState();
      setDisableTailscaleServeDialogOpen(false);
    });
    if (settled._tag === "Failure") {
      const error = Cause.squash(settled.cause);
      const message = error instanceof Error ? error.message : "Failed to disable Tailscale HTTPS.";
      setDesktopServerExposureMutationError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not disable Tailscale HTTPS",
          description: message,
        }),
      );
    }
    setIsUpdatingTailscaleServe(false);
  };

  const handleStartTailscaleServeDisable = () => {
    setDisableTailscaleServeDialogOpen(true);
  };
  const dialogs = (
    <>
      <AlertDialog
        open={pendingDesktopServerExposureMode !== null && manageable}
        onOpenChange={(open) => {
          if (!open && !isUpdatingDesktopServerExposure) setPendingDesktopServerExposureMode(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingDesktopServerExposureMode === "network-accessible"
                ? "Allow remote devices?"
                : "Stop allowing remote devices?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDesktopServerExposureMode === "network-accessible"
                ? `Let your other devices connect to ${APP_BASE_NAME} over the network. Pair devices to give them access. ${APP_BASE_NAME} will restart.`
                : `Devices connected over your local network will disconnect. Existing tunnels, such as Tailscale HTTPS, keep working. ${APP_BASE_NAME} will restart.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={isUpdatingDesktopServerExposure}
              render={<Button variant="outline" disabled={isUpdatingDesktopServerExposure} />}
            >
              <span className="[text-box:trim-both_cap_alphabetic]">Cancel</span>
            </AlertDialogClose>
            <Button
              variant="default"
              onClick={handleConfirmDesktopServerExposureChange}
              disabled={
                !manageable ||
                pendingDesktopServerExposureMode === null ||
                isUpdatingDesktopServerExposure
              }
            >
              {isUpdatingDesktopServerExposure && <Spinner size="sm" />}
              <span className="[text-box:trim-both_cap_alphabetic]">
                {isUpdatingDesktopServerExposure
                  ? "Restarting…"
                  : pendingDesktopServerExposureMode === "network-accessible"
                    ? "Restart and enable"
                    : "Restart and disable"}
              </span>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <AlertDialog
        open={disableTailscaleServeDialogOpen && manageable}
        onOpenChange={(open) => {
          if (isUpdatingTailscaleServe) return;
          setDisableTailscaleServeDialogOpen(open);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Disable Tailscale HTTPS?</AlertDialogTitle>
            <AlertDialogDescription>
              {APP_BASE_NAME} will restart the local backend without Tailscale Serve.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={isUpdatingTailscaleServe}
              render={<Button variant="outline" disabled={isUpdatingTailscaleServe} />}
            >
              Cancel
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => void handleConfirmTailscaleServeDisable()}
              disabled={isUpdatingTailscaleServe || !manageable}
            >
              {isUpdatingTailscaleServe ? (
                <>
                  <Spinner size="sm" />
                  Restarting…
                </>
              ) : (
                "Restart and disable"
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <Dialog
        open={pendingTailscaleServeEndpoint !== null}
        onOpenChange={(open) => {
          if (isUpdatingTailscaleServe) return;
          if (!open) setPendingTailscaleServeEndpoint(null);
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>Set up Tailscale HTTPS?</DialogTitle>
            <DialogDescription>
              {APP_BASE_NAME} will restart the local backend with Tailscale Serve enabled and ask
              Tailscale to proxy HTTPS traffic to this backend.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <label className="block">
              <span className="text-sm font-medium text-foreground">HTTPS port</span>
              <Input
                className="mt-2"
                type="number"
                inputMode="numeric"
                min={1}
                max={65_535}
                step={1}
                value={tailscaleServePortInput}
                onChange={(event) => setTailscaleServePortInput(event.target.value)}
                disabled={isUpdatingTailscaleServe}
              />
            </label>
            {!isTailscaleServePortValid ? (
              <p className="mt-2 text-xs text-destructive">Enter a port from 1 to 65535.</p>
            ) : null}
            <div className="rounded-md border border-border/70 bg-muted/20 px-3 py-2">
              <p className="text-xs font-medium text-muted-foreground">HTTPS endpoint</p>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <p className="mt-1 truncate text-sm text-foreground">
                      {pendingTailscaleServeBaseUrl ?? "Pending MagicDNS endpoint"}
                    </p>
                  }
                />
                {pendingTailscaleServeBaseUrl ? (
                  <TooltipPopup side="top">{pendingTailscaleServeBaseUrl}</TooltipPopup>
                ) : null}
              </Tooltip>
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose
              disabled={isUpdatingTailscaleServe}
              render={<Button variant="outline" disabled={isUpdatingTailscaleServe} />}
            >
              Cancel
            </DialogClose>
            <Button
              onClick={() => void handleConfirmTailscaleServeSetup()}
              disabled={isUpdatingTailscaleServe || !isTailscaleServePortValid}
            >
              {isUpdatingTailscaleServe ? (
                <>
                  <Spinner size="sm" />
                  Restarting…
                </>
              ) : (
                "Enable"
              )}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );

  return {
    /** Whether this app may change the exposure of the backend it runs. */
    manageable,
    primaryEnvironmentId,
    exposure: desktopServerExposureState,
    endpoints: desktopNetworkAccess.data?.advertisedEndpoints ?? EMPTY_ADVERTISED_ENDPOINTS,
    error: desktopServerExposureMutationError ?? desktopNetworkAccess.error,
    remoteClientsDenial,
    tailscaleServeDenial,
    isUpdatingExposure: isUpdatingDesktopServerExposure,
    isUpdatingTailscaleServe,
    /** Asks to confirm, then restarts the app with the network on or off. */
    requestNetworkAccess: (on: boolean) =>
      setPendingDesktopServerExposureMode(on ? "network-accessible" : "local-only"),
    startTailscaleServeSetup: handleStartTailscaleServeSetup,
    startTailscaleServeDisable: handleStartTailscaleServeDisable,
    dialogs,
  };
}
