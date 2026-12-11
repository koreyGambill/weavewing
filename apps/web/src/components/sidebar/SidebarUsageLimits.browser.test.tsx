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

function rings(container: HTMLElement) {
  return [...container.querySelectorAll<SVGSVGElement>("[data-limit-ring]")];
}

it("draws one ring per account filled to its tightest limit, unknown readings dashed", async () => {
  setup();
  using _timers = fakeTimers();
  vi.setSystemTime(now);
  await using screen = await render(<Fixture />);

  const chart = screen.getByRole("button", {
    name: "Usage limits: Cursor Weekly 95% used, 1 unavailable. Open Usage",
  });
  await expect.element(chart).toBeVisible();
  const [codex, claude, cursor, unknown] = rings(screen.container);
  expect(rings(screen.container).map((ring) => ring.dataset.limitRing)).toEqual([
    "ok",
    "warning",
    "critical",
    "unknown",
  ]);
  for (const [ring, stroke, used] of [
    [codex, "text-success", 40],
    [claude, "text-warning", 85],
    [cursor, "text-destructive", 95],
  ] as const) {
    expect(ring!.getBoundingClientRect().width).toBe(14);
    const arc = ring!.querySelector("[data-limit-arc]")!;
    expect(arc.classList).toContain(stroke);
    // pathLength 100 turned a quarter back: the arc starts at the top and runs clockwise.
    expect(arc.getAttribute("stroke-dasharray")).toBe(`${used} 100`);
    expect(arc.getAttribute("transform")).toBe("rotate(-90 7 7)");
    expect(Number(arc.getAttribute("stroke-width"))).toBeGreaterThanOrEqual(4);
  }
  // A reading older than an hour is dimmed, not dropped.
  expect(rings(screen.container).map((ring) => ring.dataset.stale === "true")).toEqual([
    false,
    true,
    false,
    false,
  ]);
  // Each ring carries its provider's mark, so the chart reads without a hover.
  for (const ring of rings(screen.container)) {
    const mark = ring.previousElementSibling as HTMLElement | null;
    expect(mark?.querySelector("svg") ?? mark?.textContent).toBeTruthy();
  }
  // An unread account is a dashed outline with no arc.
  expect(unknown!.querySelector("[data-limit-arc]")).toBeNull();
  expect(getComputedStyle(unknown!.firstElementChild!).strokeDasharray).not.toBe("none");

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
    expect(rings(screen.container)).toHaveLength(3);
  }
  {
    await using screen = await render(<Fixture />);
    await expect
      .element(screen.getByRole("button", { name: "Show Claude in sidebar" }))
      .toHaveAttribute("aria-pressed", "false");
    expect(rings(screen.container).map((ring) => ring.dataset.limitRing)).toEqual([
      "ok",
      "critical",
      "unknown",
    ]);
    await userEvent.click(screen.getByRole("button", { name: "Show Claude in sidebar" }));
    await vi.waitFor(() => expect(rings(screen.container)).toHaveLength(4));

    for (const name of ["Codex", "Claude", "Cursor", "OpenCode"]) {
      await userEvent.click(screen.getByRole("button", { name: `Show ${name} in sidebar` }));
    }
    await vi.waitFor(() => expect(rings(screen.container)).toHaveLength(0));
    expect(screen.container.querySelector("[aria-label^='Usage limits']")).toBeNull();
  }
});

it("hides the meters whole when the footer is too narrow for them, and shows them again", async () => {
  setup();
  await using screen = await render(
    <RegistryProvider
      initialValues={[[environmentPresentations.presentationsWithProvidersAtom, presentations]]}
    >
      <TooltipProvider>
        <div data-testid="footer" className="flex w-80">
          <span className="w-16 shrink-0" />
          <SidebarUsageLimits />
        </div>
      </TooltipProvider>
    </RegistryProvider>,
  );
  const chart = screen.getByRole("button", { name: /^Usage limits:/ });
  await expect.element(chart).toBeVisible();
  const button = chart.element();

  const footer = screen.getByTestId("footer").element() as HTMLElement;
  footer.style.width = "8rem";
  // Hidden, not clipped: a squeezed meter must not stay reachable from the keyboard.
  await vi.waitFor(() => expect(getComputedStyle(button).visibility).toBe("hidden"));

  footer.style.width = "20rem";
  await expect.element(screen.getByRole("button", { name: /^Usage limits:/ })).toBeVisible();
});

it("reorders accounts from the Usage panel and the sidebar follows the saved order", async () => {
  setup();
  localStorage.setItem(
    SIDEBAR_USAGE_PINS_KEY,
    JSON.stringify({ pinned: ["fixture:codex", "fixture:cursor"] }),
  );
  {
    await using screen = await render(<Fixture />);
    await expect.element(screen.getByRole("button", { name: "Move Codex up" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Move Cursor up" }));
    await userEvent.click(screen.getByRole("button", { name: "Move Cursor up" }));
    await vi.waitFor(() =>
      expect(rings(screen.container).map((ring) => ring.dataset.limitRing)).toEqual([
        "critical",
        "ok",
      ]),
    );
    const list = screen.getByRole("list", { name: "Sidebar meter order" }).element();
    expect(
      [...list.querySelectorAll<HTMLElement>("[data-usage-account]")].map(
        (row) => row.dataset.usageAccount,
      ),
    ).toEqual(["fixture:cursor", "fixture:codex", "fixture:claudeAgent", "fixture:opencode"]);
    await expect.element(screen.getByRole("button", { name: "Move Cursor up" })).toBeDisabled();
  }
  {
    await using screen = await render(<Fixture />);
    expect(rings(screen.container).map((ring) => ring.dataset.limitRing)).toEqual([
      "critical",
      "ok",
    ]);
    // The keyboard drag handle moves an account too.
    screen.getByRole("button", { name: "Drag Codex" }).element().focus();
    await userEvent.keyboard(" ");
    await userEvent.keyboard("{ArrowUp}");
    await userEvent.keyboard(" ");
    await vi.waitFor(() =>
      expect(rings(screen.container).map((ring) => ring.dataset.limitRing)).toEqual([
        "ok",
        "critical",
      ]),
    );
  }
});

it("hides provider icons beside the meters on request, and the hover still names accounts", async () => {
  setup();
  using _timers = fakeTimers();
  vi.setSystemTime(now);
  {
    await using screen = await render(<Fixture />);
    const icons = screen.getByRole("switch", { name: "Provider icons beside sidebar meters" });
    await expect.element(icons).toBeChecked();
    await userEvent.click(icons);
    await expect.element(icons).not.toBeChecked();
    await vi.waitFor(() =>
      expect(rings(screen.container).map((ring) => ring.previousElementSibling)).toEqual([
        null,
        null,
        null,
        null,
      ]),
    );
  }
  await using screen = await render(
    <RegistryProvider
      initialValues={[[environmentPresentations.presentationsWithProvidersAtom, presentations]]}
    >
      <TooltipProvider>
        <SidebarUsageLimits />
      </TooltipProvider>
    </RegistryProvider>,
  );
  expect(rings(screen.container)).toHaveLength(4);
  for (const ring of rings(screen.container)) expect(ring.previousElementSibling).toBeNull();

  await userEvent.hover(screen.getByRole("button", { name: /^Usage limits:/ }));
  vi.advanceTimersByTime(1_000);
  for (const name of ["Codex", "Claude", "Cursor", "OpenCode"]) {
    await expect.element(page.getByText(name, { exact: true })).toBeVisible();
  }
});

it("toggles the Usage panel on click and on Enter", async () => {
  setup();
  await using screen = await render(<Fixture />);
  const chart = screen.getByRole("button", { name: /^Usage limits:/ });
  await userEvent.click(chart);
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "usage" });
  await expect.element(chart).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(chart);
  expect(useToolSidebarStore.getState().open).toBe(false);
  await expect.element(chart).toHaveAttribute("aria-expanded", "false");

  chart.element().focus();
  await userEvent.keyboard("{Enter}");
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "usage" });
  await userEvent.keyboard("{Enter}");
  expect(useToolSidebarStore.getState().open).toBe(false);

  // Another view open in the panel switches to Usage instead of closing.
  useToolSidebarStore.getState().dispatch({ type: "show", view: "shortcut-reference" });
  await userEvent.click(chart);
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
  expect(rings(screen.container).map((ring) => ring.dataset.limitRing)).toEqual(["ok"]);
  await userEvent.hover(chart);
  vi.advanceTimersByTime(1_000);
  await expect.element(page.getByText("20% used")).toBeVisible();
  await expect.element(page.getByText(/Claude returned no limit values\./)).toBeVisible();
});
