import {
  EnvironmentId,
  MESSAGE_BOOKMARK_NOTE_MAX_LENGTH,
  MessageId,
  ThreadId,
  type MessageFollowUp,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  data: [] as MessageFollowUp[],
  notes: true,
  reminders: false,
  canWrite: true,
  questions: true,
  pickedAt: "2026-12-01T09:00:00.000Z",
  update: vi.fn(),
  refresh: vi.fn(),
  alert: vi.fn(),
  appStateListeners: new Set<(state: string) => void>(),
}));

vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_event: "change", listener: (state: string) => void) => {
      harness.appStateListeners.add(listener);
      return { remove: () => harness.appStateListeners.delete(listener) };
    },
  },
  View: (props: { children?: ReactNode }) => <div>{props.children}</div>,
  Pressable: (props: {
    accessibilityLabel?: string;
    accessibilityState?: { selected: boolean };
    disabled?: boolean;
    onPress?: () => void;
    children?: ReactNode;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      aria-pressed={props.accessibilityState?.selected}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { children?: ReactNode; accessibilityRole?: string }) => (
    <span role={props.accessibilityRole}>{props.children}</span>
  ),
  AppTextInput: (props: {
    accessibilityLabel?: string;
    editable?: boolean;
    value: string;
    onChangeText: (text: string) => void;
  }) => (
    <textarea
      aria-label={props.accessibilityLabel}
      readOnly={props.editable === false}
      value={props.value}
      onChange={(event) => props.onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button
      type="button"
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onPress}
    />
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: harness.alert }));
vi.mock("../../components/ui/FitSheet", () => ({
  FitSheet: (props: { children?: ReactNode }) => props.children,
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: (props: { children?: ReactNode }) => props.children,
}));
vi.mock("../../state/message-follow-ups", () => ({
  updateMessageFollowUp: {},
  useThreadMessageFollowUps: () => ({
    modern: true,
    questions: harness.questions,
    notes: harness.notes,
    reminders: harness.reminders,
    supported: true,
    canWrite: harness.canWrite,
    query: { data: harness.data, refresh: harness.refresh },
  }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => harness.update }));
vi.mock("./CustomSnoozeSheet", () => ({
  CustomSnoozeSheet: (props: {
    title?: string;
    onSnooze: (at: string) => void;
    onClose: () => void;
  }) => (
    <button
      type="button"
      aria-label={`Pick for ${props.title}`}
      onClick={() => {
        props.onSnooze(harness.pickedAt);
        props.onClose();
      }}
    />
  ),
}));

import {
  MessageFollowUpButton,
  QuestionFollowUpButton,
  ThreadFollowUpsSheet,
  useActiveThreadFollowUps,
} from "./ThreadFollowUps";

const environmentId = EnvironmentId.make("test-env");
const bookmarkIn = (threadId: ThreadId, note?: string) =>
  ({
    id: "bookmark-1",
    threadId,
    messageId: MessageId.make(`message-${threadId}`),
    role: "assistant",
    todo: false,
    threadTitle: "Example",
    excerpt: "Read this again",
    flaggedAt: "2026-11-28T00:00:00.000Z",
    ...(note === undefined ? {} : { note }),
    doneAt: null,
  }) satisfies MessageFollowUp;

async function renderSheet(threadId: ThreadId) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const show = (id: ThreadId) =>
    act(async () =>
      root.render(
        <ThreadFollowUpsSheet
          kind="bookmark"
          environmentId={environmentId}
          threadId={id}
          onClose={() => {}}
        />,
      ),
    );
  await show(threadId);
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const editor = () => container.querySelector<HTMLTextAreaElement>("textarea");
  const type = (text: string) =>
    act(async () => {
      const field = editor()!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        field,
        text,
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const press = (label: string) => act(async () => button(label)?.click());
  return {
    show,
    button,
    editor,
    type,
    press,
    container,
    error: () => container.querySelector('[role="alert"]')?.textContent ?? null,
    dismiss: () => act(async () => root.render(null)),
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("hides mark controls when the message belongs to a different thread", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const environmentId = EnvironmentId.make("test-env");
  const threadId = ThreadId.make("fork");
  const sourceThreadId = ThreadId.make("source");
  const messageId = MessageId.make("inherited-message");
  try {
    await act(async () => {
      root.render(
        <>
          <MessageFollowUpButton
            {...{ environmentId, threadId, sourceThreadId, messageId }}
            role="user"
          />
          <MessageFollowUpButton
            {...{ environmentId, threadId, sourceThreadId, messageId }}
            role="assistant"
          />
        </>,
      );
    });
    expect(container.querySelector("button")).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

it("makes an existing whole-message bookmark a to-do without creating a second bookmark", async () => {
  const environmentId = EnvironmentId.make("test-env");
  const threadId = ThreadId.make("test-thread");
  const messageId = MessageId.make("test-message");
  const bookmark = {
    id: "existing-bookmark",
    threadId,
    messageId,
    role: "assistant",
    todo: false,
    threadTitle: "Example",
    excerpt: "Follow this up next time",
    flaggedAt: "2026-11-28T00:00:00.000Z",
    note: "Keep this note",
    doneAt: null,
  } satisfies MessageFollowUp;
  harness.data = [bookmark];
  harness.update.mockResolvedValue({ _tag: "Success" });
  harness.refresh.mockImplementation(() => {
    harness.data = [{ ...bookmark, todo: true }];
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () =>
    root.render(
      <MessageFollowUpButton
        environmentId={environmentId}
        threadId={threadId}
        sourceThreadId={threadId}
        messageId={messageId}
        role="assistant"
      />,
    );

  try {
    await act(async () => render());
    const flag = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Flag for follow-up"]',
    );
    const save = container.querySelector<HTMLButtonElement>('button[aria-label="Remove bookmark"]');
    expect(flag?.getAttribute("aria-pressed")).toBe("false");
    expect(save?.getAttribute("aria-pressed")).toBe("true");

    await act(async () => flag?.click());
    expect(harness.update).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { threadId, messageId, action: "todo", bookmarkId: bookmark.id },
    });
    expect(flag?.getAttribute("aria-pressed")).toBe("true");
    expect(save?.getAttribute("aria-pressed")).toBe("false");

    harness.refresh.mockImplementation(() => {
      harness.data = [bookmark];
    });
    await act(async () => save?.click());
    expect(harness.update).toHaveBeenLastCalledWith({
      environmentId,
      input: { threadId, messageId, action: "untodo", bookmarkId: bookmark.id },
    });
    expect(save?.getAttribute("aria-pressed")).toBe("true");

    harness.update.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(new Error("This message is no longer available.")),
    });
    await act(async () => save?.click());
    expect(harness.alert).toHaveBeenCalledWith(
      "Could not update bookmark",
      "This message is no longer available.",
    );
    expect(save?.getAttribute("aria-pressed")).toBe("true");
  } finally {
    await act(async () => root.unmount());
  }
});

it("saves, keeps on failure, cancels and removes a bookmark note", async () => {
  const threadId = ThreadId.make("notes-thread");
  const bookmark = bookmarkIn(threadId, "First thought");
  harness.notes = true;
  harness.data = [bookmark];
  harness.update.mockReset();
  harness.alert.mockReset();
  harness.refresh.mockReset();
  await using sheet = await renderSheet(threadId);
  const input = (note: string) => ({
    environmentId,
    input: {
      threadId,
      messageId: bookmark.messageId,
      action: "note",
      bookmarkId: bookmark.id,
      note,
    },
  });

  await sheet.press("Edit note");
  expect(sheet.editor()?.value).toBe("First thought");
  await sheet.type("Second thought");
  await sheet.press("Cancel");
  expect(sheet.editor()).toBeNull();
  expect(harness.update).not.toHaveBeenCalled();

  await sheet.press("Edit note");
  expect(sheet.editor()?.value).toBe("First thought");
  await sheet.type("Second thought");
  harness.update.mockResolvedValueOnce({
    _tag: "Failure",
    cause: Cause.fail(new Error("Bookmark not found.")),
  });
  await sheet.press("Save");
  expect(harness.update).toHaveBeenLastCalledWith(input("Second thought"));
  expect(sheet.error()).toContain("Bookmark not found.");
  expect(harness.alert).not.toHaveBeenCalled();
  expect(sheet.editor()?.value).toBe("Second thought");
  expect(harness.refresh).not.toHaveBeenCalled();

  harness.update.mockResolvedValueOnce({ _tag: "Success" });
  await sheet.press("Save");
  expect(harness.update).toHaveBeenCalledTimes(2);
  expect(harness.refresh).toHaveBeenCalledOnce();
  expect(sheet.editor()).toBeNull();

  await sheet.press("Edit note");
  harness.update.mockResolvedValueOnce({ _tag: "Success" });
  await sheet.press("Remove note");
  expect(harness.update).toHaveBeenLastCalledWith(input(""));
  expect(sheet.editor()).toBeNull();

  await sheet.press("Edit note");
  await sheet.type("x".repeat(MESSAGE_BOOKMARK_NOTE_MAX_LENGTH + 1));
  expect(sheet.button("Save")?.disabled).toBe(true);
});

it("offers bookmark note editing only where the server keeps notes", async () => {
  const threadId = ThreadId.make("old-server-thread");
  harness.data = [bookmarkIn(threadId, "Kept")];
  harness.notes = false;
  await using sheet = await renderSheet(threadId);
  expect(sheet.button("Edit note")).toBeNull();
  harness.notes = true;
  await sheet.show(threadId);
  await sheet.press("Edit note");
  expect(sheet.editor()?.value).toBe("Kept");

  harness.notes = false;
  await sheet.show(threadId);
  expect(sheet.editor()).toBeNull();
  expect(sheet.button("Save")).toBeNull();
  harness.notes = true;
});

it("keeps an unsaved note with its own thread across a thread switch", async () => {
  const first = ThreadId.make("first-thread");
  const second = ThreadId.make("second-thread");
  harness.notes = true;
  harness.data = [bookmarkIn(first)];
  harness.update.mockReset();
  let finishSave: (result: { _tag: "Success" }) => void = () => {};
  harness.update.mockImplementationOnce(() => new Promise((resolve) => (finishSave = resolve)));
  await using sheet = await renderSheet(first);

  await sheet.press("Add note");
  await sheet.type("For the first thread");
  await sheet.press("Save");
  expect(sheet.editor()?.readOnly).toBe(true);

  harness.data = [bookmarkIn(second)];
  await sheet.show(second);
  expect(sheet.editor()).toBeNull();
  await act(async () => finishSave({ _tag: "Success" }));
  await sheet.press("Add note");
  expect(sheet.editor()?.value).toBe("");
  await sheet.type("Unsaved");

  harness.data = [bookmarkIn(first)];
  await sheet.show(first);
  expect(sheet.editor()).toBeNull();
});

it("lets another bookmark be edited if a refresh removes the active bookmark", async () => {
  const threadId = ThreadId.make("refresh-thread");
  const edited = bookmarkIn(threadId);
  const remaining = { ...bookmarkIn(threadId, "Still here"), id: "remaining-bookmark" };
  harness.notes = true;
  harness.data = [edited, remaining];
  await using sheet = await renderSheet(threadId);
  await sheet.press("Add note");
  await sheet.type("Local draft");

  harness.data = [remaining];
  await sheet.show(threadId);
  expect(sheet.editor()).toBeNull();
  await sheet.press("Edit note");
  expect(sheet.editor()?.value).toBe("Still here");
});

it("leaves the current chat quiet when a dismissed sheet's save fails", async () => {
  const threadId = ThreadId.make("dismissed-thread");
  harness.notes = true;
  harness.data = [bookmarkIn(threadId)];
  harness.update.mockReset();
  harness.alert.mockReset();
  const reject = { _tag: "Failure", cause: Cause.fail(new Error("Bookmark not found.")) } as const;
  let finishSave: (result: typeof reject) => void = () => {};
  harness.update.mockImplementationOnce(() => new Promise((resolve) => (finishSave = resolve)));
  await using sheet = await renderSheet(threadId);
  await sheet.press("Add note");
  await sheet.type("A note from the dismissed sheet");
  await sheet.press("Save");
  expect(sheet.editor()?.readOnly).toBe(true);
  await sheet.dismiss();

  await act(async () => finishSave(reject));
  expect(sheet.error()).toBeNull();
  expect(harness.alert).not.toHaveBeenCalled();
});

type AlertButton = { readonly text: string; readonly onPress?: () => void };
const pressAlertButton = (text: string) =>
  act(async () => {
    const buttons = harness.alert.mock.lastCall?.[2] as ReadonlyArray<AlertButton> | undefined;
    buttons?.find((button) => button.text === text)?.onPress?.();
  });

it("sets, reschedules and removes one bookmark's reminder", async () => {
  const threadId = ThreadId.make("reminder-thread");
  const bookmark = bookmarkIn(threadId);
  harness.reminders = true;
  harness.canWrite = true;
  harness.data = [bookmark];
  harness.update.mockReset();
  harness.alert.mockReset();
  harness.update.mockResolvedValue({ _tag: "Success" });
  const target = { threadId, messageId: bookmark.messageId, bookmarkId: bookmark.id };
  await using sheet = await renderSheet(threadId);

  await sheet.press("Set reminder");
  await sheet.press("Pick for Remind me");
  expect(harness.update).toHaveBeenLastCalledWith({
    environmentId,
    input: { ...target, action: "remind", remindAt: "2026-12-01T09:00:00.000Z" },
  });

  harness.data = [{ ...bookmark, remindAt: "2026-12-01T09:00:00.000Z" }];
  await sheet.show(threadId);
  expect(sheet.button("Set reminder")).toBeNull();
  await sheet.press("Change or remove reminder");
  harness.pickedAt = "2026-12-02T09:00:00.000Z";
  await pressAlertButton("Change");
  await sheet.press("Pick for Remind me");
  expect(harness.update).toHaveBeenLastCalledWith({
    environmentId,
    input: { ...target, action: "remind", remindAt: "2026-12-02T09:00:00.000Z" },
  });

  await sheet.press("Change or remove reminder");
  await pressAlertButton("Remove reminder");
  expect(harness.update).toHaveBeenLastCalledWith({
    environmentId,
    input: { ...target, action: "remind" },
  });
  harness.reminders = false;
});

it("offers no reminder without server support or permission to change bookmarks", async () => {
  const threadId = ThreadId.make("quiet-thread");
  harness.data = [{ ...bookmarkIn(threadId), remindAt: "2026-12-01T09:00:00.000Z" }];
  harness.reminders = false;
  harness.canWrite = true;
  await using sheet = await renderSheet(threadId);
  expect(sheet.button("Change or remove reminder")).toBeNull();

  harness.reminders = true;
  harness.canWrite = false;
  await sheet.show(threadId);
  expect(sheet.button("Change or remove reminder")).toBeNull();
  harness.reminders = false;
  harness.canWrite = true;
});

it("lists only open marks with Snooze, and keeps snoozed ones reachable to unsnooze", async () => {
  const threadId = ThreadId.make("marks-thread");
  const todo = (id: string, overrides: Partial<MessageFollowUp> = {}) =>
    ({
      ...bookmarkIn(threadId),
      id,
      messageId: MessageId.make(`message-${id}`),
      todo: true,
      excerpt: `To-do ${id}`,
      ...overrides,
    }) satisfies MessageFollowUp;
  harness.reminders = true;
  harness.canWrite = true;
  harness.data = [
    todo("open"),
    todo("snoozed", { remindAt: "2999-01-01T00:00:00.000Z" }),
    todo("done", { doneAt: "2026-11-29T00:00:00.000Z" }),
  ];
  harness.update.mockReset();
  harness.update.mockResolvedValue({ _tag: "Success" });
  harness.alert.mockReset();
  const container = document.createElement("div");
  const root = createRoot(container);
  const press = (label: string) =>
    act(async () =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.click(),
    );
  try {
    await act(async () =>
      root.render(
        <ThreadFollowUpsSheet
          kind="todo"
          marks
          environmentId={environmentId}
          threadId={threadId}
          onClose={() => {}}
        />,
      ),
    );
    expect(container.textContent).toContain("To-do open");
    expect(container.textContent).not.toContain("To-do snoozed");
    expect(container.textContent).not.toContain("To-do done");

    await press("Snooze");
    await press("Pick for Snooze until");
    expect(harness.update).toHaveBeenLastCalledWith({
      environmentId,
      input: {
        threadId,
        messageId: MessageId.make("message-open"),
        action: "remind",
        bookmarkId: "open",
        remindAt: harness.pickedAt,
      },
    });

    await press("Show snoozed and done");
    expect(container.textContent).toContain("To-do snoozed");
    expect(container.textContent).toContain("To-do done");
    await press("Change or unsnooze");
    const [title, , buttons] = harness.alert.mock.lastCall as [
      string,
      string,
      ReadonlyArray<{ text: string; onPress?: () => void }>,
    ];
    expect(title).toBe("Snoozed");
    await act(async () => buttons.find((button) => button.text === "Unsnooze")?.onPress?.());
    expect(harness.update).toHaveBeenLastCalledWith({
      environmentId,
      input: {
        threadId,
        messageId: MessageId.make("message-snoozed"),
        action: "remind",
        bookmarkId: "snoozed",
      },
    });
  } finally {
    harness.reminders = false;
    await act(async () => root.unmount());
  }
});

async function renderActiveMarks(remindAt: string) {
  const threadId = ThreadId.make("clock-thread");
  harness.data = [
    {
      ...bookmarkIn(threadId),
      id: "snoozed",
      todo: true,
      excerpt: "Snoozed to-do",
      remindAt,
    },
  ];
  const container = document.createElement("div");
  const root = createRoot(container);
  function ActiveMarks() {
    const active = useActiveThreadFollowUps(environmentId, threadId);
    return <span>{active.map((item) => item.excerpt).join(",")}</span>;
  }
  await act(async () => root.render(<ActiveMarks />));
  return {
    text: () => container.textContent,
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("returns a mark snoozed beyond the longest single timer when it comes due", async () => {
  vi.useFakeTimers({ now: Date.parse("2026-12-01T00:00:00.000Z") });
  try {
    await using marks = await renderActiveMarks("2026-12-31T00:00:00.000Z");
    expect(marks.text()).toBe("");
    await act(async () => vi.advanceTimersByTime(26 * 24 * 60 * 60 * 1000));
    expect(marks.text()).toBe("");
    await act(async () => vi.advanceTimersByTime(4 * 24 * 60 * 60 * 1000));
    expect(marks.text()).toBe("Snoozed to-do");
  } finally {
    vi.useRealTimers();
    harness.data = [];
  }
});

it("returns a mark whose snooze ended while the app was in the background", async () => {
  vi.useFakeTimers({ now: Date.parse("2026-12-01T00:00:00.000Z") });
  try {
    await using marks = await renderActiveMarks("2026-12-01T01:00:00.000Z");
    expect(marks.text()).toBe("");
    // Suspended timers: the clock moves on without the reminder's timer firing.
    vi.setSystemTime(Date.parse("2026-12-01T02:00:00.000Z"));
    await act(async () => {
      for (const listener of harness.appStateListeners) listener("active");
    });
    expect(marks.text()).toBe("Snoozed to-do");
  } finally {
    vi.useRealTimers();
    harness.data = [];
  }
});

it("shows a saved question that no longer exists without a way to it", async () => {
  const threadId = ThreadId.make("thread-gone");
  harness.data = [{ ...bookmarkIn(threadId), excerpt: "Q3 · Which cache?", sourceGone: true }];
  using _data = { [Symbol.dispose]: () => void (harness.data = []) };
  await using sheet = await renderSheet(threadId);
  const row = [...sheet.container.querySelectorAll("button")].find((button) =>
    button.textContent.includes("Q3 · Which cache?"),
  )!;
  expect(row.textContent).toContain("No longer available");
  expect(row.disabled).toBe(true);
});

it("bookmarks a question by its number, and offers nothing on a server that cannot keep one", async () => {
  const threadId = ThreadId.make("thread-question");
  const container = document.createElement("div");
  const root = createRoot(container);
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const show = (key?: string) =>
    act(async () =>
      root.render(
        <QuestionFollowUpButton
          key={key}
          environmentId={environmentId}
          threadId={threadId}
          questionId="Q3"
        />,
      ),
    );
  harness.data = [];
  harness.update.mockReset().mockResolvedValue({ _tag: "Success", value: null });
  await show();
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Bookmark Q3"]')!.click(),
  );
  expect(harness.update).toHaveBeenLastCalledWith({
    environmentId,
    input: { threadId, messageId: "thread-question:Q3", action: "flag", todo: false },
  });
  expect(container.querySelector('[aria-label="Flag Q3 for follow-up"]')).not.toBeNull();
  const saved = { ...bookmarkIn(threadId), messageId: MessageId.make("thread-question:Q3") };
  using _data = { [Symbol.dispose]: () => void (harness.data = []) };
  for (const [todo, name] of [
    [false, "Remove bookmark from Q3"],
    [true, "Remove follow-up flag from Q3"],
  ] as const) {
    harness.data = [{ ...saved, todo }];
    await show(name);
    expect(container.querySelector(`[aria-label="${name}"]`)).not.toBeNull();
  }
  harness.questions = false;
  using _supported = { [Symbol.dispose]: () => void (harness.questions = true) };
  await show();
  expect(container.innerHTML).toBe("");
});

async function renderMarks(threadId: ThreadId) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <ThreadFollowUpsSheet
        kind="todo"
        marks
        environmentId={environmentId}
        threadId={threadId}
        onClose={() => {}}
      />,
    ),
  );
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  return {
    text: () => container.textContent,
    button,
    press: (label: string) => act(async () => button(label)?.click()),
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("offers Undo after a mark is done or snoozed, and brings it back", async () => {
  const threadId = ThreadId.make("undo-thread");
  const mark = { ...bookmarkIn(threadId), id: "mark-1", todo: true } satisfies MessageFollowUp;
  harness.reminders = true;
  harness.canWrite = true;
  harness.data = [mark];
  harness.refresh.mockReset();
  harness.update.mockReset();
  harness.update.mockImplementation(
    ({ input }: { input: { action: string; remindAt?: string } }) => {
      const kept = harness.data[0]!;
      if (input.action === "done") harness.data = [{ ...kept, doneAt: "2026-12-01T00:00:00.000Z" }];
      else if (input.action === "reopen") harness.data = [{ ...kept, doneAt: null }];
      else harness.data = [input.remindAt ? { ...mark, remindAt: input.remindAt } : mark];
      return Promise.resolve({ _tag: "Success" });
    },
  );
  harness.pickedAt = "2999-01-01T00:00:00.000Z";
  await using marks = await renderMarks(threadId);
  expect(marks.button("Undo")).toBeNull();

  await marks.press("Mark follow-up done");
  expect(marks.text()).toContain("Done: Read this again");
  expect(marks.button("Mark follow-up done")).toBeNull();
  await marks.press("Undo");
  expect(harness.update.mock.lastCall?.[0].input).toEqual({
    threadId,
    messageId: mark.messageId,
    bookmarkId: "mark-1",
    action: "reopen",
  });
  expect(marks.button("Mark follow-up done")).not.toBeNull();
  expect(marks.button("Undo")).toBeNull();

  await marks.press("Snooze");
  await marks.press("Pick for Snooze until");
  expect(marks.text()).toContain("Snoozed: Read this again");
  await marks.press("Undo");
  expect(harness.update.mock.lastCall?.[0].input).toEqual({
    threadId,
    messageId: mark.messageId,
    bookmarkId: "mark-1",
    action: "remind",
  });
  expect(marks.button("Mark follow-up done")).not.toBeNull();
});

it("stops offering Undo once a snoozed mark is back in the list", async () => {
  vi.useFakeTimers({ now: Date.parse("2026-12-01T00:00:00.000Z") });
  const threadId = ThreadId.make("returned-thread");
  const mark = { ...bookmarkIn(threadId), id: "mark-1", todo: true } satisfies MessageFollowUp;
  harness.reminders = true;
  harness.data = [mark];
  harness.pickedAt = "2026-12-01T00:01:00.000Z";
  harness.update.mockReset().mockImplementation(() => {
    harness.data = [{ ...mark, remindAt: harness.pickedAt }];
    return Promise.resolve({ _tag: "Success" });
  });
  try {
    await using marks = await renderMarks(threadId);
    await marks.press("Snooze");
    await marks.press("Pick for Snooze until");
    expect(marks.button("Undo")).not.toBeNull();

    await act(async () => vi.advanceTimersByTime(60_000));
    expect(marks.button("Mark follow-up done")).not.toBeNull();
    expect(marks.button("Undo")).toBeNull();
  } finally {
    vi.useRealTimers();
    harness.data = [];
    harness.reminders = false;
  }
});

it("calls an empty Marks list what its title does, snoozed and done ones shown or not", async () => {
  harness.data = [];
  await using marks = await renderMarks(ThreadId.make("no-marks-thread"));
  expect(marks.text()).toContain("No open marks in this chat.");
  await marks.press("Show snoozed and done");
  expect(marks.text()).toContain("No marks in this chat.");
});
