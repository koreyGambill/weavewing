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
  return [...container.querySelectorAll<HTMLElement>("[data-limit-meter]")];
}

it("draws one ring per account filled to its tightest limit in its step colour, unknown dashed", async () => {
  setup();
  using _timers = fakeTimers();
  vi.setSystemTime(now);
  await using screen = await render(<Fixture />);

  const chart = screen.getByRole("button", {
    name: "Usage limits: Cursor Weekly 95% used, 1 unavailable. Open Usage",
  });
  await expect.element(chart).toBeVisible();
  const [codex, claude, cursor, unknown] = rings(screen.container);
  // The default steps: green below 50%, Yellow from 50%, Orange from 75%, Red from 90%.
  expect(rings(screen.container).map((ring) => ring.dataset.limitStep)).toEqual([
    "base",
    "Orange",
    "Red",
    "unknown",
  ]);
  expect(codex!.classList).toContain("text-success");
  const success = getComputedStyle(codex!).color;
  for (const [ring, color, used] of [
    [codex, success, 40],
    [claude, "rgb(183, 92, 23)", 85],
    [cursor, "rgb(233, 23, 12)", 95],
  ] as const) {
    expect(ring!.dataset.limitMeter).toBe("rings");
    expect(ring!.getBoundingClientRect().width).toBe(14);
    const arc = ring!.querySelector("[data-limit-arc]")!;
    // The arc itself paints in the step colour, whatever the trigger Button does to its icons.
    expect(getComputedStyle(arc).stroke).toBe(color);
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
  expect(getComputedStyle(unknown!.querySelector("circle")!).strokeDasharray).not.toBe("none");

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
    expect(rings(screen.container).map((ring) => ring.dataset.limitStep)).toEqual([
      "base",
      "Red",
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
      expect(rings(screen.container).map((ring) => ring.dataset.limitStep)).toEqual([
        "Red",
        "base",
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
    expect(rings(screen.container).map((ring) => ring.dataset.limitStep)).toEqual(["Red", "base"]);
    // The keyboard drag handle moves an account too.
    screen.getByRole("button", { name: "Drag Codex" }).element().focus();
    await userEvent.keyboard(" ");
    await userEvent.keyboard("{ArrowUp}");
    await userEvent.keyboard(" ");
    await vi.waitFor(() =>
      expect(rings(screen.container).map((ring) => ring.dataset.limitStep)).toEqual([
        "base",
        "Red",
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

it("draws every meter in the style picked in the Usage tool and recolours on edited steps", async () => {
  setup();
  await using screen = await render(<Fixture />);
  const styles = () => rings(screen.container).map((meter) => meter.dataset.limitMeter);
  const [codex, claude, cursor] = [0, 1, 2];

  await userEvent.click(screen.getByRole("combobox", { name: "Meter style" }));
  await userEvent.click(page.getByRole("option", { name: "Numbers" }));
  await vi.waitFor(() => expect(styles()).toEqual(["numbers", "numbers", "numbers", "numbers"]));
  expect(rings(screen.container).map((meter) => meter.textContent)).toEqual([
    "40%",
    "85%",
    "95%",
    "–",
  ]);

  await userEvent.click(screen.getByRole("combobox", { name: "Meter style" }));
  await userEvent.click(page.getByRole("option", { name: "Bars" }));
  await vi.waitFor(() => expect(styles()).toEqual(["bars", "bars", "bars", "bars"]));
  const fill = rings(screen.container)[claude]!.querySelector<HTMLElement>("[data-limit-fill]")!;
  expect(fill.offsetHeight / fill.parentElement!.clientHeight).toBeCloseTo(0.85, 1);

  await userEvent.click(screen.getByRole("combobox", { name: "Meter style" }));
  await userEvent.click(page.getByRole("option", { name: "Cubes" }));
  await vi.waitFor(() => expect(styles()).toEqual(["cubes", "cubes", "cubes", "cubes"]));
  expect(
    [codex, claude, cursor].map(
      (at) => rings(screen.container)[at]!.querySelectorAll("[data-limit-cube='filled']").length,
    ),
  ).toEqual([2, 3, 4]);

  await userEvent.click(screen.getByRole("combobox", { name: "Meter style" }));
  await userEvent.click(page.getByRole("option", { name: "Circles" }));
  await vi.waitFor(() => expect(styles()).toEqual(["rings", "rings", "rings", "rings"]));

  // Without the 90% step, 95% falls back to the 75% step's colour.
  await userEvent.click(screen.getByRole("button", { name: "Remove step 3" }));
  await vi.waitFor(() =>
    expect(rings(screen.container).map((meter) => meter.dataset.limitStep)).toEqual([
      "base",
      "Orange",
      "Orange",
      "unknown",
    ]),
  );
  await userEvent.click(screen.getByRole("combobox", { name: "Step 2 colour" }));
  await userEvent.click(page.getByRole("option", { name: "Teal" }));
  await vi.waitFor(() => expect(rings(screen.container)[cursor]!.dataset.limitStep).toBe("Teal"));
  expect(JSON.parse(localStorage.getItem(SIDEBAR_USAGE_PINS_KEY)!)).toMatchObject({
    style: "rings",
    steps: [
      { usedPercent: 50, color: "Yellow" },
      { usedPercent: 75, color: "Teal" },
    ],
  });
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
  expect(rings(screen.container).map((ring) => ring.dataset.limitStep)).toEqual(["base"]);
  await userEvent.hover(chart);
  vi.advanceTimersByTime(1_000);
  await expect.element(page.getByText("20% used")).toBeVisible();
  await expect.element(page.getByText(/Claude returned no limit values\./)).toBeVisible();
});
