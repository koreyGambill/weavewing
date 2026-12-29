import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

type Request = { readonly start?: { entryId: string; occurrence: number }; offset?: number };

const harness = vi.hoisted(() => ({
  jumps: [] as string[],
  search: (_input: unknown): unknown => null,
  answers: new Map<string, unknown>(),
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: (props: { children?: ReactNode; onPress: () => void }) => (
    <button type="button" onClick={props.onPress}>
      {props.children}
    </button>
  ),
  AccessibilityInfo: { announceForAccessibility: () => undefined },
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/IconButton", () => ({
  IconButton: (props: { accessibilityLabel: string; disabled?: boolean; onPress: () => void }) => (
    <button type="button" disabled={props.disabled} onClick={props.onPress}>
      {props.accessibilityLabel}
    </button>
  ),
}));
vi.mock("../../components/ui/SearchField", () => ({
  SearchField: (props: { onChangeText: (text: string) => void }) => (
    <button type="button" onClick={() => props.onChangeText("release")}>
      type
    </button>
  ),
}));
vi.mock("../../state/orchestration", () => ({
  orchestrationEnvironment: { threadFind: ({ input }: { input: unknown }) => input },
}));
vi.mock("../../state/queries", () => ({ useDebouncedValue: (value: unknown) => value }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (input: unknown) => {
    const key = JSON.stringify(input);
    if (input !== null && !harness.answers.has(key))
      harness.answers.set(key, { value: harness.search(input) });
    return { successResult: harness.answers.get(key) ?? null, error: null, refresh: () => {} };
  },
}));
vi.mock("./threadMessageJump", () => ({
  requestThreadMessageJump: (_key: string, id: string) => harness.jumps.push(id),
}));

import { appAtomRegistry } from "../../state/atom-registry";
import {
  closeThreadFind,
  openThreadFind,
  openThreadFindOnQuery,
  setThreadFindQuery,
  useThreadFindOpen,
} from "./threadFind";
import { ThreadFindBar } from "./ThreadFindBar";

/** Matches in `entries`, one each, counted from where the request starts, as the server does. */
function matchesIn(thread: readonly string[], entries: readonly string[]) {
  return ({ start, offset = 0 }: Request) => {
    const from = start === undefined ? 0 : thread.indexOf(start.entryId);
    const before = entries.filter((id) => thread.indexOf(id) < from).length;
    const total = entries.length;
    const activeIndex = total === 0 ? 0 : (((before + offset) % total) + total) % total;
    const entryId = entries[activeIndex];
    return {
      totalMatches: total,
      activeIndex,
      match: entryId === undefined ? null : { entryId, runId: null, occurrence: 0 },
    };
  };
}

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("chat");
const thread = ["m1", "m2", "m3", "m4", "m5"];
let unmount = async () => {};

async function render(loaded: readonly string[], visible: string) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const feed = loaded.map((id) => ({ type: "message", id })) as never;
  const list = {
    anchorVisibleContent: () => ({ key: visible, offset: 0 }),
    getState: () => ({ data: feed }),
  };
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ThreadFindBar
          environmentId={environmentId}
          threadId={threadId}
          feed={feed}
          listRef={{ current: list as never }}
          top={0}
        />
      </RegistryContext.Provider>,
    ),
  );
  unmount = () => act(async () => root.unmount());
  const press = (label: string) =>
    act(async () =>
      [...container.querySelectorAll("button")].find((it) => it.textContent === label)!.click(),
    );
  return { container, press };
}

afterEach(async () => {
  await unmount();
  harness.jumps.length = 0;
  harness.answers.clear();
});

it("goes to the closest match above when nothing follows, and steps both ways around", async () => {
  harness.search = matchesIn(thread, ["m1", "m2", "m3"]) as never;
  const { container, press } = await render(["m3", "m4", "m5"], "m4");
  expect(container.textContent).toBe("");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  expect(container.textContent).toContain("3/3");
  expect(harness.jumps).toEqual(["m3"]);

  await press("Previous match");
  expect(container.textContent).toContain("2/3");
  await press("Next match");
  await press("Next match");
  expect(container.textContent).toContain("1/3");
  expect(harness.jumps).toEqual(["m3", "m2", "m3", "m1"]);

  await press("Close search");
  expect(container.textContent).toBe("");
});

it("starts with the match in front of the reader and says when there is none", async () => {
  harness.search = matchesIn(thread, ["m1", "m5"]) as never;
  const { container, press } = await render(thread, "m4");
  await act(async () => openThreadFind("env:chat"));
  await press("type");
  expect(harness.jumps).toEqual(["m5"]);

  harness.answers.clear();
  harness.search = matchesIn(thread, []) as never;
  await act(async () => openThreadFindOnQuery("env:chat", { query: "zebra" }));
  expect(container.textContent).toContain("0/0");
  expect(container.textContent).toContain("Searches messages, not tool output");
  expect(harness.jumps).toEqual(["m5"]);
});

it("goes on from the message a list search opened, without opening it twice", async () => {
  harness.search = matchesIn(thread, ["m2", "m4"]) as never;
  openThreadFindOnQuery("env:chat", {
    query: "release",
    start: { entryId: "m2", occurrence: 0 },
  });
  const { container, press } = await render(["m4", "m5"], "m5");
  expect(container.textContent).toContain("1/2");
  expect(harness.jumps).toEqual([]);
  await press("Next match");
  expect(harness.jumps).toEqual(["m4"]);
});

it("tells the rest of the chat once that its own search is open, not at each letter", async () => {
  const seen: Array<boolean> = [];
  function Chat() {
    seen.push(useThreadFindOpen("env:chat"));
    return null;
  }
  const root = createRoot(document.createElement("div"));
  unmount = () => act(async () => root.unmount());
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <Chat />
      </RegistryContext.Provider>,
    ),
  );
  await act(async () => openThreadFind("env:other"));
  expect(seen).toEqual([false]);
  await act(async () => openThreadFind("env:chat"));
  await act(async () => setThreadFindQuery("env:chat", "re", undefined));
  await act(async () => setThreadFindQuery("env:chat", "release", undefined));
  await act(async () => closeThreadFind("env:chat"));
  expect(seen).toEqual([false, true, false]);
});
