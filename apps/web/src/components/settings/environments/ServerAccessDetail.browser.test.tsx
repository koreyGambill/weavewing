import { AuthStandardClientScopes, EnvironmentId, type PeerLinkSummary } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { peerLinkEnvironment } from "~/state/peerLinks";
import { render } from "../../../../test/render";
import {
  buildReachModel,
  type ReachServerInput,
  serverPartyId,
  squareKey,
} from "./reachModel.logic";
import { AccessLine } from "./ServerAccessDetail";
import { useSquareChange } from "./useSquareChange";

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

function setup() {
  state.mint.mockReset();
  state.link.mockReset();
  const model = buildReachModel({
    servers: [
      server({ environmentId: WSL, label: "WSL" }),
      server({ environmentId: MAC, label: "Mac mini", links: [expiredLink] }),
    ],
  });
  return model.squares.get(squareKey(serverPartyId(MAC), serverPartyId(WSL)))!;
}

function Line({ square }: { readonly square: ReturnType<typeof setup> }) {
  const change = useSquareChange();
  return <AccessLine square={square} name="Mac mini" change={change} />;
}

describe("AccessLine", () => {
  it("renews an expired link at its own level with a fresh code from the server it reaches", async () => {
    const square = setup();
    state.mint.mockResolvedValue(Result.succeed("fresh-code"));
    state.link.mockResolvedValue({ _tag: "Success" });
    await using _screen = await render(<Line square={square} />);

    await userEvent.click(page.getByRole("button", { name: "Renew" }));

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
  });

  it("says why a renew failed and that nothing changed", async () => {
    const square = setup();
    state.mint.mockResolvedValue(
      Result.fail({ _tag: "PeerPairingCodeError", message: "WSL refused to issue a code." }),
    );
    await using _screen = await render(<Line square={square} />);

    await userEvent.click(page.getByRole("button", { name: "Renew" }));

    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        "Could not get a code from WSL: WSL refused to issue a code. Nothing changed; Mac mini still has Full access there.",
      );
    expect(state.link).not.toHaveBeenCalled();
  });
});
