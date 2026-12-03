import {
  EnvironmentId,
  ProviderInstanceId,
  ProviderThreadId,
  ThreadId,
  type DefaultContextPreview,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

const state = vi.hoisted(() => ({
  canRead: true,
  activeProviderThreadId: "provider-thread-1" as string | null,
  preview: null as DefaultContextPreview | null,
}));

vi.mock(import("../../state/session"), () => ({
  useEnvironmentScope: () => state.canRead,
}));
vi.mock(import("../../state/query"), () => ({
  useEnvironmentQuery: (() => ({
    data: state.preview,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../state/entities"), () => ({
  useQuietThreadShell: (() =>
    state.activeProviderThreadId === null
      ? null
      : { activeProviderThreadId: state.activeProviderThreadId }) as never,
}));
vi.mock(import("../../state/threadInsights"), () => ({
  threadDefaultContextGet: (() => ({})) as never,
}));

import { act, render } from "../../../test/render";
import { ComposerContextSources } from "./ComposerContextSources";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};

const activeProviderThreadId = ProviderThreadId.make("provider-thread-1");
const retiredProviderThreadId = ProviderThreadId.make("provider-thread-old");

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
        id: "t3:1",
        category: "t3",
        label: "Runtime instructions",
        source: "T3",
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
          firstInputTokens: 29_000,
        },
        {
          ordinal: 2,
          usedTokens: 100_240,
          inputTokens: 100_240,
          cachedInputTokens: 96_120,
          firstInputTokens: 80_000,
        },
        {
          ordinal: 3,
          usedTokens: 42_000,
          inputTokens: 42_000,
          cachedInputTokens: 10_500,
          firstInputTokens: 42_000,
        },
      ],
    },
    estimateMethod: "bytes / 4",
    ...overrides,
  };
}

function setup(preview: DefaultContextPreview, activeId: string | null = activeProviderThreadId) {
  state.canRead = true;
  state.activeProviderThreadId = activeId;
  state.preview = preview;
}

it("shows the plain Started at total only when startingContext matches the active provider thread", async () => {
  setup(makePreview());
  await using screen = await render(
    <ComposerContextSources threadRef={threadRef} usedTokens={100_240} />,
  );
  const startedLabel = screen.getByText("Started at");
  const startedRow = startedLabel.element().parentElement!;
  expect(startedRow.textContent).toBe("Started at29k");
  expect(startedRow.textContent).not.toContain("~29k");
  await userEvent.hover(startedLabel);
  await expect
    .element(page.getByText(/Started at 29,000 tokens: the first model request's prompt total/))
    .toBeVisible();

  setup(makePreview({ startingContext: null }));
  await act(async () => {
    await screen.rerender(<ComposerContextSources threadRef={threadRef} usedTokens={100_240} />);
  });
  await expect.element(screen.getByText("Started at")).not.toBeInTheDocument();

  setup(
    makePreview({
      startingContext: { providerThreadId: retiredProviderThreadId, promptTokens: 29_000 },
    }),
  );
  await act(async () => {
    await screen.rerender(<ComposerContextSources threadRef={threadRef} usedTokens={100_240} />);
  });
  await expect.element(screen.getByText("Started at")).not.toBeInTheDocument();
});

it("renders per-turn growth, compaction delta, cache rate, and exact tooltips newest first", async () => {
  setup(makePreview());
  await using screen = await render(
    <ComposerContextSources threadRef={threadRef} usedTokens={100_240} />,
  );
  const list = screen.getByRole("list", { name: "Context by turn" }).element();
  const rows = [...list.querySelectorAll("li")];
  expect(rows).toHaveLength(3);
  expect(rows[0]?.textContent).toBe("#342k-58k25%");
  expect(rows[0]?.getAttribute("aria-label")).toBe(
    "Turn 3: 42,000 context (-58,240), 10,500 of 42,000 input cached (25%)",
  );
  expect(rows[1]?.textContent).toBe("#2100k+24k96%");
  expect(rows[1]?.getAttribute("aria-label")).toBe(
    "Turn 2: 100,240 context (+24,100), 96,120 of 100,240 input cached (96%)",
  );
  expect(rows[2]?.textContent).toBe("#176k+47k-");
  expect(rows[2]?.getAttribute("aria-label")).toBe("Turn 1: 76,140 context (+47,140)");

  await userEvent.hover(rows[1]!);
  await expect
    .element(
      page.getByText("Turn 2: 100,240 context (+24,100), 96,120 of 100,240 input cached (96%)"),
    )
    .toBeVisible();
});

it("windows a 250-turn list and updates mounted rows on scroll", async () => {
  const turns = Array.from({ length: 250 }, (_, index) => ({
    ordinal: index + 1,
    usedTokens: 20_000 + index * 1_000,
    inputTokens: 20_000 + index * 1_000,
    cachedInputTokens: 18_000 + index * 900,
    firstInputTokens: index === 0 ? 19_000 : null,
  }));
  setup(
    makePreview({
      startingContext: { providerThreadId: activeProviderThreadId, promptTokens: 19_000 },
      turnContext: { providerThreadId: activeProviderThreadId, turns },
    }),
  );
  await using screen = await render(
    <div className="w-80">
      <ComposerContextSources threadRef={threadRef} usedTokens={269_000} />
    </div>,
  );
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
  setup(legacyPreview);
  await using screen = await render(
    <ComposerContextSources threadRef={threadRef} usedTokens={100_240} />,
  );
  await expect
    .element(screen.getByRole("list", { name: "Context by turn" }))
    .not.toBeInTheDocument();

  setup(
    makePreview({
      turnContext: {
        providerThreadId: retiredProviderThreadId,
        turns: [
          {
            ordinal: 1,
            usedTokens: 50_000,
            inputTokens: 50_000,
            cachedInputTokens: 40_000,
            firstInputTokens: 25_000,
          },
        ],
      },
    }),
  );
  await act(async () => {
    await screen.rerender(<ComposerContextSources threadRef={threadRef} usedTokens={100_240} />);
  });
  await expect
    .element(screen.getByRole("list", { name: "Context by turn" }))
    .not.toBeInTheDocument();
});
