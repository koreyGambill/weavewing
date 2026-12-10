import { AuthStandardClientScopes, EnvironmentId, type PeerLinkSummary } from "@weave/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { peerLinkEnvironment } from "~/state/peerLinks";
import { render } from "../../../../test/render";
import {
  buildReachModel,
  planSquareChange,
  type ReachServerInput,
  serverPartyId,
  squareKey,
} from "./reachModel.logic";
import { AccessLine } from "./ServerAccessDetail";
import { type SquareChangeState, useSquareChange } from "./useSquareChange";

const WSL = EnvironmentId.make("detail-wsl");
const MAC = EnvironmentId.make("detail-mac");

const state = vi.hoisted(() => ({ mint: vi.fn(), link: vi.fn() }));

vi.mock(import("~/state/peerPairingCode"), () => ({ mintPairingCodeOn: state.mint }));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: [] })) as never,
}));
vi.mock(import("~/connection/useDesktopLocalBootstraps"), () => ({
  useDesktopLocalBootstraps: () => [],
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) =>
    command === peerLinkEnvironment.link ? state.link : vi.fn()) as never,
}));

const server = (
  overrides: Partial<ReachServerInput> & Pick<ReachServerInput, "environmentId" | "label">,
): ReachServerInput => ({
  onThisComputer: false,
  sharesHostLoopback: false,
  route: "direct",
  routeUrl: null,
  reachableFromOthers: true,
  linksOffered: true,
  canManage: true,
  appScopes: [...AuthStandardClientScopes],
  sessions: [],
  links: [],
  ...overrides,
});

const expiredLink: PeerLinkSummary = {
  environmentId: WSL,
  label: "WSL",
  urls: ["https://wsl.example.test"],
  access: "full-access",
  linkedAt: DateTime.makeUnsafe(0),
  expiresAt: DateTime.makeUnsafe(10_000),
  lastReachedAt: null,
  lastError: null,
  status: "expired",
};

const NOW_MS = Date.UTC(2026, 11, 10);
const DAY_MS = 86_400_000;
// Its last status still says it works, but its expiry has passed on this clock.
const lapsedLink: PeerLinkSummary = { ...expiredLink, status: "reachable" };

function setup(link: PeerLinkSummary = expiredLink) {
  state.mint.mockReset();
  state.link.mockReset();
  const model = buildReachModel({
    servers: [
      server({ environmentId: WSL, label: "WSL" }),
      server({ environmentId: MAC, label: "Mac mini", links: [link] }),
    ],
    now: DateTime.makeUnsafe(NOW_MS),
  });
  return model.squares.get(squareKey(serverPartyId(MAC), serverPartyId(WSL)))!;
}

function Line({ square }: { readonly square: ReturnType<typeof setup> }) {
  const change = useSquareChange();
  return <AccessLine square={square} name="Mac mini" change={change} />;
}

describe("AccessLine", () => {
  it.each([
    ["an expired link", expiredLink],
    ["a link expired on this clock", lapsedLink],
  ])(
    "renews %s at its own level, after confirming, with a fresh code from the server it reaches",
    async (_name, link) => {
      const square = setup(link);
      state.mint.mockResolvedValue(Result.succeed("fresh-code"));
      state.link.mockResolvedValue({ _tag: "Success" });
      await using _screen = await render(<Line square={square} />);

      await userEvent.click(page.getByRole("button", { name: "Renew" }));
      await expect
        .element(page.getByText("Mac mini gets Full access on WSL again.", { exact: false }))
        .toBeVisible();
      expect(state.mint).not.toHaveBeenCalled();
      await userEvent.click(page.getByRole("button", { name: "Confirm" }));

      await vi.waitFor(() =>
        expect(state.link).toHaveBeenCalledWith({
          environmentId: MAC,
          input: expect.objectContaining({
            url: "https://wsl.example.test",
            expectedEnvironmentId: WSL,
            pairingCode: "fresh-code",
            access: "full-access",
          }),
        }),
      );
      expect(state.mint).toHaveBeenCalledWith(WSL, "full-access");
      await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    },
  );

  it.each([
    ["an expired link", expiredLink],
    ["a link expired on this clock", lapsedLink],
  ])("says why renewing %s failed and that it still grants nothing", async (_name, link) => {
    const square = setup(link);
    state.mint.mockResolvedValue(
      Result.fail({ _tag: "PeerPairingCodeError", message: "WSL refused to issue a code." }),
    );
    await using _screen = await render(<Line square={square} />);

    await userEvent.click(page.getByRole("button", { name: "Renew" }));
    await userEvent.click(page.getByRole("button", { name: "Confirm" }));

    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        "Could not get a code from WSL: WSL refused to issue a code. Nothing changed, so Mac mini's link there is still expired and gives it no access.",
      );
    expect(state.link).not.toHaveBeenCalled();
  });

  it("starts one renew for two clicks that land before the line re-renders", async () => {
    const square = setup();
    state.mint.mockReturnValue(new Promise(() => {}));
    await using _screen = await render(<Line square={square} />);

    await userEvent.click(page.getByRole("button", { name: "Renew" }));
    const confirm = page.getByRole("button", { name: "Confirm" }).element() as HTMLButtonElement;
    confirm.click();
    confirm.click();

    await expect.element(page.getByText("Working…")).toBeVisible();
    expect(state.mint).toHaveBeenCalledTimes(1);
  });

  it("offers only Link again, and no expiry, once a renew may have changed the other side", async () => {
    const square = setup({
      ...expiredLink,
      status: "reachable",
      expiresAt: DateTime.makeUnsafe(NOW_MS + 2 * DAY_MS),
    });
    state.mint.mockResolvedValue(Result.succeed("fresh-code"));
    state.link.mockResolvedValue({ _tag: "Failure", cause: Cause.fail(new Error("Disk full.")) });
    await using _screen = await render(<Line square={square} />);
    await expect.element(page.getByText("expires in 2 days")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Renew" }));

    await expect.element(page.getByRole("button", { name: "Link again" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Renew" })).not.toBeInTheDocument();
    await expect.element(page.getByText("expires in 2 days")).not.toBeInTheDocument();
  });

  it("clears the busy state when a renew throws", async () => {
    const square = setup();
    state.mint.mockRejectedValue(new Error("Socket closed."));
    await using _screen = await render(<Line square={square} />);

    await userEvent.click(page.getByRole("button", { name: "Renew" }));
    await userEvent.click(page.getByRole("button", { name: "Confirm" }));

    await expect.element(page.getByText("Socket closed.")).toBeVisible();
    await expect.element(page.getByText("Working…")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Link again" })).toBeEnabled();
  });

  it("disables Confirm and Link again while any change is running", async () => {
    const square = setup();
    const key = squareKey(square.from.id, square.to.id);
    const busy = (over: Partial<SquareChangeState>): SquareChangeState => ({
      pending: null,
      busyKey: "another-line",
      errors: new Map(),
      request: vi.fn(),
      confirm: vi.fn(),
      cancel: vi.fn(),
      applyNow: vi.fn(),
      uncertain: new Set(),
      linkAgain: vi.fn(),
      ...over,
    });
    const plan = planSquareChange(square, "renew");
    if (plan.kind === "blocked") throw new Error("renew is blocked");
    await using screen = await render(
      <AccessLine square={square} name="Mac mini" change={busy({ pending: { key, plan } })} />,
    );
    await expect.element(page.getByRole("button", { name: "Confirm" })).toBeDisabled();

    await screen.rerender(
      <AccessLine
        square={square}
        name="Mac mini"
        change={busy({ errors: new Map([[key, "Uncertain."]]), uncertain: new Set([key]) })}
      />,
    );
    await expect.element(page.getByRole("button", { name: "Link again" })).toBeDisabled();
  });
});
