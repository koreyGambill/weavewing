import { AuthStandardClientScopes, EnvironmentId, type PeerLinkSummary } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { fakeSquareChange } from "../../../../test/fakeSquareChange";
import { render } from "../../../../test/render";
import { EnvironmentMap } from "./EnvironmentMap";
import {
  buildReachModel,
  planSquareChange,
  type ReachServerInput,
  squareKey,
} from "./reachModel.logic";
import { TrustedTogether } from "./TrustedTogether";

const ALPHA = EnvironmentId.make("map-alpha");
const BETA = EnvironmentId.make("map-beta");
const DAY_MS = 86_400_000;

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

const link = (
  to: EnvironmentId,
  label: string,
  overrides: Partial<PeerLinkSummary> = {},
): PeerLinkSummary => ({
  environmentId: to,
  label,
  urls: [`https://${label.toLowerCase()}.example.test`],
  access: "full-access",
  linkedAt: DateTime.makeUnsafe(0),
  expiresAt: DateTime.makeUnsafe(30 * DAY_MS),
  lastReachedAt: null,
  lastError: null,
  status: "reachable",
  ...overrides,
});

function setup(alphaToBeta: Partial<PeerLinkSummary>, alpha: Partial<ReachServerInput> = {}) {
  const request = vi.fn();
  const change = fakeSquareChange(request);
  const model = buildReachModel({
    servers: [
      server({
        environmentId: ALPHA,
        label: "Alpha",
        links: [link(BETA, "Beta", alphaToBeta)],
        ...alpha,
      }),
      server({ environmentId: BETA, label: "Beta", links: [link(ALPHA, "Alpha")] }),
    ],
    now: DateTime.makeUnsafe(0),
  });
  return { model, change, request };
}

describe("EnvironmentMap", () => {
  it("opens on the tab holding an expired link, marks it, and offers Renew", async () => {
    const { model, change, request } = setup({ status: "expired" });
    await using screen = await render(<EnvironmentMap model={model} change={change} />);

    const app = page.getByRole("tab", { name: "This app", exact: true });
    const alpha = page.getByRole("tab", { name: "Alpha a link needs renewing" });
    await expect.element(alpha).toHaveAttribute("aria-selected", "true");
    await expect.element(app).toHaveAttribute("aria-selected", "false");
    await expect.element(page.getByText("expired", { exact: true })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Renew" }));

    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        from: expect.objectContaining({ label: "Alpha" }),
        to: expect.objectContaining({ label: "Beta" }),
      }),
      "renew",
      "map",
    );

    await userEvent.click(app);
    await expect.element(app).toHaveAttribute("aria-selected", "true");
    await expect.element(alpha).toHaveAttribute("aria-selected", "false");
    await screen.rerender(
      <EnvironmentMap model={setup({ status: "expired" }).model} change={change} />,
    );
    await expect.element(app).toHaveAttribute("aria-selected", "true");
  });

  it("says where to renew an expired link when this app cannot manage the linking server", async () => {
    const { model, change } = setup({ status: "expired" }, { canManage: false });
    await using _screen = await render(<EnvironmentMap model={model} change={change} />);

    await userEvent.click(page.getByRole("tab", { name: "Alpha a link needs renewing" }));
    await expect.element(page.getByText("expired", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Renew it from a device with full access to Alpha."))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Renew" })).not.toBeInTheDocument();
  });

  it("says how many days are left on a link about to expire", async () => {
    const { model, change } = setup({ expiresAt: DateTime.makeUnsafe(3 * DAY_MS - 1) });
    await using _screen = await render(<EnvironmentMap model={model} change={change} />);

    await userEvent.click(page.getByRole("tab", { name: "Beta a link needs renewing" }));
    await expect.element(page.getByText("expires in 3 days")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Renew" })).toBeVisible();
  });

  it("opens on This app and marks no tab when every link works, and keeps a picked tab", async () => {
    const { model, change } = setup({});
    await using _screen = await render(<EnvironmentMap model={model} change={change} />);

    const app = page.getByRole("tab", { name: "This app", exact: true });
    const alpha = page.getByRole("tab", { name: "Alpha", exact: true });
    await expect.element(app).toHaveAttribute("aria-selected", "true");
    await userEvent.click(alpha);
    await expect.element(alpha).toHaveAttribute("aria-selected", "true");
    await expect.element(app).toHaveAttribute("aria-selected", "false");
    await expect
      .element(page.getByRole("img", { name: "a link needs renewing" }))
      .not.toBeInTheDocument();
  });
});

describe("a Renew confirm", () => {
  it("shows only where Renew was clicked, though the link is on the map and in Trusted together", async () => {
    const { model } = setup({ status: "expired" });
    const square = [...model.squares.values()].find(
      (candidate) => candidate.from.label === "Alpha" && candidate.to.label === "Beta",
    )!;
    const key = squareKey(square.from.id, square.to.id);
    const plan = planSquareChange(square, "renew");
    if (plan.kind !== "confirm") throw new Error("an expired link's renewal asks first");
    const cancel = vi.fn();
    const change = fakeSquareChange(vi.fn(), {
      pending: { key, plan },
      placeOf: new Map([[key, "trusted"]]),
      cancel,
    });
    await using _screen = await render(
      <>
        <EnvironmentMap model={model} change={change} />
        <TrustedTogether model={model} change={change} />
      </>,
    );

    await expect.element(page.getByRole("button", { name: "Confirm" })).toBeVisible();
    expect(page.getByRole("button", { name: "Confirm" }).all()).toHaveLength(1);
    await expect.element(page.getByText(plan.sentence!)).toBeVisible();
    expect(page.getByText(plan.sentence!).all()).toHaveLength(1);
    await userEvent.click(page.getByRole("button", { name: "Cancel" }));
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe("TrustedTogether", () => {
  it("names a pair kept apart by an expired link and offers Renew", async () => {
    const { model, change, request } = setup({ status: "expired" });
    await using _screen = await render(<TrustedTogether model={model} change={change} />);

    await expect
      .element(page.getByText("No servers have Full access to each other both ways."))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText("Alpha and Beta: the link from Alpha expired"))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Renew" }));

    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ from: expect.objectContaining({ label: "Alpha" }) }),
      "renew",
      "trusted",
    );
  });

  it("shows the pair as trusted once both links work", async () => {
    const { model, change } = setup({});
    await using _screen = await render(<TrustedTogether model={model} change={change} />);

    await expect.element(page.getByText("Full access to each other, both ways")).toBeVisible();
    await expect.element(page.getByText(/expired/)).not.toBeInTheDocument();
  });
});
