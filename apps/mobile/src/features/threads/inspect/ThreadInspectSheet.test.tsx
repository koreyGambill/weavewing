import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
  RunId,
  ThreadId,
  TurnItemId,
  type ThreadInsights,
  type ThreadInsightsGetInput,
} from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

interface InsightsRead {
  data: ThreadInsights | null;
  error: string | null;
  failure: unknown;
  isPending: boolean;
  denied: boolean;
  refresh: () => void;
}

const harness = vi.hoisted(() => ({
  read: null as unknown as InsightsRead,
  requests: [] as Array<Omit<ThreadInsightsGetInput, "threadId">>,
  refresh: vi.fn(),
}));

vi.mock("react-native", () => ({
  View: (props: { children?: ReactNode; accessibilityLabel?: string }) => (
    <div aria-label={props.accessibilityLabel}>{props.children}</div>
  ),
  Pressable: (props: {
    children?: ReactNode;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityState?: { selected?: boolean; checked?: boolean; expanded?: boolean };
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <button
      type="button"
      role={props.accessibilityRole}
      aria-label={props.accessibilityLabel}
      aria-selected={props.accessibilityState?.selected}
      aria-checked={props.accessibilityState?.checked}
      aria-expanded={props.accessibilityState?.expanded}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: <Item,>(props: {
    data: ReadonlyArray<Item>;
    keyExtractor: (item: Item) => string;
    renderItem: (input: { item: Item }) => ReactNode;
    ListHeaderComponent?: ReactNode;
    ListFooterComponent?: ReactNode;
  }) => (
    <div>
      {props.ListHeaderComponent}
      {props.data.map((item) => (
        <div key={props.keyExtractor(item)}>{props.renderItem({ item })}</div>
      ))}
      {props.ListFooterComponent}
    </div>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button
      type="button"
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../../components/ui/Sheet", () => ({
  Sheet: (props: { title: string; children?: ReactNode }) => (
    <section aria-label={props.title}>{props.children}</section>
  ),
}));
vi.mock("../useMessageTimeFormatter", () => ({
  useMessageTimeFormatter: () => (iso: string) => iso.slice(11, 16),
}));
vi.mock("../../../lib/clock", () => ({ useNowMinuteMs: () => 0 }));
vi.mock("../../../state/thread-insights", () => ({
  useThreadInsights: (_ref: unknown, selection: Omit<ThreadInsightsGetInput, "threadId">) => {
    harness.requests.push(selection);
    return harness.read;
  },
}));

import { ThreadInspectSheet } from "./ThreadInspectSheet";

const threadRef = {
  environmentId: EnvironmentId.make("sample-environment"),
  threadId: ThreadId.make("root"),
};

const RUN_1 = RunId.make("run-1");
const RUN_2 = RunId.make("run-2");

const INSIGHTS: ThreadInsights = {
  threadId: threadRef.threadId,
  selectedRunId: RUN_2,
  runs: [
    { id: RUN_1, ordinal: 1, startedAt: "2026-01-05T09:00:00.000Z" },
    { id: RUN_2, ordinal: 2, startedAt: "2026-01-05T10:00:00.000Z" },
  ],
  loads: [
    {
      itemId: TurnItemId.make("load-1"),
      runId: RUN_2,
      at: "2026-01-05T10:01:00.000Z",
      kind: "file",
      label: "<script>alert(1)</script>",
      paths: ["/work/sample/notes.md"],
      toolName: "read",
      evidence: "inferred",
      status: "completed",
      outputBytes: 400,
      estimatedOutputTokens: 100,
    },
  ],
  usage: [
    {
      runId: RUN_1,
      turnId: "turn-1",
      ordinal: 1,
      providerInstanceId: null,
      at: "2026-01-05T09:00:30.000Z",
      status: "complete",
      inputTokens: 700,
      outputTokens: 70,
      cachedInputTokens: null,
      cacheCreationTokens: null,
      reasoningTokens: null,
      localCommand: false,
      hasSubagents: false,
      otherInputTokens: null,
      otherOutputTokens: null,
    },
    {
      runId: RUN_2,
      turnId: "turn-2",
      ordinal: 2,
      providerInstanceId: null,
      at: "2026-01-05T10:00:30.000Z",
      status: "partial",
      inputTokens: 1200,
      outputTokens: null,
      cachedInputTokens: 1000,
      cacheCreationTokens: null,
      reasoningTokens: null,
      localCommand: false,
      hasSubagents: false,
      otherInputTokens: null,
      otherOutputTokens: null,
    },
  ],
  footprints: [],
  estimateMethod: "Estimates divide bytes by four.",
};

const read = (overrides: Partial<InsightsRead> = {}): InsightsRead => ({
  data: INSIGHTS,
  error: null,
  failure: null,
  isPending: false,
  denied: false,
  refresh: harness.refresh,
  ...overrides,
});

beforeEach(() => {
  harness.read = read();
  harness.requests.length = 0;
  harness.refresh.mockClear();
});

async function render() {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(<ThreadInspectSheet threadRef={threadRef} onClose={vi.fn()} />),
  );
  const find = (label: string) => container.querySelector(`[aria-label="${label}"]`);
  const press = (label: string) =>
    act(async () => {
      const node = find(label);
      if (!(node instanceof HTMLElement)) throw new Error(`No control labelled ${label}`);
      node.click();
    });
  return {
    container,
    find,
    press,
    lastRequest: () => harness.requests.at(-1),
    text: () => container.textContent ?? "",
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("lists the latest run's loads with evidence and known output as plain text", async () => {
  await using sheet = await render();
  expect(sheet.lastRequest()).toEqual({});
  expect(sheet.find("Inspect run, Latest · Run 2")?.getAttribute("role")).toBe("button");
  expect(sheet.text()).toContain("1 event");
  expect(sheet.text()).toContain("notes.md");
  expect(sheet.text()).toContain("File · Inferred · read · 10:01");
  expect(sheet.text()).toContain("400 bytes · ~100 tokens");
  expect(sheet.text()).toContain("<script>alert(1)</script>");
  expect(sheet.container.querySelector("script")).toBeNull();
  expect(sheet.find("Latest run")).toBeNull();
});

it("asks for a chosen run by id and keeps it distinct from Latest and All", async () => {
  await using sheet = await render();
  await sheet.press("Inspect run, Latest · Run 2");
  expect(sheet.find("Latest run")?.getAttribute("aria-checked")).toBe("true");
  expect(sheet.find("All runs")).toBeNull();
  harness.read = read({ data: { ...INSIGHTS, selectedRunId: RUN_1, loads: [] } });
  await sheet.press("Run 1, Started 09:00");
  expect(sheet.lastRequest()).toEqual({ runId: RUN_1 });
  expect(sheet.find("Inspect run, Run 1")).not.toBeNull();
  expect(sheet.find("Run 1, Started 09:00")).toBeNull();
  expect(sheet.text()).toContain("No file or skill activity was identified for this run.");
});

it("offers All runs for Tokens and reads Latest for Loads while All is chosen", async () => {
  await using sheet = await render();
  await sheet.press("Tokens");
  expect(sheet.find("Tokens")?.getAttribute("aria-selected")).toBe("true");
  await sheet.press("Inspect run, Latest · Run 2");
  harness.read = read({ data: { ...INSIGHTS, selectedRunId: null } });
  await sheet.press("All runs");
  expect(sheet.lastRequest()).toEqual({ allRuns: true });
  expect(sheet.text()).toContain("1,900");
  expect(sheet.text()).toContain("2 measured turns · Partial or unavailable");
  harness.read = read();
  await sheet.press("Loads");
  expect(sheet.lastRequest()).toEqual({});
  expect(sheet.find("Inspect run, Latest · Run 2")).not.toBeNull();
});

it("shows one run's turns with unknown counts and cache reads", async () => {
  await using sheet = await render();
  await sheet.press("Tokens");
  expect(sheet.find("Main input 1,200")).not.toBeNull();
  expect(sheet.find("Main output Unknown")).not.toBeNull();
  expect(sheet.text()).toContain("1,200 in · unknown out");
  expect(sheet.text()).toContain("Cache read 1,000");
  expect(sheet.text()).toContain("Partial usage");
  expect(sheet.text()).not.toContain("Turn 1");
});

it("keeps the unknown totals when a saved run has no usage points", async () => {
  harness.read = read({ data: { ...INSIGHTS, usage: [] } });
  await using sheet = await render();
  await sheet.press("Tokens");
  expect(sheet.find("Main input Unknown")).not.toBeNull();
  expect(sheet.find("Main output Unknown")).not.toBeNull();
  expect(sheet.text()).toContain("0 measured turns · Partial or unavailable");
  expect(sheet.text()).toContain("No provider usage recorded for this run.");
});

it("does not show another run's answer as the chosen run", async () => {
  await using sheet = await render();
  await sheet.press("Inspect run, Latest · Run 2");
  await sheet.press("Run 1, Started 09:00");
  expect(sheet.text()).toContain("answered for a different run");
  expect(sheet.text()).not.toContain("notes.md");
});

it("lets the user return to Latest after a run disappears", async () => {
  await using sheet = await render();
  await sheet.press("Inspect run, Latest · Run 2");
  harness.read = read({ data: null, error: "The selected run does not belong to this thread." });
  await sheet.press("Run 1, Started 09:00");
  await sheet.press("Inspect run, Selected run");
  harness.read = read();
  await sheet.press("Latest run");
  expect(sheet.lastRequest()).toEqual({});
  expect(sheet.text()).toContain("notes.md");
});

it("refreshes and retries a failed read beside the rows it had", async () => {
  harness.read = read({ error: "Socket closed", failure: new Error("Socket closed") });
  await using sheet = await render();
  expect(sheet.text()).toContain("Could not load thread activity. Socket closed");
  expect(sheet.text()).toContain("notes.md");
  await sheet.press("Try again");
  await sheet.press("Refresh");
  expect(harness.refresh).toHaveBeenCalledTimes(2);
});

it("shows loading, no runs, and an older host", async () => {
  harness.read = read({ data: null, isPending: true });
  {
    await using sheet = await render();
    expect(sheet.text()).toContain("Loading activity…");
  }
  harness.read = read({ data: { ...INSIGHTS, selectedRunId: null, runs: [], loads: [] } });
  {
    await using sheet = await render();
    expect(sheet.text()).toContain("No runs yet.");
  }
  harness.read = read({
    data: null,
    error: "Unknown request tag: threadInsights.get",
    failure: "Unknown request tag: threadInsights.get",
  });
  {
    await using sheet = await render();
    expect(sheet.text()).toContain("too old to inspect thread activity");
    expect(sheet.find("Try again")).toBeNull();
  }
});

it("shows no rows once the device can no longer read the thread", async () => {
  harness.read = read({
    error: "Missing scope",
    failure: new EnvironmentAuthorizationError({
      message: "Missing scope",
      requiredScope: AuthOrchestrationReadScope,
    }),
  });
  await using sheet = await render();
  expect(sheet.text()).toContain("This device can no longer read this thread.");
  expect(sheet.text()).not.toContain("notes.md");
  expect((sheet.find("Refresh") as HTMLButtonElement).disabled).toBe(true);
});
