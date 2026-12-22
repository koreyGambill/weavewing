import { AUTH_SCOPE_OPTIONS } from "@weave/shared/authScopeOptions";
import { buildTrustedPairingInvite } from "@weave/shared/remote";
import { toServerClock } from "@weave/client-runtime/clock";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  type AuthGrantScope,
  type AuthPairingCredentialResult,
  type EnvironmentId,
  managedCapabilityDenial,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { PlusIcon } from "lucide-react";
import { useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { authEnvironment } from "~/state/auth";
import { useServerConfigs } from "~/state/entities";
import type { EnvironmentPresentation } from "~/state/environments";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentSessionState,
} from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useUiStateStore } from "~/uiStateStore";
import { ManagedControl } from "../../ManagedPolicy";
import { QRCodeSvg } from "../../ui/qr-code";
import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../ui/collapsible";
import { Dialog, DialogTrigger } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Radio, RadioGroup } from "../../ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup, WizardSteps } from "../../ui/wizard";
import { AddComputerFields } from "../AddComputerFields";
import { SettingsSearchTarget } from "../settingsLayout";
import { searchableSetting } from "../settingsSearch";
import { PairingClientsList, PairingExpiresIn } from "../AuthorizedClientsSettings";
import { useDeadlinePassed } from "~/hooks/useDeadline";
import { useNowSecond } from "~/hooks/useNowSecond";
import {
  describeTailcatStatus,
  isProtectedPairingEndpoint,
  isQrShareableEndpoint,
  isTailscaleHttpsEndpoint,
  missingTailscaleEndpointDescription,
  type PairingVia,
  type RemoteAccessRouteState,
  remoteAccessRouteStates,
  selectPairingEndpoint,
  selectPeerPairingEndpoint,
  serverPairingEndpoints,
  togglePairingScopeSelection,
} from "../ConnectionsSettings.logic";
import { CopyTailcatInstallButton, useTailcatChange, useTailcatInstallHint } from "../TailcatRow";
import { cn } from "~/lib/utils";
import { useDesktopRemoteAccess } from "./useDesktopRemoteAccess";
import { isLoopbackHostname } from "~/environments/primary";
import { type DeviceLevel, deviceScopes, joinsTrusted, planConnect } from "./connectPlan.logic";
import {
  RELINK_LEVEL_CHOICES,
  type RelinkLevelChoice,
  REACH_LEVEL_LABELS,
  type ReachModel,
  type ReachParty,
  serverPartyId,
} from "./reachModel.logic";
import {
  CLOSED,
  CONNECT_WIZARD_HASH,
  type How,
  type Kind,
  openConnectWizard,
  useWizardStore,
  type WizardState,
} from "./connectWizardStore";
import { usePairingEndpoints } from "./ServerAccessDetail";
import type { ReachServer } from "./useReachModel";
import type { SquareChangeState } from "./useSquareChange";

const HOW_CHOICES: Record<Kind, ReadonlyArray<{ value: How; title: string; detail: string }>> = {
  // A device chooses where it connects from instead; its QR code and link come together.
  device: [],
  computer: [
    { value: "address", title: "Link or address", detail: "Type its address and a code from it." },
    { value: "ssh", title: "SSH", detail: "You can already ssh in. No code needed." },
    {
      value: "link",
      title: "Share access",
      detail: "Create a pairing link for the other computer.",
    },
  ],
};

function Tiles<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: T | null;
  readonly options: ReadonlyArray<{ value: T; title: string; detail: string }>;
  readonly onChange: (next: T) => void;
}) {
  return (
    <RadioGroup
      aria-label={label}
      value={value ?? ""}
      onValueChange={(next) => {
        const picked = options.find((option) => option.value === next);
        if (picked) onChange(picked.value);
      }}
    >
      {options.map((option) => (
        <label
          key={option.value}
          className="flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-sm has-data-checked:border-primary"
        >
          <Radio value={option.value} className="mt-0.5" />
          <span>
            <span className="block font-medium">{option.title}</span>
            <span className="block text-xs text-muted-foreground">{option.detail}</span>
          </span>
        </label>
      ))}
    </RadioGroup>
  );
}

/**
 * The one way to hand out access and to add a computer: "+ Pair a device or add a computer". A
 * device gets a pairing link on one server; a computer is added here, then linked both ways.
 */
export function ConnectWizard({
  model,
  servers,
  change,
}: {
  readonly model: ReachModel;
  readonly servers: ReadonlyArray<ReachServer>;
  readonly change: SquareChangeState;
}) {
  const { open, step, kind, how, via } = useWizardStore();
  const set = (next: Partial<WizardState>) => useWizardStore.setState(next);
  const hash = useLocation({ select: (location) => location.hash });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a link from elsewhere asks for the wizard through the URL
  useEffect(() => {
    if (hash === CONNECT_WIZARD_HASH) openConnectWizard();
  }, [hash]);
  const canSsh = window.desktopBridge !== undefined;
  const howChoices =
    kind === null ? [] : HOW_CHOICES[kind].filter((c) => c.value !== "ssh" || canSsh);
  const ready = step === 0 ? kind !== null : step === 1 ? kind === "device" || how !== null : true;
  const routeServer = pairingTarget(servers)[0] ?? null;
  const saved = servers
    .map((server) => server.environment)
    .filter((environment) => environment.entry.target._tag !== "PrimaryConnectionTarget");
  const [adding, setAdding] = useState(false);
  // On a computer's How step, Next submits its fields, so Access opens only with one added.
  const addsComputer = step === 1 && kind === "computer" && (how === "address" || how === "ssh");
  const hasComputer = otherComputers(servers).length > 0;
  // A later step opens from the header while the choices before it still stand, so going back to
  // look does not mean pressing Next again. Adding a computer still goes through Next, which
  // submits its fields.
  const howSettled =
    kind === "device" || how === "link" || (step === 0 && how !== null && hasComputer);
  const reachableStep = Math.max(step, kind === null ? 0 : howSettled ? 2 : 1);

  return (
    <SettingsSearchTarget {...searchableSetting("connect")} className="px-3 sm:px-4">
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next) set({ open: true });
          else useWizardStore.setState(CLOSED);
          // An add cut short by closing never reports back, so it cannot stay busy.
          setAdding(false);
        }}
      >
        <DialogTrigger
          render={
            <Button size="sm" variant="default">
              <PlusIcon className="size-3.5" />
              Pair a device or add a computer
            </Button>
          }
        />
        <WizardPopup>
          <WizardHeader title="Pair a device or add a computer">
            <WizardSteps
              steps={["What", "How", "Access"]}
              currentStep={step}
              onStepChange={(next) => set({ step: next })}
              isStepDisabled={(index) => index > reachableStep}
            />
          </WizardHeader>
          <WizardPanel>
            {step === 0 ? (
              <Tiles<Kind>
                label="What are you connecting?"
                value={kind}
                onChange={(next) =>
                  set({ kind: next, how: next === "computer" ? "address" : null, via: null })
                }
                options={[
                  {
                    value: "device",
                    title: "A phone, tablet or browser",
                    detail: "Controls your computers.",
                  },
                  {
                    value: "computer",
                    title: "Another computer",
                    detail: "Runs agents too. Access can go both ways.",
                  },
                ]}
              />
            ) : step === 1 && kind === "device" ? (
              routeServer === null ? (
                <p className="text-sm text-muted-foreground">
                  This app cannot hand out access on any server. Pair from a device with full access
                  to one.
                </p>
              ) : (
                <PairingRouteStep
                  key={routeServer.input.environmentId}
                  server={routeServer}
                  via={via}
                  onChange={(next) => set({ via: next })}
                />
              )
            ) : step === 1 ? (
              <div className="space-y-3">
                <Tiles<How>
                  label="How will it get here?"
                  value={how}
                  onChange={(next) => {
                    set({ how: next });
                    setAdding(false);
                  }}
                  options={howChoices}
                />
                {kind === "computer" && (how === "address" || how === "ssh") ? (
                  <div className="space-y-2 border-t border-border pt-3">
                    <AddComputerFields
                      key={how}
                      mode={how === "ssh" ? "ssh" : "remote"}
                      routeTarget={null}
                      savedEnvironments={saved}
                      formId={ADD_COMPUTER_FORM_ID}
                      onAdded={() => set({ step: 2 })}
                      onSubmitEmpty={() => {
                        if (hasComputer) set({ step: 2 });
                        return hasComputer;
                      }}
                      onBusyChange={setAdding}
                    />
                    {hasComputer ? (
                      <p className="text-xs text-muted-foreground">
                        Already added it? Leave the fields empty and press Next.
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : kind === "device" || how === "link" ? (
              <PairDeviceForm servers={servers} model={model} qr={kind === "device"} via={via} />
            ) : (
              <ConnectComputerForm
                model={model}
                servers={servers}
                change={change}
                onBack={() => set({ step: 1 })}
              />
            )}
          </WizardPanel>
          <WizardFooter
            leading={
              step > 0 ? (
                <Button variant="ghost" onClick={() => set({ step: step - 1 })}>
                  Back
                </Button>
              ) : null
            }
          >
            {addsComputer ? (
              <Button type="submit" form={ADD_COMPUTER_FORM_ID} disabled={adding}>
                {adding ? "Adding…" : "Next"}
              </Button>
            ) : step < 2 ? (
              <Button disabled={!ready} onClick={() => set({ step: step + 1 })}>
                Next
              </Button>
            ) : (
              <Button variant="outline" onClick={() => useWizardStore.setState(CLOSED)}>
                Done
              </Button>
            )}
          </WizardFooter>
        </WizardPopup>
      </Dialog>
    </SettingsSearchTarget>
  );
}

const ROUTE_CHOICES: ReadonlyArray<{
  readonly via: RemoteAccessRouteState["via"];
  readonly title: string;
  readonly detail: string;
}> = [
  { via: "lan", title: "The same network", detail: "Any app, on this Wi-Fi or LAN." },
  { via: "tailnet", title: "My tailnet", detail: "Any app on a device signed in to Tailscale." },
  {
    via: "tailcat",
    title: "Anywhere",
    detail: "Tailcat relay. Desktop, iPhone and iPad apps only.",
  },
];

/**
 * Asks where the device will connect from, which decides the address its link carries. A route
 * that is off can be turned on here, so nobody leaves the wizard to make pairing work.
 */
function PairingRouteStep({
  server,
  via,
  onChange,
}: {
  readonly server: ReachServer;
  readonly via: PairingVia | null;
  readonly onChange: (via: PairingVia) => void;
}) {
  const environmentId = server.input.environmentId;
  const serverConfig = server.environment.serverConfig;
  const desktop = useDesktopRemoteAccess();
  const endpoints = usePairingEndpoints(server);
  const changeTailcat = useTailcatChange(environmentId);
  const tailcatInstallHint = useTailcatInstallHint();
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const tailcatEnabled = serverConfig?.settings.tailcatEnabled === true;
  const routes = remoteAccessRouteStates(endpoints, tailcatEnabled, serverConfig?.tailcat);
  const managesHere = desktop.manageable && environmentId === desktop.primaryEnvironmentId;
  const networkOn = desktop.exposure?.mode === "network-accessible";
  const tailscaleHttps = managesHere ? desktop.endpoints.find(isTailscaleHttpsEndpoint) : undefined;
  const tailscaleDetected = desktop.endpoints.some(
    (endpoint) => endpoint.provider.id === "tailscale",
  );
  // With no pick yet, the route the share panel would open on is shown as chosen.
  const chosen = routes.find((route) => route.on && route.via === via) ?? null;
  const selected = chosen ?? routes.find((route) => route.on) ?? null;
  const tailcatDenial = managedCapabilityDenial(serverConfig?.managedPolicy, "tailcat");
  const turnOn = (route: RemoteAccessRouteState["via"]) => {
    switch (route) {
      case "lan":
        return managesHere && !networkOn && desktop.remoteClientsDenial === undefined
          ? { label: "Turn on…", run: () => desktop.requestNetworkAccess(true) }
          : null;
      case "tailnet":
        if (!managesHere || desktop.tailscaleServeDenial !== undefined) return null;
        if (tailscaleHttps && tailscaleHttps.status !== "available") {
          return {
            label: "Set up HTTPS…",
            run: () => desktop.startTailscaleServeSetup(tailscaleHttps),
          };
        }
        return networkOn
          ? null
          : { label: "Turn on…", run: () => desktop.requestNetworkAccess(true) };
      case "tailcat":
        return canWriteAccess && !tailcatEnabled && tailcatDenial === undefined
          ? { label: "Turn on…", run: () => void changeTailcat(true) }
          : null;
    }
  };
  const offNote = (route: RemoteAccessRouteState["via"]) => {
    switch (route) {
      case "lan":
        return managesHere
          ? (desktop.remoteClientsDenial ?? "Off. Turning it on restarts the app.")
          : "Off. Start the server with weavewing serve --lan.";
      case "tailnet":
        return managesHere
          ? (desktop.tailscaleServeDenial ??
              missingTailscaleEndpointDescription(desktop.exposure, tailscaleDetected))
          : "Off. No Tailscale address is advertised by this server.";
      case "tailcat":
        if (!tailcatEnabled) return tailcatDenial ?? "Off.";
        return serverConfig?.tailcat?.state === "not-installed"
          ? `${describeTailcatStatus(true, serverConfig.tailcat)}. ${tailcatInstallHint}`
          : (describeTailcatStatus(true, serverConfig?.tailcat) ?? "Starting tailcat…");
    }
  };
  return (
    <div className="space-y-3">
      <div
        role="radiogroup"
        aria-label={`Where will it connect to ${server.input.label} from?`}
        className="space-y-2"
      >
        <p className="text-xs font-medium">Where will it connect to {server.input.label} from?</p>
        {ROUTE_CHOICES.map((choice) => {
          const route = routes.find((entry) => entry.via === choice.via);
          const on = route?.on === true;
          const checked = selected?.via === choice.via;
          const action = on ? null : turnOn(choice.via);
          return (
            <div
              key={choice.via}
              className={cn(
                "flex items-start gap-2.5 rounded-lg border px-3 py-2 text-sm",
                checked && "border-primary",
              )}
            >
              <button
                type="button"
                role="radio"
                aria-checked={checked}
                disabled={!on}
                onClick={() => onChange(choice.via)}
                className="flex min-w-0 flex-1 flex-col items-start rounded-sm text-left outline-none disabled:opacity-70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span className="font-medium">{choice.title}</span>
                <span className="text-xs text-muted-foreground">{choice.detail}</span>
                <span className="mt-0.5 max-w-full text-xs wrap-anywhere text-muted-foreground">
                  {on ? (route?.address ?? "On") : offNote(choice.via)}
                </span>
              </button>
              {action ? (
                <Button type="button" size="xs" variant="outline" onClick={action.run}>
                  {action.label}
                </Button>
              ) : choice.via === "tailcat" &&
                tailcatEnabled &&
                serverConfig?.tailcat?.state === "not-installed" ? (
                <CopyTailcatInstallButton />
              ) : null}
            </div>
          );
        })}
      </div>
      {selected === null ? (
        <p className="text-xs text-warning-foreground">
          No route into {server.input.label} is on. You can still create a pairing code and enter it
          at an address the device can reach.
        </p>
      ) : null}
      {desktop.dialogs}
    </div>
  );
}

const ADD_COMPUTER_FORM_ID = "connect-wizard-add-computer";

// Saved computers this app could link, newest last; never the page's own server or this desktop's.
const otherComputers = (servers: ReadonlyArray<ReachServer>) =>
  servers.filter(
    (server) =>
      !server.input.onThisComputer &&
      server.environment.entry.target._tag !== "PrimaryConnectionTarget",
  );

// The server that served this app comes first, as the likeliest one to pair with.
const pairingTarget = (servers: ReadonlyArray<ReachServer>) =>
  servers
    .filter((server) => server.input.canManage)
    .toSorted(
      (left, right) =>
        Number(right.environment.entry.target._tag === "PrimaryConnectionTarget") -
        Number(left.environment.entry.target._tag === "PrimaryConnectionTarget"),
    );

interface IssuedPairingGrant {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly id: AuthPairingCredentialResult["id"];
}

interface TrustedInvite {
  readonly value: string;
  readonly labels: ReadonlyArray<string>;
  readonly grants: ReadonlyArray<IssuedPairingGrant>;
  /** The earliest grant expiry in the browser's clock. */
  readonly expiresAtMs: number;
}

function TrustedInviteView({
  invite,
  qr,
  onRevokeAll,
}: {
  readonly invite: TrustedInvite;
  readonly qr: boolean;
  readonly onRevokeAll: () => Promise<void>;
}) {
  const nowMs = useNowSecond();
  const expired = useDeadlinePassed(invite.expiresAtMs);
  const [revoking, setRevoking] = useState(false);
  const usable = !revoking && !expired;
  return (
    <div className="space-y-3">
      <p className="text-sm">{invite.labels.join(", ")}</p>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          <PairingExpiresIn
            expiresAt={new Date(invite.expiresAtMs).toISOString()}
            nowMs={expired ? invite.expiresAtMs : nowMs}
          />
        </p>
        <Button
          type="button"
          size="xs"
          variant="destructive-outline"
          disabled={revoking}
          onClick={() => {
            setRevoking(true);
            void onRevokeAll();
          }}
        >
          {revoking ? "Revoking…" : "Revoke all"}
        </Button>
      </div>
      {!usable ? (
        <p className="text-sm text-muted-foreground">
          {revoking
            ? "Revoking this invitation on every computer."
            : "This invitation expired. Revoke it and create a new one."}
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {qr
              ? "Scan in Weavewing on your phone to pair with these computers, or copy the invitation and paste it into Add environment."
              : "Copy this invitation and paste it into Add environment on your phone."}
          </p>
          {qr ? (
            <QRCodeSvg
              value={invite.value}
              size={260}
              marginSize={4}
              title="Pair with these computers"
            />
          ) : null}
          <Input
            aria-label="Pairing invitation"
            readOnly
            value={invite.value}
            onFocus={(event) => event.currentTarget.select()}
          />
        </>
      )}
    </div>
  );
}

/** Pair a named device with one server or selected mutually trusted servers. */
export function PairDeviceForm({
  servers,
  model,
  qr,
  via = null,
}: {
  readonly servers: ReadonlyArray<ReachServer>;
  readonly model?: ReachModel;
  readonly qr: boolean;
  /** The route chosen for the device; the share panel opens on it when the server has it. */
  readonly via?: PairingVia | null;
}) {
  const candidates = pairingTarget(servers);
  const [chosen, setChosen] = useState<EnvironmentId | null>(null);
  const [failedCleanup, setFailedCleanup] = useState<ReadonlyArray<IssuedPairingGrant>>([]);
  const [retryingCleanup, setRetryingCleanup] = useState(false);
  const [unrevokedGrants, setUnrevokedGrants] = useState<ReadonlyArray<IssuedPairingGrant>>([]);
  const revokePairingLink = useAtomCommand(authEnvironment.revokePairingLink, {
    reportFailure: false,
  });
  const revokeUnused = async (grants: ReadonlyArray<IssuedPairingGrant>) => {
    const outcomes = await Promise.allSettled(
      grants.map(async ({ environmentId, id }) =>
        revokePairingLink({ environmentId, input: { id } }),
      ),
    );
    const failures: Array<IssuedPairingGrant> = [];
    const unrevoked: Array<IssuedPairingGrant> = [];
    grants.forEach((grant, index) => {
      const outcome = outcomes[index];
      if (outcome?.status !== "fulfilled" || outcome.value._tag !== "Success") {
        failures.push(grant);
      } else if (!outcome.value.value.revoked) {
        unrevoked.push(grant);
      }
    });
    const withoutAttempted = (previous: ReadonlyArray<IssuedPairingGrant>) =>
      previous.filter(
        (entry) =>
          !grants.some(
            (grant) => grant.environmentId === entry.environmentId && grant.id === entry.id,
          ),
      );
    setFailedCleanup((previous) => [...withoutAttempted(previous), ...failures]);
    if (unrevoked.length > 0) {
      setUnrevokedGrants((previous) => [...withoutAttempted(previous), ...unrevoked]);
    }
  };
  const grantLabels = (grants: ReadonlyArray<IssuedPairingGrant>) =>
    [...new Set(grants.map((grant) => grant.label))].join(", ");
  const unrevokedNotice =
    unrevokedGrants.length > 0 ? (
      <div className="space-y-2">
        <p role="status" className="text-xs text-warning-foreground">
          No unused grant was left to revoke on {grantLabels(unrevokedGrants)}. It may already have
          been used to pair a device, and revoking a grant does not sign that device out. To check
          or remove a device's access, open Settings → Environments from a connection that can view
          and manage access on those computers.
        </p>
        <Button type="button" size="sm" variant="outline" onClick={() => setUnrevokedGrants([])}>
          Dismiss
        </Button>
      </div>
    ) : null;
  const cleanupWarning =
    failedCleanup.length > 0 ? (
      <div className="space-y-2">
        <p role="alert" className="text-xs text-warning-foreground">
          Could not revoke unused pairing grants on {grantLabels(failedCleanup)}.
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={retryingCleanup}
          onClick={async () => {
            setRetryingCleanup(true);
            await revokeUnused(failedCleanup);
            setRetryingCleanup(false);
          }}
        >
          {retryingCleanup ? "Revoking…" : "Retry revoking unused grants"}
        </Button>
      </div>
    ) : null;
  const server =
    candidates.find((candidate) => candidate.input.environmentId === chosen) ??
    candidates[0] ??
    null;
  if (server === null) {
    return (
      <div className="space-y-3">
        {cleanupWarning}
        {unrevokedNotice}
        <p className="text-sm text-muted-foreground">
          This app cannot hand out access on any server. Pair from a device with full access to one.
        </p>
      </div>
    );
  }
  const trustedGroups =
    model?.trusted.filter((group) =>
      group.some((party) => party.environmentId === server.input.environmentId),
    ) ?? [];
  const trustedPeers = candidates.filter(
    (candidate) =>
      candidate !== server &&
      candidate.environment.connection.phase === "connected" &&
      trustedGroups.some((group) =>
        group.some((party) => party.environmentId === candidate.input.environmentId),
      ),
  );
  return (
    <div className="space-y-3">
      {cleanupWarning}
      {unrevokedNotice}
      <PairDeviceFields
        key={server.input.environmentId}
        trustedGroups={trustedGroups}
        trustedPeers={trustedPeers}
        server={server}
        candidates={candidates}
        qr={qr}
        via={via}
        onServerChange={setChosen}
        revokeUnused={revokeUnused}
        onUnrevoked={(grant) => setUnrevokedGrants((previous) => [...previous, grant])}
      />
    </div>
  );
}

function PairDeviceFields({
  server,
  candidates,
  trustedGroups,
  trustedPeers,
  qr,
  via,
  onServerChange,
  revokeUnused,
  onUnrevoked,
}: {
  readonly server: ReachServer;
  readonly candidates: ReadonlyArray<ReachServer>;
  readonly trustedGroups: ReachModel["trusted"];
  readonly trustedPeers: ReadonlyArray<ReachServer>;
  readonly qr: boolean;
  readonly via: PairingVia | null;
  readonly onServerChange: (environmentId: EnvironmentId) => void;
  readonly revokeUnused: (grants: ReadonlyArray<IssuedPairingGrant>) => Promise<void>;
  readonly onUnrevoked: (grant: IssuedPairingGrant) => void;
}) {
  const environmentId = server.input.environmentId;
  const session = useEnvironmentSessionState(environmentId);
  const delegatable = session.data?.authenticated
    ? (session.data.permissions ?? session.data.scopes ?? [])
    : [];
  const serverConfigs = useServerConfigs();
  const denial = managedCapabilityDenial(
    serverConfigs.get(environmentId)?.managedPolicy,
    "remoteClients",
  );
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });
  const revokePairingLink = useAtomCommand(authEnvironment.revokePairingLink);
  const [revoking, setRevoking] = useState(false);
  const endpoints = usePairingEndpoints(server);
  // A page served by this server can share its own address unless that is loopback.
  const servedHere =
    server.environment.entry.target._tag === "PrimaryConnectionTarget" &&
    !isLoopbackHostname(window.location.hostname);
  const tailcat = server.environment.serverConfig?.tailcat;
  const tailcatEnabled = server.environment.serverConfig?.settings.tailcatEnabled === true;
  const noShareableAddress =
    !servedHere &&
    !endpoints.some(isQrShareableEndpoint) &&
    !(tailcatEnabled && tailcat?.state === "running" && tailcat.address !== undefined);
  const noAddressNote = noShareableAddress ? (
    <p className="text-xs text-warning-foreground">
      {server.input.label} has no address to share with another device right now. You can enter the
      pairing code at a reachable address.
    </p>
  ) : null;
  const defaultEndpointKey = useUiStateStore((state) => state.defaultAdvertisedEndpointKey);
  const [name, setName] = useState("");
  const [level, setLevel] = useState<DeviceLevel>("full-access");
  const [custom, setCustom] = useState<ReadonlyArray<AuthGrantScope> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<
    (AuthPairingCredentialResult & { readonly createdAt: string }) | null
  >(null);
  const scopes = custom ?? deviceScopes(level, delegatable);
  const [includedPeers, setIncludedPeers] = useState<ReadonlySet<EnvironmentId>>(new Set());
  const [trustedInvite, setTrustedInvite] = useState<TrustedInvite | null>(null);
  const ownEndpoint = selectPairingEndpoint(
    endpoints.filter(isQrShareableEndpoint),
    defaultEndpointKey,
  );
  const ownOrigin = ownEndpoint
    ? new URL(ownEndpoint.httpBaseUrl).origin
    : servedHere
      ? window.location.origin
      : null;
  // The page's own origin has no advertised reachability, so only HTTPS counts as protected.
  const ownProtectedRoute = ownEndpoint
    ? isProtectedPairingEndpoint(ownEndpoint)
    : window.location.protocol === "https:";
  const eligiblePeers =
    ownOrigin === null
      ? []
      : trustedPeers.flatMap((peer) => {
          const id = peer.input.environmentId;
          // This app's preferred-address key names its own routes, never a peer's.
          const endpoint = selectPeerPairingEndpoint(
            serverPairingEndpoints(
              peer.environment.serverConfig?.directEndpoints ?? [],
              isDesktopLocalConnectionTarget(peer.environment.entry.target),
            ),
          );
          const denied = managedCapabilityDenial(
            serverConfigs.get(id)?.managedPolicy ?? peer.environment.serverConfig?.managedPolicy,
            "remoteClients",
          );
          const scopeIssue = scopes.every((scope) => peer.input.appScopes?.includes(scope))
            ? undefined
            : "This connection cannot grant all the selected permissions.";
          return endpoint
            ? [
                {
                  id,
                  label: peer.input.label,
                  origin: new URL(endpoint.httpBaseUrl).origin,
                  protectedRoute: isProtectedPairingEndpoint(endpoint),
                  issue: denied ?? scopeIssue,
                },
              ]
            : [];
        });
  const selectedPeers = eligiblePeers.filter((peer) => includedPeers.has(peer.id));
  const inOneTrustedGroup = (ids: ReadonlyArray<EnvironmentId>) =>
    trustedGroups.some((group) =>
      ids.every((id) => group.some((party) => party.environmentId === id)),
    );
  const selectedIds = selectedPeers.map((peer) => peer.id);
  const grantIssue = selectedPeers.find((peer) => peer.issue !== undefined);
  const selectionIssue = grantIssue
    ? `${grantIssue.label} cannot create this invitation. ${grantIssue.issue}`
    : selectedIds.length > 0 && !inOneTrustedGroup(selectedIds)
      ? "Select computers in a single trusted group."
      : null;
  const createTrustedInvite = async (origin: string, name: string) => {
    const targets = [{ id: environmentId, label: server.input.label, origin }, ...selectedPeers];
    const issued: Array<IssuedPairingGrant> = [];
    try {
      const entries = [];
      let earliestExpiryMs = Infinity;
      for (const target of targets) {
        const result = await createPairingCredential({
          environmentId: target.id,
          input: { ...(name ? { label: name } : {}), scopes },
        });
        if (result._tag === "Failure") {
          await revokeUnused(issued);
          setError(`Could not create a pairing grant on ${target.label}.`);
          return;
        }
        issued.push({ environmentId: target.id, label: target.label, id: result.value.id });
        const serverClockOffsetMs = toServerClock(target.id, 0);
        const expiryMs = DateTime.toEpochMillis(result.value.expiresAt) - serverClockOffsetMs;
        earliestExpiryMs = Math.min(earliestExpiryMs, expiryMs);
        entries.push({
          environmentId: target.id,
          label: target.label,
          origin: target.origin,
          credential: result.value.credential,
        });
      }
      setTrustedInvite({
        value: buildTrustedPairingInvite(entries),
        labels: entries.map((entry) => entry.label),
        grants: issued,
        expiresAtMs: earliestExpiryMs,
      });
    } catch (failure) {
      await revokeUnused(issued);
      setError(
        failure instanceof Error ? failure.message : "Could not create the pairing invitation.",
      );
    }
  };

  const create = async (createdAt: string) => {
    if (
      busy ||
      denial !== undefined ||
      selectionIssue !== null ||
      scopes.length === 0 ||
      !readEnvironmentScope(environmentId, AuthAccessWriteScope)
    ) {
      return;
    }
    if (includedPeers.size !== selectedPeers.length) {
      setIncludedPeers(new Set(selectedPeers.map((peer) => peer.id)));
      setError("A selected computer is no longer available. Review the selection and try again.");
      return;
    }
    setBusy(true);
    setError(null);
    const trimmed = name.trim();
    if (ownOrigin !== null && selectedPeers.length > 0) {
      if (
        !scopes.every((scope) => readEnvironmentScope(environmentId, scope)) ||
        selectedPeers.some(
          (peer) =>
            !readEnvironmentScope(peer.id, AuthAccessWriteScope) ||
            !scopes.every((scope) => readEnvironmentScope(peer.id, scope)),
        )
      ) {
        setError("Pairing permissions changed. Review the selected computers and try again.");
        setBusy(false);
        return;
      }
      await createTrustedInvite(ownOrigin, trimmed);
      setBusy(false);
      return;
    }
    const result = await createPairingCredential({
      environmentId,
      input: { ...(trimmed ? { label: trimmed } : {}), scopes },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setCreated({ ...result.value, createdAt });
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  if (trustedInvite !== null) {
    return (
      <TrustedInviteView
        invite={trustedInvite}
        qr={qr}
        onRevokeAll={async () => {
          await revokeUnused(trustedInvite.grants);
          setTrustedInvite(null);
        }}
      />
    );
  }

  if (created !== null) {
    return (
      <div className="space-y-3">
        {noAddressNote}
        <div className="-mx-6 border-y border-border/60">
          <PairingClientsList
            environmentId={environmentId}
            tailcatEnabled={tailcatEnabled}
            tailcat={tailcat}
            tailcatDenial={managedCapabilityDenial(
              server.environment.serverConfig?.managedPolicy,
              "tailcat",
            )}
            servedByEnvironment={server.environment.entry.target._tag === "PrimaryConnectionTarget"}
            endpointUrl={null}
            endpoints={endpoints}
            defaultEndpointKey={defaultEndpointKey}
            pairingLinks={[
              {
                id: created.id,
                scopes,
                subject: "",
                ...(created.label ? { label: created.label } : {}),
                createdAt: created.createdAt,
                expiresAt: DateTime.formatIso(created.expiresAt),
              },
            ]}
            createdPairingCredentials={new Map([[created.id, created.credential]])}
            sharedPairingLinkId={created.id}
            preferredVia={via}
            revokingPairingLinkId={revoking ? created.id : null}
            onRevokePairingLink={(id) => {
              setRevoking(true);
              void revokePairingLink({ environmentId, input: { id } }).then((result) => {
                setRevoking(false);
                if (result._tag !== "Success") return;
                if (!result.value.revoked) {
                  onUnrevoked({ environmentId, label: server.input.label, id });
                }
                setCreated(null);
              });
            }}
            canRevoke
          />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <label className="block space-y-1.5">
        <span className="block text-xs font-medium">It may use</span>
        <ServerSelect
          disabled={busy}
          servers={candidates.map((candidate) => ({
            environmentId: candidate.input.environmentId,
            label: candidate.input.label,
          }))}
          value={environmentId}
          onChange={onServerChange}
        />
      </label>
      <label className="block space-y-1.5">
        <span className="block text-xs font-medium">Name</span>
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="e.g. Work phone"
          disabled={busy}
          nativeInput
        />
      </label>
      <div className="space-y-1.5">
        <span className="block text-xs font-medium">Level</span>
        <RadioGroup
          aria-label="Level"
          value={custom === null ? level : ""}
          onValueChange={(next) => {
            if (next === "read-only" || next === "full-access") {
              setLevel(next);
              setCustom(null);
            }
          }}
        >
          {(["read-only", "full-access"] as const).map((option) => (
            <label key={option} className="flex items-center gap-2 text-sm">
              <Radio value={option} />
              {REACH_LEVEL_LABELS[option]}
            </label>
          ))}
        </RadioGroup>
        <Collapsible>
          <CollapsibleTrigger className="text-xs text-muted-foreground underline-offset-2 hover:underline">
            Custom permissions
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <div className="mt-2 divide-y divide-border/60 rounded-lg border border-input">
              {AUTH_SCOPE_OPTIONS.filter(({ scope }) => delegatable.includes(scope)).map(
                ({ scope, title }) => (
                  <label key={scope} className="flex items-center gap-2.5 px-3 py-1.5 text-xs">
                    <Checkbox
                      checked={scopes.includes(scope)}
                      onCheckedChange={(checked) =>
                        setCustom(togglePairingScopeSelection(scopes, scope, checked === true))
                      }
                    />
                    {title}
                  </label>
                ),
              )}
            </div>
          </CollapsiblePanel>
        </Collapsible>
        {eligiblePeers.length > 0 ? (
          <fieldset className="space-y-2" disabled={busy}>
            <legend className="text-xs font-medium">Pair with trusted computers too</legend>
            {ownOrigin === null ? null : (
              <div className="ml-6">
                <p className="text-sm">{server.input.label}</p>
                <PairingRoute origin={ownOrigin} protectedRoute={ownProtectedRoute} />
              </div>
            )}
            {eligiblePeers.map((peer) => {
              const selected = includedPeers.has(peer.id);
              const issue =
                peer.issue ??
                (!selected && !inOneTrustedGroup([...selectedIds, peer.id])
                  ? "Outside the selected trust group."
                  : undefined);
              return (
                <div key={peer.id}>
                  <label className="flex items-center gap-2.5 text-sm">
                    <Checkbox
                      checked={selected}
                      disabled={!selected && issue !== undefined}
                      onCheckedChange={(checked) =>
                        setIncludedPeers((previous) => {
                          const next = new Set(previous);
                          if (checked === true) next.add(peer.id);
                          else next.delete(peer.id);
                          return next;
                        })
                      }
                    />
                    {peer.label}
                  </label>
                  <div className="ml-6">
                    <PairingRoute origin={peer.origin} protectedRoute={peer.protectedRoute} />
                  </div>
                  {issue ? <p className="ml-6 text-xs text-muted-foreground">{issue}</p> : null}
                </div>
              );
            })}
          </fieldset>
        ) : null}
        {scopes.includes(AuthAccessWriteScope) ? (
          <p className="text-xs text-warning-foreground">
            It can hand out and take away access to{" "}
            {[server.input.label, ...selectedPeers.map((peer) => peer.label)].join(", ")} too.
          </p>
        ) : null}
      </div>
      {qr ? noAddressNote : null}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      {selectionIssue ? <p className="text-xs text-destructive">{selectionIssue}</p> : null}
      {denial !== undefined ? (
        <ManagedControl reason={denial}>
          <Button disabled>Create {qr ? "QR code" : "link"}</Button>
        </ManagedControl>
      ) : (
        <Button
          disabled={busy || scopes.length === 0 || selectionIssue !== null}
          onClick={() => void create(new Date().toISOString())}
        >
          {busy ? "Creating…" : `Create ${qr ? "QR code" : "link"}`}
        </Button>
      )}
    </div>
  );
}

function PairingRoute({
  origin,
  protectedRoute,
}: {
  readonly origin: string;
  readonly protectedRoute: boolean;
}) {
  return (
    <>
      <p className="font-mono text-xs break-all text-muted-foreground">{origin}</p>
      {protectedRoute ? null : (
        <p className="text-xs text-warning-foreground">
          The pairing code may cross the network unencrypted at this address.
        </p>
      )}
    </>
  );
}

function ServerSelect({
  disabled,
  servers,
  value,
  onChange,
  label = "Server",
}: {
  readonly disabled?: boolean;
  readonly servers: ReadonlyArray<Pick<EnvironmentPresentation, "environmentId" | "label">>;
  readonly value: EnvironmentId | null;
  readonly onChange: (environmentId: EnvironmentId) => void;
  readonly label?: string;
}) {
  return (
    <Select
      disabled={disabled ?? false}
      value={value ?? ""}
      onValueChange={(next) => {
        const picked = servers.find((server) => server.environmentId === next);
        if (picked) onChange(picked.environmentId);
      }}
    >
      <SelectTrigger aria-label={label}>
        <SelectValue>
          {(current: string) =>
            servers.find((server) => server.environmentId === current)?.label ?? "Pick one"
          }
        </SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {servers.map((server) => (
          <SelectItem hideIndicator key={server.environmentId} value={server.environmentId}>
            {server.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function LevelSelect({
  value,
  onChange,
  label,
}: {
  readonly value: RelinkLevelChoice;
  readonly onChange: (next: RelinkLevelChoice) => void;
  readonly label: string;
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        const picked = RELINK_LEVEL_CHOICES.find((option) => option === next);
        if (picked) onChange(picked);
      }}
    >
      <SelectTrigger size="sm" className="w-44" aria-label={label}>
        <SelectValue>{REACH_LEVEL_LABELS[value]}</SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {RELINK_LEVEL_CHOICES.map((option) => (
          <SelectItem hideIndicator key={option} value={option}>
            {REACH_LEVEL_LABELS[option]}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function ServerChecks({
  servers,
  selected,
  onChange,
}: {
  readonly servers: ReadonlyArray<ReachParty>;
  readonly selected: ReadonlySet<string>;
  readonly onChange: (next: ReadonlySet<string>) => void;
}) {
  return (
    <span className="flex flex-wrap gap-3">
      {servers.map((server) => (
        <label key={server.id} className="flex items-center gap-1.5 text-sm">
          <Checkbox
            checked={selected.has(server.id)}
            onCheckedChange={(checked) => {
              const next = new Set(selected);
              if (checked === true) next.add(server.id);
              else next.delete(server.id);
              onChange(next);
            }}
          />
          {server.label}
        </label>
      ))}
    </span>
  );
}

/** Links a computer this app already reaches with the other servers, in both directions. */
function ConnectComputerForm({
  model,
  servers,
  change,
  onBack,
}: {
  readonly model: ReachModel;
  readonly servers: ReadonlyArray<ReachServer>;
  readonly change: SquareChangeState;
  readonly onBack: () => void;
}) {
  const [computerId, setComputerId] = useState<EnvironmentId | null>(
    // The computer just added is the last one saved.
    otherComputers(servers).at(-1)?.input.environmentId ?? null,
  );
  const computer =
    computerId === null
      ? null
      : (model.columns.find((column) => column.id === serverPartyId(computerId)) ?? null);
  // Servers this app is not connected to cannot be linked from here.
  const connected = model.columns.filter((column) => !model.unconnected.has(column.id));
  const others = connected.filter((column) => column.id !== computer?.id);
  const [uses, setUses] = useState<ReadonlySet<string>>(() => new Set(others.map((o) => o.id)));
  const [usedBy, setUsedBy] = useState<ReadonlySet<string>>(() => new Set(others.map((o) => o.id)));
  const [usesLevel, setUsesLevel] = useState<RelinkLevelChoice>("full-access");
  const [usedByLevel, setUsedByLevel] = useState<RelinkLevelChoice>("full-access");
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<ReadonlyMap<string, string | null>>(new Map());
  if (computer === null) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span>No computer is added yet.</span>
        <Button size="sm" variant="outline" onClick={onBack}>
          Add one
        </Button>
      </div>
    );
  }
  const choice = {
    uses: others.filter((other) => uses.has(other.id)),
    usesLevel,
    usedBy: others.filter((other) => usedBy.has(other.id)),
    usedByLevel,
  };
  const lines = planConnect(model, computer, choice);
  const runnable = lines.filter((line) => line.blocked === null);
  const connect = async () => {
    setRunning(true);
    const next = new Map<string, string | null>();
    for (const line of runnable) {
      next.set(
        line.square.from.id + line.square.to.id,
        await change.applyNow(line.square, line.target),
      );
      setResults(new Map(next));
    }
    setRunning(false);
  };
  return (
    <div className="space-y-4">
      <label className="block space-y-1.5">
        <span className="block text-xs font-medium">Computer</span>
        <ServerSelect
          label="Computer"
          servers={connected.flatMap((column) =>
            column.environmentId === null
              ? []
              : [{ environmentId: column.environmentId, label: column.label }],
          )}
          value={computerId}
          onChange={(next) => {
            setComputerId(next);
            setResults(new Map());
          }}
        />
      </label>
      <div className="space-y-1.5">
        <span className="block text-xs font-medium">{computer.label} may use</span>
        <div className="flex flex-wrap items-center gap-3">
          <ServerChecks servers={others} selected={uses} onChange={setUses} />
          <LevelSelect value={usesLevel} onChange={setUsesLevel} label="Level it may use them at" />
        </div>
      </div>
      <div className="space-y-1.5">
        <span className="block text-xs font-medium">May use {computer.label}</span>
        <div className="flex flex-wrap items-center gap-3">
          <ServerChecks servers={others} selected={usedBy} onChange={setUsedBy} />
          <LevelSelect
            value={usedByLevel}
            onChange={setUsedByLevel}
            label="Level they may use it at"
          />
        </div>
      </div>
      <ul className="space-y-1 text-xs">
        {lines.length === 0 ? (
          <li className="text-muted-foreground">Nothing to change.</li>
        ) : (
          lines.map((line) => {
            const key = line.square.from.id + line.square.to.id;
            const outcome = results.get(key);
            return (
              <li key={key}>
                From {line.square.from.label} to {line.square.to.label}:{" "}
                {REACH_LEVEL_LABELS[line.target]}
                <span
                  className={
                    line.blocked !== null || (outcome ?? null) !== null
                      ? "text-destructive"
                      : "text-muted-foreground"
                  }
                >
                  {line.blocked !== null
                    ? ` · ${line.blocked}`
                    : outcome === undefined
                      ? ""
                      : outcome === null
                        ? " · done"
                        : ` · ${outcome}`}
                </span>
              </li>
            );
          })
        )}
      </ul>
      {joinsTrusted(choice, lines) ? (
        <p className="text-xs text-success-foreground">
          Full access both ways, so {computer.label} joins Trusted together.
        </p>
      ) : null}
      <Button disabled={running || runnable.length === 0} onClick={() => void connect()}>
        {running ? "Connecting…" : "Connect"}
      </Button>
    </div>
  );
}
