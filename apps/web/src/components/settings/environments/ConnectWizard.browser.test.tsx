import {
  AuthStandardClientScopes,
  EnvironmentId,
  managedCapabilityDenial,
  type ManagedPolicySummary,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import { readTrustedPairingInvite } from "@t3tools/shared/remote";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../../test/render";
import { ConnectWizard, PairDeviceForm } from "./ConnectWizard";
import { openConnectWizard } from "./connectWizardStore";
import { buildReachModel } from "./reachModel.logic";
import { authEnvironment } from "~/state/auth";
import type { SquareChangeState } from "./useSquareChange";
import type { ReachServer } from "./useReachModel";

const localId = EnvironmentId.make("local");
const serviceId = EnvironmentId.make("service");
const desktopId = EnvironmentId.make("desktop");
const serverId = EnvironmentId.make("server");

const state = vi.hoisted(() => ({
  primaryEnvironmentId: null as string | null,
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
  state.policies = new Map(policies);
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

function connectedServer(environmentId: EnvironmentId, label: string) {
  return {
    environment: {
      ...service.environment,
      environmentId,
      label,
      connection: { phase: "connected" },
      serverConfig: {
        directEndpoints: [
          { kind: "tailnet", httpBaseUrl: `https://${environmentId}.example.test` },
        ],
      },
    },
    input: { ...service.input, environmentId, label },
  } as unknown as ReachServer;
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
    state.createPairingCredential.mockReset();
    state.revokePairingLink.mockReset();
    state.createPairingCredential.mockImplementation(async ({ environmentId }) =>
      AsyncResult.success({ id: `${environmentId}-grant`, credential: `${environmentId}-code` }),
    );
    const servers = [
      connectedServer(serviceId, "Laptop"),
      connectedServer(desktopId, "Desktop"),
      connectedServer(serverId, "Untrusted server"),
    ];
    const model = {
      ...buildReachModel({ servers: [] }),
      trusted: [
        servers.slice(0, 2).map(({ input }) => ({
          id: `server:${input.environmentId}`,
          kind: "server" as const,
          label: input.label,
          environmentId: input.environmentId,
          onThisComputer: false,
        })),
      ],
    };
    await using screen = await render(
      <PairDeviceForm servers={servers} model={model} qr={false} />,
    );

    expect(screen.getByRole("checkbox", { name: "Untrusted server" }).query()).toBeNull();
    await userEvent.click(screen.getByRole("checkbox", { name: "Desktop" }));
    state.createPairingCredential
      .mockResolvedValueOnce(AsyncResult.success({ id: "unused-grant", credential: "unused-code" }))
      .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Access denied"))));
    await userEvent.click(screen.getByRole("button", { name: "Create link" }));
    await expect
      .element(screen.getByText("Could not create a pairing grant on Desktop."))
      .toBeVisible();
    expect(state.revokePairingLink).toHaveBeenCalledExactlyOnceWith({
      environmentId: serviceId,
      input: { id: "unused-grant" },
    });
    expect(screen.getByRole("textbox", { name: "Pairing invitation" }).query()).toBeNull();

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
