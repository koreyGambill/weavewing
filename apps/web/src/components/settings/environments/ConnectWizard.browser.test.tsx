import { recordServerClock } from "@weave/client-runtime/clock";
import {
  AuthAccessWriteScope,
  AuthStandardClientScopes,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  managedCapabilityDenial,
  type ManagedPolicySummary,
} from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { readTrustedPairingInvite } from "@weave/shared/remote";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { act, fakeTimers, render } from "../../../../test/render";
import { ConnectWizard, PairDeviceForm } from "./ConnectWizard";
import { CLOSED, openConnectWizard, useWizardStore } from "./connectWizardStore";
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
  updateSettings: vi.fn(),
  canWriteAccess: true,
}));

vi.mock(import("../../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useUpdateEnvironmentSettings: (() => state.updateSettings) as never,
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
  useEnvironmentScope: () => state.canWriteAccess,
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
      serverConfig: { directEndpoints, settings: DEFAULT_SERVER_SETTINGS },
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

  it("names computers that report nothing to revoke and does not retry them", async () => {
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
      environmentId === serviceId
        ? AsyncResult.success({ revoked: true })
        : environmentId === desktopId
          ? AsyncResult.success({ revoked: false })
          : AsyncResult.failure(Cause.fail(new Error("Server went offline"))),
    );
    await userEvent.click(screen.getByRole("button", { name: "Revoke all" }));

    await expect.element(qrCode).not.toBeInTheDocument();
    const notRevoked = screen.getByText("No unused grant was left to revoke on Desktop.", {
      exact: false,
    });
    await expect.element(notRevoked).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "It may already have been used to pair a device, and revoking a grant does not sign that device out.",
          { exact: false },
        ),
      )
      .toBeVisible();
    const removeAdvice = screen.getByText(
      "open Settings → Environments from a connection that can view and manage access on those computers.",
      { exact: false },
    );
    await expect.element(removeAdvice).toBeVisible();
    await expect
      .element(
        screen.getByText("Could not revoke unused pairing grants on Server.", { exact: false }),
      )
      .toBeVisible();

    state.revokePairingLink.mockClear();
    state.revokePairingLink.mockResolvedValue(AsyncResult.success({ revoked: false }));
    const retryCleanup = screen.getByRole("button", { name: "Retry revoking unused grants" });
    await userEvent.click(retryCleanup);
    await expect.element(retryCleanup).not.toBeInTheDocument();
    expect(state.revokePairingLink).toHaveBeenCalledExactlyOnceWith({
      environmentId: serverId,
      input: { id: "server-grant" },
    });
    await expect
      .element(
        screen.getByText("No unused grant was left to revoke on Desktop, Server.", {
          exact: false,
        }),
      )
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await expect.element(removeAdvice).not.toBeInTheDocument();
  });

  it("opens the share panel on Tailcat, not loopback, when it is the only working route", async () => {
    setup([]);
    using _clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    state.createPairingCredential.mockResolvedValue(issuedGrant("laptop"));
    const laptop = connectedServer(serviceId, "Laptop", AuthStandardClientScopes, []);
    const withTailcat = {
      ...laptop,
      environment: {
        ...laptop.environment,
        serverConfig: {
          ...laptop.environment.serverConfig,
          settings: { ...DEFAULT_SERVER_SETTINGS, tailcatEnabled: true },
          tailcat: { state: "running", address: "tcAddress" },
        },
      },
    } as unknown as ReachServer;
    await using screen = await render(<PairDeviceForm servers={[withTailcat]} qr />);

    await userEvent.click(screen.getByRole("button", { name: "Create QR code" }));

    await expect
      .element(screen.getByRole("radio", { name: /Tailcat \(any network\)/ }))
      .toBeChecked();
    await expect
      .element(screen.getByText("http://127.0.0.1/pair#token=laptop-code&tailcat=tcAddress"))
      .toBeInTheDocument();
  });

  it("opens the share panel on the route chosen for the device, else a direct address", async () => {
    setup([]);
    using _clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    state.createPairingCredential.mockResolvedValue(issuedGrant("laptop"));
    const laptop = connectedServer(serviceId, "Laptop");
    const withTailcat = {
      ...laptop,
      environment: {
        ...laptop.environment,
        serverConfig: {
          ...laptop.environment.serverConfig,
          settings: { ...DEFAULT_SERVER_SETTINGS, tailcatEnabled: true },
          tailcat: { state: "running", address: "tcAddress" },
        },
      },
    } as unknown as ReachServer;
    {
      await using screen = await render(<PairDeviceForm servers={[withTailcat]} qr />);
      await userEvent.click(screen.getByRole("button", { name: "Create QR code" }));
      await expect.element(screen.getByRole("radio", { name: /^Tailscale/ })).toBeChecked();
    }
    await using screen = await render(<PairDeviceForm servers={[withTailcat]} qr via="tailcat" />);
    await userEvent.click(screen.getByRole("button", { name: "Create QR code" }));
    await expect
      .element(screen.getByRole("radio", { name: /Tailcat \(any network\)/ }))
      .toBeChecked();
  });

  it("names the computer when revoking a single link finds nothing to revoke", async () => {
    setup([]);
    using _clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    state.createPairingCredential.mockResolvedValue(issuedGrant("laptop"));
    await using screen = await render(
      <PairDeviceForm servers={[connectedServer(serviceId, "Laptop")]} qr={false} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    state.revokePairingLink.mockResolvedValue(AsyncResult.success({ revoked: false }));
    await userEvent.click(screen.getByRole("button", { name: "Revoke", exact: true }));

    await expect
      .element(screen.getByText("No unused grant was left to revoke on Laptop.", { exact: false }))
      .toBeVisible();
    expect(state.revokePairingLink).toHaveBeenCalledExactlyOnceWith({
      environmentId: serviceId,
      input: { id: "laptop-grant" },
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
  it("opens on the first step with nothing chosen when a link from elsewhere asks for it", async () => {
    setup([]);
    useWizardStore.setState(CLOSED);
    await using _screen = await render(
      <ConnectWizard
        model={buildReachModel({ servers: [] })}
        servers={[connectedServer(serviceId, "Laptop")]}
        change={{} as SquareChangeState}
      />,
      { router: "/settings/connections#connect-wizard" },
    );

    await expect.element(page.getByText("A phone, tablet or browser")).toBeVisible();
    expect(useWizardStore.getState()).toEqual({ ...CLOSED, open: true });
    await expect.element(page.getByRole("button", { name: "Next" })).toBeDisabled();
  });

  it("asks where the device connects from, and resets when a pairing link opens Remote access", async () => {
    setup([]);
    using _clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    state.createPairingCredential.mockResolvedValue(issuedGrant("laptop"));
    // Without access-write the panel cannot turn Tailcat on, so it points at Settings instead.
    state.canWriteAccess = false;
    using _restore = { [Symbol.dispose]: () => void (state.canWriteAccess = true) };
    openConnectWizard();
    await using screen = await render(
      <ConnectWizard
        model={buildReachModel({ servers: [] })}
        servers={[connectedServer(serviceId, "Laptop")]}
        change={{} as SquareChangeState}
      />,
    );

    await userEvent.click(page.getByText("A phone, tablet or browser"));
    await userEvent.click(page.getByRole("button", { name: "Next" }));
    // The server's one working route is chosen; Tailcat is off, so it cannot be picked.
    await expect.element(page.getByRole("radio", { name: /My tailnet/ })).toBeChecked();
    await expect.element(page.getByRole("radio", { name: /Anywhere/ })).toBeDisabled();
    await expect.element(page.getByRole("radio", { name: /The same network/ })).toBeDisabled();
    await userEvent.click(page.getByRole("button", { name: "Next" }));
    await userEvent.click(page.getByRole("button", { name: "Create QR code" }));
    await userEvent.click(
      page.getByRole("link", { name: "Settings → Environments → Remote access" }),
    );

    expect(screen.router?.state.location.pathname).toBe("/settings/connections");
    expect(useWizardStore.getState()).toEqual(CLOSED);
  });

  it("reopens later steps from the header while the earlier choices still stand", async () => {
    setup([]);
    openConnectWizard();
    await using _screen = await render(
      <ConnectWizard
        model={buildReachModel({ servers: [] })}
        servers={[connectedServer(serviceId, "Laptop")]}
        change={{} as SquareChangeState}
      />,
    );

    // Nothing is chosen yet, so no later step opens.
    await expect.element(page.getByRole("button", { name: "How, step 2" })).toBeDisabled();
    await userEvent.click(page.getByText("A phone, tablet or browser"));
    await userEvent.click(page.getByRole("button", { name: "Next" }));
    await userEvent.click(page.getByRole("button", { name: "Next" }));
    await userEvent.click(page.getByRole("button", { name: "What, step 1" }));
    await expect.element(page.getByText("A phone, tablet or browser")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Access, step 3" }));
    await expect.element(page.getByRole("button", { name: "Create QR code" })).toBeVisible();
  });

  it("turns Tailcat on from the share panel when the off route is picked", async () => {
    setup([]);
    using _clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    state.createPairingCredential.mockResolvedValue(issuedGrant("laptop"));
    state.updateSettings.mockReset();
    await using screen = await render(
      <PairDeviceForm servers={[connectedServer(serviceId, "Laptop")]} qr />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Create QR code" }));
    await userEvent.click(screen.getByRole("radio", { name: /Tailcat \(any network\)/ }));

    await vi.waitFor(() =>
      expect(state.updateSettings).toHaveBeenCalledWith({ tailcatEnabled: true }),
    );
  });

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
    // A computer is added through Next, so the header opens How but not Access.
    await expect.element(page.getByRole("button", { name: "How, step 2" })).toBeEnabled();
    await expect.element(page.getByRole("button", { name: "Access, step 3" })).toBeDisabled();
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

    const link = "http://box:3773/pair#token=ABCD1234";
    const host = page.getByPlaceholder("backend.example.com");
    const code = page.getByPlaceholder("PAIRCODE");
    await userEvent.type(host, link);
    await expect.element(host).toHaveValue(link);
    await expect.element(code).toHaveValue("");
    await userEvent.keyboard("{ControlOrMeta>}ax{/ControlOrMeta}");
    await expect.element(host).toHaveValue("");
    await userEvent.paste();
    await expect.element(host).toHaveValue("http://box:3773");
    await expect.element(code).toHaveValue("ABCD1234");
    await userEvent.clear(code);
    await userEvent.fill(host, link);
    await userEvent.click(page.getByRole("button", { name: "Next" }));

    expect(state.connectPairing).toHaveBeenCalledExactlyOnceWith({
      host: "http://box:3773",
      pairingCode: "ABCD1234",
    });
    await expect.element(page.getByText("No computer is added yet.")).toBeVisible();
    expect(page.getByRole("dialog").all()).toHaveLength(1);
  });
});
