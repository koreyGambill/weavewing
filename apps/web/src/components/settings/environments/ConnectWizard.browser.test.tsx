import { recordServerClock } from "@t3tools/client-runtime/clock";
import {
  AuthAccessWriteScope,
  AuthStandardClientScopes,
  EnvironmentId,
  managedCapabilityDenial,
  type ManagedPolicySummary,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { readTrustedPairingInvite } from "@t3tools/shared/remote";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { act, fakeTimers, render } from "../../../../test/render";
import { ConnectWizard, PairDeviceForm } from "./ConnectWizard";
import { openConnectWizard } from "./connectWizardStore";
import { buildReachModel } from "./reachModel.logic";
import { authEnvironment } from "~/state/auth";
import { useUiStateStore } from "~/uiStateStore";
import type { SquareChangeState } from "./useSquareChange";
import type { ReachServer } from "./useReachModel";

const localId = EnvironmentId.make("local");
const serviceId = EnvironmentId.make("service");
const desktopId = EnvironmentId.make("desktop");
const serverId = EnvironmentId.make("server");
const otherId = EnvironmentId.make("other");

const state = vi.hoisted(() => ({
  primaryEnvironmentId: null as string | null,
  pageServedOverNetwork: false,
  policies: new Map<string, unknown>(),
  connectPairing: vi.fn(),
  createPairingCredential: vi.fn(),
  revokePairingLink: vi.fn(),
}));

vi.mock(import("~/connection/onboarding"), async (original) => ({
  ...(await original()),
  connectPairing: state.connectPairing as never,
}));

vi.mock(import("../../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => state.primaryEnvironmentId) as never,
}));
vi.mock(import("~/environments/primary"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    isLoopbackHostname: (hostname: string) =>
      !state.pageServedOverNetwork && actual.isLoopbackHostname(hostname),
  };
});
vi.mock(import("../../../state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: (() =>
    new Map(
      [...state.policies].map(([environmentId, managedPolicy]) => [
        environmentId,
        { managedPolicy },
      ]),
    )) as never,
}));
vi.mock(import("../../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
  useEnvironmentSessionState: (() => ({
    data: { authenticated: true, scopes: [...AuthStandardClientScopes] },
    hasError: false,
    isPending: false,
  })) as never,
}));
vi.mock(import("../../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => {
    if (command === state.connectPairing) return command;
    if (command === authEnvironment.createPairingCredential) return state.createPairingCredential;
    if (command === authEnvironment.revokePairingLink) return state.revokePairingLink;
    return vi.fn();
  }) as never,
}));

const remoteClientsOff: ManagedPolicySummary = {
  organization: "Example Corp",
  lockedSettings: [],
  limits: { clients: ["desktop"] },
};

function setup(policies: ReadonlyArray<readonly [EnvironmentId, ManagedPolicySummary]>) {
  state.primaryEnvironmentId = localId;
  state.pageServedOverNetwork = false;
  state.policies = new Map(policies);
  state.createPairingCredential.mockReset();
  state.revokePairingLink.mockReset();
  useUiStateStore.setState({ defaultAdvertisedEndpointKey: null });
}

const NOW = Date.parse("2026-06-01T12:00:00.000Z");

function issuedGrant(prefix: string, expiresInMs = 5 * 60_000) {
  return AsyncResult.success({
    id: `${prefix}-grant`,
    credential: `${prefix}-code`,
    expiresAt: DateTime.makeUnsafe(NOW + expiresInMs),
  });
}

const service = {
  environment: {
    environmentId: serviceId,
    label: "Service",
    serverConfig: null,
    entry: { target: { _tag: "BearerConnectionTarget", connectionId: "remote:service" } },
  },
  input: { environmentId: serviceId, label: "Service", canManage: true },
} as unknown as ReachServer;

function connectedServer(
  environmentId: EnvironmentId,
  label: string,
  appScopes: ReachServer["input"]["appScopes"] = AuthStandardClientScopes,
  directEndpoints: ReadonlyArray<{ kind: "lan" | "tailnet"; httpBaseUrl: string }> = [
    { kind: "tailnet", httpBaseUrl: `https://${environmentId}.example.test` },
  ],
) {
  return {
    environment: {
      ...service.environment,
      environmentId,
      label,
      connection: { phase: "connected" },
      serverConfig: { directEndpoints },
    },
    input: { ...service.input, environmentId, label, appScopes },
  } as unknown as ReachServer;
}

function trustedModel(...groups: ReadonlyArray<ReadonlyArray<ReachServer>>) {
  return {
    ...buildReachModel({ servers: [] }),
    trusted: groups.map((group) =>
      group.map(({ input }) => ({
        id: `server:${input.environmentId}`,
        kind: "server" as const,
        label: input.label,
        environmentId: input.environmentId,
        onThisComputer: false,
      })),
    ),
  };
}

describe("PairDeviceForm", () => {
  const denial = managedCapabilityDenial(remoteClientsOff, "remoteClients")!;

  it("follows the chosen server's policy, not the primary's", async () => {
    setup([[serviceId, remoteClientsOff]]);
    await using screen = await render(<PairDeviceForm servers={[service]} qr />);

    await expect.element(screen.getByRole("group", { name: denial })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Create QR code" })).toBeDisabled();
  });

  it("leaves pairing open on an unmanaged server when the primary is managed", async () => {
    setup([[localId, remoteClientsOff]]);
    await using screen = await render(<PairDeviceForm servers={[service]} qr={false} />);

    await expect.element(screen.getByRole("button", { name: "Create link" })).toBeEnabled();
    expect(screen.getByRole("group", { name: denial }).query()).toBeNull();
  });

  it("pairs selected trusted computers and revokes unused grants if one refuses", async () => {
    setup([]);
    using _clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    state.createPairingCredential.mockImplementation(async ({ environmentId }) =>
      issuedGrant(environmentId),
    );
    const servers = [
      connectedServer(serviceId, "Laptop"),
      connectedServer(desktopId, "Desktop"),
      connectedServer(serverId, "Untrusted server"),
    ];
    const model = trustedModel(servers.slice(0, 2));
    await using screen = await render(
      <PairDeviceForm servers={servers} model={model} qr={false} />,
    );

    expect(screen.getByRole("checkbox", { name: "Untrusted server" }).query()).toBeNull();
    await userEvent.click(screen.getByRole("checkbox", { name: "Desktop" }));
    state.createPairingCredential
      .mockResolvedValueOnce(issuedGrant("unused"))
      .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Access denied"))));
    let finishRollback!: () => void;
    const rollback = new Promise<void>((resolve) => {
      finishRollback = resolve;
    });
    state.revokePairingLink.mockImplementationOnce(async () => {
      await rollback;
      return AsyncResult.failure(Cause.fail(new Error("Laptop went offline")));
    });
    const computerPicker = screen.getByRole("combobox", { name: "Server" });
    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    await vi.waitFor(() => expect(state.revokePairingLink).toHaveBeenCalledOnce());
    await expect.element(computerPicker).toBeDisabled();
    finishRollback();
    await expect
      .element(screen.getByText("Could not create a pairing grant on Desktop.", { exact: false }))
      .toBeVisible();
    await expect
      .element(
        screen.getByText("Could not revoke unused pairing grants on Laptop.", { exact: false }),
      )
      .toBeVisible();
    const unusedGrant = {
      environmentId: serviceId,
      input: { id: "unused-grant" },
    };
    expect(state.revokePairingLink).toHaveBeenCalledExactlyOnceWith(unusedGrant);
    expect(screen.getByRole("textbox", { name: "Pairing invitation" }).query()).toBeNull();
    await userEvent.click(computerPicker);
    await userEvent.click(screen.getByRole("option", { name: "Desktop" }));
    const retryCleanup = screen.getByRole("button", { name: "Retry revoking unused grants" });
    await expect.element(retryCleanup).toBeVisible();
    state.revokePairingLink.mockResolvedValueOnce(AsyncResult.success({ revoked: true }));
    await userEvent.click(retryCleanup);
    await expect.element(retryCleanup).not.toBeInTheDocument();
    expect(state.revokePairingLink).toHaveBeenNthCalledWith(2, unusedGrant);

    await userEvent.click(computerPicker);
    await userEvent.click(screen.getByRole("option", { name: "Laptop" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Desktop" }));
    state.createPairingCredential.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    const invitation = screen.getByRole("textbox", { name: "Pairing invitation" });
    await expect.element(invitation).toBeVisible();
    expect(readTrustedPairingInvite((invitation.element() as HTMLInputElement).value)).toEqual([
      {
        environmentId: serviceId,
        label: "Laptop",
        origin: "https://service.example.test",
        credential: "service-code",
      },
      {
        environmentId: desktopId,
        label: "Desktop",
        origin: "https://desktop.example.test",
        credential: "desktop-code",
      },
    ]);
    expect(
      state.createPairingCredential.mock.calls.map(([request]) => request.environmentId),
    ).toEqual([serviceId, desktopId]);
  });

  it("invites each peer at its own protected route, shown before the invitation is made", async () => {
    setup([]);
    using _clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    useUiStateStore.setState({ defaultAdvertisedEndpointKey: "tailscale:magicdns:https" });
    state.createPairingCredential.mockImplementation(async ({ environmentId }) =>
      issuedGrant(environmentId),
    );
    const laptop = connectedServer(serviceId, "Laptop");
    const desktop = connectedServer(desktopId, "Desktop", undefined, [
      { kind: "lan", httpBaseUrl: "http://192.168.1.42:3774/" },
      { kind: "tailnet", httpBaseUrl: "http://100.84.12.7:3774/" },
      { kind: "tailnet", httpBaseUrl: "https://desktop.example.test/" },
    ]);
    const lanOnly = connectedServer(serverId, "Server", undefined, [
      { kind: "lan", httpBaseUrl: "http://192.168.1.50:3774/" },
    ]);
    const model = trustedModel([laptop, desktop, lanOnly]);
    await using screen = await render(
      <PairDeviceForm servers={[laptop, desktop, lanOnly]} model={model} qr={false} />,
    );

    await expect
      .element(screen.getByText("https://service.example.test", { exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByText("http://100.84.12.7:3774", { exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByText("http://192.168.1.50:3774", { exact: true }))
      .toBeVisible();
    // A single match also shows the issuer and the Desktop peer carry no plain-address warning.
    await expect
      .element(
        screen.getByText("The pairing code may cross the network unencrypted", { exact: false }),
      )
      .toBeVisible();
    await userEvent.click(screen.getByRole("checkbox", { name: "Desktop" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Server", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    const invitation = screen.getByRole("textbox", { name: "Pairing invitation" });
    await expect.element(invitation).toBeVisible();
    expect(
      readTrustedPairingInvite((invitation.element() as HTMLInputElement).value)?.map(
        (entry) => entry.origin,
      ),
    ).toEqual([
      "https://service.example.test",
      "http://100.84.12.7:3774",
      "http://192.168.1.50:3774",
    ]);
  });

  it("invites a peer at an address the user picks instead of its protected default", async () => {
    setup([]);
    using _clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    state.createPairingCredential.mockImplementation(async ({ environmentId }) =>
      issuedGrant(environmentId),
    );
    const laptop = connectedServer(serviceId, "Laptop");
    const desktop = connectedServer(desktopId, "Desktop", undefined, [
      { kind: "lan", httpBaseUrl: "http://192.168.1.42:3774/" },
      { kind: "tailnet", httpBaseUrl: "https://desktop.example.test/" },
    ]);
    const servers = [laptop, desktop];
    await using screen = await render(
      <PairDeviceForm servers={servers} model={trustedModel(servers)} qr={false} />,
    );

    const address = screen.getByRole("combobox", { name: "Desktop address" });
    await expect.element(address).toHaveTextContent("https://desktop.example.test");
    const warning = screen.getByText("The pairing code may cross the network unencrypted", {
      exact: false,
    });
    expect(warning.query()).toBeNull();
    await userEvent.click(address);
    await userEvent.click(page.getByRole("option", { name: "http://192.168.1.42:3774" }));
    await expect.element(address).toHaveTextContent("http://192.168.1.42:3774");
    await expect.element(warning).toBeVisible();
    expect(state.createPairingCredential).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("checkbox", { name: "Desktop" }));
    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    const invitation = screen.getByRole("textbox", { name: "Pairing invitation" });
    await expect.element(invitation).toBeVisible();
    expect(
      readTrustedPairingInvite((invitation.element() as HTMLInputElement).value)?.map(
        (entry) => entry.origin,
      ),
    ).toEqual(["https://service.example.test", "http://192.168.1.42:3774"]);
  });

  it("blocks the invitation when a peer's chosen address stops being advertised", async () => {
    setup([]);
    using _clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    state.createPairingCredential.mockImplementation(async ({ environmentId }) =>
      issuedGrant(environmentId),
    );
    const laptop = connectedServer(serviceId, "Laptop");
    const routes = [
      { kind: "lan", httpBaseUrl: "http://192.168.1.42:3774/" },
      { kind: "tailnet", httpBaseUrl: "https://desktop.example.test/" },
    ] as const;
    const desktop = connectedServer(desktopId, "Desktop", undefined, routes);
    const servers = [laptop, desktop];
    await using screen = await render(
      <PairDeviceForm servers={servers} model={trustedModel(servers)} qr={false} />,
    );

    const address = screen.getByRole("combobox", { name: "Desktop address" });
    await userEvent.click(address);
    await userEvent.click(page.getByRole("option", { name: "http://192.168.1.42:3774" }));
    await expect.element(address).toHaveTextContent("http://192.168.1.42:3774");
    await userEvent.click(screen.getByRole("checkbox", { name: "Desktop" }));
    const noRoutes = [laptop, connectedServer(desktopId, "Desktop", undefined, [])];
    await screen.rerender(
      <PairDeviceForm servers={noRoutes} model={trustedModel(noRoutes)} qr={false} />,
    );
    const desktopCheckbox = screen.getByRole("checkbox", { name: "Desktop" });
    await expect.element(desktopCheckbox).toBeChecked();
    await expect
      .element(screen.getByText("Uncheck this computer to continue.", { exact: false }))
      .toBeVisible();
    const createLink = screen.getByRole("button", { name: "Create link" });
    await expect.element(createLink).toBeDisabled();
    await userEvent.click(desktopCheckbox);
    await expect.element(createLink).toBeEnabled();
    await expect.element(desktopCheckbox).not.toBeInTheDocument();

    await screen.rerender(
      <PairDeviceForm servers={servers} model={trustedModel(servers)} qr={false} />,
    );
    await userEvent.click(desktopCheckbox);
    const withoutLan = connectedServer(desktopId, "Desktop", undefined, routes.slice(1));
    const changed = [laptop, withoutLan];
    await screen.rerender(
      <PairDeviceForm servers={changed} model={trustedModel(changed)} qr={false} />,
    );

    await expect
      .element(
        screen.getByText(
          "Its chosen address, http://192.168.1.42:3774, is no longer advertised. Choose another.",
          { exact: false },
        ),
      )
      .toBeVisible();
    await expect.element(createLink).toBeDisabled();
    expect(state.createPairingCredential).not.toHaveBeenCalled();

    await userEvent.click(address);
    await userEvent.click(page.getByRole("option", { name: "https://desktop.example.test" }));
    await expect.element(createLink).toBeEnabled();
    await userEvent.click(createLink);
    const invitation = screen.getByRole("textbox", { name: "Pairing invitation" });
    await expect.element(invitation).toBeVisible();
    expect(
      readTrustedPairingInvite((invitation.element() as HTMLInputElement).value)?.map(
        (entry) => entry.origin,
      ),
    ).toEqual(["https://service.example.test", "https://desktop.example.test"]);
  });

  it("blocks shared invitation addresses before creating grants and lists each route once", async () => {
    setup([]);
    const sharedRoute = "https://service.example.test";
    const laptop = connectedServer(serviceId, "Laptop");
    const desktop = connectedServer(desktopId, "Desktop", undefined, [
      { kind: "tailnet", httpBaseUrl: sharedRoute },
      { kind: "tailnet", httpBaseUrl: sharedRoute + "/" },
      { kind: "tailnet", httpBaseUrl: "https://desktop.example.test" },
    ]);
    const server = connectedServer(serverId, "Server", undefined, [
      { kind: "tailnet", httpBaseUrl: "https://desktop.example.test" },
      { kind: "tailnet", httpBaseUrl: "https://server.example.test" },
    ]);
    const servers = [laptop, desktop, server];
    await using screen = await render(
      <PairDeviceForm servers={servers} model={trustedModel(servers)} qr={false} />,
    );

    await userEvent.click(screen.getByRole("checkbox", { name: "Desktop" }));
    const createLink = screen.getByRole("button", { name: "Create link" });
    await expect.element(createLink).toBeDisabled();
    await expect
      .element(screen.getByText("Laptop and Desktop both use", { exact: false }))
      .toBeVisible();
    const address = screen.getByRole("combobox", { name: "Desktop address" });
    await userEvent.click(address);
    const alternate = page.getByRole("option", { name: "https://desktop.example.test" });
    await expect.element(alternate).toBeVisible();
    expect(page.getByRole("option", { name: sharedRoute, exact: true }).elements()).toHaveLength(1);
    await userEvent.click(alternate);
    await expect.element(createLink).toBeEnabled();

    await userEvent.click(screen.getByRole("checkbox", { name: "Server", exact: true }));
    await expect.element(createLink).toBeDisabled();
    await expect
      .element(screen.getByText("Desktop and Server both use", { exact: false }))
      .toBeVisible();
    expect(state.createPairingCredential).not.toHaveBeenCalled();
  });

  it("shows the issuer's plain route and its warning before inviting from that address", async () => {
    setup([]);
    using _clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    state.createPairingCredential.mockImplementation(async ({ environmentId }) =>
      issuedGrant(environmentId),
    );
    const laptop = connectedServer(serviceId, "Laptop", undefined, [
      { kind: "lan", httpBaseUrl: "http://192.168.1.60:3774/" },
    ]);
    const desktop = connectedServer(desktopId, "Desktop");
    const servers = [laptop, desktop];
    await using screen = await render(
      <PairDeviceForm servers={servers} model={trustedModel(servers)} qr={false} />,
    );

    const issuerOrigin = screen.getByText("http://192.168.1.60:3774", { exact: true });
    await expect.element(issuerOrigin).toBeVisible();
    // A single match also shows the protected Desktop peer carries no warning.
    await expect
      .element(
        screen.getByText("The pairing code may cross the network unencrypted", { exact: false }),
      )
      .toBeVisible();
    expect(state.createPairingCredential).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("checkbox", { name: "Desktop" }));
    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    const invitation = screen.getByRole("textbox", { name: "Pairing invitation" });
    await expect.element(invitation).toBeVisible();
    expect(
      readTrustedPairingInvite((invitation.element() as HTMLInputElement).value)?.map(
        (entry) => entry.origin,
      ),
    ).toEqual(["http://192.168.1.60:3774", "https://desktop.example.test"]);
  });

  it("shows this page's origin as the issuer's route when it advertises none", async () => {
    setup([]);
    state.pageServedOverNetwork = true;
    using _clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    state.createPairingCredential.mockImplementation(async ({ environmentId }) =>
      issuedGrant(environmentId),
    );
    const primary = connectedServer(serviceId, "Laptop", undefined, []);
    const servedHere = {
      ...primary,
      environment: {
        ...primary.environment,
        entry: { target: { _tag: "PrimaryConnectionTarget" } },
      },
    } as unknown as ReachServer;
    const desktop = connectedServer(desktopId, "Desktop");
    const servers = [servedHere, desktop];
    await using screen = await render(
      <PairDeviceForm servers={servers} model={trustedModel(servers)} qr={false} />,
    );

    await expect.element(screen.getByText(window.location.origin, { exact: true })).toBeVisible();
    // The test page is plain HTTP, so the fallback route is unprotected.
    await expect
      .element(
        screen.getByText("The pairing code may cross the network unencrypted", { exact: false }),
      )
      .toBeVisible();
    await userEvent.click(screen.getByRole("checkbox", { name: "Desktop" }));
    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    const invitation = screen.getByRole("textbox", { name: "Pairing invitation" });
    await expect.element(invitation).toBeVisible();
    expect(
      readTrustedPairingInvite((invitation.element() as HTMLInputElement).value)?.[0]?.origin,
    ).toBe(window.location.origin);
  });

  it("hides an open invitation at its earliest grant deadline across server clocks", async () => {
    setup([]);
    const laptop = connectedServer(serviceId, "Laptop");
    const desktop = connectedServer(desktopId, "Desktop");
    const servers = [laptop, desktop];
    await using screen = await render(
      <PairDeviceForm servers={servers} model={trustedModel(servers)} qr={false} />,
    );

    await userEvent.click(screen.getByRole("checkbox", { name: "Desktop" }));
    using _timers = fakeTimers({ now: NOW });
    const peerSkewMs = 4 * 60_000;
    const peerLifetimeMs = 90_500;
    recordServerClock(desktopId, {
      serverTimeMs: NOW + peerSkewMs,
      requestedAtMs: NOW,
      receivedAtMs: NOW,
    });
    try {
      state.createPairingCredential
        .mockResolvedValueOnce(issuedGrant("service", 120_000))
        .mockResolvedValueOnce(issuedGrant("desktop", peerLifetimeMs + peerSkewMs));
      const createLink = screen.getByRole("button", { name: "Create link" }).element();
      await act(async () => (createLink as HTMLButtonElement).click());
      const invitation = screen.getByRole("textbox", { name: "Pairing invitation" });
      expect(invitation.query()).not.toBeNull();
      expect(screen.getByText("Expires in 1m 30s", { exact: true }).query()).not.toBeNull();

      await act(() => vi.advanceTimersByTime(peerLifetimeMs - 1));
      expect(invitation.query()).not.toBeNull();

      await act(() => vi.advanceTimersByTime(1));
      expect(invitation.query()).toBeNull();
      expect(screen.getByText("Expired", { exact: true }).query()).not.toBeNull();
      expect(screen.getByRole("button", { name: "Revoke all" }).query()).not.toBeNull();
    } finally {
      recordServerClock(desktopId, {
        serverTimeMs: undefined,
        requestedAtMs: NOW,
        receivedAtMs: NOW,
      });
    }
  });

  it("revokes every grant an invitation issued and retries only the ones that failed", async () => {
    setup([]);
    using _clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    state.createPairingCredential.mockImplementation(async ({ environmentId }) =>
      issuedGrant(environmentId),
    );
    const servers = [
      connectedServer(serviceId, "Laptop"),
      connectedServer(desktopId, "Desktop"),
      connectedServer(serverId, "Server"),
    ];
    await using screen = await render(
      <PairDeviceForm servers={servers} model={trustedModel(servers)} qr />,
    );

    await userEvent.click(screen.getByRole("checkbox", { name: "Desktop" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Server", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "Create QR code" }));
    const qrCode = screen.getByRole("img", { name: "Pair with these computers" });
    await expect.element(qrCode).toBeVisible();
    state.revokePairingLink.mockImplementation(async ({ environmentId }) =>
      environmentId === desktopId
        ? AsyncResult.failure(Cause.fail(new Error("Desktop went offline")))
        : AsyncResult.success({ revoked: true }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Revoke all" }));

    await expect
      .element(
        screen.getByText("Could not revoke unused pairing grants on Desktop.", { exact: false }),
      )
      .toBeVisible();
    await expect.element(qrCode).not.toBeInTheDocument();
    expect(state.revokePairingLink.mock.calls.map(([request]) => request)).toEqual([
      { environmentId: serviceId, input: { id: "service-grant" } },
      { environmentId: desktopId, input: { id: "desktop-grant" } },
      { environmentId: serverId, input: { id: "server-grant" } },
    ]);

    state.revokePairingLink.mockClear();
    state.revokePairingLink.mockResolvedValue(AsyncResult.success({ revoked: true }));
    const retryCleanup = screen.getByRole("button", { name: "Retry revoking unused grants" });
    await userEvent.click(retryCleanup);
    await expect.element(retryCleanup).not.toBeInTheDocument();
    expect(state.revokePairingLink).toHaveBeenCalledExactlyOnceWith({
      environmentId: desktopId,
      input: { id: "desktop-grant" },
    });
  });

  it("keeps one trust group and checks each peer's pairing policy and permissions", async () => {
    setup([[otherId, remoteClientsOff]]);
    const laptop = connectedServer(serviceId, "Laptop");
    const desktop = connectedServer(desktopId, "Desktop");
    const server = connectedServer(serverId, "Server");
    const managed = connectedServer(otherId, "Managed computer");
    const limited = connectedServer(EnvironmentId.make("limited"), "Limited computer", [
      AuthAccessWriteScope,
    ]);
    const model = trustedModel([laptop, desktop, managed, limited], [laptop, server]);
    await using screen = await render(
      <PairDeviceForm servers={[laptop, desktop, server, managed, limited]} model={model} qr />,
    );

    await expect.element(screen.getByRole("checkbox", { name: "Managed computer" })).toBeDisabled();
    await expect.element(screen.getByRole("checkbox", { name: "Limited computer" })).toBeDisabled();
    const first = screen.getByRole("checkbox", { name: "Desktop" });
    const second = screen.getByRole("checkbox", { name: "Server", exact: true });
    await expect.element(second).toBeEnabled();
    await userEvent.click(first);
    await expect.element(second).toBeDisabled();
    await userEvent.click(first);
    await expect.element(second).toBeEnabled();
    expect(state.createPairingCredential).not.toHaveBeenCalled();
  });
});

describe("ConnectWizard", () => {
  it("adds a computer from the How step's Next, and never opens Access without one", async () => {
    setup([]);
    state.connectPairing.mockReset();
    state.connectPairing.mockResolvedValue(AsyncResult.success(undefined));
    const change = {} as SquareChangeState;
    openConnectWizard();
    await using _screen = await render(
      <ConnectWizard model={buildReachModel({ servers: [] })} servers={[]} change={change} />,
    );

    await userEvent.click(page.getByText("Another computer"));
    await userEvent.click(page.getByRole("button", { name: "Next" }));
    await userEvent.click(page.getByText("Link or address"));
    await expect.element(page.getByPlaceholder("backend.example.com")).toBeVisible();
    await expect.element(page.getByPlaceholder("PAIRCODE")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Next" }));
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Enter its address and pairing code first, or paste its pairing link.");
    await expect.element(page.getByPlaceholder("backend.example.com")).toBeVisible();
    expect(state.connectPairing).not.toHaveBeenCalled();

    await userEvent.fill(
      page.getByPlaceholder("backend.example.com"),
      "http://box:3773/pair#token=ABCD1234",
    );
    await expect
      .element(page.getByPlaceholder("backend.example.com"))
      .toHaveValue("http://box:3773");
    await expect.element(page.getByPlaceholder("PAIRCODE")).toHaveValue("ABCD1234");
    await userEvent.click(page.getByRole("button", { name: "Next" }));

    expect(state.connectPairing).toHaveBeenCalledOnce();
    await expect.element(page.getByText("No computer is added yet.")).toBeVisible();
    expect(page.getByRole("dialog").all()).toHaveLength(1);
  });
});
