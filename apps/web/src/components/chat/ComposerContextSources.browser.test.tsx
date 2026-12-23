import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { deriveLatestContextWindowSnapshot } from "@weave/client-runtime/state/context-window";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import {
  EnvironmentId,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type DefaultContextPreview,
  type ProviderTurnContextBreakdown,
  type ScopedThreadRef,
} from "@weave/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@weave/contracts/settings";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

type TestShell = Pick<EnvironmentThreadShell, "activeProviderThreadId" | "latestRun"> & {
  readonly runtime?: { readonly activeRunId: RunId | null } | null;
};

const state = vi.hoisted(() => ({
  canRead: true,
  preview: null as DefaultContextPreview | null,
  fetchCount: 0,
  testId: 0,
  shellAtom: null as Atom.Writable<TestShell | null, TestShell | null> | null,
}));

vi.mock(import("./ComposerChatReplay"), () => ({ ComposerChatReplay: () => <></> }));
vi.mock(import("./ComposerCompaction"), () => ({ ComposerCompaction: () => <></> }));
vi.mock(import("./ThreadDetailsUsage"), () => ({ ThreadCostDetails: () => <></> }));
// The thread's tools read provider settings this test leaves out; the thread here has none.
vi.mock(
  import("./ComposerToolsControl"),
  () =>
    ({
      CONTEXT_TOOLS_TAB: "Tools",
      ThreadToolsPanel: () => <></>,
      useThreadToolsSource: () => null,
    }) as never,
);
// The real connection runtime opens every saved environment; this one offers no services.
vi.mock(import("../../connection/runtime"), async () => {
  const [Layer, { Atom }] = await Promise.all([
    import("effect/Layer"),
    import("effect/reactivity"),
  ]);
  return { connectionAtomRuntime: Atom.runtime(Layer.empty) as never };
});
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => state.canRead,
}));
vi.mock(import("../../state/threads"), async (importOriginal) => ({
  ...(await importOriginal()),
  environmentThreadShells: {
    quietThreadShellAtom: () => state.shellAtom!,
    threadShellAtom: () => state.shellAtom!,
    environmentThreadsAtom: () => Atom.make([]),
  } as never,
}));
vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useQuietThreadShell: () => useAtomValue(state.shellAtom!) as never,
}));
vi.mock(import("@weave/client-runtime/state/runtime"), async (importOriginal) => ({
  ...(await importOriginal()),
  createEnvironmentRpcQueryAtomFamily: ((
    _runtime: unknown,
    options: {
      readonly refreshTrigger?: (target: unknown) => Atom.Atom<unknown> | undefined;
    },
  ) => {
    const family = Atom.family((key: string) => {
      const target = JSON.parse(key) as unknown;
      const trigger = options.refreshTrigger?.(target);
      return Atom.make((get) => {
        if (trigger !== undefined) get(trigger);
        state.fetchCount += 1;
        return state.preview === null ? AsyncResult.initial() : AsyncResult.success(state.preview);
      });
    });
    return (target: unknown) => family(JSON.stringify(target));
  }) as never,
}));

import { act, render } from "../../../test/render";
import { QuickLookStack } from "../../../test/quickLookOutlet";
import { ComposerContextRing } from "./ComposerContextRing";
import { ComposerContextSources } from "./ComposerContextSources";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};

const activeProviderThreadId = ProviderThreadId.make("provider-thread-1");
const retiredProviderThreadId = ProviderThreadId.make("provider-thread-old");

function makeRun(
  id: string,
  status: "queued" | "running" | "completed",
  completedAt: string | null,
): NonNullable<TestShell["latestRun"]> {
  return {
    runId: RunId.make(id),
    status,
    requestedAt: null,
    startedAt: null,
    completedAt,
    assistantMessageId: null,
  };
}

function makePreview(overrides: Partial<DefaultContextPreview> = {}): DefaultContextPreview {
  return {
    threadId: threadRef.threadId,
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    driver: "claudeAgent",
    model: "opus",
    cwd: "/home/dev/repo",
    support: "exact",
    filesSupported: true,
    notes: [],
    items: [
      {
        id: "weave:1",
        category: "weave",
        label: "Runtime instructions",
        source: "Weave",
        delivery: "every-turn",
        bytes: 28_000,
        estimatedTokens: 7_000,
        counted: true,
        readable: true,
      },
    ],
    notVisible: [],
    lastTurn: null,
    startingContext: {
      providerThreadId: activeProviderThreadId,
      promptTokens: 29_000,
    },
    turnContext: {
      providerThreadId: activeProviderThreadId,
      turns: [
        {
          ordinal: 1,
          usedTokens: 76_140,
          inputTokens: 76_140,
          cachedInputTokens: null,
        },
        {
          ordinal: 2,
          usedTokens: 100_240,
          inputTokens: 100_240,
          cachedInputTokens: 96_120,
        },
        {
          ordinal: 3,
          usedTokens: 42_000,
          inputTokens: 42_000,
          cachedInputTokens: 10_500,
        },
      ],
    },
    estimateMethod: "bytes / 4",
    ...overrides,
  };
}

function setup(
  preview: DefaultContextPreview,
  shell: TestShell | null = {
    activeProviderThreadId,
    latestRun: makeRun("run-1", "completed", "2026-12-03T00:01:00.000Z"),
  },
) {
  state.testId += 1;
  const scopedRef: ScopedThreadRef = {
    environmentId: threadRef.environmentId,
    threadId: ThreadId.make(`thread-${state.testId}`),
  };
  state.canRead = true;
  state.preview = { ...preview, threadId: scopedRef.threadId };
  state.fetchCount = 0;
  state.shellAtom = Atom.make<TestShell | null>(shell);
  const registry = AtomRegistry.make();
  return {
    registry,
    scopedRef,
    wrap: (usedTokens: number, narrow = false, section: "sources" | "history" = "sources") => {
      const content = (
        <ComposerContextSources threadRef={scopedRef} usedTokens={usedTokens} section={section} />
      );
      return (
        <RegistryContext.Provider value={registry}>
          {narrow ? <div className="w-80">{content}</div> : content}
        </RegistryContext.Provider>
      );
    },
  };
}

it("loads Overview on demand and distinguishes measured sources from estimates", async () => {
  const { registry, scopedRef } = setup(makePreview());
  const usage = deriveLatestContextWindowSnapshot([], {
    usedTokens: 42_000,
    maxTokens: 200_000,
    updatedAt: "2026-12-03T00:02:00.000Z",
  });
  const container = document.createElement("div");
  container.className = "fixed bottom-8 right-8";
  const ring = (measured?: ProviderTurnContextBreakdown) => (
    <RegistryContext.Provider value={registry}>
      <QuickLookStack threadRef={scopedRef}>
        <ComposerContextRing
          threadRef={scopedRef}
          usage={usage}
          {...(measured === undefined ? {} : { measured })}
          cost={null}
          providerInstanceId={null}
          settings={DEFAULT_UNIFIED_SETTINGS}
          compactDisabledReason={null}
          onCompact={() => {}}
        />
      </QuickLookStack>
    </RegistryContext.Provider>
  );
  await using screen = await render(ring(), { container });

  expect(state.fetchCount).toBe(0);
  await userEvent.click(screen.getByRole("button", { name: /^Context:/ }));
  const overview = page.getByRole("tabpanel", { name: "Overview" });
  await expect.element(overview.getByText("Trigger unreported")).toBeVisible();
  await expect.element(overview.getByText("-58,240")).toBeVisible();
  await expect.element(overview.getByText("Turn 2 to 3, in tokens")).toBeVisible();
  await expect.element(overview.getByText("Estimated", { exact: true })).toBeVisible();
  expect(state.fetchCount).toBe(1);

  await screen.rerender(
    ring({
      measuredAt: "2026-12-03T00:02:00.000Z",
      totalTokens: 42_000,
      windowTokens: 200_000,
      autoCompactThreshold: 167_000,
      categories: {
        systemPrompt: 2_000,
        tools: 3_000,
        mcp: 15_000,
        instructions: 8_000,
        skills: 1_000,
        agents: 0,
        conversation: 13_000,
        other: 0,
      },
      deferredTokens: 0,
      mcpServers: [],
    }),
  );
  await expect.element(overview.getByText("About 167,000 tokens")).toBeVisible();
  await expect.element(overview.getByText("Measured by Claude")).toBeVisible();
  await expect.element(overview.getByText("MCP", { exact: true })).toBeVisible();
  await expect.element(overview.getByText("Conversation", { exact: true })).toBeVisible();
  await expect.element(overview.getByText("Instructions", { exact: true })).not.toBeInTheDocument();

  await userEvent.click(page.getByRole("tab", { name: "History" }));
  await expect.element(page.getByRole("button", { name: "Turn 3" })).toBeVisible();
});

it("shows the plain Started at total when matched, stays visible on non-reconciling estimates, and toggles details via keyboard", async () => {
  const { wrap } = setup(makePreview());
  await using screen = await render(wrap(100_240));
  const startedButton = screen.getByRole("button", { name: /Started at/ });
  expect(startedButton.element().textContent).toBe("Started at29k");
  expect(startedButton.element().textContent).not.toContain("~29k");

  // Keyboard activation reveals the exact comma-separated explanation without hover.
  await act(async () => {
    (startedButton.element() as HTMLElement).focus();
  });
  await userEvent.keyboard("{Enter}");
  expect(startedButton.element().getAttribute("aria-expanded")).toBe("true");
  await expect
    .element(screen.getByText(/Started at 29,000 tokens: the first model request's prompt total/))
    .toBeVisible();
  await userEvent.keyboard("{Enter}");
  expect(startedButton.element().getAttribute("aria-expanded")).toBe("false");

  // Keeps Started at visible when compaction drops current usage below startingPromptTokens
  // or when byte estimates exceed the provider's count.
  await act(async () => {
    await screen.rerender(wrap(5_000));
  });
  await expect.element(screen.getByRole("button", { name: /Started at/ })).toBeVisible();
  await expect.element(screen.getByText(/exceed the provider's count/)).toBeVisible();

  await act(async () => {
    await screen.rerender(wrap(15_000));
  });
  await expect.element(screen.getByRole("button", { name: /Started at/ })).toBeVisible();

  // Omitted when startingContext is null or belongs to a retired provider thread.
  const withoutStarting = setup(makePreview({ startingContext: null }));
  await act(async () => {
    await screen.rerender(withoutStarting.wrap(100_240));
  });
  await expect.element(screen.getByText("Started at")).not.toBeInTheDocument();

  const mismatched = setup(
    makePreview({
      startingContext: { providerThreadId: retiredProviderThreadId, promptTokens: 29_000 },
    }),
  );
  await act(async () => {
    await screen.rerender(mismatched.wrap(100_240));
  });
  await expect.element(screen.getByText("Started at")).not.toBeInTheDocument();
});

it("selects reported turns with keyboard and pointer and shows exact usage", async () => {
  const { wrap } = setup(makePreview());
  await using screen = await render(wrap(100_240, true, "history"));
  const latest = screen.getByRole("button", { name: "Turn 3" });
  const earlier = screen.getByRole("button", { name: "Turn 2" });
  await expect.element(latest).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(earlier);
  await expect.element(earlier).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText("100,240 tokens", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Change vs. turn 1")).toBeVisible();
  await expect.element(screen.getByText("+24,100")).toBeVisible();
  await expect.element(screen.getByText("96%")).toBeVisible();
  await expect.element(screen.getByText("96,120 of 100,240 tokens")).toBeVisible();

  const older = screen.getByRole("button", { name: "Older turn" });
  (older.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(screen.getByRole("button", { name: "Turn 1" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(older).toHaveFocus();
  await expect.element(older).toHaveAttribute("aria-disabled", "true");
  const region = screen.getByRole("region", { name: "Context by turn" });
  (region.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(earlier).toHaveAttribute("aria-pressed", "true");
});

it("refreshes settled turns while the popup stays open without refetching mid-turn", async () => {
  const turn1Preview = makePreview({
    turnContext: {
      providerThreadId: activeProviderThreadId,
      turns: [{ ordinal: 1, usedTokens: 76_140, inputTokens: 76_140, cachedInputTokens: 20_000 }],
    },
  });
  const { registry, wrap } = setup(turn1Preview);
  await using screen = await render(wrap(76_140, false, "history"));
  const list = () => screen.getByRole("list", { name: "Context by turn" }).element();
  expect(list().querySelectorAll("li")).toHaveLength(1);
  expect(state.fetchCount).toBe(1);

  // Mid-turn running state does not trigger a refetch.
  await act(async () => {
    registry.set(state.shellAtom!, {
      activeProviderThreadId,
      latestRun: makeRun("run-2", "running", null),
    });
  });
  expect(state.fetchCount).toBe(1);

  // Settling turn 2 triggers one refresh and displays the new settled turn while staying open.
  state.preview = makePreview({
    turnContext: {
      providerThreadId: activeProviderThreadId,
      turns: [
        { ordinal: 1, usedTokens: 76_140, inputTokens: 76_140, cachedInputTokens: 20_000 },
        { ordinal: 2, usedTokens: 100_240, inputTokens: 100_240, cachedInputTokens: 96_120 },
      ],
    },
  });
  await act(async () => {
    registry.set(state.shellAtom!, {
      activeProviderThreadId,
      latestRun: makeRun("run-2", "completed", "2026-12-03T00:02:00.000Z"),
    });
  });
  await vi.waitFor(() => expect(list().querySelectorAll("li")).toHaveLength(2));
  expect(state.fetchCount).toBe(2);
  expect(list().querySelectorAll("li")[0]?.textContent).toBe("#2100k");
  await expect
    .element(screen.getByRole("button", { name: "Turn 1" }))
    .toHaveAttribute("aria-pressed", "true");

  // Turn 3 runs with turn 4 already queued behind it: shell.latestRun presents queued turn 4,
  // while runtime.activeRunId tracks active turn 3. Settling turn 3 must still refresh while open.
  await act(async () => {
    registry.set(state.shellAtom!, {
      activeProviderThreadId,
      latestRun: makeRun("run-4", "queued", null),
      runtime: { activeRunId: RunId.make("run-3") },
    });
  });
  expect(state.fetchCount).toBe(2);

  state.preview = makePreview({
    turnContext: {
      providerThreadId: activeProviderThreadId,
      turns: [
        { ordinal: 1, usedTokens: 76_140, inputTokens: 76_140, cachedInputTokens: 20_000 },
        { ordinal: 2, usedTokens: 100_240, inputTokens: 100_240, cachedInputTokens: 96_120 },
        { ordinal: 3, usedTokens: 112_240, inputTokens: 112_240, cachedInputTokens: 105_000 },
      ],
    },
  });
  await act(async () => {
    registry.set(state.shellAtom!, {
      activeProviderThreadId,
      latestRun: makeRun("run-4", "running", null),
      runtime: { activeRunId: RunId.make("run-4") },
    });
  });
  await vi.waitFor(() => expect(list().querySelectorAll("li")).toHaveLength(3));
  expect(state.fetchCount).toBe(3);
  expect(list().querySelectorAll("li")[0]?.textContent).toBe("#3112k");
});

it("windows a 250-turn list and updates mounted rows on scroll", async () => {
  const turns = Array.from({ length: 250 }, (_, index) => ({
    ordinal: index + 1,
    usedTokens: 20_000 + index * 1_000,
    inputTokens: 20_000 + index * 1_000,
    cachedInputTokens: 18_000 + index * 900,
  }));
  const { wrap } = setup(
    makePreview({
      startingContext: { providerThreadId: activeProviderThreadId, promptTokens: 19_000 },
      turnContext: { providerThreadId: activeProviderThreadId, turns },
    }),
  );
  await using screen = await render(wrap(269_000, true, "history"));
  const list = screen.getByRole("list", { name: "Context by turn" }).element();
  const scroller = screen.container.querySelector<HTMLElement>("[data-turn-context-scroll]")!;

  const initialRows = [...list.querySelectorAll("li")];
  expect(initialRows.length).toBeLessThanOrEqual(20);
  expect(initialRows[0]?.textContent).toContain("#250");
  expect(list.textContent).not.toContain("#1");
  expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);

  scroller.scrollLeft = 120 * 72;
  await vi.waitFor(() => {
    expect(list.textContent).not.toContain("#250");
    expect(list.textContent).toContain("#130");
  });

  const scrolledRows = [...list.querySelectorAll("li")];
  expect(scrolledRows.length).toBeLessThanOrEqual(20);
});

it("omits the per-turn list when turnContext is absent or belongs to another provider thread", async () => {
  const { turnContext: _omitted, ...legacyPreview } = makePreview();
  const legacy = setup(legacyPreview);
  await using screen = await render(legacy.wrap(100_240, false, "history"));
  await expect
    .element(screen.getByRole("list", { name: "Context by turn" }))
    .not.toBeInTheDocument();

  const mismatched = setup(
    makePreview({
      turnContext: {
        providerThreadId: retiredProviderThreadId,
        turns: [{ ordinal: 1, usedTokens: 50_000, inputTokens: 50_000, cachedInputTokens: 40_000 }],
      },
    }),
  );
  await act(async () => {
    await screen.rerender(mismatched.wrap(100_240, false, "history"));
  });
  await expect
    .element(screen.getByRole("list", { name: "Context by turn" }))
    .not.toBeInTheDocument();
});
