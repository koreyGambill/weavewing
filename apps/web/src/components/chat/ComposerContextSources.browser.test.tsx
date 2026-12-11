import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import {
  EnvironmentId,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type DefaultContextPreview,
  type ScopedThreadRef,
} from "@weave/contracts";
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

vi.mock(import("../../connection/runtime"), () => ({
  connectionAtomRuntime: {} as never,
}));
vi.mock(import("../../state/session"), () => ({
  useEnvironmentScope: () => state.canRead,
}));
vi.mock(import("../../state/threads"), () => ({
  environmentThreadShells: {
    quietThreadShellAtom: () => state.shellAtom!,
    threadShellAtom: () => state.shellAtom!,
    environmentThreadsAtom: () => Atom.make([]),
  } as never,
}));
vi.mock(import("../../state/entities"), () => ({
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
    wrap: (usedTokens: number, narrow = false, measured = false) => {
      const content = (
        <ComposerContextSources threadRef={scopedRef} usedTokens={usedTokens} measured={measured} />
      );
      return (
        <RegistryContext.Provider value={registry}>
          {narrow ? <div className="w-80">{content}</div> : content}
        </RegistryContext.Provider>
      );
    },
  };
}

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

it("renders per-turn rows newest first, supports keyboard/click exact detail selection, and exposes a focusable scroll region", async () => {
  const { wrap } = setup(makePreview());
  await using screen = await render(wrap(100_240));

  const region = screen.getByRole("region", { name: "Context by turn" }).element() as HTMLElement;
  expect(region.tabIndex).toBe(0);
  await act(async () => {
    region.focus();
  });
  expect(document.activeElement).toBe(region);

  const list = screen.getByRole("list", { name: "Context by turn" }).element();
  const rowButtons = [...list.querySelectorAll("li > button")] as HTMLElement[];
  expect(rowButtons).toHaveLength(3);
  expect(rowButtons[0]?.textContent).toBe("#342k-58k25%");
  expect(rowButtons[0]?.getAttribute("aria-label")).toBe(
    "Turn 3: 42,000 context (-58,240), 10,500 of 42,000 input cached (25%)",
  );
  expect(rowButtons[1]?.textContent).toBe("#2100k+24k96%");
  expect(rowButtons[2]?.textContent).toBe("#176k+47k-");

  // Keyboard activation reveals the exact summary inline without hover, and toggles off again.
  await act(async () => {
    rowButtons[1]!.focus();
  });
  await userEvent.keyboard("{Enter}");
  expect(rowButtons[1]?.getAttribute("aria-pressed")).toBe("true");
  expect(screen.container.querySelector("[data-turn-context-detail]")?.textContent).toBe(
    "Turn 2: 100,240 context (+24,100), 96,120 of 100,240 input cached (96%)",
  );

  await userEvent.keyboard(" ");
  expect(rowButtons[1]?.getAttribute("aria-pressed")).toBe("false");
  expect(screen.container.querySelector("[data-turn-context-detail]")).toBeNull();

  // Hovering still opens the portal tooltip.
  await userEvent.hover(rowButtons[1]!);
  await expect
    .element(
      page.getByText("Turn 2: 100,240 context (+24,100), 96,120 of 100,240 input cached (96%)"),
    )
    .toBeVisible();
});

it("refreshes settled turns while the popup stays open without refetching mid-turn", async () => {
  const turn1Preview = makePreview({
    turnContext: {
      providerThreadId: activeProviderThreadId,
      turns: [{ ordinal: 1, usedTokens: 76_140, inputTokens: 76_140, cachedInputTokens: 20_000 }],
    },
  });
  const { registry, wrap } = setup(turn1Preview);
  await using screen = await render(wrap(76_140));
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
  expect(list().querySelectorAll("li")[0]?.textContent).toBe("#2100k+24k96%");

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
  expect(list().querySelectorAll("li")[0]?.textContent).toBe("#3112k+12k94%");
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
  await using screen = await render(wrap(269_000, true));
  const list = screen.getByRole("list", { name: "Context by turn" }).element();
  const scroller = screen.container.querySelector<HTMLElement>("[data-turn-context-scroll]")!;

  const initialRows = [...list.querySelectorAll("li")];
  expect(initialRows.length).toBeLessThanOrEqual(20);
  expect(initialRows[0]?.textContent).toContain("#250");
  expect(list.textContent).not.toContain("#1");
  expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth);

  scroller.scrollTop = 2_400;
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
  await using screen = await render(legacy.wrap(100_240));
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
    await screen.rerender(mismatched.wrap(100_240));
  });
  await expect
    .element(screen.getByRole("list", { name: "Context by turn" }))
    .not.toBeInTheDocument();
});

it("leaves the estimate out when Claude measured the context, keeping Started at and the turns", async () => {
  const { wrap } = setup(makePreview());
  await using screen = await render(wrap(100_240));
  await expect.element(screen.getByText("What's using it, estimated")).toBeVisible();

  await screen.rerender(wrap(100_240, false, true));
  expect(screen.container.textContent).not.toContain("estimated");
  await expect.element(screen.getByRole("button", { name: /Started at/ })).toBeVisible();
  await expect.element(screen.getByRole("region", { name: "Context by turn" })).toBeVisible();
});
