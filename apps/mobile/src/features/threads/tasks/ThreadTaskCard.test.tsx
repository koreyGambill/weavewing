import {
  EnvironmentId,
  ThreadId,
  ThreadWorkspaceError,
  type ListItem,
  type WaitingItemContextRecord,
} from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  cardsOn: true,
  canAct: true,
  loaded: true,
  items: [] as ListItem[],
  revision: 7,
  update: vi.fn(),
  inComposer: new Set<string>(),
  added: [] as WaitingItemContextRecord[],
  removed: [] as string[],
  formField: { onFocus: vi.fn(), onBlur: vi.fn() },
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: string) => (atom === "permission" ? harness.canAct : true),
}));
vi.mock("@weave/client-runtime/state/runtime", () => ({
  isAtomCommandInterrupted: () => false,
  squashAtomCommandFailure: (result: { error: unknown }) => result.error,
}));
vi.mock("../chatFormField", () => ({
  useChatFormField: () => ({ field: harness.formField, actions: {} }),
}));
vi.mock("react-native", () => ({
  Pressable: (props: {
    children: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  AppTextInput: (props: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (text: string) => void;
    onFocus?: () => void;
  }) => (
    <>
      <output aria-label={props.accessibilityLabel} tabIndex={0} onFocus={props.onFocus}>
        {props.value}
      </output>
      <button type="button" onClick={() => props.onChangeText("No longer needed")}>
        Type reason
      </button>
    </>
  ),
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: (props: {
    label: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel ?? props.label}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p role="alert">{message}</p>,
}));
vi.mock("../../../lib/scopedEntities", () => ({ scopedThreadKey: () => "env:chat" }));
vi.mock("../../../state/thread-checklist", () => ({
  updateThreadChecklist: { permissionAtom: () => "permission" },
  useLinkStates: () => [],
}));
vi.mock("../../../state/thread-questions", () => ({
  useWaitingCardsEnabled: () => harness.cardsOn,
  useThreadQuestionsWorkspace: () => ({
    workspace: harness.loaded ? { revision: harness.revision, items: harness.items } : null,
    error: null,
  }),
}));
vi.mock("../../../state/use-atom-command", () => ({ useAtomCommand: () => harness.update }));
vi.mock("../../../state/use-composer-drafts", () => ({ composerDraftsLoadedAtom: "loaded" }));
vi.mock("../PendingUserInputCard", () => ({
  QuestionText: ({ markdown }: { markdown: string }) => <article>{markdown}</article>,
}));
vi.mock("../waiting/waitingItemDiscuss", () => ({
  useWaitingItemKeysInComposer: () => harness.inComposer,
  addWaitingItemDiscuss: (_key: string, record: WaitingItemContextRecord) => {
    harness.added.push(record);
    return true;
  },
  removeWaitingItemDiscuss: (_key: string, _kind: string, id: string) => harness.removed.push(id),
}));

import { ThreadTaskHistory, WaitingTaskCard } from "./ThreadTaskCard";
import { ThreadTaskChatRows } from "./ThreadTaskChatRows";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };

const task = (ref: string, change: Partial<ListItem> = {}): ListItem => ({
  id: `item-${ref}`,
  ref,
  text: `Rotate key ${ref}`,
  state: "open",
  owner: "you",
  createdAt: "2026-01-01T00:00:00.000Z",
  doneAt: null,
  details: "1. Open the console\n2. Press Rotate",
  parentId: null,
  links: [],
  ...change,
});

async function render(node: ReactNode) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(node));
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (entry) => entry.getAttribute("aria-label") === label || entry.textContent === label,
    );
  return {
    container,
    button,
    press: (label: string) =>
      act(async () => {
        const found = button(label);
        if (found === undefined) throw new Error(`No button ${label}`);
        found.click();
      }),
    rerender: (next: ReactNode) => act(async () => root.render(next)),
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

const card = (onLeave?: () => void) => (
  <WaitingTaskCard
    threadRef={threadRef}
    taskRef="T1"
    workspaceRoot={null}
    {...(onLeave === undefined ? {} : { onLeave })}
  />
);
const written = (change: object) => ({
  environmentId: "env",
  input: {
    threadId: "chat",
    expectedRevision: harness.revision,
    changes: [{ id: "item-T1", ...change }],
  },
});

beforeEach(() => {
  harness.formField.onFocus.mockClear();
  harness.cardsOn = true;
  harness.canAct = true;
  harness.loaded = true;
  harness.items = [task("T1")];
  // Past what the previous test wrote from, as the server's list is after every write.
  harness.revision += 1;
  harness.update.mockReset().mockResolvedValue({ _tag: "Success" });
  harness.inComposer = new Set();
  harness.added = [];
  harness.removed = [];
});

it("shows the steps and marks the task done at the revision it was read", async () => {
  await using view = await render(card());
  expect(view.container.querySelector("article")?.textContent).toContain("Press Rotate");
  await view.press("Done: T1");
  expect(harness.update).toHaveBeenCalledExactlyOnceWith(written({ state: "done" }));
  expect(harness.removed).toEqual(["item-T1"]);
});

it("keeps the reference in the message and says why when the list changed first", async () => {
  harness.update.mockResolvedValue({
    _tag: "Failure",
    error: new ThreadWorkspaceError({ code: "conflict", message: "stale", currentRevision: 8 }),
  });
  await using view = await render(card());
  await view.press("Dismiss T1");
  await view.press("Dismiss T1 now");
  expect(harness.update).toHaveBeenCalledExactlyOnceWith(written({ state: "dropped" }));
  expect(harness.removed).toEqual([]);
  expect(view.container.querySelector('[role="alert"]')?.textContent).toBe(
    "The list changed while saving T1. Check it and try again.",
  );
});

it("writes a task once however fast it is tapped and however many cards show it", async () => {
  let answer = (_result: unknown) => {};
  harness.update.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  await using view = await render(
    <>
      {card()}
      {card()}
    </>,
  );
  const [first, second] = [...view.container.querySelectorAll("button")].filter(
    (entry) => entry.getAttribute("aria-label") === "Done: T1",
  );
  // Both cards and a repeat, before React has redrawn anything.
  await act(async () => {
    first?.click();
    second?.click();
    first?.click();
  });
  expect(harness.update).toHaveBeenCalledOnce();
  expect([first?.disabled, second?.disabled]).toEqual([true, true]);
  // The write landed but the cards still show the list it was made from.
  await act(async () => answer({ _tag: "Success" }));
  await act(async () => second?.click());
  expect(harness.update).toHaveBeenCalledOnce();
});

it("saves a dismissal and its reason together, and closes nothing before that", async () => {
  await using view = await render(card());
  await view.press("Dismiss T1");
  expect(harness.update).not.toHaveBeenCalled();
  await view.press("Type reason");
  await view.press("Dismiss T1 now");
  expect(harness.update).toHaveBeenCalledExactlyOnceWith(
    written({ state: "dropped", note: "No longer needed" }),
  );
});

it("tells the chat when a reason takes the keyboard, to dismiss a task or after it closed", async () => {
  const focusReason = (view: { container: HTMLElement }) =>
    act(async () =>
      view.container
        .querySelector<HTMLElement>("output")
        ?.dispatchEvent(new FocusEvent("focusin", { bubbles: true })),
    );
  {
    await using view = await render(card());
    await view.press("Dismiss T1");
    await focusReason(view);
    expect(harness.formField.onFocus).toHaveBeenCalledOnce();
  }
  harness.items = [task("T1", { state: "dropped", settledBy: "user" })];
  await using view = await render(card());
  await view.press("T1: Rotate key T1. Dismissed");
  await view.press("Add why T1 was dismissed");
  await focusReason(view);
  expect(harness.formField.onFocus).toHaveBeenCalledTimes(2);
});

it("puts a reference in the message and leaves the sheet, and takes it out again", async () => {
  const onLeave = vi.fn();
  {
    await using view = await render(card(onLeave));
    await view.press("Discuss T1");
  }
  expect(harness.added).toMatchObject([{ itemKind: "task", key: "item-T1", ref: "T1" }]);
  expect(onLeave).toHaveBeenCalledOnce();
  harness.inComposer = new Set(["item-T1"]);
  await using view = await render(card(onLeave));
  expect(view.container.textContent).toContain("In composer");
  await view.press("Remove T1 from your message");
  expect(harness.removed).toEqual(["item-T1"]);
  expect(harness.update).not.toHaveBeenCalled();
});

it("reopens a dismissed task and saves why it was dismissed", async () => {
  harness.items = [task("T1", { state: "dropped", settledBy: "user" })];
  await using view = await render(card());
  expect(view.container.querySelector("article")).toBeNull();
  await view.press("T1: Rotate key T1. Dismissed");
  expect(view.container.querySelector("article")).not.toBeNull();
  await view.press("Add why T1 was dismissed");
  await view.press("Type reason");
  await view.press("Save why T1 was dismissed");
  expect(harness.update).toHaveBeenLastCalledWith(written({ note: "No longer needed" }));
  harness.revision += 1;
  await view.rerender(card());
  await view.press("Reopen T1");
  expect(harness.update).toHaveBeenLastCalledWith(written({ state: "open" }));
});

it("only reads for a connection that cannot change tasks", async () => {
  harness.canAct = false;
  await using view = await render(card());
  expect(
    ["Dismiss T1", "Discuss T1", "Done: T1"].map((name) => view.button(name)?.disabled),
  ).toEqual([true, true, true]);
  expect(view.container.textContent).toContain("This connection cannot change tasks.");
});

it("lists only the user's closed tasks in history, last closed first", async () => {
  harness.items = [
    task("T1", { state: "done", userChangedAt: "2026-01-02T00:00:00.000Z" }),
    task("T2"),
    task("T3", { state: "dropped", userChangedAt: "2026-01-03T00:00:00.000Z" }),
    task("T4", { state: "done", owner: "agent" }),
  ];
  await using view = await render(<ThreadTaskHistory threadRef={threadRef} workspaceRoot={null} />);
  expect(
    [...view.container.querySelectorAll("button")]
      .map((entry) => entry.getAttribute("aria-label"))
      .filter((label) => label?.startsWith("Reopen")),
  ).toEqual(["Reopen T3", "Reopen T1"]);
});

it("shows a card per filed task in chat, and the tool row until they can show", async () => {
  const rows = (
    <ThreadTaskChatRows
      threadRef={threadRef}
      taskRefs={["T1", "T9"]}
      workspaceRoot={null}
      renderToolRow={() => <p>Tool row</p>}
    />
  );
  {
    await using view = await render(rows);
    expect(view.button("Done: T1")).toBeDefined();
    expect(view.container.textContent).toContain("T9 is no longer in the list.");
    expect(view.container.textContent).not.toContain("Tool row");
  }
  harness.loaded = false;
  {
    await using view = await render(rows);
    expect(view.container.textContent).toBe("Tool row");
  }
  harness.loaded = true;
  harness.cardsOn = false;
  await using view = await render(rows);
  expect(view.container.textContent).toBe("Tool row");
});
