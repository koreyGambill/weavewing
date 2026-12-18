import {
  EnvironmentId,
  ProviderInstanceId,
  ProviderThreadId,
  ThreadId,
  type DefaultContextPreview,
  type ScopedThreadRef,
} from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  projection: null as unknown,
  defaultContext: null as DefaultContextPreview | null,
  defaultContextCalls: 0,
}));

vi.mock("react-native", () => ({
  Keyboard: { dismiss: vi.fn() },
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-svg", () => ({
  default: ({ children }: { children?: ReactNode }) => <svg>{children}</svg>,
  Circle: () => null,
}));
vi.mock("uniwind", () => ({ withUniwind: <T,>(Component: T) => Component }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => [] }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/FitSheet", () => ({
  FitSheet: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ children, title }: { children?: ReactNode; title: string }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: null, error: null, isPending: false, refresh: vi.fn() }),
}));
vi.mock("../../state/server", () => ({ serverEnvironment: { threadCost: vi.fn() } }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => false }));
vi.mock("../../state/threads", () => ({
  environmentThreadDetails: { quietVisibleTurnItemsAtom: () => ({}) },
}));
vi.mock("../../state/use-thread-detail", () => ({
  useQuietThreadStructure: () => ({ projection: harness.projection }),
}));
vi.mock("../../state/thread-insights", () => ({
  useThreadDefaultContext: () => {
    harness.defaultContextCalls += 1;
    return { data: harness.defaultContext, error: null, isPending: false, refresh: vi.fn() };
  },
}));

import { ComposerContextMeter, ContextUsageContent } from "./ComposerContextMeter";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
const providerInstanceId = ProviderInstanceId.make("claudeAgent");
const activeProviderThreadId = ProviderThreadId.make("provider-thread-active");
const retiredProviderThreadId = ProviderThreadId.make("provider-thread-retired");

function makeProjection() {
  // Loaded chat window contains only turn 3, omitting older turns 1 and 2.
  return {
    thread: {
      id: threadRef.threadId,
      activeProviderThreadId,
      forkedFrom: null,
      modelSelection: { instanceId: providerInstanceId, model: "opus" },
    },
    contextTransfers: [],
    contextHandoffs: [],
    runs: [],
    providerThreads: [{ id: activeProviderThreadId, contextUsage: null, updatedAt: null }],
    providerTurns: [
      {
        id: "turn-3",
        providerThreadId: activeProviderThreadId,
        ordinal: 3,
        status: "completed",
        tokenUsage: {
          usedTokens: 100_240,
          maxTokens: 200_000,
          inputTokens: 100_240,
          cachedInputTokens: 96_120,
          updatedAt: "2026-12-03T00:03:00.000Z",
        },
      },
    ],
  };
}

function makePreview(overrides: Partial<DefaultContextPreview> = {}): DefaultContextPreview {
  return {
    threadId: threadRef.threadId,
    providerInstanceId,
    driver: "claudeAgent",
    model: "opus",
    cwd: "/repo",
    support: "exact",
    filesSupported: true,
    notes: [],
    items: [],
    notVisible: [],
    lastTurn: null,
    startingContext: {
      providerThreadId: activeProviderThreadId,
      promptTokens: 29_000,
    },
    turnContext: {
      providerThreadId: activeProviderThreadId,
      turns: [
        { ordinal: 1, usedTokens: 45_000, inputTokens: 45_000, cachedInputTokens: 0 },
        { ordinal: 2, usedTokens: 76_140, inputTokens: 76_140, cachedInputTokens: 60_912 },
        { ordinal: 3, usedTokens: 100_240, inputTokens: 100_240, cachedInputTokens: 96_120 },
      ],
    },
    estimateMethod: "bytes / 4",
    ...overrides,
  };
}

async function mountMeter(
  preview: DefaultContextPreview | null,
  projection: unknown = makeProjection(),
) {
  const previousAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  harness.projection = projection;
  harness.defaultContext = preview;
  harness.defaultContextCalls = 0;
  const container = document.createElement("div");
  const root = createRoot(container);
  const renderMeter = () =>
    act(async () =>
      root.render(
        <ComposerContextMeter
          threadRef={threadRef}
          providerInstanceId={providerInstanceId}
          providers={[]}
          working={false}
        />,
      ),
    );
  await renderMeter();
  return {
    container,
    renderMeter,
    openSheet: () =>
      act(async () => {
        container.querySelector<HTMLButtonElement>('button[aria-label^="Context:"]')!.click();
      }),
    [Symbol.asyncDispose]: async () => {
      try {
        await act(async () => root.unmount());
      } finally {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
          previousAct;
      }
    },
  };
}

it("loads full turn history and Started at from useThreadDefaultContext only while open", async () => {
  await using meter = await mountMeter(makePreview());
  expect(harness.defaultContextCalls).toBe(0);

  await meter.openSheet();
  expect(harness.defaultContextCalls).toBe(1);

  const text = meter.container.textContent ?? "";
  expect(text).toContain("Started at29,000");
  expect(text).toContain("By turn3 turns");
  // All three settled turns render even though projection.providerTurns held only turn 3.
  const turn1Button = meter.container.querySelector<HTMLButtonElement>(
    'button[aria-label^="Turn 1:"]',
  );
  const turn3Button = meter.container.querySelector<HTMLButtonElement>(
    'button[aria-label^="Turn 3:"]',
  );
  expect(turn1Button?.getAttribute("aria-label")).toBe(
    "Turn 1: 45,000 context (+16,000), 0 of 45,000 input cached (0%)",
  );
  expect(turn3Button?.getAttribute("aria-label")).toBe(
    "Turn 3: 100,240 context (+24,100), 96,120 of 100,240 input cached (96%)",
  );
});

it("keeps the last reading visible while an undelivered switch hides the previous details", async () => {
  await using meter = await mountMeter(makePreview(), {
    ...makeProjection(),
    contextHandoffs: [
      {
        toProviderThreadId: activeProviderThreadId,
        status: "ready",
        history: { carry: { mode: "messages" } },
      },
    ],
  });
  await meter.openSheet();
  expect(meter.container.textContent).toContain("100,240 of 200,000 tokens used");
  expect(meter.container.textContent).toContain("Showing the last reported context usage.");
  expect(meter.container.textContent).not.toContain("No context reading yet");
  expect(meter.container.textContent).not.toContain("By turn");
  expect(harness.defaultContextCalls).toBe(0);
});

it("omits By turn and Started at safely when turnContext is absent or belongs to another provider thread", async () => {
  const { turnContext: _omitted, ...legacyPreview } = makePreview();
  await using legacy = await mountMeter(legacyPreview);
  await legacy.openSheet();
  expect(legacy.container.textContent).toContain("Started at29,000");
  expect(legacy.container.textContent).not.toContain("By turn");

  await using mismatched = await mountMeter(
    makePreview({
      startingContext: { providerThreadId: retiredProviderThreadId, promptTokens: 29_000 },
      turnContext: {
        providerThreadId: retiredProviderThreadId,
        turns: [{ ordinal: 1, usedTokens: 45_000, inputTokens: 45_000, cachedInputTokens: 0 }],
      },
    }),
  );
  await mismatched.openSheet();
  expect(mismatched.container.textContent).not.toContain("Started at");
  expect(mismatched.container.textContent).not.toContain("By turn");
});

it("hands the press to a shared quick look instead of opening its own sheet", async () => {
  harness.projection = makeProjection();
  const onOpen = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <ComposerContextMeter
        threadRef={threadRef}
        providerInstanceId={providerInstanceId}
        providers={[]}
        working={false}
        onOpen={onOpen}
      />,
    ),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Context:"]')!.click(),
  );
  expect(onOpen).toHaveBeenCalledOnce();
  expect(container.querySelector("section")).toBeNull();
  await act(async () => root.unmount());
});

it("says there is no reading yet instead of hiding the usage view", async () => {
  harness.projection = { ...makeProjection(), providerTurns: [] };
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <ContextUsageContent
        threadRef={threadRef}
        providerInstanceId={providerInstanceId}
        providers={[]}
        working={false}
        onClose={() => {}}
      />,
    ),
  );
  expect(container.textContent).toContain("No context reading yet.");
  await act(async () => root.unmount());
});
