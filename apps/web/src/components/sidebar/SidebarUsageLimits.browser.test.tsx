import "../../index.css";

import { RegistryProvider } from "@effect/atom-react";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@weave/contracts";
import type { LimitPresentations } from "@weave/shared/usageLimits";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { fakeTimers, render } from "../../../test/render";
import { environmentPresentations } from "../../state/presentation";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { TooltipProvider } from "../ui/tooltip";
import { SIDEBAR_USAGE_PINS_KEY } from "../usage/sidebarUsagePins";
import { UsageSidebarPins } from "../usage/UsageSidebarPins";
import { SidebarUsageLimits } from "./SidebarUsageLimits";

vi.mock("../../state/presentation", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../state/presentation")>();
  const { Atom } = await import("effect/reactivity");
  return {
    ...original,
    environmentPresentations: {
      ...original.environmentPresentations,
      presentationsWithProvidersAtom: Atom.make<LimitPresentations>(new Map()),
    },
  };
});

const now = "2026-11-19T16:30:00Z";
const checkedAt = "2026-11-19T16:00:00Z";

function provider(
  driver: string,
  displayName: string,
  usageLimits: ServerProvider["usageLimits"],
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    displayName,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

function used(usedPercent: number, observedAt?: string): ServerProvider["usageLimits"] {
  return {
    checkedAt,
    windows: [
      { id: "session", kind: "session", label: "Session", usedPercent: 5 },
      {
        id: "weekly",
        kind: "weekly",
        label: "Weekly",
        usedPercent,
        resetsAt: "2026-11-20T18:30:00Z",
        ...(observedAt ? { observedAt } : {}),
      },
    ],
  };
}

const presentations: LimitPresentations = new Map([
  [
    EnvironmentId.make("fixture"),
    {
      entry: { target: { label: "Fixture" } },
      serverConfig: {
        providers: [
          provider("codex", "Codex", used(40)),
          provider("claudeAgent", "Claude", used(85, "2026-11-19T15:00:00Z")),
          provider("cursor", "Cursor", used(95)),
          provider("opencode", "OpenCode", {
            checkedAt,
            windows: [],
            unavailable: { reason: "probeFailed", message: "OpenCode returned no limit values." },
          }),
        ],
      },
    },
  ],
]);

function setup() {
  localStorage.removeItem(SIDEBAR_USAGE_PINS_KEY);
  useToolSidebarStore.getState().dispatch({ type: "close" });
}

function Fixture() {
  return (
    <RegistryProvider
      initialValues={[[environmentPresentations.presentationsWithProvidersAtom, presentations]]}
    >
      <TooltipProvider>
        <div className="flex">
          <SidebarUsageLimits />
        </div>
        <UsageSidebarPins />
      </TooltipProvider>
    </RegistryProvider>
  );
}

function bars(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>("[data-limit-bar]")];
}

it("draws one bar per account at its tightest limit, unknown readings as outlines", async () => {
  setup();
  using _timers = fakeTimers();
  vi.setSystemTime(now);
  await using screen = await render(<Fixture />);

  const chart = screen.getByRole("button", {
    name: "Usage limits: Cursor Weekly 95% used, 1 unavailable. Open Usage",
  });
  await expect.element(chart).toBeVisible();
  const [codex, claude, cursor, unknown] = bars(screen.container);
  expect(bars(screen.container).map((bar) => bar.dataset.limitBar)).toEqual([
    "ok",
    "warning",
    "critical",
    "unknown",
  ]);
  for (const [bar, fill, height] of [
    [codex, "bg-success", 0.4],
    [claude, "bg-warning", 0.85],
    [cursor, "bg-destructive", 0.95],
  ] as const) {
    const level = bar!.firstElementChild as HTMLElement;
    expect(level.classList).toContain(fill);
    expect(level.offsetHeight / bar!.clientHeight).toBeCloseTo(height, 1);
  }
  // A reading older than an hour is dimmed, not dropped.
  expect(bars(screen.container).map((bar) => bar.dataset.stale === "true")).toEqual([
    false,
    true,
    false,
    false,
  ]);
  // Each bar carries its provider's mark, so the chart reads without a hover.
  for (const bar of bars(screen.container)) {
    const mark = bar.previousElementSibling as HTMLElement | null;
    expect(mark?.querySelector("svg") ?? mark?.textContent).toBeTruthy();
  }
  // An unread account is an outline with nothing inside, not a short bar on a filled track.
  expect(unknown!.childElementCount).toBe(0);
  expect(getComputedStyle(unknown!).borderStyle).toBe("dashed");
  expect(getComputedStyle(unknown!).backgroundColor).toBe("rgba(0, 0, 0, 0)");

  await userEvent.hover(chart);
  vi.advanceTimersByTime(1_000);
  await expect.element(page.getByText("95% used")).toBeVisible();
  expect(page.getByText("Weekly · resets in 1d 2h", { exact: true }).elements()).toHaveLength(2);
  await expect.element(page.getByText("Weekly · resets in 1d 2h · read 1h 30m ago")).toBeVisible();
  await expect.element(page.getByText("OpenCode returned no limit values.")).toBeVisible();
});

it("pins and unpins accounts from the Usage panel and keeps the choice", async () => {
  setup();
  {
    await using screen = await render(<Fixture />);
    const claude = screen.getByRole("button", { name: "Show Claude in sidebar" });
    await expect.element(claude).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(claude);
    await expect.element(claude).toHaveAttribute("aria-pressed", "false");
    expect(bars(screen.container)).toHaveLength(3);
  }
  {
    await using screen = await render(<Fixture />);
    await expect
      .element(screen.getByRole("button", { name: "Show Claude in sidebar" }))
      .toHaveAttribute("aria-pressed", "false");
    expect(bars(screen.container).map((bar) => bar.dataset.limitBar)).toEqual([
      "ok",
      "critical",
      "unknown",
    ]);
    await userEvent.click(screen.getByRole("button", { name: "Show Claude in sidebar" }));
    await vi.waitFor(() => expect(bars(screen.container)).toHaveLength(4));

    for (const name of ["Codex", "Claude", "Cursor", "OpenCode"]) {
      await userEvent.click(screen.getByRole("button", { name: `Show ${name} in sidebar` }));
    }
    await vi.waitFor(() => expect(bars(screen.container)).toHaveLength(0));
    expect(screen.container.querySelector("[aria-label^='Usage limits']")).toBeNull();
  }
});

it("opens the Usage panel on click and on Enter", async () => {
  setup();
  await using screen = await render(<Fixture />);
  const chart = screen.getByRole("button", { name: /^Usage limits:/ });
  await userEvent.click(chart);
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "usage" });

  useToolSidebarStore.getState().dispatch({ type: "close" });
  chart.element().focus();
  await userEvent.keyboard("{Enter}");
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "usage" });
});

it("shows live turn windows alongside the probe failure warning note", async () => {
  setup();
  using _timers = fakeTimers();
  vi.setSystemTime(now);
  const livePresentations: LimitPresentations = new Map([
    [
      EnvironmentId.make("fixture"),
      {
        entry: { target: { label: "Fixture" } },
        serverConfig: {
          providers: [
            provider("claudeAgent", "Claude", {
              checkedAt,
              windows: [{ id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 20 }],
              unavailable: {
                reason: "probeFailed",
                message: "Claude returned no limit values.",
              },
            }),
          ],
        },
      },
    ],
  ]);
  await using screen = await render(
    <RegistryProvider
      initialValues={[[environmentPresentations.presentationsWithProvidersAtom, livePresentations]]}
    >
      <TooltipProvider>
        <SidebarUsageLimits />
      </TooltipProvider>
    </RegistryProvider>,
  );

  const chart = screen.getByRole("button", {
    name: "Usage limits: Claude Weekly 20% used. Open Usage",
  });
  await expect.element(chart).toBeVisible();
  expect(bars(screen.container).map((bar) => bar.dataset.limitBar)).toEqual(["ok"]);
  await userEvent.hover(chart);
  vi.advanceTimersByTime(1_000);
  await expect.element(page.getByText("20% used")).toBeVisible();
  await expect.element(page.getByText(/Claude returned no limit values\./)).toBeVisible();
});
