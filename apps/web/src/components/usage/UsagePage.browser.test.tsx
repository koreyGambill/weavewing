import {
  USAGE_CONTRACT_VERSION,
  type EnvironmentId,
  type UsageBucket,
  type UsageDay,
  type UsageSummary,
} from "@weave/contracts";
import { mergeUsage } from "@weave/shared/usageMerge";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import * as usageState from "../../state/usage";
import { UsageTool } from "./UsagePage";

vi.mock(import("../../state/usage"), { spy: true });

const ENVIRONMENT_ID = "env-usage" as EnvironmentId;

function bucket(overrides: Partial<UsageBucket> = {}): UsageBucket {
  return {
    day: "2026-12-10" as UsageDay,
    provider: "claude",
    model: "claude-fable-5",
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 1000,
      cacheCreationTokens: 10,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    costUsd: 10,
    cacheSavingsUsd: 2,
    costSource: "modelPriced",
    records: 5,
    unpricedRecords: 0,
    sessions: 1,
    ...overrides,
  };
}

function usageView(buckets: readonly UsageBucket[]): usageState.UsageView {
  const summary: UsageSummary = {
    contractVersion: USAGE_CONTRACT_VERSION,
    readAt: "2026-12-11T00:00:00.000Z",
    timeZone: "UTC",
    sinceDay: "2026-11-12" as UsageDay,
    untilDay: "2026-12-11" as UsageDay,
    buckets,
    sources: [...new Set(buckets.map((entry) => entry.provider))].map((provider) => ({
      fingerprint: {
        hostId: "host",
        provider,
        resolvedHomePath: `/home/${provider}`,
        volumeId: "volume",
      },
      status: "ok" as const,
      scannedFiles: 1,
      skippedFiles: 0,
      malformedRecords: 0,
      distinctSessions: 1,
      message: null,
    })),
    pricing: { status: "fresh", source: "litellm", fetchedAt: null, knownModels: 10 },
    scanDurationMs: 1,
  };
  const environment = {
    environmentId: ENVIRONMENT_ID,
    label: "Local",
    isPending: false,
    canReadDiagnostics: true,
    isConnected: true,
    error: null,
    summary,
  };
  const merged = mergeUsage(
    [{ environmentId: ENVIRONMENT_ID, label: "Local", summary }],
    USAGE_CONTRACT_VERSION,
  );
  return {
    merged,
    environments: [environment],
    selectedEnvironments: [environment],
    isPending: false,
    shown: {
      window: { sinceDay: summary.sinceDay, untilDay: summary.untilDay, timeZone: "UTC" },
      merged,
    },
    isPartial: false,
    refresh: async () => {},
  };
}

const PREFERENCES_KEY = "weave:usage-page-preferences:v1";

/** Opens the Usage tool on its Cost view over `buckets` until disposed. */
function showCostWith(buckets: readonly UsageBucket[]) {
  localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ metric: "cost", windowDays: 30 }));
  const usage = vi.mocked(usageState.useUsage).mockReturnValue(usageView(buckets));
  return {
    [Symbol.dispose]() {
      usage.mockRestore();
      localStorage.removeItem(PREFERENCES_KEY);
    },
  };
}

function renderDocked() {
  return render(
    <AppAtomRegistryProvider>
      <div style={{ width: 360, height: 900, display: "flex" }}>
        <UsageTool />
      </div>
    </AppAtomRegistryProvider>,
  );
}

it("keeps the header pickers' labels whole at a docked panel's width", async () => {
  await page.viewport(1440, 900);
  await using screen = await renderDocked();
  for (const label of ["All environments", "All providers"]) {
    const text = screen.getByText(label, { exact: true });
    await expect.element(text).toBeVisible();
    // Not cut to an ellipsis: the label's full text fits in its box.
    expect(text.element().scrollWidth, label).toBeLessThanOrEqual(text.element().clientWidth);
  }
});

it("stacks the cost chart under the figures at a docked panel's width", async () => {
  using _usage = showCostWith([bucket()]);
  await page.viewport(1440, 900);
  await using screen = await renderDocked();
  const heading = screen.getByRole("heading", { name: "Daily cost" });
  await expect.element(heading).toBeVisible();
  const headingBox = heading.element().getBoundingClientRect();
  const figure = screen.getByText("$10.00", { exact: true }).first().element();
  // The chart column spans the panel below the figures rather than squeezing beside them.
  expect(headingBox.top).toBeGreaterThan(figure.getBoundingClientRect().bottom);
  expect(heading.element().scrollWidth).toBeLessThanOrEqual(heading.element().clientWidth);
});

const UNPRICED = {
  costUsd: 0,
  cacheSavingsUsd: 0,
  costSource: "unpriced",
  unpricedRecords: 5,
} as const;

it("says usage is unpriced instead of showing zero dollars when nothing has a price", async () => {
  using _usage = showCostWith([bucket({ ...UNPRICED, provider: "codex", model: "gpt-x" })]);
  await page.viewport(1440, 900);
  await using screen = await renderDocked();
  await expect.element(screen.getByText(/no list price for these models/)).toBeVisible();
  expect(screen.getByText("$0.00", { exact: true }).elements()).toHaveLength(0);
  expect(screen.getByText(/of cost/).elements()).toHaveLength(0);
  expect(screen.getByText("Unpriced", { exact: true }).elements().length).toBeGreaterThan(1);
});

it("shows the priced total and says plainly that the rest is unpriced", async () => {
  using _usage = showCostWith([
    bucket(),
    bucket({ ...UNPRICED, provider: "codex", model: "gpt-x" }),
  ]);
  await page.viewport(1440, 900);
  await using screen = await renderDocked();
  await expect
    .element(screen.getByText(/leaves out \S+ of records, which have no list price/))
    .toBeVisible();
  await expect.element(screen.getByText("$10.00", { exact: true }).first()).toBeVisible();
});

it("leaves its letters to other tiles, and takes them while it is the one in use", async () => {
  using _usage = showCostWith([bucket()]);
  await page.viewport(1440, 900);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <button type="button">Another tile</button>
      <div data-tile-content="view:usage" tabIndex={-1} style={{ height: 800, display: "flex" }}>
        <UsageTool />
      </div>
    </AppAtomRegistryProvider>,
  );
  const cost = screen.getByRole("heading", { name: "Daily cost" });
  await expect.element(cost).toBeVisible();
  const other = screen.getByRole("button", { name: "Another tile" }).element();
  const heard: string[] = [];
  other.addEventListener("keydown", (event) => heard.push((event as KeyboardEvent).key));
  (other as HTMLElement).focus();
  await userEvent.keyboard("l");
  expect(heard).toEqual(["l"]);
  await expect.element(cost).toBeVisible();

  screen.container.querySelector<HTMLElement>("[data-tile-content]")!.focus();
  await userEvent.keyboard("l");
  await expect.element(cost).not.toBeInTheDocument();
});
