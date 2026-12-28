import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@weave/contracts";
import { act, type ContextType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { makeRawThreadShell } from "../../../test-fixtures";
import { ThreadHostRouteFocus } from "../thread-host-route-focus";
import type { ThreadLineage } from "./threadLineage.logic";

interface LineageRead {
  lineage: ThreadLineage;
  family: {
    data: unknown;
    error: string | null;
    failure: unknown;
    denied: boolean;
    isPending: boolean;
  };
  canRead: boolean;
  refresh: () => void;
}

const harness = vi.hoisted(() => ({
  read: null as unknown as LineageRead,
  refresh: vi.fn(),
  openThread: vi.fn(),
  readScope: true,
  focused: true,
  appActive: true,
  onAppState: null as (() => void) | null,
  onBlur: null as (() => void) | null,
}));

vi.mock("@react-navigation/native", () => {
  const navigation = {
    isFocused: () => harness.focused,
    addListener: (_event: string, callback: () => void) => {
      harness.onBlur = callback;
      return () => {
        harness.onBlur = null;
      };
    },
  };
  return { useNavigation: () => navigation };
});
vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: (props: {
    children?: ReactNode;
    accessibilityLabel?: string;
    onPress: () => void;
  }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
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
  }) => (
    <div>
      {props.ListHeaderComponent}
      {props.data.map((item) => (
        <div key={props.keyExtractor(item)}>{props.renderItem({ item })}</div>
      ))}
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
vi.mock("../ThreadGlyph", () => ({ ThreadGlyph: () => null }));
vi.mock("../../../state/thread-lineage", () => ({ useThreadLineage: () => harness.read }));
vi.mock("../../../state/session", () => ({ readEnvironmentScope: () => harness.readScope }));
vi.mock("../../../lib/appState", () => ({
  isAppActive: () => harness.appActive,
  subscribeAppState: (listener: () => void) => {
    harness.onAppState = listener;
    return () => {
      harness.onAppState = null;
    };
  },
}));
vi.mock("../../../state/threads", () => ({ environmentThreadDetails: {} }));
vi.mock("../useOpenLinkedThread", () => ({ useOpenLinkedThread: () => harness.openThread }));

import { ThreadLineageSheet } from "./ThreadLineageSheet";

const threadRef = {
  environmentId: EnvironmentId.make("sample-environment"),
  threadId: ThreadId.make("current"),
};

const row = (id: string, overrides: Partial<OrchestrationV2ThreadShell> = {}) =>
  makeRawThreadShell({ id: ThreadId.make(id), title: id, ...overrides });

function read(lineage: ThreadLineage, family: Partial<LineageRead["family"]> = {}): LineageRead {
  return {
    lineage,
    family: {
      data: { snapshotSequence: 1, threads: [] },
      error: null,
      failure: null,
      denied: false,
      isPending: false,
      ...family,
    },
    canRead: true,
    refresh: harness.refresh,
  };
}

const EMPTY_THREAD_LINEAGE: ThreadLineage = {
  parentThreadId: null,
  parent: null,
  parentRelation: null,
  groups: [],
};

const FULL: ThreadLineage = {
  parentThreadId: ThreadId.make("parent"),
  parent: row("parent"),
  parentRelation: "fork",
  groups: [
    { id: "side-chats", title: "Side chats", threads: [row("side")] },
    { id: "forks", title: "Forks", threads: [row("fork", { activityRunStatus: "running" })] },
    { id: "siblings", title: "Other branches", threads: [row("sibling")] },
  ],
};

beforeEach(() => {
  harness.read = read(FULL);
  harness.refresh.mockClear();
  harness.openThread.mockClear();
  harness.focused = true;
  harness.appActive = true;
});

async function render(hostFocus: ContextType<typeof ThreadHostRouteFocus> = null) {
  const onClose = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <ThreadHostRouteFocus value={hostFocus}>
        <ThreadLineageSheet threadRef={threadRef} onClose={onClose} />
      </ThreadHostRouteFocus>,
    ),
  );
  const press = (label: string) =>
    act(async () => {
      const node = container.querySelector(`[aria-label="${label}"]`);
      if (!(node instanceof HTMLElement)) throw new Error(`No control labelled ${label}`);
      node.click();
    });
  return {
    container,
    press,
    onClose,
    open: () => container.querySelector("section")?.getAttribute("data-open") === "true",
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("lists the parent first, then side chats, forks and the parent's other branches", async () => {
  await using sheet = await render();
  const labels = [...sheet.container.querySelectorAll("button[aria-label^='Open ']")].map((node) =>
    node.getAttribute("aria-label"),
  );
  expect(labels).toEqual([
    "Open parent, Forked from",
    "Open side, Side chat",
    "Open fork, Fork · Working",
    "Open sibling, Branch of the parent",
  ]);
  const text = sheet.container.textContent ?? "";
  expect(text.indexOf("Parent")).toBeLessThan(text.indexOf("Side chats"));
  expect(text.indexOf("Forks")).toBeLessThan(text.indexOf("Other branches"));
});

it("opens a branch in its own environment once, after the sheet has closed", async () => {
  vi.useFakeTimers();
  try {
    await using sheet = await render();
    await sheet.press("Open fork, Fork · Working");
    await sheet.press("Open side, Side chat");
    expect(sheet.open()).toBe(false);
    expect(harness.openThread).not.toHaveBeenCalled();
    await sheet.press("Native dismissal");
    expect(sheet.onClose).toHaveBeenCalledOnce();
    expect(harness.openThread).toHaveBeenCalledExactlyOnceWith({
      environmentId: threadRef.environmentId,
      threadId: ThreadId.make("fork"),
    });
    // The fallback timer finds the dismissal already done.
    await act(async () => vi.runAllTimers());
    expect(harness.openThread).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("opens after the fallback when the native dismissal callback never comes", async () => {
  vi.useFakeTimers();
  try {
    await using sheet = await render();
    await sheet.press("Open parent, Forked from");
    await act(async () => vi.runAllTimers());
    expect(harness.openThread).toHaveBeenCalledExactlyOnceWith({
      environmentId: threadRef.environmentId,
      threadId: ThreadId.make("parent"),
    });
  } finally {
    vi.useRealTimers();
  }
});

it("cancels the open when the screen loses focus before the sheet closes", async () => {
  await using sheet = await render();
  await sheet.press("Open side, Side chat");
  await act(async () => harness.onBlur?.());
  await sheet.press("Native dismissal");
  expect(sheet.onClose).toHaveBeenCalledOnce();
  expect(harness.openThread).not.toHaveBeenCalled();
});

it("cancels a queued open when the app goes inactive and returns before dismissal", async () => {
  await using sheet = await render();
  await sheet.press("Open side, Side chat");
  expect(sheet.open()).toBe(false);
  harness.appActive = false;
  await act(async () => harness.onAppState?.());
  harness.appActive = true;
  await act(async () => harness.onAppState?.());
  await sheet.press("Native dismissal");
  expect(sheet.onClose).toHaveBeenCalledOnce();
  expect(harness.openThread).not.toHaveBeenCalled();
});

it("ignores a row tap while its screen is not focused", async () => {
  harness.focused = false;
  await using sheet = await render();
  await sheet.press("Open side, Side chat");
  expect(sheet.open()).toBe(true);
  await sheet.press("Native dismissal");
  expect(harness.openThread).not.toHaveBeenCalled();
});

it("follows the hosting route's focus inside a split view", async () => {
  let hostFocused = false;
  await using sheet = await render({
    isFocused: () => hostFocused,
    addListener: () => () => {},
  });
  await sheet.press("Open side, Side chat");
  expect(sheet.open()).toBe(true);
  hostFocused = true;
  await sheet.press("Open side, Side chat");
  await sheet.press("Native dismissal");
  expect(harness.openThread).toHaveBeenCalledOnce();
});

it("shows loading while the first read is pending and nothing is known", async () => {
  harness.read = read(EMPTY_THREAD_LINEAGE, { data: null, isPending: true });
  await using sheet = await render();
  expect(sheet.container.textContent).toContain("Loading lineage…");
});

it("hides cached lineage while read access is being confirmed", async () => {
  harness.read = { ...read(FULL, { data: null, isPending: true }), canRead: false };
  await using sheet = await render();
  expect(sheet.container.textContent).toContain("Loading lineage…");
  expect(sheet.container.querySelector("button[aria-label^='Open ']")).toBeNull();
});

it("cancels a queued branch open when read access is lost during dismissal", async () => {
  await using sheet = await render();
  await sheet.press("Open side, Side chat");
  harness.readScope = false;
  try {
    await sheet.press("Native dismissal");
    expect(harness.openThread).not.toHaveBeenCalled();
  } finally {
    harness.readScope = true;
  }
});

it("names the next step when the thread has no lineage", async () => {
  harness.read = read(EMPTY_THREAD_LINEAGE);
  await using sheet = await render();
  expect(sheet.container.textContent).toContain("No parent, forks or side chats yet.");
});

it("keeps known branches beside a failed read and retries it", async () => {
  harness.read = read(FULL, { data: null, error: "Socket closed", failure: new Error("x") });
  await using sheet = await render();
  expect(sheet.container.textContent).toContain("Could not load every branch. Socket closed");
  expect(sheet.container.querySelector('[aria-label="Open side, Side chat"]')).not.toBeNull();
  await sheet.press("Try again");
  expect(harness.refresh).toHaveBeenCalledOnce();
});

it("shows no rows or actions once the device can no longer read the thread", async () => {
  harness.read = read(FULL, {
    data: null,
    error: "Missing scope",
    failure: new EnvironmentAuthorizationError({
      message: "Missing scope",
      requiredScope: AuthOrchestrationReadScope,
    }),
  });
  await using sheet = await render();
  expect(sheet.container.textContent).toContain("This device can no longer read this thread.");
  expect(sheet.container.querySelector("button[aria-label^='Open ']")).toBeNull();
});

it("says a parent without a row is loading, then unavailable once the read settles", async () => {
  const missingParent = { ...FULL, parent: null };
  harness.read = read(missingParent, { data: null, isPending: true });
  {
    await using sheet = await render();
    expect(sheet.container.textContent).toContain("Loading parent…");
  }
  harness.read = read(missingParent);
  await using sheet = await render();
  expect(sheet.container.textContent).toContain("Parent thread unavailable on this device");
  expect(sheet.container.querySelector("button[aria-label^='Open parent']")).toBeNull();
});
