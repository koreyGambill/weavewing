import { RegistryProvider } from "@effect/atom-react";
import { AuthAccessReadScope, EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";

import type { LinkNeedingRenewal } from "~/state/peerLinks";
import { render } from "../../../test/render";
import { ComposerBannerStack } from "./ComposerBannerStack";
import { useExpiredLinkBanner } from "./ExpiredLinkBanner";

const ALPHA = EnvironmentId.make("banner-alpha");
const BETA = EnvironmentId.make("banner-beta");

const state = vi.hoisted(() => ({
  offered: true,
  canReadAccess: true,
  links: [] as ReadonlyArray<LinkNeedingRenewal>,
  queried: [] as Array<ReadonlyArray<EnvironmentId>>,
}));

vi.mock(import("~/state/peerLinks"), () => ({
  offersLinkedEnvironmentsAtom: Atom.family(() => Atom.make(() => state.offered)),
  useLinksNeedingRenewal: (environmentIds: ReadonlyArray<EnvironmentId>) => {
    state.queried.push(environmentIds);
    return environmentIds.length === 0 ? [] : state.links;
  },
}));

vi.mock(import("~/state/session"), () => ({
  useEnvironmentScope: (_environmentId: EnvironmentId | null, scope: string) =>
    scope === AuthAccessReadScope && state.canReadAccess,
}));

function setup(overrides: Partial<Omit<typeof state, "queried">> = {}) {
  state.offered = overrides.offered ?? true;
  state.canReadAccess = overrides.canReadAccess ?? true;
  state.links = overrides.links ?? [];
  state.queried = [];
}

function Harness({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const banner = useExpiredLinkBanner(environmentId);
  return <ComposerBannerStack items={banner === null ? [] : [banner]} />;
}

const expiredLink = (overrides: Partial<LinkNeedingRenewal> = {}): LinkNeedingRenewal => ({
  from: ALPHA,
  fromLabel: "Alpha",
  to: BETA,
  toLabel: "Beta",
  refused: false,
  expiresAtMs: 1_000,
  lacksFullAccessTo: [],
  ...overrides,
});

describe("useExpiredLinkBanner", () => {
  it("shows a notice with Renew, stays dismissed across remounts, and reappears for a new failure", async () => {
    setup({ links: [expiredLink()] });
    await using screen = await render(
      <RegistryProvider>
        <Harness key="thread-1" environmentId={ALPHA} />
      </RegistryProvider>,
      { router: "/banner-alpha/thread-1" },
    );

    await expect.element(screen.getByText("Alpha's link to Beta expired")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Renew in Settings" }));
    expect(screen.router?.state.location.pathname).toBe("/settings/connections");

    await userEvent.click(screen.getByRole("button", { name: "Dismiss expired link notice" }));
    await expect.element(screen.getByText("Alpha's link to Beta expired")).not.toBeInTheDocument();

    await screen.rerender(
      <RegistryProvider>
        <Harness key="thread-2" environmentId={ALPHA} />
      </RegistryProvider>,
    );
    await expect.element(screen.getByText("Alpha's link to Beta expired")).not.toBeInTheDocument();

    state.links = [expiredLink({ refused: true })];
    await screen.rerender(
      <RegistryProvider>
        <Harness key="thread-3" environmentId={ALPHA} />
      </RegistryProvider>,
    );
    await expect.element(screen.getByText("Beta refused Alpha's link")).toBeVisible();
  });

  it("says where to renew when this app lacks full access to an end, and still opens Settings", async () => {
    setup({ links: [expiredLink({ lacksFullAccessTo: ["Beta"] })] });
    await using screen = await render(
      <RegistryProvider>
        <Harness environmentId={ALPHA} />
      </RegistryProvider>,
      { router: "/banner-alpha/thread-1" },
    );

    await expect.element(screen.getByText("Alpha's link to Beta expired")).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Agents here cannot reach it. Renew it from a device with full access to Beta.",
        ),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Renew in Settings" }))
      .not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "View in Settings" }));
    expect(screen.router?.state.location.pathname).toBe("/settings/connections");
  });

  it("does not read peer links or show a notice without access:read", async () => {
    setup({ canReadAccess: false, links: [expiredLink()] });
    await using screen = await render(
      <RegistryProvider>
        <Harness environmentId={ALPHA} />
      </RegistryProvider>,
    );

    await expect.element(screen.getByText("Alpha's link to Beta expired")).not.toBeInTheDocument();
    expect(state.queried).toEqual([[]]);
  });
});
