import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type DefaultContextPreview,
  type ThreadContextGetInput,
  type ThreadContextResult,
  type ThreadInsights,
  type ThreadInsightsGetInput,
  type TurnContextRecord,
} from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

interface QueryRead<A> {
  data: A | null;
  error: string | null;
  failure: unknown;
  isPending: boolean;
  denied: boolean;
  refresh: () => void;
}
type InsightsRead = QueryRead<ThreadInsights>;
type ContextRead = QueryRead<ThreadContextResult>;
type DefaultRead = QueryRead<DefaultContextPreview>;

const harness = vi.hoisted(() => ({
  read: null as unknown as InsightsRead,
  requests: [] as Array<Omit<ThreadInsightsGetInput, "threadId">>,
  refresh: vi.fn(),
  context: null as unknown as ContextRead,
  contextRequests: [] as Array<Omit<ThreadContextGetInput, "threadId">>,
  defaults: null as unknown as DefaultRead,
  defaultRefs: [] as Array<unknown>,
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
  useThreadContext: (_ref: unknown, page: Omit<ThreadContextGetInput, "threadId">) => {
    harness.contextRequests.push(page);
    return harness.context;
  },
  useThreadDefaultContext: (ref: unknown) => {
    harness.defaultRefs.push(ref);
    return harness.defaults;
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

const record = (
  ordinal: number,
  overrides: Partial<TurnContextRecord> = {},
): TurnContextRecord => ({
  runId: RunId.make(`run-${ordinal}`),
  status: "completed",
  ordinal,
  model: "sample-model",
  providerInstanceId: ProviderInstanceId.make("sample-provider"),
  startedAt: "2026-01-05T10:00:00.000Z",
  instructions: [],
  reads: [],
  repeatedReads: 0,
  inputTokens: 1200,
  cachedInputTokens: null,
  cachedInputTokensStatus: "unavailable",
  outputTokens: 80,
  usageStatus: "complete",
  truncated: false,
  ...overrides,
});

const CONTEXT: ThreadContextResult = {
  threadId: threadRef.threadId,
  records: [
    record(6, {
      repeatedReads: 1,
      reads: [
        {
          key: "file:/work/sample/<b>notes</b>.md",
          kind: "file",
          label: "/work/sample/<b>notes</b>.md",
          count: 2,
          outputBytes: 900,
          evidence: "inferred",
        },
        {
          key: "knowledge:sample-lookup",
          kind: "knowledge",
          label: "Sample search: lookup 'sample private phrase'",
          count: 1,
          outputBytes: 80,
          evidence: "inferred",
        },
      ],
    }),
    record(5),
  ],
  nextBeforeOrdinal: 5,
  coverage: "Sample coverage note.",
};

const contextRead = (overrides: Partial<ContextRead> = {}): ContextRead => ({
  data: CONTEXT,
  error: null,
  failure: null,
  isPending: false,
  denied: false,
  refresh: harness.refresh,
  ...overrides,
});

const DEFAULTS: DefaultContextPreview = {
  threadId: threadRef.threadId,
  providerInstanceId: ProviderInstanceId.make("sample-provider"),
  driver: "claudeAgent",
  model: "sample-model",
  cwd: "/work/sample",
  support: "estimate",
  filesSupported: true,
  notes: ["Sample note."],
  items: [
    {
      id: "weave:thread",
      category: "weave",
      label: "<b>Thread context</b>",
      source: "Sample append",
      delivery: "every-turn",
      bytes: 2048,
      estimatedTokens: 512,
      counted: true,
      readable: true,
    },
    {
      id: "file:/work/sample/AGENTS.md",
      category: "files",
      label: "/work/sample/AGENTS.md",
      source: "Project",
      delivery: "session-start",
      bytes: 4000,
      estimatedTokens: 1000,
      counted: true,
      readable: true,
      status: "loaded",
    },
    {
      id: "tool:sample_search",
      category: "tools",
      label: "sample_search",
      source: "Loads on demand through tool search",
      delivery: "on-demand",
      bytes: 9000,
      estimatedTokens: 2250,
      counted: false,
      readable: true,
    },
  ],
  notVisible: [{ label: "Built-in tools", why: "The provider adds them." }],
  lastTurn: {
    capturedAt: "2026-01-05T10:02:00.000Z",
    model: "sample-model",
    reportsFiles: true,
    injectedBytes: 2048,
  },
  startingContext: null,
  estimateMethod: "Sample estimate method.",
};

const defaultsRead = (overrides: Partial<DefaultRead> = {}): DefaultRead => ({
  data: DEFAULTS,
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
  harness.context = contextRead();
  harness.contextRequests.length = 0;
  harness.defaults = defaultsRead();
  harness.defaultRefs.length = 0;
});

async function render() {
  const container = document.createElement("div");
  const root = createRoot(container);
  const draw = () =>
    act(async () =>
      root.render(<ThreadInspectSheet threadRef={{ ...threadRef }} onClose={vi.fn()} />),
    );
  await draw();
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
    rerender: draw,
    lastRequest: () => harness.requests.at(-1),
    lastContextRequest: () => harness.contextRequests.at(-1),
    findStarting: (label: string) => container.querySelector(`[aria-label^="${label}"]`),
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

it("reads context only while its tab is shown and keeps the Tokens run selection", async () => {
  await using sheet = await render();
  expect(harness.contextRequests).toEqual([]);
  await sheet.press("Tokens");
  await sheet.press("Inspect run, Latest · Run 2");
  harness.read = read({ data: { ...INSIGHTS, selectedRunId: null } });
  await sheet.press("All runs");
  const insightsReads = harness.requests.length;
  await sheet.press("Context");
  expect(sheet.find("Context")?.getAttribute("aria-selected")).toBe("true");
  expect(sheet.lastContextRequest()).toEqual({ limit: 5, includeInjectedTools: false });
  expect(harness.requests.length).toBe(insightsReads);
  expect(sheet.text()).not.toContain("measured turns");
  const contextReads = harness.contextRequests.length;
  await sheet.press("Tokens");
  expect(harness.contextRequests.length).toBe(contextReads);
  expect(sheet.lastRequest()).toEqual({ allRuns: true });
});

it("lists newest runs collapsed and expands one on tap with server text kept inert", async () => {
  await using sheet = await render();
  await sheet.press("Context");
  const text = sheet.text();
  expect(text.indexOf("Run 6 · sample-model")).toBeLessThan(text.indexOf("Run 5 · sample-model"));
  expect(text).toContain("Completed · 1,200 in · 80 out · Complete · 1 repeat");
  expect(text).not.toContain("notes</b>.md");
  const row = sheet.findStarting("Run 6 · sample-model");
  expect(row?.getAttribute("aria-expanded")).toBe("false");
  await act(async () => (row as HTMLElement).click());
  expect(row?.getAttribute("aria-expanded")).toBe("true");
  expect(sheet.text()).toContain("/work/sample/<b>notes</b>.md");
  expect(sheet.text()).not.toContain("sample private phrase");
  expect(sheet.text()).toContain("Watched shell command");
  expect(sheet.text()).toContain("File · Inferred · 2 reads · 900 output bytes · Repeated");
  expect(sheet.text()).toContain("Knowledge · Inferred · 1 read · 80 output bytes");
  expect(sheet.text()).toContain("Instruction capture unavailable for this run.");
  expect(sheet.container.querySelector("b")).toBeNull();
  expect(sheet.text()).toContain("Sample coverage note.");
});

it("pages by the server cursor without showing another page and recovers to Latest", async () => {
  await using sheet = await render();
  await sheet.press("Context");
  expect((sheet.find("Latest") as HTMLButtonElement).disabled).toBe(true);
  await sheet.press("Older runs");
  expect(sheet.lastContextRequest()).toEqual({
    limit: 5,
    includeInjectedTools: false,
    beforeOrdinal: 5,
  });
  expect(sheet.text()).toContain("answered with a different page");
  expect(sheet.text()).not.toContain("Run 6 ·");
  harness.context = contextRead({ data: null, isPending: true });
  await sheet.rerender();
  expect(sheet.text()).toContain("Loading context…");
  const olderPage = { ...CONTEXT, records: [record(4)], nextBeforeOrdinal: null };
  harness.context = contextRead({ data: olderPage });
  await sheet.rerender();
  expect(sheet.text()).toContain("Run 4 · sample-model");
  harness.context = contextRead({
    data: olderPage,
    error: "Socket closed",
    failure: new Error("Socket closed"),
  });
  await sheet.rerender();
  expect(sheet.text()).toContain("Could not load context records. Socket closed");
  expect(sheet.text()).toContain("Run 4 · sample-model");
  expect(sheet.text()).not.toContain("Run 6 ·");
  await sheet.press("Try again");
  expect(harness.refresh).toHaveBeenCalledTimes(1);
  harness.context = contextRead();
  await sheet.press("Latest");
  expect(sheet.lastContextRequest()).toEqual({ limit: 5, includeInjectedTools: false });
  expect(sheet.text()).toContain("Run 6 · sample-model");
});

it("shows empty context, an older host and a denied read without records", async () => {
  harness.context = contextRead({
    data: { ...CONTEXT, records: [], nextBeforeOrdinal: null },
  });
  {
    await using sheet = await render();
    await sheet.press("Context");
    expect(sheet.text()).toContain("No runs recorded yet.");
    expect(sheet.text()).toContain(CONTEXT.coverage);
    expect(sheet.find("Older runs")).toBeNull();
  }
  harness.context = contextRead({
    data: null,
    error: "Unknown request tag: threadInsights.context",
    failure: "Unknown request tag: threadInsights.context",
  });
  {
    await using sheet = await render();
    await sheet.press("Context");
    expect(sheet.text()).toContain("too old to show context records");
    expect(sheet.find("Try again")).toBeNull();
    expect(sheet.find("Latest")).toBeNull();
  }
  harness.context = contextRead({ denied: true });
  {
    await using sheet = await render();
    await sheet.press("Context");
    expect(sheet.text()).toContain("This device can no longer read this thread.");
    expect(sheet.text()).not.toContain("Run 6 ·");
    expect((sheet.find("Refresh") as HTMLButtonElement).disabled).toBe(true);
    expect(sheet.find("Older runs")).toBeNull();
  }
});

it("reads default context only while it is shown and keeps the Tokens run selection", async () => {
  await using sheet = await render();
  expect(harness.defaultRefs).toEqual([]);
  expect(sheet.find("Default context")?.getAttribute("role")).toBe("tab");
  await sheet.press("Tokens");
  await sheet.press("Inspect run, Latest · Run 2");
  harness.read = read({ data: { ...INSIGHTS, selectedRunId: null } });
  await sheet.press("All runs");
  const insightsReads = harness.requests.length;
  await sheet.press("Default context");
  expect(sheet.find("Default context")?.getAttribute("aria-selected")).toBe("true");
  expect(harness.defaultRefs.at(-1)).toEqual(threadRef);
  expect(harness.requests.length).toBe(insightsReads);
  expect(harness.contextRequests).toEqual([]);
  expect(sheet.find("Inspect run, All runs")).toBeNull();
  const defaultReads = harness.defaultRefs.length;
  await sheet.press("Tokens");
  expect(harness.defaultRefs.length).toBe(defaultReads);
  expect(sheet.lastRequest()).toEqual({ allRuns: true });
  expect(sheet.find("Inspect run, All runs")).not.toBeNull();
});

it("totals counted items only and lists every item as inert text by category", async () => {
  await using sheet = await render();
  await sheet.press("Default context");
  const text = sheet.text();
  expect(text).toContain("Claude · sample-model");
  expect(text).toContain("Last captured turn 10:02 · sample-model");
  expect(text).toContain("Injected context · 2.0 KB");
  const estimate = sheet.findStarting("Estimated total ~1,512 tokens, 5.9 KB · Estimate");
  expect(estimate?.getAttribute("aria-label")).toContain(
    "Excluded from the total · 1 item · 8.8 KB",
  );
  expect(text.indexOf("Weave instructions")).toBeLessThan(text.indexOf("Instruction files"));
  expect(text).toContain("/work/sample/AGENTS.md");
  expect(text).toContain("Project · Session start · 3.9 KB · Loaded last turn");
  expect(text).toContain("Not counted · Loads on demand through tool search · On demand · 8.8 KB");
  expect(text).toContain("<b>Thread context</b>");
  expect(sheet.container.querySelector("b")).toBeNull();
  expect(text).toContain("Not visible to Weave: Built-in tools. The provider adds them.");
  expect(text).toContain("Sample estimate method.");
  // Four section tabs and Refresh: no row expands, opens, copies or links to Settings.
  expect(sheet.container.querySelectorAll("button")).toHaveLength(5);
});

it("keeps default context rows while refreshing or after a failed retry", async () => {
  harness.defaults = defaultsRead({ isPending: true });
  await using sheet = await render();
  await sheet.press("Default context");
  expect(sheet.text()).toContain("sample_search");
  expect(sheet.text()).not.toContain("Loading default context…");
  harness.defaults = defaultsRead({ error: "Socket closed", failure: new Error("Socket closed") });
  await sheet.rerender();
  expect(sheet.text()).toContain("Could not load the default context. Socket closed");
  expect(sheet.text()).toContain("sample_search");
  await sheet.press("Try again");
  await sheet.press("Refresh");
  expect(harness.refresh).toHaveBeenCalledTimes(2);
});

it("shows loading, another thread's answer, an empty preview, an older host and a denied read", async () => {
  const cases: Array<[DefaultRead, string]> = [
    [defaultsRead({ data: null, isPending: true }), "Loading default context…"],
    [
      defaultsRead({ data: { ...DEFAULTS, threadId: ThreadId.make("other") } }),
      "answered for a different thread",
    ],
    [
      defaultsRead({
        data: { ...DEFAULTS, driver: "", support: "unsupported", items: [], notVisible: [] },
      }),
      "No default context items were found for this thread.",
    ],
    [
      defaultsRead({
        data: null,
        error: "Unknown request tag: threadInsights.defaultContext",
        failure: "Unknown request tag: threadInsights.defaultContext",
      }),
      "too old to show default context",
    ],
    [defaultsRead({ denied: true }), "This device can no longer read this thread."],
  ];
  for (const [state, message] of cases) {
    harness.defaults = state;
    await using sheet = await render();
    await sheet.press("Default context");
    expect(sheet.text()).toContain(message);
    expect(sheet.text()).not.toContain("sample_search");
    expect(sheet.find("Try again")).toBeNull();
  }
  harness.defaults = defaultsRead({ denied: true });
  await using sheet = await render();
  await sheet.press("Default context");
  expect((sheet.find("Refresh") as HTMLButtonElement).disabled).toBe(true);
});
