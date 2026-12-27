import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
  ThreadId,
  type ThreadTimeline,
} from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

interface TimelineRead {
  data: ThreadTimeline | null;
  error: string | null;
  failure: unknown;
  isPending: boolean;
  denied: boolean;
  refresh: () => void;
}

const harness = vi.hoisted(() => ({
  read: null as unknown as TimelineRead,
  refresh: vi.fn(),
  openThread: vi.fn(),
  readScope: true,
  now: 0,
  clockOffset: 0,
}));

vi.mock("@react-navigation/native", () => {
  const navigation = { isFocused: () => true, addListener: () => () => {} };
  return { useNavigation: () => navigation };
});
vi.mock("react-native", () => ({
  StyleSheet: { hairlineWidth: 1 / 3 },
  View: (props: { children?: ReactNode; accessibilityLabel?: string }) => (
    <div aria-label={props.accessibilityLabel}>{props.children}</div>
  ),
  Pressable: (props: {
    children?: ReactNode;
    accessibilityLabel?: string;
    accessibilityState?: { expanded?: boolean };
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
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
  Button: (props: { label: string; onPress: () => void }) => (
    <button type="button" aria-label={props.label} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../../components/ui/Sheet", () => ({
  Sheet: (props: { title: string; open?: boolean; children?: ReactNode; onClose: () => void }) => (
    <section aria-label={props.title} data-open={String(props.open !== false)}>
      <button type="button" aria-label="Native dismissal" onClick={props.onClose} />
      {props.children}
    </section>
  ),
}));
vi.mock("../SubagentStatusDot", () => ({ SubagentStatusDot: () => null }));
vi.mock("../useMessageTimeFormatter", () => ({
  useMessageTimeFormatter: () => (iso: string) => iso.slice(11, 16),
}));
vi.mock("../../../lib/clock", () => ({ useNowMinuteMs: () => harness.now }));
vi.mock("@weave/client-runtime/clock", () => ({
  toServerClock: (_environment: string, now: number) => now + harness.clockOffset,
}));
vi.mock("../../../state/thread-timeline", () => ({ useThreadTimeline: () => harness.read }));
vi.mock("../../../state/session", () => ({ readEnvironmentScope: () => harness.readScope }));
vi.mock("../../../lib/appState", () => ({
  isAppActive: () => true,
  subscribeAppState: () => () => {},
}));
vi.mock("../../../state/threads", () => ({ environmentThreadDetails: {} }));
vi.mock("../useOpenLinkedThread", () => ({ useOpenLinkedThread: () => harness.openThread }));

import { ThreadTimelineSheet } from "./ThreadTimelineSheet";

const threadRef = {
  environmentId: EnvironmentId.make("sample-environment"),
  threadId: ThreadId.make("root"),
};

const MINUTE = 60_000;
const START = Date.UTC(2026, 0, 5, 9, 0);

const TWO_LANES: ThreadTimeline = {
  threadId: threadRef.threadId,
  lanes: [
    {
      threadId: ThreadId.make("root"),
      parent: null,
      depth: 0,
      title: "Fix login",
      relation: "self",
    },
    {
      threadId: ThreadId.make("child"),
      parent: 0,
      depth: 1,
      title: "Review",
      relation: "delegate",
    },
  ],
  models: ["gpt-5"],
  runs: [
    {
      lane: 0,
      ordinal: 1,
      status: "failed",
      model: 0,
      startedAt: START,
      queuedMs: 0,
      durationMs: 5 * MINUTE,
    },
    {
      lane: 1,
      ordinal: 1,
      status: "completed",
      model: 0,
      startedAt: START + 2 * MINUTE,
      queuedMs: 0,
      durationMs: 3 * MINUTE,
    },
    {
      lane: 0,
      ordinal: 2,
      status: "running",
      model: 3,
      startedAt: START + 10 * MINUTE,
      queuedMs: 12_000,
      durationMs: null,
    },
  ],
  totals: {
    runs: 3,
    firstStartedAt: START,
    lastCompletedAt: START + 5 * MINUTE,
    finishedMs: 8 * MINUTE,
    finishedMsByModel: [{ model: "gpt-5", ms: 8 * MINUTE }],
  },
};

const read = (overrides: Partial<TimelineRead> = {}): TimelineRead => ({
  data: TWO_LANES,
  error: null,
  failure: null,
  isPending: false,
  denied: false,
  refresh: harness.refresh,
  ...overrides,
});

beforeEach(() => {
  harness.read = read();
  harness.refresh.mockClear();
  harness.openThread.mockClear();
  harness.readScope = true;
  harness.now = START + 12 * MINUTE;
  harness.clockOffset = 0;
});

async function render() {
  const onClose = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  const rerender = () =>
    act(async () =>
      root.render(<ThreadTimelineSheet threadRef={{ ...threadRef }} onClose={onClose} />),
    );
  await rerender();
  const find = (label: string) => container.querySelector(`[aria-label="${label}"]`);
  const press = (label: string) =>
    act(async () => {
      const node = find(label);
      if (!(node instanceof HTMLElement)) throw new Error(`No control labelled ${label}`);
      node.click();
    });
  const runLabels = () =>
    [...container.querySelectorAll("[aria-label^='Run ']")].map((node) =>
      node.getAttribute("aria-label"),
    );
  return {
    container,
    find,
    press,
    runLabels,
    onClose,
    open: () => container.querySelector("section")?.getAttribute("data-open") === "true",
    rerender,
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("shows each thread as a lane on one scale with its totals", async () => {
  await using sheet = await render();
  expect(sheet.find("Fix login, This thread · 2 runs · 1 running")).not.toBeNull();
  expect(sheet.find("Review, Delegate · 1 run")).not.toBeNull();
  expect(sheet.find("Time scale from 09:00 to 09:12")).not.toBeNull();
  expect(sheet.find("Runs 3")).not.toBeNull();
  expect(sheet.find("Agent 10m 0s")).not.toBeNull();
  expect(sheet.runLabels()).toEqual([]);
});

it("lists a lane's runs newest first with status, timing and model", async () => {
  await using sheet = await render();
  await sheet.press("Fix login, This thread · 2 runs · 1 running");
  expect(sheet.runLabels()).toEqual([
    "Run 2, Running, running for 2m 0s, Started 09:10 · queued 12s · Unknown model",
    "Run 1, Failed, 5m 0s, Started 09:00 · gpt-5",
  ]);
  await sheet.press("Fix login, This thread · 2 runs · 1 running");
  expect(sheet.runLabels()).toEqual([]);
});

it("uses the host clock for the time scale and open-run duration", async () => {
  harness.now = START + 7 * MINUTE;
  harness.clockOffset = 5 * MINUTE;
  await using sheet = await render();
  expect(sheet.find("Time scale from 09:00 to 09:12")).not.toBeNull();
  expect(sheet.find("Agent 10m 0s")).not.toBeNull();
  await sheet.press("Fix login, This thread · 2 runs · 1 running");
  expect(sheet.runLabels()[0]).toContain("running for 2m 0s");
});

it("expands the only lane by default", async () => {
  harness.read = read({
    data: { ...TWO_LANES, lanes: TWO_LANES.lanes.slice(0, 1), runs: TWO_LANES.runs.slice(0, 1) },
  });
  await using sheet = await render();
  expect(sheet.runLabels()).toEqual(["Run 1, Failed, 5m 0s, Started 09:00 · gpt-5"]);
  expect(sheet.find("Open Fix login")).toBeNull();
  await sheet.press("Fix login, This thread · 1 run");
  harness.read = read();
  await sheet.rerender();
  expect(sheet.runLabels()).toEqual([]);
});

it("opens a child lane's thread after the sheet closes", async () => {
  await using sheet = await render();
  await sheet.press("Open Review");
  expect(sheet.open()).toBe(false);
  await sheet.press("Native dismissal");
  expect(sheet.onClose).toHaveBeenCalledOnce();
  expect(harness.openThread).toHaveBeenCalledExactlyOnceWith({
    environmentId: threadRef.environmentId,
    threadId: ThreadId.make("child"),
  });
});

it("cancels a child lane's open when read access is lost during dismissal", async () => {
  await using sheet = await render();
  await sheet.press("Open Review");
  harness.readScope = false;
  await sheet.press("Native dismissal");
  expect(harness.openThread).not.toHaveBeenCalled();
});

it("refreshes on request", async () => {
  await using sheet = await render();
  await sheet.press("Refresh");
  expect(harness.refresh).toHaveBeenCalledOnce();
});

it("shows loading before the first answer", async () => {
  harness.read = read({ data: null, isPending: true });
  await using sheet = await render();
  expect(sheet.container.textContent).toContain("Loading timeline…");
});

it("names the next step when the thread has no runs", async () => {
  harness.read = read({
    data: { ...TWO_LANES, runs: [], totals: { ...TWO_LANES.totals, runs: 0 } },
  });
  await using sheet = await render();
  expect(sheet.container.textContent).toContain("No runs yet.");
  await sheet.press("Refresh");
  expect(harness.refresh).toHaveBeenCalledOnce();
});

it("keeps known lanes beside a failed read and retries it", async () => {
  harness.read = read({ error: "Socket closed", failure: new Error("Socket closed") });
  await using sheet = await render();
  expect(sheet.container.textContent).toContain("Could not load the timeline. Socket closed");
  expect(sheet.find("Review, Delegate · 1 run")).not.toBeNull();
  await sheet.press("Try again");
  expect(harness.refresh).toHaveBeenCalledOnce();
});

it("says an older host cannot show the timeline", async () => {
  harness.read = read({
    error: "Unknown request tag: threadInsights.timeline",
    failure: "Unknown request tag: threadInsights.timeline",
  });
  await using sheet = await render();
  expect(sheet.container.textContent).toContain("too old to show a run timeline");
  expect(sheet.find("Try again")).toBeNull();
  expect(sheet.find("Review, Delegate · 1 run")).toBeNull();
});

it("shows no lanes once the device can no longer read the thread", async () => {
  harness.read = read({
    error: "Missing scope",
    failure: new EnvironmentAuthorizationError({
      message: "Missing scope",
      requiredScope: AuthOrchestrationReadScope,
    }),
  });
  await using sheet = await render();
  expect(sheet.container.textContent).toContain("This device can no longer read this thread.");
  expect(sheet.container.querySelector("button[aria-label^='Open ']")).toBeNull();
  expect(sheet.find("Review, Delegate · 1 run")).toBeNull();
});
